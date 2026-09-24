import { test } from "node:test";
import assert from "node:assert/strict";
import { serialize } from "@zettel/model";
import { classifyRecord, parseAnyTxn, sameDocument } from "@zettel/collaboration";
import { readDir } from "../src/doc-io.ts";
import { replayRecord, applyFrom } from "../src/read-record.ts";
import { signedClearRecord, unsignedRecord, type Fixture } from "./signed-fixtures.ts";

/**
 * SNAPSHOT-PLUS-TAIL IS THE SAME DOCUMENT AS A FULL REPLAY, under a causally closed prefix.
 *
 * Run against fixtures that carry a real history and a deliberate causal inversion, because the
 * version of this property that passed against a one-transaction unsigned fixture was worthless.
 *
 * `sameDocument`, never `serialize(a) === serialize(b)`: a byte gate answers a stricter question
 * and once sent a day of hunting after `meki` differed only in run grouping. Row 173 has since
 * made serialization canonical, so both are asserted here — but `sameDocument` is the one that
 * decides, and the byte assertion is a check on row 173 rather than on the snapshot.
 *
 * SEALED RECORDS ARE ABSENT ON PURPOSE. A sealed record's base is ciphertext, so handing a clear
 * `serialize(mid)` back as a base is refused at runtime — "sealed record has a clear base.json".
 * Testing the sealed case needs the snapshot store to seal the base, which is Task 4. Until then
 * the shape every real record actually has is UNPROVEN, and this file says so rather than implying
 * coverage it does not have.
 */
const causalKey = (f: { json: string }) => {
  const e = parseAnyTxn(f.json) as { seq: number; agent: string; range: string };
  return { seq: e.seq, agent: e.agent, counter: Number(e.range.split("-")[0]) };
};
const causal = (a: { json: string }, b: { json: string }): number => {
  const x = causalKey(a), y = causalKey(b);
  return x.seq !== y.seq ? x.seq - y.seq : x.agent < y.agent ? -1 : x.agent > y.agent ? 1 : x.counter - y.counter;
};

const checkAtEveryCut = (fx: Fixture): void => {
  const { baseJson, txns } = readDir(fx.dir);
  const opts = { keysRoot: fx.keysRoot, warn: () => {}, onSkips: () => {}, onQuarantine: () => {} } as never;
  const cls = classifyRecord(txns);
  const ordered = [...txns].sort(causal);
  const full = replayRecord(baseJson, txns, fx.dir, opts).doc;

  // EVERY cut, not one: a single midpoint can pass by luck, and the fixture's inversion sits at a
  // particular place. Every causally closed prefix must reconstruct the same document.
  for (let cut = 0; cut <= ordered.length; cut++) {
    const mid = applyFrom(baseJson, ordered.slice(0, cut), cls, txns, fx.dir, opts).doc;
    const viaSnapshot = applyFrom(serialize(mid), ordered.slice(cut), cls, txns, fx.dir, opts).doc;
    const reason = sameDocument(viaSnapshot, full);
    assert.equal(reason, null, `${fx.regime} fixture, cut at ${cut}/${ordered.length}: ${reason}`);
  }
};

test("the fixtures actually carry the inversion this property is about", () => {
  for (const fx of [signedClearRecord(), unsignedRecord()]) {
    assert.equal(fx.inversions, 1, `${fx.regime}: fixture must carry a causal inversion`);
    assert.ok(readDir(fx.dir).txns.length >= 8, `${fx.regime}: fixture must carry a real history`);
  }
});

test("signed clear: snapshot plus tail is the same document at every causal cut", () => {
  checkAtEveryCut(signedClearRecord());
});

test("unsigned: snapshot plus tail is the same document at every causal cut", () => {
  checkAtEveryCut(unsignedRecord());
});

test("row 173 holds here too: same document implies identical bytes", () => {
  const fx = signedClearRecord();
  const { baseJson, txns } = readDir(fx.dir);
  const opts = { keysRoot: fx.keysRoot, warn: () => {}, onSkips: () => {}, onQuarantine: () => {} } as never;
  const cls = classifyRecord(txns);
  const ordered = [...txns].sort(causal);
  const cut = Math.floor(ordered.length / 2);
  const full = replayRecord(baseJson, txns, fx.dir, opts).doc;
  const mid = applyFrom(baseJson, ordered.slice(0, cut), cls, txns, fx.dir, opts).doc;
  const viaSnapshot = applyFrom(serialize(mid), ordered.slice(cut), cls, txns, fx.dir, opts).doc;
  assert.equal(sameDocument(viaSnapshot, full), null);
  assert.equal(serialize(viaSnapshot), serialize(full), "canonical serialization must agree with sameDocument");
});
