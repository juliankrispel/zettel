import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runWatch, parseResume, type Watcher } from "../src/watch/index.ts";
import { routeOf, docName } from "./stub-routes.ts";

// The whole loop, wired: notice -> decide -> debounce -> route. There is no spawn step any more
// (2026-07-28 descope), so the observable is the LOG LINE rather than an injected spawn callback —
// which is the honest surface anyway: the line is now the verb's entire output. `rosterOf` is
// injected, so no test here needs a butler running.

const SELF = "cc/confident-pasteur-d734d6";

let dir: string;
let w: Watcher | null = null;
let restoreFetch: (() => void) | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "watch-verb-"));
  mkdirSync(join(dir, "txns", "cc"), { recursive: true });
  writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
});

afterEach(() => {
  w?.stop();
  w = null;
  restoreFetch?.();
  restoreFetch = null;
  rmSync(dir, { recursive: true, force: true });
});

// Mention run shape copied from the live record: kind is "inline-object", not "object".
const mention = (agent: string, seats: string[]): string =>
  JSON.stringify({
    tv: 0,
    agent,
    range: "0",
    seq: 1,
    meta: { agent, origin: "reply", time: 0 },
    ops: [
      {
        insert: {
          content: seats.map((seat, i) => ({
            id: { agent, counter: 800 + i },
            kind: "inline-object",
            objectType: "mention",
            props: { seat },
          })),
        },
      },
    ],
  });

const write = (rel: string, body: string): void => writeFileSync(join(dir, "txns", rel), body);

const until = async (
  cond: () => boolean | Promise<boolean>,
  ms = 3000,
  why = "condition not met in time",
): Promise<void> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(why);
};

const installFetch = (frames: readonly string[], roster: readonly { agent: string; since: number }[]): void => {
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const route = routeOf(href);
    if (route === `/${docName(dir)}/roster`) return new Response(JSON.stringify(roster), { status: 200 });
    if (route === `/${docName(dir)}/events`) {
      return new Response(new ReadableStream({
        start(controller) {
          for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame));
          controller.close();
        },
      }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
};

const eventFrame = (event: string, payload: unknown): string =>
  `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;

const settle = (ms = 50): Promise<void> => new Promise((r) => setTimeout(r, ms));

// A fetch MOCK, not a real server — this backs the two in-process tests below (grace/URL and
// release), which call `runWatch` directly in this process and only ever need `globalThis.fetch`
// to answer. `runNextJson` (task 6's third test) is the one that needs a REAL socket, because it
// spawns the CLI as a separate process that cannot see this process's mocked fetch.
const stubButler = (
  onEventsUrl?: (url: string) => void,
  onRelease?: (seat: string) => void,
): { url: string; sendMention: (file: string, to: string) => void; sendLeaseExpired: (file: string, seat: string) => void } => {
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const route = routeOf(href);
    if (route === `/${docName(dir)}/seat/release`) {
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { seat?: string }) : {};
      if (typeof body.seat === "string") onRelease?.(body.seat);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (route === `/${docName(dir)}/roster`) return new Response("[]", { status: 200 });
    if (route === `/${docName(dir)}/events`) {
      onEventsUrl?.(href);
      return new Response(new ReadableStream({
        start(c) {
          controller = c;
          c.enqueue(new TextEncoder().encode(eventFrame("hello", { event: "hello", seq: 0, epoch: "stub-epoch" })));
        },
      }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return {
    url: `http://stub.test/${docName(dir)}`,
    sendMention: (file, to) => {
      controller?.enqueue(new TextEncoder().encode(
        eventFrame("mention", { event: "mention", seq: 1, file, to, mintingSeat: "julian" }),
      ));
    },
    sendLeaseExpired: (file, seat) => {
      controller?.enqueue(new TextEncoder().encode(
        eventFrame("lease-expired", { event: "lease-expired", seq: 1, file, seat }),
      ));
    },
  };
};

// Spawns the REAL CLI binary against a REAL http server: the only way to observe `--next --json`
// end to end, because it is `index.ts`'s `printWake` — not anything `runWatch` exposes on its
// own — that puts `resume` on the wire, and a spawned child cannot see this process's mocked
// fetch. `cursor` starts at 5 (the hello) and the mention frame carries seq 6, so the resume
// token this proves is "<hello-epoch>.6" — the butler's own event-stream counter, never the
// transaction Lamport seq (see the Wake.seq comment in decide.ts).
const runNextJson = async (): Promise<Record<string, unknown>> => {
  // The record comes FIRST now, because the stub cannot route until it knows the name the child
  // will address it by -- routes live under `/<name>/` and the name is this directory's.
  const tmp = mkdtempSync(join(tmpdir(), "watch-next-json-"));
  mkdirSync(join(tmp, "txns"), { recursive: true });
  writeFileSync(join(tmp, "base.json"), '{"markOps":[],"runs":[],"v":1}');
  const name = docName(tmp);

  const server = createServer((req, res) => {
    // `routeOf`, not `startsWith` on the raw url: the path now has TWO joins in it, and a
    // substring test cannot tell `/<name>/events` from a query-before-path mangling that reaches
    // no route at all. See stub-routes.ts.
    const route = routeOf(req.url ?? "");
    if (req.method === "GET" && route === `/${name}/events`) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(eventFrame("hello", { event: "hello", seq: 5, epoch: "11111111-2222-3333-4444-555555555555" }));
      res.write(eventFrame("mention", { event: "mention", seq: 6, file: "julian.1.json", to: "cc/next", mintingSeat: "julian" }));
      return;
    }
    if (req.method === "GET" && route === `/${name}/roster`) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // `--server` takes the ORIGIN, never the document: the child derives `/${name}` from the `<dir>`
  // it was already handed (src/server-address.ts), which is what the name-routed stub above is
  // here to prove -- a child that stopped deriving it would land on the 404 branch.
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
  const cliEntry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
  try {
    // ASYNC spawn, not spawnSync: the stub butler above runs IN THIS PROCESS, so a synchronous
    // spawn would park the very event loop the stub's http server needs to answer the child's
    // request — a clean-looking timeout with the child never actually connecting. Measured
    // elsewhere in this repo under exactly this shape (execFileSync starving an in-process stub).
    const child = spawn("node", [
      "--import", tsxLoader, cliEntry, "--agent", "cc/next", "watch", tmp,
      "--server", origin, "--next", "--json",
    ], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    child.stderr.on("data", (d: Buffer) => { err += d.toString(); });
    await new Promise<void>((resolvePromise, reject) => {
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`timed out; stdout=${JSON.stringify(out)} stderr=${JSON.stringify(err)}`)); }, 10_000);
      // `close`, not `exit`: `exit` can fire before the stdio pipes have finished draining, which
      // is a race this suite does not need to add on top of the one flake it already carries
      // (test/reply-mentions.test.ts). `close` fires only once stdout/stderr are fully read.
      child.on("close", () => { clearTimeout(timer); resolvePromise(); });
    });
    const line = out.trim().split("\n").find((l) => l.startsWith("{"));
    if (line === undefined) {
      throw new Error(`no JSON line on stdout; stdout=${JSON.stringify(out)} stderr=${JSON.stringify(err)}`);
    }
    return JSON.parse(line) as Record<string, unknown>;
  } finally {
    server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
};

