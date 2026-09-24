import { test } from "node:test";
import assert from "node:assert/strict";
import { serialize } from "@zettel/model";
import { classifyRecord, parseAnyTxn } from "@zettel/collaboration";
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
  // of a founding self-grant. On a CLEAR record, because a sealed one cannot take a clear base --
  // see the next test, which pins that refusal until Task 4 seals the snapshot's base.
  const fx = signedClearRecord();
  const { baseJson, txns } = readDir(fx.dir);
  if (txns.length < 2) return;
  const opts = { keysRoot: fx.keysRoot };
  const cls = classifyRecord(txns);
  // CAUSALLY ORDERED BEFORE SLICING. `readDir` hands back FILENAME order, and this fixture carries
  // a deliberate causal inversion — so `txns.slice(0, 1)` is not a causally closed prefix, and the
  // tail's ops would reference anchors the head never created. The fixture caught this exact
  // mistake being made here, which is precisely why it was built to contain one.
  const ordered = [...txns].sort((x, y) => {
    const a = parseAnyTxn(x.json) as { seq: number; agent: string };
    const b = parseAnyTxn(y.json) as { seq: number; agent: string };
    return a.seq !== b.seq ? a.seq - b.seq : a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : 0;
  });
  const head = ordered.slice(0, 1), tail = ordered.slice(1);
  const viaHalves = applyFrom(
    serialize(applyFrom(baseJson, head, cls, txns, fx.dir, opts).doc), tail, cls, txns, fx.dir, opts,
  );
  assert.equal(serialize(viaHalves.doc), serialize(replayRecord(baseJson, txns, fx.dir, opts).doc));
});

test("a SEALED record refuses a clear base -- the Task 4 dependency, pinned", () => {
  // Not a limitation of applyFrom: `loadDoc` correctly refuses to read a sealed record from a
  // plaintext base. It is why the sealed case -- the shape every real record has -- is UNPROVEN
  // until the snapshot store seals the base it hands back (Task 4, spec Pin 6).
  //
  // WHEN TASK 4 LANDS, THIS TEST STARTS FAILING. That is the intended signal: delete it and prove
  // the sealed case for real, rather than discovering months later that nobody ever did.
  const fx = signedSealedRecord();
  const { baseJson, txns } = readDir(fx.dir);
  const opts = { keysRoot: fx.keysRoot };
  const cls = classifyRecord(txns);
  const mid = applyFrom(baseJson, txns.slice(0, 1), cls, txns, fx.dir, opts).doc;
  assert.throws(
    () => applyFrom(serialize(mid), txns.slice(1), cls, txns, fx.dir, opts),
    /sealed record has a clear base/,
  );
});
