import { test, type TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { cmdEdit, retiredEditFlag } from "../src/edit.ts";
import { ensureServer } from "../src/ensure-server.ts";
import { discoveryPath, readServer, replaceServer, type ServerRecord } from "../src/discovery.ts";
import { PROTOCOL_VERSION } from "../../butler/src/protocol.ts";
import { serveRoots } from "../../butler/src/serve.ts";
import { newsprintStaticDir } from "../src/paths.ts";
import { docName } from "./stub-routes.ts";

// `zettel edit` IS A DOOR NOW, and this file is the translation of the gates that watched it be a
// launcher. What it used to prove -- that it bound two ports, that it relayed SIGINT to two
// children, that its hold outlived a butler's idle countdown -- is not weakened here, it is GONE,
// because the mechanisms those claims were about have been deleted. What survives is stated as the
// new shape's own claims:
//
//   * it binds nothing, and the address it prints is answered by a server it did not stop;
//   * the URL it OPENS (not the one it prints) is fetchable and is this document's page;
//   * a flag it used to own refuses BY NAME;
//   * a record outside the server's roots refuses, and names the remedy;
//   * a server that vanishes between the handshake and the open opens NOTHING;
//   * it takes no seat, and killing it leaves the server serving;
//   * a SIGINT during startup leaves no extra process behind.
//
// node:test, not vitest -- vitest imports won't collect in this package.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

// ZETTEL_NO_BROWSER on every spawn that is not deliberately driving the opener seam. A test
// spawning `zettel edit` without one of these two protections pops a real browser tab on whatever
// machine runs the suite -- caught once only after it had already opened tabs in a live Chrome.
const CLI = ["--import", TSX_LOADER, CLI_ENTRY] as const;

/** A recorder in the opener's place: it writes its argv and exits. Never a browser. */
const OPENER_RECORDER = (log: string): string =>
  `import { appendFileSync } from "node:fs";\n` +
  `appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`;

interface Sandbox {
  /** $XDG_STATE_HOME/zettel -- where the discovery note lives. */
  readonly stateDir: string;
  readonly configDir: string;
  readonly base: string;
  readonly env: NodeJS.ProcessEnv;
}

/**
 * XDG_STATE_HOME and XDG_CONFIG_HOME inside a temp tree, so no run in this file can read the
 * developer's real state or config -- and, crucially, cannot find or start a server on their real
 * discovery note. ZETTEL_SERVER is deleted rather than assumed absent: an ambient one would
 * silently redirect every gate here at a server nobody in this file started.
 */
const sandbox = (seat = "julian"): Sandbox => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "edit-verb-")));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ZETTEL_AGENT: seat,
    ZETTEL_NO_BROWSER: "1",
    XDG_STATE_HOME: join(base, "state"),
    XDG_CONFIG_HOME: join(base, "config"),
    // `edit`'s real fallback spawns a real, detached `zettel serve`, which now mkdirs a held
    // root at startup unconditionally (spec §3). Without this, that spawned server would create
    // the developer's real ~/.local/share/zettel/held.
    XDG_DATA_HOME: join(base, "data"),
  };
  delete env["ZETTEL_SERVER"];
  delete env["ZETTEL_OPENER"];
  const configDir = join(base, "config", "zettel");
  // `edit`'s real fallback spawns a real, detached `zettel serve`, which now claims the
  // CONFIGURED port (default 9388) — which on this machine may be a REAL live host, which that
  // spawn would then ADOPT (or fail to bind, since adoption is not this task's job — see
  // Task 4). Port 0 ALWAYS in tests, same reason and same rule as every other fixture that can
  // reach a real `zettel serve` boot.
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "serve.json"), JSON.stringify({ port: 0 }));
  return { base, stateDir: join(base, "state", "zettel"), configDir, env };
};

/** A root holding one record, ready to be served. Realpathed: `shelf.ts` realpaths what it walks. */
const rootWithRecord = (name: string): { root: string; rec: string } => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "edit-root-")));
  const rec = join(root, `${name}.zettel`);
  mkdirSync(join(rec, "txns"), { recursive: true });
  writeFileSync(join(rec, "base.json"), JSON.stringify({ blocks: [] }));
  return { root, rec };
};

interface Standing {
  readonly origin: string;
  readonly record: ServerRecord;
  readonly stop: () => Promise<void>;
}

/**
 * A real zettel server, in THIS process, with its address written where the CLI will find it.
 *
 * In-process rather than a spawned `zettel serve` wherever a gate's subject is `edit` rather than
 * the spawn: it needs no reaping, cannot leak, and gives every assertion the server's own pid and
 * epoch to compare against. `staticDir` is newsprint's real chrome, because `edit` now checks the
 * page answers before it opens anything -- an empty static dir would make every gate here fail for
 * a reason that has nothing to do with the code under test.
 */
const standingServer = async (box: Sandbox, roots: readonly string[]): Promise<Standing> => {
  const epoch = `standing-${randomUUID()}`;
  const server: Server = serveRoots(() => ({ kind: "ok", roots }), { staticDir: newsprintStaticDir(), epoch });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  const record: ServerRecord = {
    protocol: PROTOCOL_VERSION, port, pid: process.pid, epoch,
    roots: [...roots], startedAt: new Date().toISOString(),
  };
  mkdirSync(box.stateDir, { recursive: true });
  replaceServer(record, { stateDir: box.stateDir });
  return {
    origin: `http://127.0.0.1:${port}`,
    record,
    stop: async () => {
      const closed = new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections();
      await closed;
    },
  };
};

