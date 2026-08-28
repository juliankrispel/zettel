import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@zettel/collaboration";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { bodyReadings } from "../src/reading.ts";

// `remove` taking MORE THAN ONE handle. The point is not ergonomics: one `remove` pays a full
// reading construction, which on a real record is seconds (measured 7.6s on
// docs/newsprint-lifetime.zettel, where `blockReading` for a single block costs the same as
// `bodyReadings` for all 110). Cutting a section was therefore N whole-document readings.
//
// The hazard this file exists to gate: ONE reading is built and every removal is resolved
// against it, so a removal must not invalidate the offsets of the removals still to come.
// That holds only if blocks are deleted in DESCENDING offset order — deleting a later block
// cannot move an earlier one. A naive implementation that deletes in the order given does not
// merely fail to find the second handle; it deletes a WRONG RANGE, because the resolved
// offsets have shifted underneath it. So these tests assert the SURVIVORS byte-for-byte, not
// just that the named blocks are gone.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

interface Row { readonly handle: string; readonly text: string }

const freshRecord = (label: string): { root: string; record: string; env: NodeJS.ProcessEnv } => {
  const root = mkdtempSync(join(tmpdir(), `zettel-remove-many-${label}-`));
  const record = join(root, "record.zettel");
  const env = { ...process.env, ZETTEL_AGENT: "agent/remove-many-test", XDG_CONFIG_HOME: join(root, "config") };
  return { root, record, env };
};

const runIn = (root: string, env: NodeJS.ProcessEnv) => (args: string[]): string => execFileSync(
  "node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
  { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
);
const captureIn = (root: string, env: NodeJS.ProcessEnv) => (args: string[]) =>
  spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd: root, env, encoding: "utf8" });

/** Eight paragraphs whose text identifies them, so a misplaced delete is visible as text. */
const PARAGRAPHS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];

const seed = (label: string) => {
  const { root, record, env } = freshRecord(label);
  const run = runIn(root, env);
  run(["init", record]);
  run(["append", record, PARAGRAPHS.join("\n\n")]);
  const rows = (): Row[] => run(["read", record, "--handles", "--json"])
    .trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as Row);
  const txnCount = (): number =>
    (readdirSync(join(record, "txns"), { recursive: true }) as string[]).filter((n) => n.endsWith(".json")).length;
  const handleFor = (text: string): string => {
    const row = rows().find((r) => r.text === text);
    assert.ok(row, `no block reading "${text}"`);
    return row.handle;
  };
  return { root, record, env, run, capture: captureIn(root, env), rows, txnCount, handleFor };
};

const survivingText = (rows: readonly Row[]): string[] =>
  rows.map((r) => r.text).filter((t) => PARAGRAPHS.includes(t));

test("remove takes several handles, removes exactly those, and leaves every survivor intact", () => {
  const r = seed("subset");
  // Non-contiguous and deliberately NOT in document order: bravo (2nd), delta (4th),
  // foxtrot (6th), handed over as foxtrot, bravo, delta. Deleting in the order given, against
  // offsets resolved before any deletion, removes the wrong bytes.
  const targets = ["foxtrot", "bravo", "delta"].map(r.handleFor);
  const before = r.txnCount();

  const result = r.capture(["remove", r.record, ...targets]);
  assert.equal(result.status, 0, result.stderr);

  assert.deepEqual(survivingText(r.rows()), ["alpha", "charlie", "echo", "golf", "hotel"]);
  assert.ok(r.txnCount() > before, "at least one tombstone transaction was written");
});

test("the order handles are given in does not change the result", () => {
  const forward = seed("forward");
  const reverse = seed("reverse");
  const names = ["bravo", "delta", "foxtrot"];

  const a = forward.capture(["remove", forward.record, ...names.map(forward.handleFor)]);
  const b = reverse.capture(["remove", reverse.record, ...[...names].reverse().map(reverse.handleFor)]);
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);

  assert.deepEqual(survivingText(forward.rows()), survivingText(reverse.rows()));
  assert.deepEqual(survivingText(forward.rows()), ["alpha", "charlie", "echo", "golf", "hotel"]);
});

test("many handles cost ONE reading construction, not one per handle", () => {
  // The whole reason this feature exists, so it is gated rather than asserted in a comment.
  //
  // Compared against the SEQUENTIAL cost of the same removals — six separate invocations —
  // never against an absolute millisecond budget a loaded machine could miss. Handles are
  // resolved BEFORE either timer starts: an earlier version of this test mapped `handleFor`
  // inside the timed region, so the many-handle arm paid for six extra `read` spawns and the
  // measurement compared the wrong two things.
  const sequential = seed("cost-sequential");
  const batched = seed("cost-batched");
  const six = ["bravo", "charlie", "delta", "echo", "foxtrot", "golf"];
  const sequentialHandles = six.map(sequential.handleFor);
  const batchedHandles = six.map(batched.handleFor);

  const t0 = Date.now();
  for (const h of sequentialHandles) {
    const step = sequential.capture(["remove", sequential.record, h]);
    assert.equal(step.status, 0, step.stderr);
  }
  const sequentialMs = Date.now() - t0;

  const t1 = Date.now();
  const result = batched.capture(["remove", batched.record, ...batchedHandles]);
  const batchedMs = Date.now() - t1;
  assert.equal(result.status, 0, result.stderr);

  // Both arms end at the same document — proving the comparison is between two ways of doing
  // the same work, not between doing more and doing less.
  assert.deepEqual(survivingText(batched.rows()), survivingText(sequential.rows()));
  assert.deepEqual(survivingText(batched.rows()), ["alpha", "hotel"]);

  // Half is a deliberately loose bar. On this eight-block fixture process startup dominates and
  // the real ratio is invisible; on a record with a reading worth building it is far larger.
  // What this catches is a regression to one reading per handle, which puts the batched arm
  // back alongside the sequential one.
  assert.ok(
    batchedMs < sequentialMs / 2,
    `batched ${batchedMs}ms vs sequential ${sequentialMs}ms — that is per-handle cost, not one reading`,
  );
});