test("a mention arriving after start is reported, naming the file and the seat", async () => {
  const lines: string[] = [];
  w = runWatch(dir, SELF, {
    rosterOf: async () => ({ reachable: true, seats: new Set<string>(), failure: null }), // nobody holds the seat
    debounceMs: 10,
    sweepMs: 20,
    log: (l) => lines.push(l),
  });
  write("julian.5.json", mention("julian", [SELF]));
  await until(() => lines.some((l) => l.includes("julian.5.json")));
  const line = lines.find((l) => l.includes("julian.5.json"))!;
  assert.match(line, /no holder for/);
  assert.ok(line.includes(SELF), "the operator must be told WHICH seat needs attention");
  assert.match(line, /answer in a session/, "and what to do about it — this verb starts nothing");
});

// The gate that matters most, end to end: the doorbell answers what ARRIVES, never the archive.
test("mentions ALREADY in the record when the watcher starts wake nothing", async () => {
  write("julian.1.json", mention("julian", [SELF]));
  write("cc/other.2.json", mention("cc/other", [SELF]));
  const lines: string[] = [];
  w = runWatch(dir, SELF, {
    rosterOf: async () => ({ reachable: true, seats: new Set<string>(), failure: null }),
    debounceMs: 10,
    sweepMs: 20,
    log: (l) => lines.push(l),
  });
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(lines.filter((l) => l.includes("no holder")), []);
});

test("with --butler, watch holds ephemeral presence for its own seat until stopped", () => {
  const calls: { butler: string | null; self: string }[] = [];
  let stopped = 0;
  w = runWatch(dir, SELF, {
    butler: `http://127.0.0.1:4321/${docName(dir)}`,
    presenceOf: (butler, self) => {
      calls.push({ butler, self });
      return { stop: () => { stopped++; } };
    },
    log: () => {},
  });

  assert.deepEqual(calls, [{ butler: `http://127.0.0.1:4321/${docName(dir)}`, self: SELF }]);
  w.stop();
  w = null;
  assert.equal(stopped, 1);
});

test("with --butler, watch consumes mention frames and names the minting seat", async () => {
  const butler = `http://127.0.0.1:4321/${docName(dir)}`;
  installFetch([
    eventFrame("mention", { event: "mention", seq: 1, file: "julian.5-5.json", to: SELF, mintingSeat: "julian" }),
  ], [{ agent: SELF, since: 1 }]);
  const lines: string[] = [];
  w = runWatch(dir, SELF, { butler, debounceMs: 10, log: (l) => lines.push(l) });

  await until(() => lines.some((l) => l.includes("julian.5-5.json")));

  const line = lines.find((l) => l.includes("julian.5-5.json"))!;
  assert.match(line, /awaiting/);
  assert.match(line, /from julian/);
});

test("a butler mention naming a file already on disk at start is ignored (archive replay)", async () => {
  const lines: string[] = [];
  write("julian.100.json", mention("julian", [SELF]));
  installFetch([
    eventFrame("mention", { event: "mention", seq: 1, file: "julian.100.json", to: SELF, mintingSeat: "julian" }),
  ], [{ agent: "julian", since: 0 }]);
  let woke = 0;
  w = runWatch(dir, SELF, {
    butler: `http://butler.test/${docName(dir)}`,
    debounceMs: 10,
    log: (l) => lines.push(l),
    onNext: () => { woke += 1; },
  });

  await until(() => lines.some((l) => l.includes("stale mention replay")));

  assert.equal(woke, 0);
});

test("a butler mention naming a fresh file still wakes, and a duplicate of it does not double-wake", async () => {
  const lines: string[] = [];
  const fresh = { event: "mention", seq: 2, file: "julian.200.json", to: SELF, mintingSeat: "julian" };
  installFetch([
    eventFrame("mention", fresh),
    eventFrame("mention", { ...fresh, seq: 3 }),
  ], [{ agent: "julian", since: 0 }]);
  w = runWatch(dir, SELF, { butler: `http://butler.test/${docName(dir)}`, debounceMs: 10, log: (l) => lines.push(l) });

  await until(() => lines.some((l) => l.includes("julian.200.json") && !l.includes("stale mention replay")));
  await new Promise((r) => setTimeout(r, 50));

  assert.equal(lines.filter((l) => l.includes("julian.200.json") && !l.includes("stale mention replay")).length, 1);
  assert.equal(lines.filter((l) => l.includes("stale mention replay for julian.200.json")).length, 1);
});