/**
 * Stop whatever server this sandbox's own note names, in a bounded loop.
 *
 * IDENTITY, NEVER ADDRESS: the pid comes from a discovery file in a fresh temp state dir that
 * nothing but this test's own children can have written. This file never signals a pid it did not
 * cause to exist, and never asks the OS who is holding a port.
 *
 * IT WATCHES FOR A FLOOR, NOT UNTIL THE FIRST ABSENCE, and that is the whole correction. A server
 * `edit` started is DETACHED into its own process group -- so a group reap cannot reach it, and the
 * note is the only handle there is. An earlier version stopped after a few consecutive absent reads
 * and leaked three servers in one sitting: the SIGINT-during-startup gate kills `edit` while its
 * server is still booting, so the note it will write does not exist yet when the reap first looks.
 * Absence is not proof; absence for longer than a server takes to come up is.
 */
const reapNoted = async (box: Sandbox): Promise<void> => {
  const floor = Date.now() + 10_000;
  const deadline = Date.now() + 30_000;
  let quiet = 0;
  while (Date.now() < deadline && (Date.now() < floor || quiet < 5)) {
    const pid = readServer({ stateDir: box.stateDir })?.pid ?? null;
    if (pid === null || pid === process.pid) quiet++;
    else { quiet = 0; try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ } }
    await delay(200);
  }
};

interface Front {
  readonly origin: string;
  /** Every path+query this front was asked for, in order. Complete, not sampled. */
  readonly seen: readonly string[];
  /** Resolves the first time `pausePath` is asked for -- `edit` is provably mid-flight. */
  readonly reached: Promise<void>;
  readonly release: () => void;
  readonly stop: () => Promise<void>;
}

/**
 * A recording (and optionally pausing) front for a real server.
 *
 * TWO THINGS NO OTHER INSTRUMENT HERE CAN GIVE.
 *
 *  1. WHAT `edit` ASKED FOR, completely. "The roster is empty after `edit` returns" is a real
 *     claim and a BLIND one on its own: a seat is released the instant its socket closes
 *     (measured -- a held SSE connection appears on the roster and is gone within a poll of being
 *     destroyed), so a seat `edit` took and dropped would leave nothing to see. A mutation that
 *     made `edit` open `/<name>/events?as=<seat>` passed the roster gate for exactly that reason.
 *     The request log has no such blind spot: it is every request, not a sample of a window.
 *  2. A DETERMINISTIC IN-FLIGHT WINDOW. Pausing one route holds `edit` inside its own last check
 *     for as long as a gate wants, so a signal can be delivered while it is genuinely running
 *     rather than raced against a ~500ms process.
 *
 * An `/events` request is RECORDED AND ANSWERED rather than forwarded: an SSE stream has no end,
 * and proxying one would hang the gate instead of failing it -- the failure mode that emits an
 * empty TAP and looks like nothing happened.
 */
const front = async (target: string, pausePath?: string): Promise<Front> => {
  const seen: string[] = [];
  let release = (): void => {};
  const paused = new Promise<void>((r) => { release = (): void => r(); });
  let arrive = (): void => {};
  const reached = new Promise<void>((r) => { arrive = (): void => r(); });
  const server = createServer((req, res) => {
    const asked = req.url ?? "/";
    seen.push(asked);
    void (async () => {
      const path = new URL(asked, "http://front.invalid").pathname;
      if (path.endsWith("/events")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end();
        return;
      }
      if (pausePath !== undefined && path === pausePath) { arrive(); await paused; }
      try {
        const up = await fetch(`${target}${asked}`, { headers: { accept: String(req.headers["accept"] ?? "*/*") } });
        const body = Buffer.from(await up.arrayBuffer());
        res.writeHead(up.status, { "content-type": up.headers.get("content-type") ?? "application/octet-stream" });
        res.end(body);
      } catch {
        res.writeHead(502);
        res.end();
      }
    })();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    seen,
    reached,
    release,
    stop: async () => {
      release();                       // never leave a paused request holding a socket open
      const closed = new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections();
      await closed;
    },
  };
};

/** A raw held SSE connection -- the positive control for a roster read. */
const httpGet = (url: string) => {
  const req = httpRequest(url, { headers: { accept: "text/event-stream" } });
  req.on("error", () => {});
  req.end();
  return req;
};

const waitUntil = async (pred: () => Promise<boolean> | boolean, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await pred()) return true;
    if (Date.now() >= deadline) return false;
    await delay(100);
  }
};

/** Everything still alive in a process group. `pgrep` exits 1 with no match, which is not an error. */
const groupMembers = (pgid: number): number[] => {
  try {
    return execFileSync("pgrep", ["-g", String(pgid)], { stdio: ["ignore", "pipe", "ignore"] })
      .toString().trim().split("\n").filter((l) => l !== "").map(Number);
  } catch {
    return [];
  }
};

interface Ran {
  readonly status: number | null;
  /** stdout and stderr, interleaved as a person sees them. */
  readonly out: string;
}

/**
 * Run the CLI and wait for it, WITHOUT blocking this process's event loop.
 *
 * `spawnSync`/`execFileSync` are forbidden for CHILD CLI RUNS here, and the reason is measured
 * rather than stylistic (the one-shot `pgrep` above is fine -- it hosts nothing and returns at once):
 * several gates here host a real zettel server IN THIS PROCESS, and a synchronous spawn parks the
 * loop that server runs on. The child then gets no answer from an address that is genuinely
 * listening, falls through the precedence chain, and starts a server of its own -- so the gate
 * fails, twenty seconds later, with a message about a server that never came up. Seven of the
 * twelve gates in this file failed exactly that way once.
 */