test("one bad handle refuses the whole call and writes nothing", () => {
  const r = seed("refuse");
  const before = r.txnCount();
  const good = ["bravo", "delta"].map(r.handleFor);

  const result = r.capture(["remove", r.record, good[0]!, "not-a-handle", good[1]!]);
  assert.notEqual(result.status, 0, "a bad handle among good ones must refuse");
  assert.match(result.stderr, /no BLOCK .* in this record/);

  // All-or-nothing: the two good handles must NOT have been removed on the way to the failure.
  assert.deepEqual(survivingText(r.rows()), PARAGRAPHS);
  assert.equal(r.txnCount(), before, "nothing was written");
});

test("the same handle given twice refuses rather than removing a neighbour", () => {
  // A duplicate is a typo, and the dangerous reading is that the second occurrence resolves
  // against a shifted document and deletes whatever moved into that place.
  const r = seed("duplicate");
  const before = r.txnCount();
  const bravo = r.handleFor("bravo");

  const result = r.capture(["remove", r.record, bravo, r.handleFor("delta"), bravo]);
  assert.notEqual(result.status, 0, "a repeated handle must refuse");
  assert.deepEqual(survivingText(r.rows()), PARAGRAPHS);
  assert.equal(r.txnCount(), before, "nothing was written");
});

test("a single handle still behaves exactly as before", () => {
  const r = seed("single");
  const result = r.capture(["remove", r.record, r.handleFor("delta")]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /removed bytes follow:\n/);
  assert.ok(result.stdout.endsWith("delta"), `payload owns EOF, got ${JSON.stringify(result.stdout.slice(-40))}`);
  assert.deepEqual(survivingText(r.rows()), ["alpha", "bravo", "charlie", "echo", "foxtrot", "golf", "hotel"]);
});

// ---- Row 79: whole-write ---------------------------------------------------------------
//
// `remove` resolved every handle before writing any of them (the tests above prove that), but it
// still MINTED one transaction per block. `commit`'s liveness stale-guard — the refusal `remove`
// actually depends on — therefore fired per transaction, so a block whose delete could not win
// refused AFTER the earlier blocks were already on disk, in an append-only record, unrepairable
// by the seat that did it.
//
// Note what the older gate above could not see: `assert.ok(r.txnCount() > before)` is true for
// one transaction and true for five. Cardinality was invisible, which is how N-writes survived a
// suite that reads like it covers `remove` thoroughly.

test("many handles cost ONE transaction, not one per handle", () => {
  const r = seed("one-txn");
  const before = r.txnCount();
  r.run(["remove", r.record, r.handleFor("bravo"), r.handleFor("delta"), r.handleFor("foxtrot")]);
  assert.equal(r.txnCount() - before, 1, "three blocks removed, one transaction written");
  assert.deepEqual(survivingText(r.rows()), ["alpha", "charlie", "echo", "golf", "hotel"]);
});

test("a delete blocked mid-list removes NOTHING — the whole write refuses", () => {
  const r = seed("blocked-mid-list");
  // Seat "zzz" sorts above this harness's "agent/remove-many-test", so a delete it immediately
  // undoes leaves every position of `delta` stamped by a seat we can never outrank — a stamp no
  // counter can beat. Same recipe as write-survivors.test.ts / builder-is-the-only-refuser.ts,
  // reused rather than reinvented; it goes around the CLI on purpose, because it is SEEDING a
  // concurrent stamp this single-process harness cannot otherwise construct.
  const delta = r.handleFor("delta");
  const { baseJson, txns } = readDir(r.record);
  const c = new Client("zzz", baseJson, txns);
  const row = bodyReadings(c.doc).find((x) => x.handle === delta);
  assert.ok(row, "watermark: delta must be live before stamping it");
  writeTxn(r.record, c.deleteRange(row.markerOffset, row.to - row.markerOffset, "test", 1));
  const undone = c.undo("test", 2);
  if (undone === null || "barrier" in undone) throw new Error("watermark: the delete must be undoable");
  writeTxn(r.record, undone.file);

  const before = r.txnCount();
  const textBefore = survivingText(r.rows());
  // bravo and foxtrot are freely removable; delta is not. Before row 79 this removed bravo,
  // then refused on delta, leaving bravo gone forever.
  const result = r.capture(["remove", r.record, r.handleFor("bravo"), delta, r.handleFor("foxtrot")]);

  assert.notEqual(result.status, 0, `must refuse, got stdout ${JSON.stringify(result.stdout)}`);
  assert.match(result.stderr, /Nothing was written/);
  assert.equal(r.txnCount(), before, "a refused whole-write mints no transaction");
  assert.deepEqual(survivingText(r.rows()), textBefore, "every block survives, including bravo");
});