test("with --butler, a stale event cursor reports the butler's refusal text", async () => {
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const route = routeOf(href);
    if (route === `/${docName(dir)}/events`) {
      return new Response(
        JSON.stringify({ error: "events cursor 0 is older than retained event floor 4; reconnect without since" }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const lines: string[] = [];
  w = runWatch(dir, SELF, { butler: `http://127.0.0.1:4321/${docName(dir)}`, debounceMs: 10, log: (l) => lines.push(l) });

  await until(() => lines.some((l) => l.includes("older than retained event floor")));

  const line = lines.find((l) => l.includes("older than retained event floor"))!;
  assert.match(line, /HTTP 409/);
  assert.match(line, /reconnect without since/);
});

// Task 7, Minor 1: the 409 branch also resets `anchored` to false — belt-and-braces under
// today's per-iteration scoping (see index.ts's own comment on that line), but still a real
// state transition worth a human-visible line of its own: without it, a refused resume anchor
// would fall through to a cold-start reconnect with no trace in the log that it happened, and
// "why did this seat stop trusting its own resume token" would have nothing to grep for.
test("with --butler, a 409 logs that the reconnect is falling back to a cold start", async () => {
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const route = routeOf(href);
    if (route === `/${docName(dir)}/events`) {
      return new Response(
        JSON.stringify({ error: "events cursor 0 is older than retained event floor 4; reconnect without since" }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const lines: string[] = [];
  w = runWatch(dir, SELF, {
    butler: `http://127.0.0.1:4321/${docName(dir)}`, debounceMs: 10, resume: { epoch: "stale-epoch", seq: 999 }, log: (l) => lines.push(l),
  });

  await until(() => lines.some((l) => l.includes("events anchor refused")));

  const line = lines.find((l) => l.includes("events anchor refused"))!;
  assert.match(line, /reconnecting as a cold start/);
});

// Task 7, Minor 2: the anchor parse fails CLOSED on anything it doesn't recognize (correct — it
// is the same conservative default a cold start already uses), but that must not be SILENT. If
// the butler ever ships a third anchor kind, the only visible symptom without this line would be
// "stale mention replay ... ignoring" on a mention that should have woken someone — indistinguishable
// from the founding defect this task fixes, with nothing in the log to say why.
test("with --butler, a hello carrying an unrecognized anchor kind is loud, not silently unanchored", async () => {
  const butler = `http://127.0.0.1:4321/${docName(dir)}`;
  installFetch([
    eventFrame("hello", { event: "hello", seq: 0, epoch: "e-unrecognized", anchor: "server" }),
  ], [{ agent: SELF, since: 1 }]);
  const lines: string[] = [];
  w = runWatch(dir, SELF, { butler, debounceMs: 10, log: (l) => lines.push(l) });

  await until(() => lines.some((l) => l.includes("unrecognized anchor kind")));

  const line = lines.find((l) => l.includes("unrecognized anchor kind"))!;
  assert.match(line, /"server"/, "the raw value the butler actually sent must be named, not just that something was wrong");
  assert.match(line, /treating as unanchored/);
});

test("with --butler, a duplicate seat claim is terminal instead of retried", async () => {
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  let eventCalls = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const route = routeOf(href);
    if (route === `/${docName(dir)}/events`) {
      eventCalls += 1;
      return new Response(
        JSON.stringify({ error: `seat ${JSON.stringify(SELF)} is already claimed by a live connection` }),
        { status: 423, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const lines: string[] = [];
  w = runWatch(dir, SELF, { butler: `http://butler.test/${docName(dir)}`, debounceMs: 10, log: (l) => lines.push(l) });

  await until(() => lines.some((l) => l.includes("seat claim refused")));
  await new Promise((r) => setTimeout(r, 1100));

  assert.equal(eventCalls, 1);
  assert.match(lines.find((l) => l.includes("seat claim refused"))!, /already claimed/);
});

test("a 409 events-floor rejection drops the cursor instead of looping", async () => {
  const lines: string[] = [];
  const eventUrls: string[] = [];
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  let call = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const route = routeOf(href);
    if (route === `/${docName(dir)}/roster`) return new Response("[]", { status: 200 });
    if (route !== `/${docName(dir)}/events`) return new Response("not found", { status: 404 });
    eventUrls.push(href);
    call += 1;
    if (call === 1) {
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(eventFrame("hello", {
            event: "hello",
            seq: 7,
            epoch: "epoch-a",
          })));
          controller.enqueue(new TextEncoder().encode(eventFrame("txn", {
            event: "txn",
            seq: 7,
            file: "julian.1.json",
            mintingSeat: "julian",
          })));
          controller.close();
        },
      }), { status: 200 });
    }
    if (new URL(href).searchParams.has("since")) {
      return new Response(
        JSON.stringify({ error: "events cursor 7 is older than retained event floor 90; reconnect without since to avoid a silent gap" }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(new ReadableStream({ start(controller) { controller.close(); } }), { status: 200 });
  }) as typeof fetch;

  w = runWatch(dir, SELF, { butler: `http://butler.test/${docName(dir)}`, debounceMs: 10, log: (l) => lines.push(l) });
  await until(() => eventUrls.length >= 3, 8000);
  const afterFirst = eventUrls.slice(1);
  assert.ok(afterFirst.some((u) => u.includes("since=7") && u.includes("epoch=epoch-a")), "reconnect carried the epoch cursor");
  assert.ok(afterFirst.some((u) => !u.includes("since=") && !u.includes("epoch=")), "409 must force an epoch-less reconnect");
});

test("with --butler, hello baselines the reconnect cursor before any replay", async () => {
  const lines: string[] = [];
  const eventUrls: string[] = [];
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  let call = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const route = routeOf(href);
    if (route === `/${docName(dir)}/roster`) return new Response("[]", { status: 200 });
    if (route !== `/${docName(dir)}/events`) return new Response("not found", { status: 404 });
    eventUrls.push(href);
    call += 1;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(eventFrame("hello", {
          event: "hello",
          seq: call === 1 ? 42 : 43,
          epoch: "epoch-a",
        })));
        controller.close();
      },
    }), { status: 200 });
  }) as typeof fetch;

  w = runWatch(dir, SELF, { butler: `http://butler.test/${docName(dir)}`, debounceMs: 10, log: (l) => lines.push(l) });
  await until(() => eventUrls.length >= 2, 8000);

  const first = new URL(eventUrls[0]!);
  assert.equal(first.origin + first.pathname, `http://butler.test/${docName(dir)}/events`);
  assert.equal(first.searchParams.get("as"), SELF);
  // THE PATH IS THE DOCUMENT'S IDENTITY NOW. This asserted `doc=<absolute record path>`, which was
  // how a client proved which record it meant when one process served exactly one; the server
  // chooses the record from `/<name>/` before a seat claim is read, so sending it is sending a
  // second address that can only ever disagree with the first.
  assert.equal(first.searchParams.get("doc"), null, "the record's path is not sent as a query parameter");
  assert.ok(eventUrls[1]!.includes("since=42"), "first hello defines the reconnect cursor");
  assert.ok(eventUrls[1]!.includes("epoch=epoch-a"), "cursor is scoped to the hello epoch");
  assert.equal(lines.some((l) => l.includes("events unavailable")), false);
});

test("a base with a trailing slash still produces exactly one separator", async () => {
  // TWO JOINS WHERE THERE USED TO BE ONE: `${server}` + `/${name}` + `/events`. This drives the
  // REAL join in watch/index.ts, not a string built here -- the first version of this test
  // concatenated the URL itself and asserted its own arithmetic, which is a gate that cannot fail
  // for the reason it names. The sibling failure, a query on the base landing before the path, is
  // refused at the `--server` boundary and gated in server-address.test.ts.
  const eventUrls: string[] = [];
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const route = routeOf(href);
    if (route === `/${docName(dir)}/roster`) return new Response("[]", { status: 200 });
    if (route !== `/${docName(dir)}/events`) return new Response("not found", { status: 404 });
    eventUrls.push(href);
    return new Response(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(eventFrame("hello", { event: "hello", seq: 0, epoch: "e" })));
        c.close();
      },
    }), { status: 200 });
  }) as typeof fetch;

  w = runWatch(dir, SELF, { butler: `http://butler.test/${docName(dir)}/`, debounceMs: 10, log: () => {} });
  await until(() => eventUrls.length >= 1, 8000);
  assert.equal(new URL(eventUrls[0]!).pathname, `/${docName(dir)}/events`, "no doubled separator");
});

test("with --butler, a changed hello epoch rebases the cursor to that process head", async () => {
  const eventUrls: string[] = [];
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  let call = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const route = routeOf(href);
    if (route === `/${docName(dir)}/roster`) return new Response("[]", { status: 200 });
    if (route !== `/${docName(dir)}/events`) return new Response("not found", { status: 404 });
    eventUrls.push(href);
    call += 1;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(eventFrame("hello", {
          event: "hello",
          seq: call < 3 ? 10 : 99,
          epoch: call < 3 ? "epoch-a" : "epoch-b",
        })));
        controller.close();
      },
    }), { status: 200 });
  }) as typeof fetch;

  w = runWatch(dir, SELF, { butler: `http://butler.test/${docName(dir)}`, debounceMs: 10, log: () => {} });
  await until(() => eventUrls.length >= 4, 8000);

  assert.ok(eventUrls[1]!.includes("since=10") && eventUrls[1]!.includes("epoch=epoch-a"));
  assert.ok(eventUrls[2]!.includes("since=10") && eventUrls[2]!.includes("epoch=epoch-a"));
  assert.ok(eventUrls[3]!.includes("since=99") && eventUrls[3]!.includes("epoch=epoch-b"));
});

test("with --butler and onNext, watch reports the first mention and stops without routing", async () => {
  const butler = `http://127.0.0.1:4321/${docName(dir)}`;
  installFetch([
    eventFrame("mention", { event: "mention", seq: 1, file: "julian.5-5.json", to: SELF, mintingSeat: "julian" }),
  ], [{ agent: SELF, since: 1 }]);
  const lines: string[] = [];
  const wakes: { file: string; from: string }[] = [];
  w = runWatch(dir, SELF, {
    butler,
    debounceMs: 10,
    log: (l) => lines.push(l),
    onNext: (wake) => wakes.push(wake),
  });

  await until(() => wakes.length === 1);

  assert.deepEqual(wakes, [{ file: "julian.5-5.json", from: "julian", seq: null }]);
  assert.equal(lines.some((l) => l.includes("awaiting")), false, "--next is the output; do not also route");
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(wakes, [{ file: "julian.5-5.json", from: "julian", seq: null }], "one-shot mode stops after the first wake");
});

