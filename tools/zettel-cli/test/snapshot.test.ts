import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRecord, sameDocument, orderKeyOf, parseAnyTxn, type TxnFile } from "@zettel/collaboration";
import { compareOrder } from "@zettel/editor-core";
import { readDir } from "../src/doc-io.ts";
import { replayRecord, applyFrom } from "../src/read-record.ts";
import { buildSnapshot, tailOf, absorbedOnDisk, highKeyOf, lateArrival, epochTipsOf } from "../src/snapshot.ts";
import { signedSealedRecord, signedClearRecord, unsignedRecord } from "./signed-fixtures.ts";
import { causalPrefix, nameOrderPrefix } from "./helpers/record-reading.ts";

test("snapshot plus tail equals full replay", () => {
  const fx = signedClearRecord();
  const { baseJson, txns } = readDir(fx.dir);
  const opts = { keysRoot: fx.keysRoot };
  const full = replayRecord(baseJson, txns, fx.dir, opts).doc;

  const snap = buildSnapshot(baseJson, causalPrefix(txns, 3), fx.dir, opts)!;
  assert.notEqual(snap, null, "the fixture must be snapshottable by this reader");

  // VALIDATE OVER THE LOG, APPLY THE TAIL. `replayRecord(snap.baseJson, tail, ...)` would classify
  // the TAIL, find no founding self-grant and withhold everything — the 827-withheld failure.
  const cls = classifyRecord(txns);
  const viaSnapshot = applyFrom(snap.baseJson, tailOf(snap, txns), cls, txns, fx.dir, opts).doc;

  // `sameDocument`, never serialized bytes: a full replay's encoding is order-dependent even when
  // its document is not. Bytes are row 173's gate, not this one.
  assert.equal(sameDocument(viaSnapshot, full), null);
});

test("the fixture's name order really does diverge from its causal order", () => {
  // NON-VACUITY for everything below. If these two agreed, every test here would pass while
  // measuring nothing — which is precisely how the original experiment fooled itself.
  const fx = signedClearRecord();
  const { txns } = readDir(fx.dir);
  assert.ok(fx.inversions > 0, "fixture claims no inversions");
  assert.notDeepEqual(
    nameOrderPrefix(txns, 3).map((t) => t.name),
    causalPrefix(txns, 3).map((t) => t.name),
  );
});

test("a name-order prefix that is not a causal prefix is refused, not snapshotted", () => {
  const fx = signedClearRecord();
  const { baseJson, txns } = readDir(fx.dir);
  const opts = { keysRoot: fx.keysRoot };
  const byName = nameOrderPrefix(txns, 3);
  const snap = buildSnapshot(baseJson, byName, fx.dir, opts);
  // Either it refuses outright, or what it built must not claim to lead its own tail: a set that
  // looks like a prefix by name can absorb an effect whose cause it does not carry.
  if (snap !== null) assert.notEqual(lateArrival(snap, txns), null,
    "a name-order prefix absorbed a later transaction while leaving an earlier one in the tail, and nothing noticed");
});

test("the tail is chosen by identity, not filename order", () => {
  const fx = signedClearRecord();
  const { baseJson, txns } = readDir(fx.dir);
  const opts = { keysRoot: fx.keysRoot };
  const head = causalPrefix(txns, 2);
  const snap = buildSnapshot(baseJson, head, fx.dir, opts)!;
  const tail = tailOf(snap, txns);
  assert.equal(tail.length + head.length, txns.length);
  assert.equal(tail.some((t) => head.some((h) => h.name === t.name)), false);
  assert.equal(absorbedOnDisk(snap, txns).length, head.length);
});

test("an empty absorbed set is a full replay, and carries no high key", () => {
  const fx = signedClearRecord();
  const { baseJson, txns } = readDir(fx.dir);
  const snap = buildSnapshot(baseJson, [], fx.dir, { keysRoot: fx.keysRoot })!;
  assert.equal(tailOf(snap, txns).length, txns.length);
  // Said in the TYPE, not by a sentinel: an empty snapshot has no high-water mark, so the rewind
  // rule cannot fire. A sentinel would eventually be compared as if it were a key.
  assert.equal(snap.highKey, null);
  assert.equal(lateArrival(snap, txns), null);
});

test("a replay that could not open every sealed transaction builds NO snapshot", () => {
  // No keysRoot: the reader cannot open the sealed content, so identities are known and content is
  // not. Absorbing them would be undetectable later — identity and digest both match, because both
  // come from clear fields this reader could read all along.
  const fx = signedSealedRecord();
  const { baseJson, txns } = readDir(fx.dir);
  assert.throws(() => buildSnapshot(baseJson, txns, fx.dir, {}),
    /sealed|no key/i, "a sealed record with no key must refuse loudly, not snapshot quietly");
});

test("epoch is the record's fold, not the newest envelope's field", () => {
  const fx = signedClearRecord();
  const { txns } = readDir(fx.dir);
  const tips = epochTipsOf(txns);
  assert.ok(tips === null || Array.isArray(tips));
  if (tips !== null) assert.deepEqual([...tips].sort(), tips, "tips must be a sorted set");
});

