import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyCountForTests, sameDocument } from "@zettel/collaboration";
import { createRecordReadings } from "../src/record-readings.ts";
import { replayRecord } from "../src/read-record.ts";
import { signedSealedRecord, signedClearRecord, appendToFixture } from "./signed-fixtures.ts";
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