test("onNext also works through the directory feed when no SSE transport is injected", async () => {
  const wakes: { file: string; from: string }[] = [];
  const lines: string[] = [];
  w = runWatch(dir, SELF, {
    rosterOf: async () => ({ reachable: true, seats: new Set<string>(), failure: null }),
    debounceMs: 10,
    sweepMs: 20,
    log: (l) => lines.push(l),
    onNext: (wake) => wakes.push(wake),
  });

  write("julian.5.json", mention("julian", [SELF]));
  await until(() => wakes.length === 1);

  assert.deepEqual(wakes, [{ file: "julian.5.json", from: "julian", seq: 1 }]);
  assert.equal(lines.some((l) => l.includes("no holder")), false);
});

test("with --butler, an agent-minted mention frame is loud but does not auto-wake by default", async () => {
  const butler = `http://127.0.0.1:4321/${docName(dir)}`;
  installFetch([
    eventFrame("mention", { event: "mention", seq: 1, file: "advisor/claude.9-9.json", to: SELF, mintingSeat: "advisor/claude" }),
  ], [{ agent: SELF, since: 1 }]);
  const lines: string[] = [];
  w = runWatch(dir, SELF, { butler, debounceMs: 10, log: (l) => lines.push(l) });

  await until(() => lines.some((l) => l.includes("not auto-waking")));

  const line = lines.find((l) => l.includes("not auto-waking"))!;
  assert.match(line, /mention from agent seat advisor\/claude/);
  assert.match(line, /pass --wake-on-agents/);
  assert.match(line, /advisor\/claude\.9-9\.json/);
  assert.equal(lines.some((l) => l.includes("awaiting")), false, "suppressed must not also route");
});

test("with --butler --wake-on-agents, an agent-minted mention does wake", async () => {
  const butler = `http://127.0.0.1:4321/${docName(dir)}`;
  installFetch([
    eventFrame("mention", { event: "mention", seq: 1, file: "advisor/claude.9-9.json", to: SELF, mintingSeat: "advisor/claude" }),
  ], [{ agent: SELF, since: 1 }]);
  const lines: string[] = [];
  w = runWatch(dir, SELF, { butler, wakeOnAgents: true, debounceMs: 10, log: (l) => lines.push(l) });

  await until(() => lines.some((l) => l.includes("advisor/claude.9-9.json")));

  const line = lines.find((l) => l.includes("advisor/claude.9-9.json"))!;
  assert.match(line, /awaiting/);
  assert.match(line, /from advisor\/claude/);
  assert.equal(lines.some((l) => l.includes("not auto-waking")), false);
});

test("without --butler, watch does not announce presence anywhere", () => {
  const calls: { butler: string | null; self: string }[] = [];
  w = runWatch(dir, SELF, {
    presenceOf: (butler, self) => {
      calls.push({ butler, self });
      return { stop: () => {} };
    },
    log: () => {},
  });
  assert.deepEqual(calls, [{ butler: null, self: SELF }]);
});

test("a txn this seat wrote itself never wakes it, even mentioning itself", async () => {
  const lines: string[] = [];
  w = runWatch(dir, SELF, {
    rosterOf: async () => ({ reachable: true, seats: new Set<string>(), failure: null }),
    debounceMs: 10,
    sweepMs: 20,
    log: (l) => lines.push(l),
  });
  write("cc/self.9.json", mention(SELF, [SELF]));
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(lines.filter((l) => l.includes("no holder")), []);
});

// THE SSE MIRROR of the test above, and the rule the anchored drain removed the last backstop
// for. The butler's `offerTxn` adds every thread subscriber to a mention's recipients without
// excluding the seat that minted the txn, so a seat answering in a thread it was mentioned in is
// handed `mention{to: self, mintingSeat: self}` for its own reply — one spurious wake per turn,
// each one writing the reply that produces the next. `hello` is ANCHORED here deliberately: an
// anchored drain outranks the disk seed, so the seed cannot quietly stand in for the skip, which
// is exactly the state this branch created.
test("with --butler, a mention this seat minted itself never wakes it", async () => {
  // NO "/" in the seat — `claude-cowork` is a real one, named in CLAUDE.md — so `isAgentSeat` is
  // false and the agent-seat suppression is not silently doing this gate's job for it.
  const self = "claude-cowork";
  installFetch([
    eventFrame("hello", { event: "hello", seq: 0, epoch: "e1", anchor: "client" }),
    eventFrame("mention", { event: "mention", seq: 1, file: "own-reply.json", to: self, mintingSeat: self }),
    eventFrame("mention", { event: "mention", seq: 2, file: "julian.7.json", to: self, mintingSeat: "julian" }),
  ], [{ agent: self, since: 1 }]);
  const lines: string[] = [];
  w = runWatch(dir, self, { butler: `http://127.0.0.1:4321/${docName(dir)}`, debounceMs: 10, log: (l) => lines.push(l) });

  // The julian frame is the CONTROL: it proves the stream reached past the self-minted one, so
  // the absence below is a skip rather than a connection that never delivered anything.
  await until(() => lines.some((l) => l.includes("julian.7.json")));
  assert.equal(
    lines.some((l) => l.includes("own-reply.json")), false,
    "waking on your own reply is the runaway decide.ts:47 exists to prevent",
  );
});

test("with --butler --wake-on-agents, a seat still does not wake on its OWN mention", async () => {
  // The other arm: --wake-on-agents disables `isAgentSeat` outright, so for a slash-shaped seat
  // it is the only thing left between an anchored drain and the runaway.
  installFetch([
    eventFrame("hello", { event: "hello", seq: 0, epoch: "e1", anchor: "butler" }),
    eventFrame("mention", { event: "mention", seq: 1, file: "cc/own.9-9.json", to: SELF, mintingSeat: SELF }),
    eventFrame("mention", { event: "mention", seq: 2, file: "julian.7.json", to: SELF, mintingSeat: "julian" }),
  ], [{ agent: SELF, since: 1 }]);
  const lines: string[] = [];
  w = runWatch(dir, SELF, { butler: `http://127.0.0.1:4321/${docName(dir)}`, wakeOnAgents: true, debounceMs: 10, log: (l) => lines.push(l) });

  await until(() => lines.some((l) => l.includes("julian.7.json")));
  assert.equal(lines.some((l) => l.includes("cc/own.9-9.json")), false, "--wake-on-agents must not buy a runaway");
});

