import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer, type Server } from "node:http";
import * as net from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { doc, marker, text, pid, serialize, serializePositionId } from "@zettel/model";
import { mentionedSeats } from "@zettel/marginalia";
import { routeOf, docName } from "./stub-routes.ts";

// Board row 19: a brand-new agent seat could not be mentioned from the CLI.
//
// `zettel reply` mints mention objects only for seats in `seatsInDoc` — who has WRITTEN here — so
// the first mention for a fresh watcher was the one thing that could not work. The browser never
// hits this because its mentionable set is roster ∪
// seatsInDoc (row 18); the CLI had no roster access. `--server <origin>` gives it one.
//
// The assertion is always on the RECORD, never on the console: a mention is a mention because a
// mention object landed in a txn, and reading that back through `mentionedSeats` is the same
// function `zettel watch` routes on. Asserting on stdout would prove the CLI's opinion of itself.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const PARA = pid("import/md", 0);
const NEWCOMER = "cc/never-written-here";

// Every invocation is ASYNC, and that is load-bearing rather than stylistic: the stub butler below
// lives in THIS process, so a blocking `execFileSync` would park the event loop that has to answer
// `/roster`. The kernel still completes the TCP handshake from the listen backlog, so the symptom
// is not "connection refused" but a clean 1500 ms timeout inside the child — a self-inflicted
// unreachable roster that looks exactly like the real one. Cost the first run of this file four
// red tests that were testing the harness, not the CLI.
const execFileAsync = promisify(execFile);
const run = async (args: string[]): Promise<{ stdout: string; stderr: string }> =>
  execFileAsync("node", ["--import", "tsx", "src/index.ts", ...args], { cwd: CLI_DIR, encoding: "utf8" });
// The agent option PRECEDES the verb. Options are legal only before a free-text verb's prose
// now, because everything after the thread handle is content the caller typed.
const runAs = async (args: string[], agent = "advisor/cli"): Promise<string> =>
  (await run(["--agent", agent, ...args])).stdout;

// Every document this file seeds, by the name a butler would serve it under. The stub roster
// answers for these and nothing else, which is what lets it notice a request addressed to the
// WRONG document rather than answering everything that ends in the right word.
const served = new Set<string>();

const seed = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "zettel-mentions-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), serialize(doc(marker(PARA, "paragraph"), text(pid("import/md", 1), "Hello world"))));
  served.add(docName(dir));
  return dir;
};

const openThread = async (dir: string): Promise<string> =>
  (await runAs(["comment", dir, serializePositionId(PARA), "opening"])).match(/thread (\S+)/)![1]!;

// Every seat any txn in the directory summons. One level of agent-namespace nesting, which is the
// layout writeTxn produces (`txns/advisor/cli.0-3.json`).
const seatsSummoned = (dir: string): string[] => {
  const out = new Set<string>();
  const walk = (d: string): void => {
    for (const entry of readdirSync(d)) {
      const p = join(d, entry);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!entry.endsWith(".json")) continue;
      for (const s of mentionedSeats(JSON.parse(readFileSync(p, "utf8")))) out.add(s);
    }
  };
  walk(join(dir, "txns"));
  return [...out].sort();
};

const txnNames = (dir: string): string[] => {
  const out: string[] = [];
  const root = join(dir, "txns");
  const walk = (d: string, prefix = ""): void => {
    for (const entry of readdirSync(d)) {
      const p = join(d, entry);
      const rel = prefix ? `${prefix}/${entry}` : entry;
      if (statSync(p).isDirectory()) { walk(p, rel); continue; }
      if (entry.endsWith(".json")) out.push(rel);
    }
  };
  walk(root);
  return out.sort();
};