const runCli = (args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs = 60_000): Promise<Ran> =>
  new Promise((resolve, reject) => {
    // `detached` makes the child a process-group LEADER, which is what lets the reap below reach
    // the whole tree it fathered and, by construction, nothing else. A TEST OWNS ONLY THE
    // PROCESSES IT SPAWNED: this file never signals a pid it did not cause to exist, and never
    // asks the OS who is holding a port. With the door-shaped `edit` the reap is a no-op -- it
    // spawns nothing that stays in its group (a server is deliberately detached into its own) --
    // and it is kept because a fixture that only cleans up when the code is already correct is
    // not a cleanup.
    const child = spawn("node", [...CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let out = "";
    child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    child.stderr.on("data", (d: Buffer) => { out += d.toString(); });
    const reap = (): void => {
      if (child.pid !== undefined) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } }
    };
    const timer = setTimeout(reap, timeoutMs);
    child.on("error", (err) => { clearTimeout(timer); reap(); reject(err); });
    // `close`, not `exit`: the pipes must be drained before the output is read back.
    child.on("close", (status) => { clearTimeout(timer); reap(); resolve({ status, out }); });
  });

const bannerValue = (out: string, key: string): string | undefined =>
  new RegExp(`^\\s*${key}\\s*:\\s*(\\S+)`, "m").exec(out)?.[1];

// ---- IT BINDS NOTHING, AND IT DOES NOT OWN WHAT IT FOUND ------------------------------------
//
// THE INVERSION OF G-E1 + G-E2. Those proved `zettel edit` bound a butler and a surface on the
// ports it announced, and that SIGINT freed both. It binds nothing now, so the claim is turned
// inside out: the origin it prints is a server's, that server really is serving THIS document, and
// `edit` exits without stopping it. The server it started is DETACHED and is meant to outlive the
// command -- that is the whole point of one server per person, and it is why this gate reaps by
// identity in `t.after` rather than expecting the port to be free.
test(
  "zettel edit binds nothing: it exits, and the server it names is still serving this document",
  { timeout: 120_000 },
  async (t: TestContext) => {
    const box = sandbox();
    const { root, rec } = rootWithRecord("binds-nothing");
    t.after(() => reapNoted(box));

    assert.strictEqual((await runCli(["roots", "add", root], box.env)).status, 0, "roots add failed");
    const r = await runCli(["edit", rec, "--no-browser"], box.env, 110_000);
    const both = r.out;
    assert.strictEqual(r.status, 0, `zettel edit must exit 0 and return, not stay in the foreground:\n${both}`);

    // NAME HOW IT WAS FOUND. Nothing was running and no note existed, so the only honest word here
    // is `spawned` -- and a person who does not know a server just started on their machine cannot
    // reason about anything else they see.
    assert.match(both, /server\s+: http:\/\/127\.0\.0\.1:\d+ \(spawned\)/, `the banner must name the route taken:\n${both}`);
    const origin = bannerValue(both, "server")!;

    // The claim, checked against the world -- and checked AFTER `edit` has already exited, which is
    // the half that used to be "SIGINT frees both ports" and is now its exact opposite.
    const facts = await (await fetch(`${origin}/.well-known/zettel`)).json() as { documents: string[]; pid: number };
    assert.ok(
      facts.documents.includes(docName(rec)),
      `the server ${origin} must be serving ${docName(rec)}, it serves ${JSON.stringify(facts.documents)}`,
    );
    assert.notStrictEqual(facts.pid, process.pid, "the server must be a process of its own, not this one");

    // ...and the page for this document is really there, at the address the banner printed.
    const page = await fetch(`${origin}/${docName(rec)}/`);
    assert.strictEqual(page.status, 200, `${origin}/${docName(rec)}/ answered ${page.status}`);
  },
);

// ---- WHAT WAS OPENED, NOT WHAT WAS PRINTED --------------------------------------------------
//
// The translation of "the URL zettel edit opens is the one its own child is serving", and stronger
// in the one direction that matters: the URL is captured through the `ZETTEL_OPENER` seam (a
// recorder, so a total regression still cannot reach a real browser) and is then FETCHED. A printed
// line proves a string was composed; only the recorder proves what was opened, and only the fetch
// proves it leads anywhere.
test(
  "the URL zettel edit opens is fetchable, is this document's page, and carries only ?as=",
  { timeout: 60_000 },
  async (t: TestContext) => {
    const box = sandbox("cc/opens");
    const { root, rec } = rootWithRecord("opens");
    const log = join(box.base, "opened.log");
    const opener = join(box.base, "opener.mjs");
    writeFileSync(opener, OPENER_RECORDER(log));
    const server = await standingServer(box, [root]);
    t.after(() => server.stop());

    // Deliberately NO ZETTEL_NO_BROWSER: suppressing the opener would make this gate assert nothing
    // at all. ZETTEL_OPENER is what keeps it safe -- it can never reach a real browser.
    const env = { ...box.env, ZETTEL_OPENER: `${process.execPath} ${opener}` };
    delete (env as Record<string, unknown>)["ZETTEL_NO_BROWSER"];

    const r = await runCli(["edit", rec], env, 50_000);
    const both = r.out;
    assert.strictEqual(r.status, 0, `zettel edit refused:\n${both}`);
    assert.strictEqual(await waitUntil(() => existsSync(log), 10_000), true, `nothing was opened:\n${both}`);

    const argv = JSON.parse(readFileSync(log, "utf8").trim().split("\n")[0]!) as string[];
    assert.strictEqual(argv.length, 1, `the opener takes exactly one argument, the URL: ${JSON.stringify(argv)}`);
    const url = new URL(argv[0]!);

    // `?as=` IS THE ONLY QUERY PARAMETER. `?butler=`, `?doc=` and `?agent=` are gone from the page.
    assert.deepStrictEqual([...url.searchParams.keys()], ["as"], `only ?as= may be on the URL: ${url.href}`);
    assert.strictEqual(url.searchParams.get("as"), "cc/opens", `the seat must reach the page: ${url.href}`);
    // The document's name is the path, and the page is the reading page -- the one the front door opens.
    assert.strictEqual(url.pathname, `/${docName(rec)}/zoom/`, `the document's reading page is the path: ${url.href}`);

    const res = await fetch(url);
    assert.strictEqual(res.status, 200, `${url.href} answered ${res.status}`);
    assert.match(await res.text(), /id="editor"/, `${url.href} is not the editor page`);

    // ...and the terminal and the browser agree, so a human reading one is looking at the other.
    assert.strictEqual(bannerValue(both, "open"), argv[0]!, `printed and opened differ:\n${both}\nopened: ${argv[0]!}`);
  },
);