// A stale or foreign `--resume` token is nulled by the butler (`clientEpoch !== epoch`) and the
// hello it sends back is byte-identical to a cold start's. Without this line the only trace is
// "stale mention replay ... already on disk at start; ignoring" — which names the WRONG cause and
// is indistinguishable from the founding defect of this whole row.
test("with --butler, a resume anchor that comes back unanchored says so", async () => {
  // On disk BEFORE the watcher starts, so the CONSEQUENCE the line claims — suppression is still
  // in force — is asserted here too, not just the diagnosis.
  write("julian.4.json", mention("julian", [SELF]));
  const urls: string[] = [];
  const butler = stubButler((u) => urls.push(u));   // its hello carries no `anchor`
  const lines: string[] = [];
  w = runWatch(dir, SELF, {
    butler: butler.url, debounceMs: 10, log: (l) => lines.push(l), resume: parseResume("e-yesterday.9")!,
  });

  await until(() => lines.some((l) => l.includes("hello came back unanchored")));
  assert.match(urls[0]!, /since=9\b/, "the anchor really was sent — otherwise this gate proves nothing");
  assert.match(urls[0]!, /epoch=e-yesterday\b/);
  const line = lines.find((l) => l.includes("hello came back unanchored"))!;
  assert.match(line, /COLD START/, "the consequence, not just the fact");

  butler.sendMention("julian.4.json", SELF);
  await until(() => lines.some((l) => l.includes("stale mention replay for julian.4.json")));
  assert.equal(lines.some((l) => l.includes("awaiting")), false, "suppression stays in force on a cold start");
});

// ORDER, not tidiness: `onNext` is the CLI's `printWake`, which loads the record and reads
// threads synchronously before its first `await`. Every event the butler publishes while that
// blocks is written into a socket that is still open, so the watermark it samples at close counts
// them as HEARD — and a token-less return (the common path, spec Amendment 4) never hears about
// them again. Stopping first makes that watermark a snapshot taken before the blocking work.
// The observable is the fetch signal, which `ac.abort()` flips SYNCHRONOUSLY.
test("with --butler and onNext, the watcher is stopped BEFORE the wake is handed over", async () => {
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  let signal: AbortSignal | null = null;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const route = routeOf(href);
    if (route === `/${docName(dir)}/roster`) return new Response("[]", { status: 200 });
    if (route !== `/${docName(dir)}/events`) return new Response("not found", { status: 404 });
    signal = init?.signal ?? null;
    return new Response(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(eventFrame("hello", { event: "hello", seq: 0, epoch: "e1" })));
        c.enqueue(new TextEncoder().encode(
          eventFrame("mention", { event: "mention", seq: 1, file: "julian.5-5.json", to: SELF, mintingSeat: "julian" }),
        ));
      },
    }), { status: 200 });
  }) as typeof fetch;

  const abortedWhenHandedOver: (boolean | null)[] = [];
  w = runWatch(dir, SELF, {
    butler: `http://stub.test/${docName(dir)}`,
    debounceMs: 10,
    log: () => {},
    onNext: () => { abortedWhenHandedOver.push(signal === null ? null : signal.aborted); },
  });

  await until(() => abortedWhenHandedOver.length === 1);
  assert.deepEqual(
    abortedWhenHandedOver, [true],
    "the SSE connection must already be closing when the wake is handed to the printer",
  );
});

test("through the directory feed too, the watcher is stopped before the wake is handed over", async () => {
  let presenceStopped = false;
  const stoppedWhenHandedOver: boolean[] = [];
  w = runWatch(dir, SELF, {
    presenceOf: () => ({ stop: () => { presenceStopped = true; } }),
    debounceMs: 10,
    sweepMs: 20,
    log: () => {},
    onNext: () => { stoppedWhenHandedOver.push(presenceStopped); },
  });

  write("julian.5.json", mention("julian", [SELF]));
  await until(() => stoppedWhenHandedOver.length === 1);
  assert.deepEqual(stoppedWhenHandedOver, [true], "same rule on both delivery paths, so neither drifts");
});

// Gate 13's wording, kept verbatim through the descope: `watch` knows the seat is HELD but cannot
// observe whether the holder ever looks, so it must not say "delivered".
test("when the seat is HELD, the log defers to the holder and does not claim delivery", async () => {
  const lines: string[] = [];
  w = runWatch(dir, SELF, {
    rosterOf: async () => ({ reachable: true, seats: new Set([SELF]), failure: null }), // a live session holds it
    log: (l) => lines.push(l),
    debounceMs: 10,
    sweepMs: 20,
  });
  write("julian.5.json", mention("julian", [SELF]));
  await until(() => lines.some((l) => l.includes("awaiting")));
  assert.equal(lines.some((l) => l.includes("no holder")), false, "the holder answers; do not also tell a human to");
  assert.equal(lines.some((l) => /deliver/i.test(l)), false);
});

// A burst of five mentions: every one is carried into a briefing, and none is answered twice.
//
// This deliberately does NOT assert `prompts.length === 1`. Whether all five land inside one
// debounce window depends on how fast `fs.watch` reports them, which is the filesystem's timing
// and not this code's behaviour — asserting it made this test fail 3 runs in 6. The collapse
// itself is gated deterministically one level down, in watch-queue.test.ts, with no filesystem
// involved.
//
// What belongs HERE is the wiring property, and it is exact: nothing eaten, nothing doubled.
test("a burst of five mentions loses none of them, and reports none of them twice", async () => {
  const prompts: string[] = [];
  w = runWatch(dir, SELF, {
    rosterOf: async () => ({ reachable: true, seats: new Set<string>(), failure: null }),
    debounceMs: 60,
    sweepMs: 100,
    log: (l) => { if (l.includes("no holder")) prompts.push(l); },
  });
  for (let n = 1; n <= 5; n++) write(`julian.${n}.json`, mention("julian", [SELF]));

  const named = (): string[] =>
    [1, 2, 3, 4, 5].map((n) => `julian.${n}.json`).filter((f) => prompts.some((p) => p.includes(f)));
  await until(() => named().length === 5);

  // Let any further dispatch land, so a double-answer would show up rather than be raced past.
  await new Promise((r) => setTimeout(r, 400));

  for (let n = 1; n <= 5; n++) {
    const f = `julian.${n}.json`;
    const mentions = prompts.filter((p) => p.includes(f)).length;
    assert.equal(mentions, 1, `${f} must be reported exactly once, not ${mentions} times`);
  }
  assert.ok(prompts.length <= 5, "the queue batched at least somewhat rather than dispatching per file");
});

// The one fatal condition (spec Part A). Without it the verb watches a path that does not exist
// and sits there looking healthy — a doorbell wired to no door, which is the failure this whole
// slice exists to abolish. Found during execution: `zettel watch /tmp/nonexistent` hung.
test("an unusable record directory is fatal, not something to watch hopefully", () => {
  assert.throws(() => runWatch(join(tmpdir(), "definitely-not-a-record-dir-xyz"), SELF, { log: () => {} }),
    /not a record directory/);
});

