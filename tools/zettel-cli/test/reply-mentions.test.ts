import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer, type Server } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { doc, marker, text, pid, serialize, serializePositionId } from "@zettel/model";
import { mentionedSeats } from "@zettel/marginalia";

// Board row 19: a brand-new agent seat could not be mentioned from the CLI.
//
// `zettel reply` mints mention objects only for seats in `seatsInDoc` — who has WRITTEN here — so
// the first mention for a fresh watcher was the one thing that could not work. The browser never
// hits this because its mentionable set is roster ∪
// seatsInDoc (row 18); the CLI had no roster access. `--butler <url>` gives it one.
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

const seed = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "zettel-mentions-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), serialize(doc(marker(PARA, "paragraph"), text(pid("import/md", 1), "Hello world"))));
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

// A stub butler: exactly the `/roster` shape `fetchRoster` already parses (an array of objects
// with an `agent` field), and nothing else.
let server: Server;
let ROSTER_URL = "";

before(async () => {
  server = createServer((req, res) => {
    if (req.url === "/roster" || req.url === "/roster?slow") {
      const reply = () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify([{ agent: NEWCOMER }, { agent: "julian" }]));
      };
      if (req.url === "/roster?slow") setTimeout(reply, 1_000);
      else reply();
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  ROSTER_URL = `http://127.0.0.1:${(addr as { port: number }).port}`;
});

after(() => { server.close(); });

// ---- the defect, stated as the baseline it is ------------------------------

test("without a roster, a seat that has never written here stays literal text", async () => {
  const dir = seed();
  await runAs(["reply", dir, await openThread(dir), `@${NEWCOMER} please look`]);
  assert.deepEqual(seatsSummoned(dir), [], "nothing should mint from the record alone — the seat has written nothing");
});

// ---- the gate --------------------------------------------------------------

test("--butler unions the live roster into the minting set, so a newcomer CAN be summoned", async () => {
  const dir = seed();
  await runAs(["reply", "--butler", ROSTER_URL, dir, await openThread(dir), `@${NEWCOMER} please look`]);
  assert.deepEqual(seatsSummoned(dir), [NEWCOMER]);
});

test("--butler does not displace the record half: a seat that HAS written still mints", async () => {
  const dir = seed();
  const thread = await openThread(dir);
  // advisor/cli has now written (the comment above), and is absent from the stub roster.
  await runAs(["reply", "--butler", ROSTER_URL, dir, thread, `@advisor/cli and @${NEWCOMER}`]);
  assert.deepEqual(seatsSummoned(dir), ["advisor/cli", NEWCOMER].sort());
});

test("comment's inline first reply mints from the roster too — the actual first-use path", async () => {
  const dir = seed();
  // Opening a thread AND mentioning an agent in one command is what someone does first with a fresh
  // watcher; it goes through the same reply path and must not be a second, weaker door.
  await runAs(["comment", "--butler", ROSTER_URL, dir, serializePositionId(PARA), `@${NEWCOMER} take a look`]);
  assert.deepEqual(seatsSummoned(dir), [NEWCOMER]);
});

test("a slow roster does not hold up a reply", async () => {
  const dir = seed();
  const started = Date.now();
  const r = await run(["--agent", "advisor/cli", "--butler", `${ROSTER_URL}?slow`, "reply", dir, await openThread(dir), `@${NEWCOMER} please look`]);

  assert.ok(Date.now() - started < 750, "the 1 s roster response must not delay publishing");
  assert.match(r.stdout, /replied to/);
  assert.match(r.stderr, /roster unavailable within 100ms/);
  assert.deepEqual(seatsSummoned(dir), [], "a roster that missed the send budget cannot mint a fresh-seat mention");
});

// ---- the trap: an option VALUE is not a positional --------------------------

test("the --butler url never leaks into the reply text", async () => {
  const dir = seed();
  await runAs(["reply", "--butler", ROSTER_URL, dir, await openThread(dir), "just a note"]);
  const reading = (await run(["read", dir, "--comments"])).stdout;
  assert.match(reading, /just a note/);
  assert.doesNotMatch(reading, /127\.0\.0\.1/, "the option's value must be consumed, not appended to the markdown");
});

test("--butler=<url> is consumed the same way as the two-token form", async () => {
  const dir = seed();
  await runAs(["reply", `--butler=${ROSTER_URL}`, dir, await openThread(dir), `@${NEWCOMER} please look`]);
  assert.deepEqual(seatsSummoned(dir), [NEWCOMER]);
});

// ---- failure is stated, never silent ---------------------------------------

test("an unreachable butler warns on stderr and still writes the reply", async () => {
  const dir = seed();
  const thread = await openThread(dir);
  // Port 1 is not listening; fetchRoster's own catch turns that into an unreachable roster.
  const r = await run(["--agent", "advisor/cli", "--butler", "http://127.0.0.1:1", "reply", dir, thread, `@${NEWCOMER} hi`]);
  assert.match(r.stdout, /replied to/, "a dead butler costs a mention, not the reply");
  assert.match(r.stderr, /roster unavailable within 100ms/, "silent degradation is the failure mode this row was found in");
  assert.deepEqual(seatsSummoned(dir), [], "an unreachable roster degrades to the record half — it does not invent seats");
});

test("stdout names the seats a reply actually summoned", async () => {
  const dir = seed();
  const out = await runAs(["reply", "--butler", ROSTER_URL, dir, await openThread(dir), `@${NEWCOMER} please look`]);
  assert.match(out, new RegExp(`summoned ${NEWCOMER}`), "a mention that did not mint is otherwise indistinguishable from one that did");
});

test("answering a wake file with --butler prints the command that resumes watch", async () => {
  const dir = seed();
  const thread = await openThread(dir);
  const before = new Set(txnNames(dir));
  await run(["--agent", "julian", "reply", dir, thread, "@cc/cursor do I really?"]);
  const wake = txnNames(dir).find((name) => !before.has(name) && name.startsWith("julian."));
  assert.ok(wake, "fixture: julian's reply txn should be the wake file");

  const r = await run(["--agent", "cc/cursor", "--butler", ROSTER_URL, "answer", dir, wake!, "yes"]);

  assert.match(r.stdout, /answered/);
  assert.match(r.stdout, /resume watch:/);
  assert.match(r.stdout, /--agent 'cc\/cursor' watch /);
  assert.match(r.stdout, / --next --json/);
});