// ---- A FLAG THAT WORKED LAST WEEK -----------------------------------------------------------
//
// Replaces all three `--port`/`--butler-port` gates (consumed-from-argv, malformed-refuses,
// `--port 0`-is-valid). Those flags are gone, so their grammar has nothing left to be right about.
// What replaces them is the only claim worth keeping: somebody with a working model of this tool
// typed a flag, and "unknown option" would tell them nothing about what changed. The refusal names
// the flag and names the verb that owns what it used to do.
test("a retired --port / --butler-port refuses BY NAME, points at zettel serve, and starts nothing", { timeout: 120_000 }, async () => {
  const box = sandbox();
  const { root, rec } = rootWithRecord("retired");
  const log = join(box.base, "opened.log");
  const opener = join(box.base, "opener.mjs");
  writeFileSync(opener, OPENER_RECORDER(log));
  assert.strictEqual((await runCli(["roots", "add", root], box.env)).status, 0, "roots add failed");

  const env = { ...box.env, ZETTEL_OPENER: `${process.execPath} ${opener}` };
  delete (env as Record<string, unknown>)["ZETTEL_NO_BROWSER"];

  // `--port=0` as well as `--port 0`: the refusal reads argv, so both spellings must reach it.
  for (const argv of [["--port", "0"], ["--butler-port", "0"], ["--port=5174"]]) {
    const flag = argv[0]!.split("=")[0]!;
    const r = await runCli(["edit", rec, ...argv], env, 30_000);
    const both = r.out;
    assert.strictEqual(r.status, 1, `${argv.join(" ")} must exit 1:\n${both}`);
    assert.ok(both.includes(flag), `the refusal must name ${flag} — "unknown option" is not good enough:\n${both}`);
    assert.match(both, /zettel serve/, `the refusal must point at the verb that owns this now:\n${both}`);
    assert.doesNotMatch(both, /^\s*open\s+:/m, `${argv.join(" ")} printed a success banner:\n${both}`);
  }

  assert.strictEqual(existsSync(log), false, "a retired flag must open nothing");
  // And it refuses BEFORE the chain runs: no server was found, started, or written down.
  assert.strictEqual(existsSync(discoveryPath({ stateDir: box.stateDir })), false, "a retired flag must start no server");
});

test("retiredEditFlag reads both spellings, and passes everything else through", { timeout: 10_000 }, () => {
  assert.strictEqual(retiredEditFlag(["edit", "x", "--port", "0"]), "--port");
  assert.strictEqual(retiredEditFlag(["edit", "x", "--butler-port=1"]), "--butler-port");
  assert.strictEqual(retiredEditFlag(["edit", "x", "--no-browser", "--agent", "a"]), null);
  // Near-misses stay near-misses: a longer flag that merely starts the same way is not this flag.
  assert.strictEqual(retiredEditFlag(["--porthole", "--butler-porter"]), null);
});

// ---- A RUNNING SERVER IS JOINED, NOT DUPLICATED ---------------------------------------------
//
// The translation of "zettel edit reuses a running butler already serving the same record". Reuse
// is no longer a decision `edit` makes -- `ensure-server.ts` makes it, once, for five verbs -- so
// what belongs here is what a person sees and what is left running: the banner says `(discovered)`,
// and the standing server is still the same PROCESS with the same EPOCH afterwards. A second server
// could not both exist and leave that note untouched: taking the name means rewriting it.
test("with a server already running, zettel edit says (discovered) and starts nothing", { timeout: 60_000 }, async (t: TestContext) => {
  const box = sandbox();
  const { root, rec } = rootWithRecord("discovered");
  const server = await standingServer(box, [root]);
  t.after(() => server.stop());
  t.after(() => reapNoted(box));

  const before = readServer({ stateDir: box.stateDir })!;
  const r = await runCli(["edit", rec, "--no-browser"], box.env, 40_000);
    const both = r.out;
  assert.strictEqual(r.status, 0, `zettel edit refused:\n${both}`);
  assert.match(both, /server\s+: http:\/\/127\.0\.0\.1:\d+ \(discovered\)/, `the banner must say it found one:\n${both}`);
  assert.strictEqual(bannerValue(both, "server"), server.origin, `it must be THIS server:\n${both}`);

  const after = readServer({ stateDir: box.stateDir })!;
  assert.deepStrictEqual(
    { pid: after.pid, epoch: after.epoch, port: after.port },
    { pid: before.pid, epoch: before.epoch, port: before.port },
    "a second server would have had to take the name to exist; the note is untouched",
  );
  const facts = await (await fetch(`${server.origin}/.well-known/zettel`)).json() as { pid: number; epoch: string };
  assert.strictEqual(facts.pid, before.pid, "and the one answering is still the one that was there");
  assert.strictEqual(facts.epoch, before.epoch);
});