// A GENUINELY refused port: bind an ephemeral port, then free it. `http://127.0.0.1:1` looks
// unreachable but is not -- port 1 is on undici's "bad port" blocklist (the Fetch spec's
// forbidden-port list), so a request to it never leaves the client and fails as an unclassified
// error, not ECONNREFUSED. This is the same real-refusal shape `fetchRoster` measures a
// connection refusal against.
const closedPort = (): Promise<number> =>
  new Promise((res) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => res(port));
    });
  });

// A stub butler: exactly the `/roster` shape `fetchRoster` already parses (an array of objects
// with an `agent` field), and nothing else.
let server: Server;
let ROSTER_ORIGIN = "";

// `--server` names the ORIGIN and nothing else: the document half of the base is DERIVED by the
// CLI from the `<dir>` it was already given (src/server-address.ts). So every invocation below
// passes `ROSTER_ORIGIN` bare, while the stub still answers only under `/<name>/roster` — which is
// the whole point of the pairing. If the CLI ever stopped deriving the name, the stub would 404
// and these tests would go red rather than quietly asking the wrong document.
before(async () => {
  // The former `|| req.url === "/roster?slow"` branch here was unreachable dead code: fetchRoster
  // builds its request as `${butler}/roster`, so a `?slow` suffix on `butler` lands BEFORE that
  // append and never produces that path (see the dedicated-server comment on "a slow roster does
  // not hold up a reply", which now tests the real thing on its own server).
  server = createServer((req, res) => {
    // PARSED AND ANCHORED, never a substring search: the path is split into exactly a name and a
    // route, and the name must be one this suite actually seeded. `/roster` on its own no longer
    // answers, an unknown document's `/roster` no longer answers, and the query-before-path
    // mangling (`?slow` + `/roster`, pathname "/") reaches neither.
    const named = /^\/(.+)\/roster$/.exec(routeOf(req.url ?? ""));
    if (named !== null && served.has(named[1]!)) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ agent: NEWCOMER }, { agent: "julian" }]));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  ROSTER_ORIGIN = `http://127.0.0.1:${(addr as { port: number }).port}`;
});

after(() => { server.close(); });

// ---- the defect, stated as the baseline it is ------------------------------

test("without a roster, a seat that has never written here stays literal text", async () => {
  const dir = seed();
  await runAs(["reply", dir, await openThread(dir), `@${NEWCOMER} please look`]);
  assert.deepEqual(seatsSummoned(dir), [], "nothing should mint from the record alone — the seat has written nothing");
});

// ---- the gate --------------------------------------------------------------

test("--server unions the live roster into the minting set, so a newcomer CAN be summoned", async () => {
  const dir = seed();
  await runAs(["reply", "--server", ROSTER_ORIGIN, dir, await openThread(dir), `@${NEWCOMER} please look`]);
  assert.deepEqual(seatsSummoned(dir), [NEWCOMER]);
});

test("--server does not displace the record half: a seat that HAS written still mints", async () => {
  const dir = seed();
  const thread = await openThread(dir);
  // advisor/cli has now written (the comment above), and is absent from the stub roster.
  await runAs(["reply", "--server", ROSTER_ORIGIN, dir, thread, `@advisor/cli and @${NEWCOMER}`]);
  assert.deepEqual(seatsSummoned(dir), ["advisor/cli", NEWCOMER].sort());
});

test("comment's inline first reply mints from the roster too — the actual first-use path", async () => {
  const dir = seed();
  // Opening a thread AND mentioning an agent in one command is what someone does first with a fresh
  // watcher; it goes through the same reply path and must not be a second, weaker door.
  await runAs(["comment", "--server", ROSTER_ORIGIN, dir, serializePositionId(PARA), `@${NEWCOMER} take a look`]);
  assert.deepEqual(seatsSummoned(dir), [NEWCOMER]);
});

