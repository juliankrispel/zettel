import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// R6 (review round 2, BINDING ruling): `append --before`/`--after` was the one slot in this
// slice's scope that still called `blockReading` directly and echoed the retired
// "block handle not found: <raw labelled string>" wording instead of routing through the
// shared resolver (src/handles.ts). This file pins the grain diagnosis for that slot the same
// way retract-grain.test.ts and resolve-react-grain.test.ts pin it for their verbs.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-append-grain-"));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };

const zettel = (args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

const DIR = join(ROOT, "r.zettel");
zettel(["init", DIR]);
zettel(["append", DIR, "The argument begins here."]);
// `zettel init` leaves one deliberately-empty "birth block" that --handles prints ahead of the
// appended block, and `renderBody` pads every handle in a listing to the widest one present —
// so the required separator is one-or-more literal spaces (never a newline, or this overshoots
// into the next row) rather than exactly one.
const BLOCK = /^(\d+\.[A-Za-z0-9_-]+) +\S/m.exec(zettel(["read", DIR, "--handles"]))![1]!;
zettel(["comment", DIR, BLOCK, "Is this the strongest form?"]);
const THREAD = /thread=(\S+)/.exec(zettel(["read", DIR, "--comments"]))![1]!;
zettel(["reply", DIR, THREAD, "A reply."]);
const REPLY = [...zettel(["read", DIR, "--thread", THREAD]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!).at(-1)!;

// `withFileTypes` + `isFile()`, not a bare `{ recursive: true }` length: a seat containing `/`
// (e.g. `agent/session-x`) makes `writeTxn` nest its file under a subdirectory, and a flat
// recursive listing counts that subdirectory itself as an extra entry -- inflating the count by
// one per nested level. Not a live risk for this file's `julian` fixture (no `/` in the seat, so
// nothing nests), but counting only real files is what makes this assertion robust regardless of
// which seat a future fixture uses.
const txnCount = (dir: string): number =>
  readdirSync(join(dir, "txns"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).length;

test("append --before/--after accepts a bare AND a labelled block handle", () => {
  const out1 = zettel(["append", "--before", BLOCK, DIR, "Bare handle sibling."]);
  assert.match(out1, /appended 1 block/);
  const out2 = zettel(["append", "--after", `block=${BLOCK}`, DIR, "Labelled handle sibling."]);
  assert.match(out2, /appended 1 block/);
});

test("append --before with a thread handle refuses with a grain diagnosis, not the retired wording", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "append", "--before", `thread=${THREAD}`, DIR, "sib"],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(`${THREAD} names a THREAD`), r.stderr);
  assert.match(r.stderr, /append --before takes a BLOCK/, r.stderr);
  assert.doesNotMatch(r.stderr, /block handle not found/, "the retired wording, echoing the raw labelled string, must not survive");
  assert.match(r.stderr, /Nothing was written\./, "the load-bearing guarantee must survive verbatim");
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});

test("append --after with a reply handle refuses with a grain diagnosis, not the retired wording", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "append", "--after", `reply=${REPLY}`, DIR, "sib"],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(`${REPLY} names a REPLY`), r.stderr);
  assert.match(r.stderr, /append --after takes a BLOCK/, r.stderr);
  assert.doesNotMatch(r.stderr, /block handle not found/, "the retired wording, echoing the raw labelled string, must not survive");
  assert.match(r.stderr, /Nothing was written\./, "the load-bearing guarantee must survive verbatim");
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});

// RECORD STATE, not exit code: the whole point of "Nothing was written." is that it's true, in
// an append-only record where nothing can be taken back once it lands.
test("a refused append (wrong grain) writes NO txn", () => {
  const before = txnCount(DIR);
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "append", "--before", `thread=${THREAD}`, DIR, "sib"],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  const after = txnCount(DIR);
  assert.equal(after, before, "a refused append must leave the record untouched");
});