// ---- THE BANNER NAMES THE ROUTE, ALL FOUR ---------------------------------------------------
//
// `(spawned)` and `(discovered)` are gated end-to-end above. `--server` is gated here as a direct
// call because the flag does not reach `cmdEdit` through dispatch yet (index.ts is another
// session's to wire); driving it end-to-end today would silently fall through to the discovery file
// and the gate would pass on the wrong route. ZETTEL_SERVER needs no wiring -- the chain reads the
// environment itself -- so it goes through the CLI.
test("the banner names --server and ZETTEL_SERVER as the route, when that is the route", { timeout: 60_000 }, async (t: TestContext) => {
  const box = sandbox("cc/route");
  const { root, rec } = rootWithRecord("route");
  const server = await standingServer(box, [root]);
  t.after(() => server.stop());

  const lines: string[] = [];
  await cmdEdit(rec, "cc/route", {
    server: server.origin,
    noBrowser: true,
    argv: [],
    log: (line) => lines.push(line),
    // The REAL chain, sandboxed -- not a stub returning a hand-made `how`. A stubbed `how` would
    // assert this file's own string rather than the route `ensureServer` actually took.
    ensure: (flag) => ensureServer(flag, {
      env: box.env,
      spawn: () => { throw new Error("a named address must never fall through to starting a server"); },
    }),
  });
  assert.ok(
    lines.some((l) => l === `  server  : ${server.origin} (--server)`),
    `an address the caller named must be reported as such:\n${lines.join("\n")}`,
  );

  const r = await runCli(["edit", rec, "--no-browser"], { ...box.env, ZETTEL_SERVER: server.origin }, 40_000);
  const both = r.out;
  assert.strictEqual(r.status, 0, `zettel edit refused:\n${both}`);
  assert.match(both, /server\s+: http:\/\/127\.0\.0\.1:\d+ \(ZETTEL_SERVER\)/, `the env var must be named:\n${both}`);
});

// ---- OUTSIDE THE SHELF IS A NEW REFUSAL, AND IT IS THE COMMON FIRST RUN ----------------------
//
// This one has no ancestor: while `edit` started a butler for whatever directory it was handed,
// there was no shelf for a record to be absent from. Now a document has an address only if the
// server can see it, and opening `<origin>/<name>/` for a record it cannot would print a link that
// 404s -- a tool reporting success while sending a person nowhere.
test("a record outside the server's roots refuses, names the remedy, and opens nothing", { timeout: 120_000 }, async (t: TestContext) => {
  const box = sandbox();
  const served = rootWithRecord("on-the-shelf");
  const stranger = rootWithRecord("off-the-shelf");
  const log = join(box.base, "opened.log");
  const opener = join(box.base, "opener.mjs");
  writeFileSync(opener, OPENER_RECORDER(log));
  const server = await standingServer(box, [served.root]);
  t.after(() => server.stop());

  const env = { ...box.env, ZETTEL_OPENER: `${process.execPath} ${opener}` };
  delete (env as Record<string, unknown>)["ZETTEL_NO_BROWSER"];

  const r = await runCli(["edit", stranger.rec], env, 40_000);
  const both = r.out;
  assert.strictEqual(r.status, 1, `a record the server cannot serve must refuse:\n${both}`);
  assert.ok(both.includes(stranger.rec), `the refusal must name the record:\n${both}`);
  assert.ok(
    both.includes(`zettel roots add ${dirname(stranger.rec)}`),
    `a refusal with no door is a wall — it must name the command that fixes it:\n${both}`,
  );
  // ROOTS ARE LIVE, so the door no longer has a restart behind it. This asserts on the SAME
  // captured output as the door assertion above -- a second fixture for one sentence would cost
  // another two minutes of spawned CLI for nothing.
  assert.doesNotMatch(
    both,
    /restart/iu,
    `roots take effect immediately; the refusal must not teach a restart:\n${both}`,
  );
  assert.doesNotMatch(both, /^\s*open\s+:/m, `no success banner may print:\n${both}`);
  assert.strictEqual(existsSync(log), false, "nothing may be opened for a document with no address");

  // The paired positive: the SAME server, the SAME invocation shape, on a record it does serve.
  // Without it, "it refused" is also what a broken fixture looks like.
  const ok = await runCli(["edit", served.rec, "--no-browser"], box.env, 40_000);
  assert.strictEqual(ok.status, 0, `the control must pass:\n${ok.out}`);
});

