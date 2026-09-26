import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Client, classifyCountForTests, sameDocument, type TxnFile } from "@zettel/collaboration";
import { createRecordReadings } from "../src/record-readings.ts";
import { replayRecord } from "../src/read-record.ts";
import { readDir } from "../src/doc-io.ts";
import { viewsOf } from "../src/epoch-keys.ts";
import { acceptTxn } from "../src/txn-door.ts";
import { grantAtDoor } from "../src/identity-door.ts";
import { highKeyOf } from "../src/snapshot.ts";
import { signedSealedRecord, signedClearRecord, appendToFixture, type Fixture } from "./signed-fixtures.ts";
import { reading } from "./helpers/record-reading.ts";
import { tmpDirFor } from "../../../scripts/test-tmp-dir.ts";

test("a second read of an unchanged record folds the chain zero times", (t) => {
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "rr-hit") });

  const first = readings.of(fx.dir);
  const before = classifyCountForTests();
  const second = readings.of(fx.dir);

  assert.equal(classifyCountForTests() - before, 0, "a held reading folded the chain again");
  assert.equal(second, first, "the same reading object must come back");
  assert.equal(readings.stats().hits, 1);
});

test("the held reading is the document the log produces", (t) => {
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "rr-same") });
  const { baseJson, txns, opts } = reading(fx);
  assert.equal(sameDocument(readings.of(fx.dir).doc, replayRecord(baseJson, txns, fx.dir, opts).doc), null);
});

test("a changed record is rebuilt, not served stale", (t) => {
  const fx = signedClearRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "rr-change") });
  const before = readings.of(fx.dir);
  appendToFixture(fx, "A paragraph that must appear.");

  const after = readings.of(fx.dir);
  assert.notEqual(after, before, "the stale reading was served after a write");
  assert.equal(after.landed, before.landed + 1);
  const fresh = reading(fx);
  assert.equal(sameDocument(after.doc, replayRecord(fresh.baseJson, fresh.txns, fx.dir, fresh.opts).doc), null);
});

test("the budget evicts, and eviction never changes an answer", (t) => {
  // BOTH FIXTURES ARE CLEAR ON PURPOSE. One `RecordReadings` holds one `keysRoot`, and each
  // fixture is born with its own — but a clear record never consults the keystore (`applyFrom`
  // builds an unsealer only when `cls.regime === "sealed"`, read-record.ts:133-140), so one
  // keysRoot serves both. Do not "fix" this into a sealed pair; it cannot work.
  const a = signedClearRecord();
  const b = signedClearRecord();
  const readings = createRecordReadings({
    keysRoot: a.keysRoot, stateRoot: tmpDirFor(t, "rr-evict"), budget: 1,
  });
  const first = readings.of(a.dir);
  readings.of(b.dir); // evicts a
  const again = readings.of(a.dir);
  assert.notEqual(again, first, "nothing was evicted, so this proves nothing");
  assert.equal(sameDocument(again.doc, first.doc), null, "eviction changed the document");
});

// ---- stage two: the incremental tail ---------------------------------------

/**
 * Mint a transaction against the record AS IT STANDS, without landing it — the first half of
 * `appendToFixture`, split so a test can land it LATER.
 *
 * This is how a genuinely valid late arrival is made. A file minted now and landed after two
 * higher-keyed writes carries a causal key BELOW what a reader has already absorbed, which is the
 * arrival the cascade guard exists for — and it is chain-valid, so its content really does belong
 * in the document. A doctored file would land below the high key too, but it would be quarantined,
 * so it could not tell a correct rebuild from a lucky one.
 */
const mintHeld = (fx: Fixture, text: string, seat: string): TxnFile => {
  const view = viewsOf(fx.dir, fx.keysRoot, () => {}) ?? readDir(fx.dir);
  return new Client(seat, view.baseJson, view.txns).append(text, "fixture");
};

/** The second half: put a minted carrier through the same signing door birth used. */
const landHeld = (fx: Fixture, file: TxnFile): void => {
  const verdict = acceptTxn(fx.keysRoot)(fx.dir, file.name, file.json);
  if (!verdict.ok) throw new Error(`the door refused ${file.name}: ${verdict.refusal}`);
  const path = join(fx.dir, "txns", file.name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, verdict.bytes, "utf8");
};