test("a tunnel-latency roster still mints the newcomer mention", async () => {
  const asked: string[] = [];
  const delayed = createServer((req, res) => {
    asked.push(routeOf(req.url ?? ""));
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ agent: NEWCOMER }]));
    }, 250);
  });
  await new Promise<void>((resolve) => delayed.listen(0, "127.0.0.1", resolve));
  const { port } = delayed.address() as { port: number };
  try {
    const dir = seed();
    const r = await run([
      "--agent", "advisor/cli",
      "--server", `http://127.0.0.1:${port}`,
      "comment", dir, serializePositionId(PARA),
      `@${NEWCOMER} take a look`,
    ]);

    assert.deepEqual(seatsSummoned(dir), [NEWCOMER]);
    assert.doesNotMatch(r.stderr, /did not answer within/, "the live remote roster must not be discarded as absent");
    assert.deepEqual(asked, [`/${docName(dir)}/roster`], "the delayed roster was asked for at the wrong path");
  } finally {
    delayed.close();
  }
});

test("a slow roster does not hold up a reply", async () => {
  // A DEDICATED server, not `?slow` appended to the shared roster base: `fetchRoster` builds its request as
  // `${butler}/roster`, so a query string tacked onto `butler` lands BEFORE that suffix --
  // `http://host:port?slow` + `/roster` parses to path "/" with search "?slow/roster", which
  // never matches this suite's stub `/roster` handler at all. That earlier construction was
  // landing on the stub's 404 branch (fast, not slow) and passing only because the old blanket
  // "roster unavailable within 1500ms" message could not tell a genuine timeout from a fast
  // "unusable" answer -- exactly the conflation this task's classification exists to end. A
  // private server that always delays, on its own port, tests what the title claims.
  // THE ASSERTION IS AN ORDER, NOT A DURATION (board row 51). This test used to bound the whole
  // command at `< 750 ms` of wall clock against a roster that answered in 1 s. That is a claim
  // about the machine's spare capacity rather than about the code: it passed 12/12 run alone and
  // failed under full-suite contention (measured on unmodified main: 625/626, this the only red,
  // the command taking 986 ms of a nominal ~500 ms). A red suite that has to be re-litigated is
  // not evidence, and every slice was paying that toll.
  //
  // What the row actually protects is that the reply is PUBLISHED WHILE THE ROSTER ANSWER IS
  // STILL OUTSTANDING. So the stub holds its answer far longer than any plausible stall, and the
  // test asserts the answer had not been sent when the command returned. Contention can make the
  // command slower without ever making that false; a reply that waits for the roster fails, and
  // fails by ROSTER_DELAY_MS rather than hanging.
  //
  // The MAGNITUDE -- that the wait is bounded at 1500 ms, not merely bounded -- is pinned by the
  // stderr assertion below rather than by a stopwatch: `MINT_ROSTER_TIMEOUT_MS` (src/index.ts) is
  // both the `AbortSignal.timeout` budget handed to `fetchRoster` and the number quoted in that
  // message, so enforcement and wording cannot drift apart while this matches.
  const ROSTER_DELAY_MS = 10_000;
  let answered = false;
  const pending: NodeJS.Timeout[] = [];
  const slowAsked: string[] = [];
  const slow = createServer((req, res) => {
    // Recorded, because this server answers every path identically and the assertion below is about
    // ORDERING, not content: a misaddressed request would be just as slow as a correct one, and the
    // test would keep passing while proving nothing about which document was asked for.
    slowAsked.push(routeOf(req.url ?? ""));
    const t = setTimeout(() => {
      answered = true;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ agent: NEWCOMER }, { agent: "julian" }]));
    }, ROSTER_DELAY_MS);
    // An answer nobody is waiting for must not hold the test runner open for ten seconds.
    t.unref();
    pending.push(t);
  });
  await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve));
  const { port } = slow.address() as { port: number };
  try {
    const dir = seed();
    const r = await run(["--agent", "advisor/cli", "--server", `http://127.0.0.1:${port}`, "reply", dir, await openThread(dir), `@${NEWCOMER} please look`]);

    assert.equal(answered, false, "the reply must publish while the roster answer is still outstanding");
    assert.match(r.stdout, /replied to/);
    assert.match(r.stderr, /did not answer within 1500ms/, "a genuine timeout, not a refused or unusable roster");
    assert.deepEqual(seatsSummoned(dir), [], "a roster that missed the send budget cannot mint a fresh-seat mention");
    assert.deepEqual(slowAsked, [`/${docName(dir)}/roster`], "the roster was asked for at the wrong path");
  } finally {
    for (const t of pending) clearTimeout(t);
    slow.close();
  }
});