test("a directory with no base.json refuses and names init", { timeout: 60_000 }, async () => {
  const box = sandbox();
  const empty = join(box.base, "not-a-record");
  mkdirSync(empty, { recursive: true });
  const r = await runCli(["edit", empty, "--no-browser"], box.env, 30_000);
    const both = r.out;
  assert.strictEqual(r.status, 1, `a directory with no base.json must refuse:\n${both}`);
  assert.match(both, /no base\.json/, both);
  assert.match(both, /zettel init/, `the refusal must name the remedy:\n${both}`);
  assert.strictEqual(existsSync(discoveryPath({ stateDir: box.stateDir })), false, "and must refuse before it looks for a server");
});

// ---- ONE DEAD VOLUME MUST NOT CLOSE THE DOOR ON THE OTHER ROOTS' DOCUMENTS -------------------
//
// THE HEADLINE PROMISE OF LIVE ROOTS, ASKED OF THE VERB PEOPLE ACTUALLY TYPE. The server is
// deliberately tolerant of an unreachable root -- it keeps serving what it can reach and names what
// it cannot. `edit` re-derives the document's NAME from the server's own roots, and doing that with
// the STRICT walk made this verb the one place that still died of a dead volume: a record under a
// perfectly healthy root refused, with `scan`'s own `zettel: ` prefix doubled by index.ts, naming
// no door and no verb.
//
// The root is removed AFTER the server is standing, because that is the state this branch newly
// made durable: before it, such a root refused at boot or ended the process.
test(
  "a root that has gone away does not stop `zettel edit` opening a record under a healthy one",
  { timeout: 120_000 },
  async (t: TestContext) => {
    const box = sandbox();
    const alive = rootWithRecord("still-here");
    const doomed = rootWithRecord("on-a-dead-volume");
    const server = await standingServer(box, [alive.root, doomed.root]);
    t.after(() => server.stop());

    // The volume goes away while the server runs. It stays in the roots list -- that is what makes
    // it UNREACHABLE rather than removed, and it is the list `edit` will walk.
    rmSync(doomed.root, { recursive: true, force: true });

    const r = await runCli(["edit", alive.rec, "--no-browser"], box.env, 40_000);
    const both = r.out;
    assert.doesNotMatch(
      both,
      /does not exist or cannot be read|could not be listed/u,
      `a dead root must not be walked strictly by the door verb:\n${both}`,
    );
    assert.strictEqual(r.status, 0, `a record under a healthy root must still open:\n${both}`);
    assert.strictEqual(bannerValue(both, "document"), "still-here", `and be named:\n${both}`);
    assert.match(both, /^\s*open\s+:/m, `and get an address:\n${both}`);
  },
);

// ---- THE TEMPORAL LAW, IN THE NEW SHAPE -----------------------------------------------------
//
// G-6's claim survives its mechanism. There is no hold and no `onLost` any more, so "a reused
// butler that dies before the banner" has nothing left to name -- but the thing it protected is
// still exactly as reachable: `ensureServer` proves a server answered, and the server can stop
// before the browser is pointed at it. A Ctrl-C in the terminal running `zettel serve` is all it
// takes.
//
// THE SEAM IS `ensure`, and it is deterministic rather than a race against a clock: the injected
// chain stops the server AFTER the handshake has completed and BEFORE `cmdEdit` gets its answer, so
// the window this gate is about is held open by construction. (`EnsureOpts.spawn` one module over
// is the same seam for the same reason -- tests decide a step real callers never touch.)
//
// ABSENCE ASSERTED DIRECTLY: the opener was not invoked. "An error was thrown" is also what a
// refusal that opened a browser first looks like.
test("a server that goes away between the handshake and the open refuses, and opens NOTHING", { timeout: 60_000 }, async () => {
  const box = sandbox("cc/vanished");
  const { root, rec } = rootWithRecord("vanished");
  const log = join(box.base, "opened.log");
  const opener = join(box.base, "opener.mjs");
  writeFileSync(opener, OPENER_RECORDER(log));
  const server = await standingServer(box, [root]);

  const restoreOpener = process.env["ZETTEL_OPENER"];
  const restoreNoBrowser = process.env["ZETTEL_NO_BROWSER"];
  process.env["ZETTEL_OPENER"] = `${process.execPath} ${opener}`;
  delete process.env["ZETTEL_NO_BROWSER"];
  const lines: string[] = [];
  try {
    // Prove the fixture first: with the server standing, this same call opens. Otherwise "nothing
    // was opened" below is satisfied by a fixture that could never open anything.
    await cmdEdit(rec, "cc/vanished", {
      argv: [], log: (l) => lines.push(l),
      ensure: (flag) => ensureServer(flag, { env: box.env }),
    });
    assert.strictEqual(await waitUntil(() => existsSync(log), 10_000), true, "the control never opened anything");
    const openedOnce = readFileSync(log, "utf8");

    lines.length = 0;
    await assert.rejects(
      () => cmdEdit(rec, "cc/vanished", {
        argv: [], log: (l) => lines.push(l),
        ensure: async (flag) => {
          const found = await ensureServer(flag, { env: box.env });
          await server.stop();          // the window, held open by construction
          return found;
        },
      }),
      (err: Error) => {
        assert.match(err.message, /Nothing was opened/, err.message);
        assert.ok(err.message.includes(rec), `the refusal must name the record so a person knows what is safe: ${err.message}`);
        return true;
      },
    );
    assert.deepStrictEqual(lines, [], `no banner may print once the server is known to be gone:\n${lines.join("\n")}`);
    assert.strictEqual(
      readFileSync(log, "utf8"), openedOnce,
      "the opener ran again — a refusal that opens a browser first is the defect, not the fix",
    );
  } finally {
    if (restoreOpener === undefined) delete process.env["ZETTEL_OPENER"]; else process.env["ZETTEL_OPENER"] = restoreOpener;
    if (restoreNoBrowser !== undefined) process.env["ZETTEL_NO_BROWSER"] = restoreNoBrowser;
    await server.stop();
  }
});