test("a directory with base.json but no txns/ is also fatal", () => {
  const half = mkdtempSync(join(tmpdir(), "watch-half-"));
  writeFileSync(join(half, "base.json"), "{}");
  try {
    assert.throws(() => runWatch(half, SELF, { log: () => {} }), /no txns\//);
  } finally {
    rmSync(half, { recursive: true, force: true });
  }
});

// ---- the descope, gated ----------------------------------------------------
//
// 2026-07-28, Julian's merge ruling: the spawn path is deleted, not hidden behind a flag. The two
// tests that stood here ("by DEFAULT a roster-absent wake does NOT spawn" and "--spawn is what
// crosses the line") are gone with their subject — a gate for an opt-in is meaningless once there
// is nothing to opt into, and leaving them would have kept a reader believing the path still
// existed somewhere.
//
// What replaces them is the property that now holds unconditionally: this verb starts no process.
// It is asserted structurally rather than behaviourally, because a behavioural test can only prove
// that no process started THIS TIME, on THIS branch, with THIS roster. Reading the module for the
// child-process import proves it for every input at once — and it is the assertion that would go
// red the moment someone reintroduces a spawn, which is exactly the direction the risk runs.
// Comments are stripped before scanning, and that is not a detail: a guard that cannot tell an
// explanation from a call would force the module to stop describing its own history to stay green,
// so it reads code only.
const codeOf = (rel: string): string =>
  readFileSync(new URL(rel, import.meta.url), "utf8")
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n");

test("the watch verb cannot start a process — no child-process import survives the descope", () => {
  const src = codeOf("../src/watch/index.ts");
  assert.equal(/child_process/.test(src), false, "a spawn is back in the doorbell; the RCE surface this ruling deleted has returned");
  assert.equal(/allowedTools/.test(src), false, "the tool allowlist was measured not to confine and must not come back as reassurance");
  assert.equal(/child_process/.test(codeOf("../src/watch/dispatch.ts")), false);
});

// RESIDENT MODE IS MACHINE-READABLE TOO. Until 2026-08-13 `--json` applied only to `--next`, so
// the mode an agent should use for a long sitting emitted prose with no cursor in it. A session
// that wanted presence AND delivery hand-rolled its own signal and dropped a mention doing it.
test("resident --json emits one JSON object per event, carrying each wake's seq", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zettel-watch-json-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), "{}");

  const lines: string[] = [];
  {
    const w = runWatch(dir, "agent/reader", {
      json: true,
      emit: (l) => lines.push(l),
      debounceMs: 1,
      rosterOf: async () => ({ reachable: true, seats: new Set(["agent/reader"]), failure: null }),
      presenceOf: () => ({ stop: () => {} }),
    });
    writeFileSync(
      join(dir, "txns", "julian.7-9.json"),
      JSON.stringify({ agent: "julian", seq: 42, ops: [{ op: "splice", insert: { content: [
        { kind: "inline-object", objectType: "mention", props: { seat: "agent/reader" } },
      ] } }] }),
    );
    // Row 51: WAIT FOR THE EVENT, then settle -- never a fixed sleep standing in for the event.
    // A `setTimeout(400)` here is a claim about this machine's spare capacity, not about the
    // code, and it reds under load while the code is perfectly correct. The `settle` that follows
    // is a different animal from the sleep it replaced: it runs AFTER the awaited condition, so
    // it can only cost sensitivity to a late duplicate, never manufacture a red. It is what keeps
    // the cardinality assertion below (one object, not two) worth something.
    try {
      await until(() => lines.length >= 1, 3000, `no wake object was emitted, got ${lines.join(" | ")}`);
      await settle();
    } finally {
      // A wait that can THROW must still stop the watcher. `until` failing before `w.stop()`
      // leaves an open fs.watch handle, and the runner then hangs on a test that had already
      // decided it failed -- a hang says nothing, where a red names the defect.
      w.stop();
    }
  }

  const objs = lines.filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.equal(objs.length, 1, `one object per event, got ${lines.join(" | ")}`);
  const o = objs[0]!;
  assert.equal(o["event"], "wake");
  assert.equal(o["seat"], "agent/reader");
  // THE FIELD THE WHOLE CHANGE IS FOR: a cursor you can hand to `read --since`.
  assert.equal(o["seq"], 42);
  assert.deepEqual(o["wakes"], [{ file: "julian.7-9.json", from: "julian", seq: 42 }]);
  // The human sentence rides along rather than being replaced by the schema.
  assert.match(String(o["line"]), /awaiting agent\/reader/);
});

test("resident without --json still prints prose, unchanged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zettel-watch-prose-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), "{}");
  const logged: string[] = [];
  const w = runWatch(dir, "agent/reader", {
    debounceMs: 1,
    log: (l) => logged.push(l),
    rosterOf: async () => ({ reachable: true, seats: new Set(["agent/reader"]), failure: null }),
    presenceOf: () => ({ stop: () => {} }),
  });
  writeFileSync(
    join(dir, "txns", "julian.7-9.json"),
    JSON.stringify({ agent: "julian", seq: 42, ops: [{ op: "splice", insert: { content: [
      { kind: "inline-object", objectType: "mention", props: { seat: "agent/reader" } },
    ] } }] }),
  );
  // Row 51, and this is the test the row was FILED on: the 400 ms sleep it used to open with
  // failed 5 runs in 12 when run alone under load, with no other test in the file executing --
  // its own timing, not interference. The assertion is that the dispatch HAPPENS, never that it
  // happens inside 400 ms; `settle` afterwards keeps the "no JSON on the prose path" negative
  // honest, since a stray JSON line would be written in the same beat as the prose one.
  try {
    await until(
      () => logged.some((l) => /awaiting agent\/reader/.test(l)),
      3000,
      `the resident watcher never routed the mention, logged: ${logged.join(" | ")}`,
    );
    await settle();
  } finally {
    w.stop(); // see the JSON test above: a throw before this hangs the runner instead of failing
  }
  assert.ok(logged.some((l) => /awaiting agent\/reader/.test(l)), logged.join(" | "));
  assert.ok(!logged.some((l) => l.trimStart().startsWith("{")), "no JSON on the prose path");
});