// ---- the trap: an option VALUE is not a positional --------------------------

test("the --server origin never leaks into the reply text", async () => {
  const dir = seed();
  await runAs(["reply", "--server", ROSTER_ORIGIN, dir, await openThread(dir), "just a note"]);
  const reading = (await run(["read", dir, "--comments"])).stdout;
  assert.match(reading, /just a note/);
  assert.doesNotMatch(reading, /127\.0\.0\.1/, "the option's value must be consumed, not appended to the markdown");
});

test("--server=<origin> is consumed the same way as the two-token form", async () => {
  const dir = seed();
  await runAs(["reply", `--server=${ROSTER_ORIGIN}`, dir, await openThread(dir), `@${NEWCOMER} please look`]);
  assert.deepEqual(seatsSummoned(dir), [NEWCOMER]);
});

// ---- failure is stated, never silent ---------------------------------------

test("an unreachable server warns on stderr and still writes the reply", async () => {
  const dir = seed();
  const thread = await openThread(dir);
  // A bound-then-freed port: nothing is listening, so the connection is genuinely refused --
  // fetchRoster's own catch turns that into failure: "refused".
  const port = await closedPort();
  const r = await run(["--agent", "advisor/cli", "--server", `http://127.0.0.1:${port}`, "reply", dir, thread, `@${NEWCOMER} hi`]);
  assert.match(r.stdout, /replied to/, "a dead butler costs a mention, not the reply");
  // The wording changed (task 7, pin 3): "unavailable within 1500ms" framed a connection refused
  // in under a millisecond as slowness. Idle-exit makes a dead butler the common case, so the
  // message now names the cause (refused, not slow) and the escape -- the degradation is still
  // reported on stderr rather than passing silently, which is what this row was found in for.
  assert.match(r.stderr, /connection refused/, "silent degradation is the failure mode this row was found in");
  assert.match(r.stderr, /zettel edit/, "names the escape back to a live butler");
  assert.doesNotMatch(r.stderr, /within 1500ms/, "a refused connection never approached the budget");
  assert.deepEqual(seatsSummoned(dir), [], "an unreachable roster degrades to the record half — it does not invent seats");
});

test("stdout names the seats a reply actually summoned", async () => {
  const dir = seed();
  const out = await runAs(["reply", "--server", ROSTER_ORIGIN, dir, await openThread(dir), `@${NEWCOMER} please look`]);
  assert.match(out, new RegExp(`summoned ${NEWCOMER}`), "a mention that did not mint is otherwise indistinguishable from one that did");
});

test("answering a wake file with --server prints the settlement gate before watch", async () => {
  const dir = seed();
  const thread = await openThread(dir);
  const before = new Set(txnNames(dir));
  await run(["--agent", "julian", "reply", dir, thread, "@cc/cursor do I really?"]);
  const wake = txnNames(dir).find((name) => !before.has(name) && name.startsWith("julian."));
  assert.ok(wake, "fixture: julian's reply txn should be the wake file");

  const r = await run(["--agent", "cc/cursor", "--server", ROSTER_ORIGIN, "answer", dir, wake!, "yes"]);

  assert.match(r.stdout, /answered/);
  assert.match(r.stdout, /conversation ready to settle/);
  assert.match(r.stdout, /--agent 'cc\/cursor' settle /);
  assert.match(r.stdout, / --server /);
  assert.doesNotMatch(r.stdout, /listening again:/, "pickup is not the point that returns to listening");
});