// ---- IT TAKES NO SEAT -----------------------------------------------------------------------
//
// G-3 translated to an absence gate. `edit`'s hold used to be the thing that must not become a
// presence; there is no hold now, and the claim is simpler -- the seat belongs to the PAGE, which
// claims it by connecting with `?as=`, and `edit` only ever asks whether that page answers.
//
// TWO OBSERVABLES, BECAUSE ONE OF THEM IS BLIND. "The roster is empty afterwards" is the claim a
// person cares about, and on its own it cannot see a seat that was taken and dropped: a seat is
// released the instant its socket closes, so a transient claim leaves nothing behind to find. That
// is not a hypothetical -- a mutation making `edit` open `/<name>/events?as=<seat>` passed this gate
// in exactly that shape. So the gate also reads WHAT `edit` ASKED FOR, complete rather than
// sampled, through a recording front: two requests, the handshake and the page, and nothing else.
//
// THE POSITIVE CONTROL IS STILL THE POINT for the roster half: an empty roster is also what a broken
// roster endpoint returns, so a seated probe read from the same endpoint is what makes emptiness
// mean something.
test("zettel edit claims no seat — it never asks for one, and the roster is empty afterwards", { timeout: 90_000 }, async (t: TestContext) => {
  const box = sandbox("cc/seatless");
  const { root, rec } = rootWithRecord("seatless");
  const server = await standingServer(box, [root]);
  const recorder = await front(server.origin);
  let probe: ReturnType<typeof httpGet> | undefined;
  t.after(async () => { probe?.destroy(); await recorder.stop(); await server.stop(); });

  const roster = async (): Promise<{ agent: string }[]> =>
    (await (await fetch(`${server.origin}/${docName(rec)}/roster`)).json()) as { agent: string }[];

  const r = await runCli(["edit", rec, "--no-browser"], { ...box.env, ZETTEL_SERVER: recorder.origin }, 40_000);
  assert.strictEqual(r.status, 0, `zettel edit refused:\n${r.out}`);

  // EVERY request, in order. `edit` may ask who the server is, and may ask whether this document's
  // page answers. Anything else -- an `/events` stream, a `/seat/` route -- is it taking a seat.
  // The page is the reading page, `/<name>/zoom/` -- the one the front door opens.
  const allowed = new Set(["/.well-known/zettel", `/${docName(rec)}/zoom/`]);
  const paths = recorder.seen.map((u) => new URL(u, "http://front.invalid").pathname);
  assert.ok(paths.length >= 2, `edit asked the server nothing at all: ${JSON.stringify(recorder.seen)}`);
  assert.deepStrictEqual(
    paths.filter((p) => !allowed.has(p)), [],
    `zettel edit asked for a route that is not the handshake or the page: ${JSON.stringify(recorder.seen)}`,
  );

  assert.deepStrictEqual(await roster(), [], "zettel edit must not appear in the presence roster");

  probe = httpGet(`${server.origin}/${docName(rec)}/events?as=${encodeURIComponent("probe/seat")}&doc=${encodeURIComponent(rec)}`);
  assert.strictEqual(
    await waitUntil(async () => (await roster()).length > 0, 15_000), true,
    "the control never appeared — this roster read cannot see a seat at all, so its emptiness proved nothing",
  );
  const seats = await roster();
  assert.strictEqual(seats.length, 1, `exactly one seat, the control's: ${JSON.stringify(seats)}`);
  assert.strictEqual(seats[0]?.agent, "probe/seat");
});