test("a transaction that arrives BELOW the absorbed high key rewinds the snapshot", () => {
  // THE WHOLE RULE IN ONE TEST, on the fixture's own causal inversion. Build from a causal prefix
  // that stops before the held-back write; that laggard is then unabsorbed AND causally below what
  // was absorbed, which is exactly the Store's rewind made durable.
  const fx = signedClearRecord();
  const { baseJson, txns } = readDir(fx.dir);
  const opts = { keysRoot: fx.keysRoot };
  const causal = [...txns].sort((a, b) =>
    compareOrder(orderKeyOf(parseAnyTxn(a.json)), orderKeyOf(parseAnyTxn(b.json))));

  // Absorb everything EXCEPT one transaction from the middle of causal order. The ones after it
  // are absorbed, so the snapshot's high key sits above the one left out.
  const held = causal[causal.length - 2]!;
  const absorbed = causal.filter((t) => t.name !== held.name);
  const snap = buildSnapshot(baseJson, absorbed, fx.dir, opts)!;

  const behind = lateArrival(snap, txns);
  assert.notEqual(behind, null, "the held-back transaction is below the high key and must rewind");
  assert.equal(behind!.name, held.name);

  // And the high key really is above it, rather than the test having proved something weaker.
  assert.equal(compareOrder(orderKeyOf(parseAnyTxn(held.json)), snap.highKey!) < 0, true);
});

test("the high key is stored as three fields, never as a string", () => {
  // Row 171 does not get a sequel inside the cache built to honour it: a joined string invites a
  // later reader to compare it lexicographically, where "10" sorts below "5".
  const fx = signedClearRecord();
  const { baseJson, txns } = readDir(fx.dir);
  const snap = buildSnapshot(baseJson, causalPrefix(txns, 3), fx.dir, { keysRoot: fx.keysRoot })!;
  assert.equal(typeof snap.highKey, "object");
  assert.equal(typeof snap.highKey!.seq, "number");
  assert.equal(typeof snap.highKey!.agent, "string");
  assert.equal(typeof snap.highKey!.counter, "number");
  assert.deepEqual(snap.highKey, highKeyOf(causalPrefix(txns, 3)));
});

test("two transactions claiming one place in the order are refused, not ranked", () => {
  // EQUALITY IS A DEFECT, NOT A TIE. An unabsorbed transaction cannot legitimately carry an
  // absorbed one's key: identity is unique and the Lamport clock advances per transaction. It is
  // constructible here because identity is {agent, range} while the causal key takes the range's
  // START -- so "5-7" and "5-9" are two different transactions at one key. Real records do not do
  // this; if one ever does, picking a side would turn a broken log into a plausible document.
  const fx = signedClearRecord();
  const { baseJson, txns } = readDir(fx.dir);
  const opts = { keysRoot: fx.keysRoot };
  const snap = buildSnapshot(baseJson, causalPrefix(txns, 2), fx.dir, opts)!;
  const hi = snap.highKey!;

  const twin: TxnFile = {
    name: `${hi.agent}.${hi.counter}-999.json`,
    json: JSON.stringify({ ...JSON.parse(txns[0]!.json), agent: hi.agent, seq: hi.seq, range: `${hi.counter}-999` }),
  };
  assert.equal(compareOrder(orderKeyOf(parseAnyTxn(twin.json)), hi), 0, "fixture must really tie");

  assert.throws(() => lateArrival(snap, [...txns, twin]),
    /one place in the causal order|refusing rather than choosing/);
});

test("an UNSIGNED record is refused, not thrown at", () => {
  // The digest is over each envelope's `sig`, and an unsigned record has none. That is a refusal
  // -- the contract is `Snapshot | null` -- not an exception: an unsigned record is a legitimate
  // record. Before this, buildSnapshot threw "has no sig; cannot fingerprint it" from inside
  // sigDigestOf, which no caller of a `| null` API would think to catch.
  const fx = unsignedRecord();
  const { baseJson, txns } = readDir(fx.dir);
  assert.equal(buildSnapshot(baseJson, txns, fx.dir, { keysRoot: fx.keysRoot }), null);
});

/**
 * THE SHAPE EVERY REAL RECORD HAS.
 *
 * Every other test that applies a tail onto a snapshot base uses a CLEAR fixture, and all three
 * sealed tests exercise paths where the snapshot is DISCARDED (no key, failed authentication,
 * retired epoch). So the happy path was never run on a sealed record — and it did not work: a
 * snapshot's base is plaintext by construction (`serialize(doc)`), while `loadDoc` requires a
 * sealed record's base to be a sealed envelope, so `applyFrom` threw
 * `doc-dir: sealed record has a clear base.json`.
 *
 * Found by measuring, not by reading: the probe for N refused every one of the 36 signed records
 * in `~/.local/share/zettel/held`. A feature inert on every record that matters, under a suite
 * that was green.
 */
test("a SEALED record's snapshot plus tail equals its full replay", () => {
  const fx = signedSealedRecord();
  const { baseJson, txns } = readDir(fx.dir);
  const opts = { keysRoot: fx.keysRoot };
  const full = replayRecord(baseJson, txns, fx.dir, opts).doc;

  const snap = buildSnapshot(baseJson, causalPrefix(txns, 3), fx.dir, opts);
  assert.notEqual(snap, null, "a sealed record must be snapshottable");

  const cls = classifyRecord(txns);
  const viaSnapshot = applyFrom(snap!.baseJson, tailOf(snap!, txns), cls, txns, fx.dir, opts, true).doc;

  assert.equal(sameDocument(viaSnapshot, full), null);
});