test("an appended transaction is applied, not replayed", (t) => {
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "tail") });
  readings.of(fx.dir);
  appendToFixture(fx, "A paragraph that must appear.");

  const before = classifyCountForTests();
  const after = readings.of(fx.dir);

  assert.equal(classifyCountForTests() - before, 0, "an append refolded the chain");
  assert.equal(readings.stats().tails, 1);
  const fresh = reading(fx);
  assert.equal(sameDocument(after.doc, replayRecord(fresh.baseJson, fresh.txns, fx.dir, fresh.opts).doc), null);
});

test("a reading grown twice absorbs each transaction exactly once", (t) => {
  // THE GROWN READING'S OWN `txns` IS LOAD-BEARING, and nothing above observes it: a grown reading
  // that carried the HELD reading's stale `txns` would answer the first append correctly and then
  // absorb it a SECOND time on the next one, because the next `appendOnly` would compute its
  // "already known" set from the stale list. Two appends is the shortest test that can see that.
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "twice") });
  const first = readings.of(fx.dir);
  appendToFixture(fx, "The first appended paragraph.");
  readings.of(fx.dir);
  appendToFixture(fx, "The second appended paragraph.");
  const after = readings.of(fx.dir);

  assert.equal(readings.stats().tails, 2, "one of the two appends was not applied as a tail");
  assert.equal(after.txns.length, first.txns.length + 2, "the grown reading did not carry the log it was folded from");
  const fresh = reading(fx);
  assert.equal(sameDocument(after.doc, replayRecord(fresh.baseJson, fresh.txns, fx.dir, fresh.opts).doc), null);
});

test("a canonically-early arrival rebuilds rather than appending", (t) => {
  // The cascade guard. A transaction can land on disk with a LOWER causal key than one already
  // there -- signed-fixtures.ts does it on purpose at birth, and `fx.inversions` counts it.
  const fx = signedClearRecord();
  assert.equal(fx.inversions, 1, "the fixture stopped landing a transaction out of causal order");
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "early") });

  // Minted BEFORE the two writes that follow it onto disk, so its causal key sits below theirs.
  const held = mintHeld(fx, "Held back, landed last, sorts below.", fx.second);
  appendToFixture(fx, "Landed before the held one.");
  appendToFixture(fx, "And another before it.");

  const absorbed = readings.of(fx.dir);
  const hi = highKeyOf(absorbed.txns)!;
  landHeld(fx, held);
  assert.ok(
    readDir(fx.dir).txns.some((x) => x.name === held.name),
    "the held transaction never landed, so this proves nothing",
  );

  const before = classifyCountForTests();
  const after = readings.of(fx.dir);
  // Measured HERE, not asserted here: `reading()` and `replayRecord` below each fold the chain
  // themselves, so a count read after them is a count of this test's own work.
  const folds = classifyCountForTests() - before;

  // THE DOCUMENT FIRST, the fold count second. Appending this arrival forward is not merely
  // wasteful, it is WRONG: with the high-key guard removed this reads
  // "character 195 differs: cc/fixture-peer:73 vs julian:129" — the held transaction's text
  // interleaved at the wrong place, under a reading that reported success.
  const fresh = reading(fx);
  assert.equal(sameDocument(after.doc, replayRecord(fresh.baseJson, fresh.txns, fx.dir, fresh.opts).doc), null);
  assert.equal(folds, 1, "an early arrival was appended instead of rebuilt");
  assert.equal(readings.stats().tails, 0);
  assert.notEqual(hi, null);
});

test("a grant rebuilds rather than appending", (t) => {
  // A grant can rebind a seat and cascade, invalidating transactions the losing key issued.
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "grant") });
  readings.of(fx.dir);
  const granted = grantAtDoor({ resolveDir: () => ({ dir: fx.dir }) }, fx.keysRoot)(
    { record: fx.dir, seat: fx.seat, grantee: "cc/late-arrival" });
  assert.equal(granted.ok, true, `the grant door refused: ${JSON.stringify(granted)}`);

  const before = classifyCountForTests();
  readings.of(fx.dir);
  assert.equal(classifyCountForTests() - before, 1, "a grant was appended instead of rebuilt");
  assert.equal(readings.stats().tails, 0);
});

test("a count that went DOWN rebuilds", (t) => {
  const fx = signedClearRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "down") });
  const first = readings.of(fx.dir);
  rmSync(join(fx.dir, "txns", first.txns[first.txns.length - 1]!.name));
  const before = classifyCountForTests();
  readings.of(fx.dir);
  assert.equal(classifyCountForTests() - before, 1, "a shrinking record was treated as an append");
  assert.equal(readings.stats().tails, 0);
});