// ---- KILLING `edit` LEAVES THE SERVER SERVING -----------------------------------------------
//
// WRITTEN FROM SCRATCH, not ported. The old G-2 ("killing zettel edit hands the butler back its
// countdown") was a claim about a HOLD: `edit` kept a socket open on a butler that would idle-exit
// without one, so the question was whether a SIGKILLed `edit` released it -- a hold that outlived
// its holder would rebuild the 38-stale-butlers incident.
//
// THAT INCIDENT CANNOT RECUR IN THIS SHAPE, and structurally rather than carefully: `edit` holds
// nothing (the gate above reads its complete request log -- a handshake and a page), and the server
// has no idle countdown for a client to arm or disarm. There is no hold to leak, so there is nothing
// for a kill to fail to release.
//
// What CAN still go wrong is the other half of the old shape, and it is worth a gate of its own:
// the old `edit` killed the butler it had spawned when it was interrupted. A server is shared now,
// and a Ctrl-C in the terminal that happened to open a document must not close everybody else's.
//
// SO THE KILL LANDS IN FLIGHT, not against a process that has already finished. A pausing front
// holds `edit` inside its own last check until this gate says otherwise, so SIGINT -- the CATCHABLE
// signal, the one a handler could act on -- is delivered while `edit` is genuinely running. The
// server is a REAL, separately-spawned one, so "still serving" is a claim about another process.
test("killing zettel edit in flight leaves the server serving — same process, same epoch", { timeout: 120_000 }, async (t: TestContext) => {
  const box = sandbox();
  const { root, rec } = rootWithRecord("survivor");
  t.after(() => reapNoted(box));

  assert.strictEqual((await runCli(["roots", "add", root], box.env)).status, 0, "roots add failed");
  // One ordinary run, whose only job is to leave a server standing.
  const first = await runCli(["edit", rec, "--no-browser"], box.env, 60_000);
  assert.strictEqual(first.status, 0, `the first zettel edit failed:\n${first.out}`);
  const noted = readServer({ stateDir: box.stateDir })!;
  const origin = `http://127.0.0.1:${noted.port}`;
  const before = await (await fetch(`${origin}/.well-known/zettel`)).json() as { pid: number; epoch: string };

  const pausing = await front(origin, `/${docName(rec)}/zoom/`);
  t.after(() => pausing.stop());

  const edit = spawn("node", [...CLI, "edit", rec, "--no-browser"], {
    env: { ...box.env, ZETTEL_SERVER: pausing.origin }, stdio: "pipe", detached: true,
  });
  let buf = "";
  edit.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
  edit.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });
  try {
    assert.ok(edit.pid, "edit has no pid");
    // No clock is being raced: this resolves when `edit`'s own request arrives, and it stays parked
    // until `release()` below.
    await Promise.race([
      pausing.reached,
      delay(60_000).then(() => { throw new Error(`edit never reached the page check:\n${buf}`); }),
    ]);
    edit.kill("SIGINT");
    assert.strictEqual(
      await waitUntil(() => edit.exitCode !== null || edit.signalCode !== null, 30_000), true,
      `edit never died:\n${buf}`,
    );
    pausing.release();
    await delay(1_500);   // well past any window in which a death could propagate

    const after = await (await fetch(`${origin}/.well-known/zettel`)).json() as
      { pid: number; epoch: string; documents: string[] };
    assert.strictEqual(after.pid, before.pid, "the server must be the same process");
    assert.strictEqual(after.epoch, before.epoch, "with the same memory — not a restart wearing its address");
    assert.ok(after.documents.includes(docName(rec)), "and still serving the document");
    assert.strictEqual((await fetch(`${origin}/${docName(rec)}/`)).status, 200);
  } finally {
    try { if (edit.pid) process.kill(-edit.pid, "SIGKILL"); } catch { /* gone */ }
    edit.stdout?.destroy();
    edit.stderr?.destroy();
  }
});

// ---- THE ACCEPTANCE CRITERION FOR THE WHOLE MIGRATION ----------------------------------------
//
// G-7 translated. It used to say "a SIGINT during startup kills BOTH spawned children, not just the
// parent", because `edit` spawned a butler and a surface with no signal handlers of their own and a
// SIGINT landing before its handler was installed orphaned them -- newsprint had no idle-exit, so it
// survived indefinitely. Measured then: both children still listening 1.5s after a SIGKILLed
// parent.
//
// `edit` spawns no surface at all now, and the ONE thing it can start -- a server -- is detached on
// purpose and is MEANT to survive. So the claim is a count rather than a port sweep: after a SIGINT
// during startup, `edit`'s own process group is EMPTY (it is the group leader, and anything it
// spawned without deliberately detaching would still be in it), and at most one server exists.
//
// COUNTED, NOT INFERRED FROM EXIT CODES. `pgrep -g` names the survivors, and the sandbox's own
// discovery note names the server -- identity in both cases, never "whatever is on a port".
test(
  "a SIGINT during zettel edit's startup leaves no extra process behind",
  { timeout: 120_000 },
  async (t: TestContext) => {
    const box = sandbox();
    const { root, rec } = rootWithRecord("sigint-startup");
    t.after(() => reapNoted(box));

    assert.strictEqual((await runCli(["roots", "add", root], box.env)).status, 0, "roots add failed");
    const edit = spawn("node", [...CLI, "edit", rec, "--no-browser"], { env: box.env, stdio: "pipe", detached: true });
    const pid = edit.pid!;
    assert.ok(pid, "edit has no pid");
    let buf = "";
    edit.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
    edit.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });

    try {
      // DURING STARTUP: the moment the group has more in it than `edit` itself, or 1.5s, whichever
      // comes first. `edit`'s startup is one `await` chain with a detached spawn somewhere inside
      // it, so there is no output to fire on -- the banner is the END of startup, not a point in
      // the middle of it. Firing early is the point: this is the window the old shape orphaned in.
      await waitUntil(() => groupMembers(pid).length > 1, 1_500);
      edit.kill("SIGINT");
      assert.strictEqual(
        await waitUntil(() => edit.exitCode !== null || edit.signalCode !== null, 30_000), true,
        `edit never exited after SIGINT:\n${buf}`,
      );

      // 2.5s: long enough for a genuine orphan to still be reliably there if this regresses, short
      // enough to keep the gate honest about how quickly it looked.
      await delay(2_500);
      const survivors = groupMembers(pid);
      assert.deepStrictEqual(
        survivors, [],
        `SIGINT during startup left ${survivors.length} process(es) in edit's own group: ${JSON.stringify(survivors)}\n${buf}`,
      );

      // AT MOST ONE SERVER. It may legitimately be zero (the signal landed before the spawn) or one
      // (the detached server `edit` started, which is meant to outlive it). Never two: taking the
      // name means rewriting this note, so a second server could not exist without appearing here.
      const noted = readServer({ stateDir: box.stateDir });
      if (noted !== null) {
        const facts = await (await fetch(`http://127.0.0.1:${noted.port}/.well-known/zettel`)).json() as { pid: number };
        assert.strictEqual(facts.pid, noted.pid, "the one server must be the one the note names");
      }
    } finally {
      try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ }
      edit.stdout?.destroy();
      edit.stderr?.destroy();
    }
  },
);