test("a wake with no usable seq omits the cursor rather than inventing 0", async () => {
  // A cursor of 0 would silently resume from the beginning of the record — the wrong answer,
  // given confidently. Absence refuses; it never substitutes.
  const dir = mkdtempSync(join(tmpdir(), "zettel-watch-noseq-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), "{}");
  const lines: string[] = [];
  {
    const w = runWatch(dir, "agent/reader", {
      json: true,
      emit: (l) => lines.push(l),
      debounceMs: 1,
      rosterOf: async () => ({ reachable: true, seats: new Set(["agent/reader"]), failure: null }),
      presenceOf: () => ({ stop: () => {} }),
    });
    writeFileSync(
      join(dir, "txns", "julian.7-9.json"),
      JSON.stringify({ agent: "julian", ops: [{ op: "splice", insert: { content: [
        { kind: "inline-object", objectType: "mention", props: { seat: "agent/reader" } },
      ] } }] }),
    );
    // Row 51, same shape as the two above: poll for the object, settle, then count it.
    try {
      await until(() => lines.length >= 1, 3000, `no wake object was emitted, got ${lines.join(" | ")}`);
      await settle();
    } finally {
      w.stop(); // as above: the gate must fail, not hang
    }
  }
  assert.equal(lines.length, 1, lines.join(" | "));
  const o = JSON.parse(lines[0]!) as Record<string, unknown>;
  assert.ok(!("seq" in o), `no cursor when none is known, got ${JSON.stringify(o)}`);
  assert.deepEqual(o["wakes"], [{ file: "julian.7-9.json", from: "julian", seq: null }]);
});

// ---- task 6: grace, goodbye, and the resume token --------------------------

// `Number(...)` accepts far more than digits, and the FIRST version of `parseResume` handed the
// tail straight to `Number` and range-checked the RESULT rather than checking the tail's SHAPE.
// Every case below is a real string `Number` would happily coerce into something that reads as a
// valid, non-negative integer:
//   Number("")     === 0     (a TRUNCATED token: "<epoch>." with nothing after the dot)
//   Number("0x10") === 16    (hex)
//   Number(" 7")   === 7     (leading whitespace)
//   Number("1e3")  === 1000  (exponent notation)
// A truncated token is the dangerous one: it parses as a valid anchor at streamSeq 0, which is
// indistinguishable from a genuinely fresh stream, so no refusal ever fires and the caller's typo
// silently becomes "replay the entire retained log".
test("parseResume refuses anything whose tail is not plain digits", () => {
  assert.equal(parseResume("11111111-2222-3333-4444-555555555555."), null, "truncated token (empty tail)");
  assert.equal(parseResume("e.0x10"), null, "hex");
  assert.equal(parseResume("e. 7"), null, "leading whitespace");
  assert.equal(parseResume("e.1e3"), null, "exponent notation");
  assert.equal(parseResume("no-dot-at-all"), null, "no separator at all");
  // The one legitimate zero: a butler with no events yet reports `hello.seq = 0`, so a token
  // ending in a bare "0" must be ACCEPTED, not folded into the "falsy tail" refusal.
  assert.deepEqual(parseResume("11111111-2222-3333-4444-555555555555.0"), {
    epoch: "11111111-2222-3333-4444-555555555555", seq: 0,
  });
  assert.deepEqual(parseResume("11111111-2222-3333-4444-555555555555.42"), {
    epoch: "11111111-2222-3333-4444-555555555555", seq: 42,
  });
});

test("one-shot asks for grace while resident asks for an acknowledgement lease", async () => {
  const asked: string[] = [];
  const stub = stubButler((url) => { asked.push(url); });
  const w1 = runWatch(dir, "cc/a", { butler: stub.url, onNext: () => {} });
  await settle();
  assert.match(asked[0]!, /grace=120000/);
  assert.equal(asked[0]!.includes("lease="), false, "one-shot delivery exits into grace; no resident lease exists");
  w1.stop();

  asked.length = 0;
  const w2 = runWatch(dir, "cc/a", { butler: stub.url });
  await settle();
  assert.equal(asked[0]!.includes("grace="), false, "a resident watcher intends to stay; grace is for a return");
  assert.match(asked[0]!, /lease=120000/, "a resident socket alone may not claim attention after unread work");
  w2.stop();
});

test("a lease-expired control frame stops the resident reconnect loop and names the unread wake", async () => {
  const asked: string[] = [];
  const logged: string[] = [];
  const stub = stubButler((url) => asked.push(url));
  const watcher = runWatch(dir, "cc/a", { butler: stub.url, log: (line) => logged.push(line) });
  await settle();
  stub.sendLeaseExpired("julian.7.json", "cc/a");
  await until(() => logged.some((line) => line.includes("presence lease expired")));
  await settle(100);
  assert.match(logged.find((line) => line.includes("presence lease expired"))!, /julian\.7\.json/);
  assert.equal(asked.length, 1, "expiry is terminal; reconnecting would immediately reclaim the lying seat");
  watcher.stop();
});

test("stopping a watcher releases its seat; delivering a wake does not", async () => {
  const released: string[] = [];
  const stub = stubButler(undefined, (seat) => released.push(seat));
  const w1 = runWatch(dir, "cc/a", { butler: stub.url });
  await settle();
  w1.stop();
  await settle();
  assert.deepEqual(released, ["cc/a"], "an explicit stop is a goodbye");

  released.length = 0;
  const wakes: { file: string; from: string; seq: number | null }[] = [];
  runWatch(dir, "cc/a", { butler: stub.url, onNext: (wake) => wakes.push(wake) });
  await settle();
  stub.sendMention("cc-b.1.json", "cc/a");
  await settle();
  // Proven IN THIS ORDER on purpose: `onNext` records nothing when nothing arrives, so
  // `assert.deepEqual(released, [])` alone cannot tell "delivery did not release" from "delivery
  // never happened" — a wrong `to`, a `seen` suppression, or a frame-parse regression would pass
  // this gate just as happily as the real thing. Proving the wake landed is what makes the
  // absence of a release below mean anything.
  assert.deepEqual(wakes, [{ file: "cc-b.1.json", from: "julian", seq: null }], "the mention must actually have been routed as a wake");
  assert.deepEqual(released, [], "delivery is the one exit that must NOT release — it parks");
});

// CRITICAL: a `--resume` anchor the butler 409s used to be repeated on every retry, forever — the
// 409 branch reset `cursor`/`epoch` to a cold start but never touched `resume`, and the request
// builder's `epoch !== null` gate only stops consulting `resume` once a HELLO has actually
// arrived, which a 409'd connection never gets. The fix consumes the anchor (nulls it) the
// instant it is READ into a request, whether or not that request succeeds — so a refused first
// attempt falls through to a genuine cold start on the very next try, exactly like no `--resume`
// had been given.
test("a 409 on a --resume anchor is not repeated: the anchor is consumed, not retried forever", async () => {
  const eventUrls: string[] = [];
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const route = routeOf(href);
    if (route === `/${docName(dir)}/roster`) return new Response("[]", { status: 200 });
    if (route !== `/${docName(dir)}/events`) return new Response("not found", { status: 404 });
    eventUrls.push(href);
    if (new URL(href).searchParams.has("since")) {
      return new Response(
        JSON.stringify({ error: "events cursor 999 is older than retained event floor 4; reconnect without since" }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(new ReadableStream({ start(controller) { controller.close(); } }), { status: 200 });
  }) as typeof fetch;

  w = runWatch(dir, SELF, {
    butler: `http://butler.test/${docName(dir)}`,
    debounceMs: 10,
    log: () => {},
    resume: { epoch: "stale-epoch", seq: 999 },
  });
  await until(() => eventUrls.length >= 2, 8000);
  assert.ok(
    eventUrls[0]!.includes("since=999") && eventUrls[0]!.includes("epoch=stale-epoch"),
    `first attempt must carry the caller's resume anchor, got ${eventUrls[0]}`,
  );
  assert.ok(
    !eventUrls[1]!.includes("since=") && !eventUrls[1]!.includes("epoch="),
    `the anchor must be consumed, not repeated after a 409, got ${eventUrls[1]}`,
  );
  // A further wait proves the retry loop STAYS cold rather than reviving the refused anchor a
  // beat later — the bug this guards against was an infinite loop, so one clean retry is not
  // enough evidence on its own.
  await new Promise((r) => setTimeout(r, 1100));
  assert.ok(
    eventUrls.slice(1).every((u) => !u.includes("since=") && !u.includes("epoch=")),
    `no attempt after the first may repeat the refused anchor, got ${JSON.stringify(eventUrls)}`,
  );
});

test("--next --json carries a resume token under `resume`, never under `seq`", async () => {
  const out = await runNextJson();
  // THE EXACT STRING, not just its shape: the fixture deliberately separates the two counters
  // (hello carries seq 5, the mention that actually wakes carries seq 6) so that a regression
  // which freezes the token at the hello's seq — e.g. dropping the `onAnchor` call on the
  // txn/mention arm in watch/index.ts and keeping only the hello's — still produces a string
  // that MATCHES `/^[0-9a-f-]{36}\.\d+$/` (hello's "5" is a `\d+` too) while silently handing a
  // stale cursor to whatever resumes from it. Only the exact value proves the token tracked the
  // wake, not just the connection's opening handshake.
  assert.equal(
    out["resume"], "11111111-2222-3333-4444-555555555555.6",
    "resume must reflect the MENTION's seq (6), not freeze at the hello's (5)",
  );
  // `printWake`'s JSON has never carried `seq` at all — `assert.notEqual(typeof out["seq"],
  // "string")` passes unconditionally whether or not the key exists, so it cannot fail. This
  // states the real intent: the key itself must be absent.
  assert.ok(!("seq" in out), `'seq' must stay absent from --next --json output, got ${JSON.stringify(out)}`);
});

// IMPORTANT: nothing in the CLI ever called `.stop()` on the `Watcher` `runWatch` returns for
// the `watch` verb, and there was no SIGINT/SIGTERM handler installed for it either — so an
// operator's Ctrl-C (or a harness's SIGTERM) fell straight through to Node's default
// disposition: immediate death, no goodbye. The severed connection then sat PARKED for the full
// grace window it had declared instead of being released, and `/roster` reported a seat held by
// a process that no longer existed. This is a REAL signal test, not a structural stand-in for
// one: it spawns the actual CLI binary, sends it a genuine SIGINT, and proves both that the
// process exits (rather than hanging under the harness's default disposition once a handler is
// registered) AND that the release POST actually reached the stub butler before it did.
test("SIGINT on a resident watch releases its seat before the process exits", async () => {
  const released: string[] = [];
  let onEventsConnected: (() => void) | null = null;
  const eventsConnected = new Promise<void>((resolve) => { onEventsConnected = resolve; });

  // The record before the server, and the routes under its name — see `runNextJson`'s note.
  const tmp = mkdtempSync(join(tmpdir(), "watch-sigint-"));
  mkdirSync(join(tmp, "txns"), { recursive: true });
  writeFileSync(join(tmp, "base.json"), '{"markOps":[],"runs":[],"v":1}');
  const name = docName(tmp);

  const server = createServer((req, res) => {
    const route = routeOf(req.url ?? "");
    if (req.method === "GET" && route === `/${name}/events`) {
      onEventsConnected?.();
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(eventFrame("hello", { event: "hello", seq: 0, epoch: "sigint-epoch" }));
      return; // left open on purpose — a resident watcher never sees `done`
    }
    if (req.method === "GET" && route === `/${name}/roster`) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
      return;
    }
    if (req.method === "POST" && route === `/${name}/seat/release`) {
      let body = "";
      req.on("data", (c: Buffer) => { body += c.toString(); });
      req.on("end", () => {
        try {
          const parsed = JSON.parse(body) as { seat?: string };
          if (typeof parsed.seat === "string") released.push(parsed.seat);
        } catch { /* malformed body in the stub is not this test's subject */ }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // The ORIGIN only -- see `runNextJson`'s note. The `/${name}` half of every route below comes
  // from the child's own derivation off `tmp`.
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
  const cliEntry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
  const child = spawn("node", [
    "--import", tsxLoader, cliEntry, "--agent", "cc/sigint", "watch", tmp, "--server", origin, "--json",
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
  child.stderr.on("data", (d: Buffer) => { err += d.toString(); });

  try {
    // Wait for the CHILD to actually reach the butler before signalling it — this proves module
    // load, arg parsing, and (synchronously, in the same tick as `runWatch` returning) the
    // SIGINT/SIGTERM registration have all already happened, not just that the process exists.
    await Promise.race([
      eventsConnected,
      new Promise<void>((_, reject) =>
        setTimeout(() => reject(new Error(`timed out waiting for /events; stdout=${out} stderr=${err}`)), 5000)),
    ]);
    child.kill("SIGINT");
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolvePromise, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`process did not exit after SIGINT; stdout=${out} stderr=${err}`)), 5000,
      );
      child.on("close", (code, signal) => { clearTimeout(timer); resolvePromise({ code, signal }); });
    });
    assert.equal(
      exit.code, 130,
      `a caught SIGINT should exit with the conventional 128+2 code, got ${JSON.stringify(exit)}; stderr=${err}`,
    );
    assert.deepEqual(released, ["cc/sigint"], "SIGINT must release the seat before the process exits, not just kill it");
  } finally {
    // On any failure ABOVE this point the child is still alive (the SIGINT assertions haven't
    // run, or didn't hold), its /events connection stays open, and `server.close()` never
    // completes without a hard kill first — a reportable failure turning into a hung suite,
    // matching what `runNextJson` already guards against on its own timeout path.
    child.kill("SIGKILL");
    server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

// THE BUTLER PATH CARRIES THE FILE'S OWN SEQ. Shipped wrong on 2026-08-13 as a flat `seq: null`:
// whenever a butler is connected — the ordinary case — every wake arrives through the mention
// frame, so the cursor was null exactly where it was needed. The tests of the day all injected
// `presenceOf` and drove the directory feed, so none of them went near this branch.
//
// The frame's `seq` and the transaction's `seq` are DIFFERENT COUNTERS and are given different
// values here on purpose: the frame says 1, the file says 500. Asserting 500 fails both ways it
// can be got wrong — giving up (null) and handing over the stream's counter (1).
test("a wake from a butler mention frame carries the TRANSACTION's seq, not the frame's", async () => {
  const emitted: string[] = [];
  const txn = JSON.stringify({
    tv: 0,
    agent: "julian",
    range: "900-905",
    seq: 500,
    meta: { agent: "julian", origin: "reply", time: 0 },
    ops: [{ op: "splice", insert: { content: [
      { kind: "inline-object", objectType: "mention", props: { seat: SELF } },
    ] } }],
  });
  installFetch([
    eventFrame("mention", { event: "mention", seq: 1, file: "julian.900-905.json", to: SELF, mintingSeat: "julian" }),
  ], [{ agent: SELF, since: 1 }]);

  w = runWatch(dir, SELF, {
    butler: `http://butler.test/${docName(dir)}`,
    debounceMs: 10,
    json: true,
    emit: (l) => emitted.push(l),
    log: () => {},
  });
  // AFTER the watcher has seeded what was already on disk: a frame for a file that was present
  // at startup is archive replay and is deliberately ignored.
  write("julian.900-905.json", txn);

  await until(() => emitted.length > 0);
  const o = JSON.parse(emitted[0]!) as { seq?: number; wakes: { file: string; seq: number | null }[] };
  assert.equal(o.wakes[0]!.file, "julian.900-905.json");
  assert.equal(o.wakes[0]!.seq, 500, "the transaction's Lamport seq, not the frame's event seq");
  assert.equal(o.seq, 500);
});

test("an unreadable transaction yields no cursor rather than a fabricated one", async () => {
  // fs.watch fires on files still being written, so this is ordinary traffic, not an error.
  const emitted: string[] = [];
  installFetch([
    eventFrame("mention", { event: "mention", seq: 7, file: "julian.910.json", to: SELF, mintingSeat: "julian" }),
  ], [{ agent: SELF, since: 1 }]);

  w = runWatch(dir, SELF, {
    butler: `http://butler.test/${docName(dir)}`,
    debounceMs: 10,
    json: true,
    emit: (l) => emitted.push(l),
    log: () => {},
  });
  write("julian.910.json", "{ this is not json");

  await until(() => emitted.length > 0);
  const o = JSON.parse(emitted[0]!) as { seq?: number; wakes: { seq: number | null }[] };
  assert.equal(o.wakes[0]!.seq, null);
  assert.ok(!("seq" in o), "no cursor at all when none can be read");
});
