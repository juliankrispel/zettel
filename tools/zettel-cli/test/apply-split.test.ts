import { test } from "node:test";
import assert from "node:assert/strict";
import { serialize } from "@zettel/model";
import { classifyRecord } from "@zettel/collaboration";
import { readDir } from "../src/doc-io.ts";
import { replayRecord, applyFrom } from "../src/read-record.ts";
import { signedSealedRecord, signedClearRecord, unsignedRecord } from "./signed-fixtures.ts";

/**
 * `replayRecord` ≡ `classifyRecord` ∘ `applyFrom`.
 *
 * The split exists because a snapshot must shorten APPLICATION without shortening VALIDATION: the
 * signature chain is validated from the whole log, and only the tail's ops are applied. Before the
 * split, `replayRecord` (and `loadDoc` beneath it) classified whatever transactions it was handed,
 * so a tail-only replay classified the TAIL — found no founding self-grant — and withheld
 * everything. Six real records replayed to the wrong document that way (`dfc117a3`).
 *
 * Proven on SIGNED fixtures, because unsigned records have no chain to validate and therefore
 * cannot show the difference. That is the whole lesson of the detour that produced this file.
 */
for (const [label, make] of [
  ["signed sealed", signedSealedRecord],
  ["signed clear", signedClearRecord],
  ["unsigned", unsignedRecord],
] as const) {
  test(`${label}: replayRecord equals classify then applyFrom`, () => {
    const fx = make();
    const { baseJson, txns } = readDir(fx.dir);
    const opts = { keysRoot: fx.keysRoot };
    const viaReplay = replayRecord(baseJson, txns, fx.dir, opts);
    const cls = classifyRecord(txns);
    const viaSplit = applyFrom(baseJson, txns, cls, txns, fx.dir, opts);
    assert.equal(serialize(viaSplit.doc), serialize(viaReplay.doc));
    assert.deepEqual(viaSplit.sealedAbsent, viaReplay.sealedAbsent);
  });
}

test("applyFrom applies ONLY what it is given, while classifying over the whole log", () => {
  // The property the snapshot needs and the old shape could not express: validation sees every
  // transaction (so the founding self-grant is present and the chain is trusted), application sees
  // a subset. Applying none of them must yield the base, NOT a withheld-everything reading.
  const fx = signedSealedRecord();
  const { baseJson, txns } = readDir(fx.dir);
  const opts = { keysRoot: fx.keysRoot };
  const cls = classifyRecord(txns);
  const none = applyFrom(baseJson, [], cls, txns, fx.dir, opts);
  const all = applyFrom(baseJson, txns, cls, txns, fx.dir, opts);
  assert.notEqual(serialize(none.doc), serialize(all.doc), "applying nothing must differ from applying everything");
  assert.equal(serialize(all.doc), serialize(replayRecord(baseJson, txns, fx.dir, opts).doc));
});

test("a tail applied under a classification from the WHOLE log is not withheld", () => {
  // The exact failure that stopped the first implementation, as a regression test. Classify over
  // everything, apply only the later half: the chain is trusted, so nothing is withheld for want
  // of a founding self-grant.
  const fx = signedSealedRecord();
  const { baseJson, txns } = readDir(fx.dir);
  if (txns.length < 2) return; // a birth alone has no tail to speak of
  const opts = { keysRoot: fx.keysRoot };
  const cls = classifyRecord(txns);
  const head = txns.slice(0, 1), tail = txns.slice(1);
  const viaHalves = applyFrom(
    serialize(applyFrom(baseJson, head, cls, txns, fx.dir, opts).doc), tail, cls, txns, fx.dir, opts,
  );
  assert.equal(serialize(viaHalves.doc), serialize(replayRecord(baseJson, txns, fx.dir, opts).doc));
});
