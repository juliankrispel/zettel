import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyRecord, sameDocument, sealContent, orderKeyOf, parseAnyTxn, type TxnFile,
} from "@zettel/collaboration";
import { compareOrder } from "@zettel/editor-core";
import { replayRecord } from "../src/read-record.ts";
import { buildSnapshot } from "../src/snapshot.ts";
import { snapshotPathFor, writeSnapshot } from "../src/snapshot-store.ts";
import { openRecord } from "../src/open-record.ts";
import { heldEpochsFor, seatsWithKeys } from "../src/epoch-keys.ts";
import { signedSealedRecord, signedClearRecord } from "./signed-fixtures.ts";
import { reading, causalPrefix } from "./helpers/record-reading.ts";
import { tmpDirFor } from "../../../scripts/test-tmp-dir.ts";

/**
 * THE CACHE MAY NEVER MAKE A RECORD LESS OPENABLE THAN IT WAS WITHOUT ONE.
 *
 * Every test here ends the same way — the log's document comes back — and differs only in what was
 * wrong with the snapshot and what the reader said about it. `usedSnapshot` is asserted in every
 * one, because a fallback test that cannot tell the two paths apart passes when the snapshot is
 * silently never used, which would hide the whole feature failing closed.
 */

/** The record's document, read the long way. What every fallback must equal. */
const fromTheLog = (fx: { dir: string; keysRoot: string }) => {
  const { baseJson, txns, opts } = reading(fx);
  return replayRecord(baseJson, txns, fx.dir, opts).doc;
};

/** Rewrite the stored snapshot's own fields — the only way to forge a disagreement that the
 *  builder would never produce. */
const tamper = (path: string, edit: (s: Record<string, unknown>) => Record<string, unknown>): void => {
  const stored = JSON.parse(readFileSync(path, "utf8")) as { snapshot: Record<string, unknown> };
  writeFileSync(path, JSON.stringify({ ...stored, snapshot: edit(stored.snapshot) }), "utf8");
};

/** A snapshot over the first `n` transactions in causal order, written to `stateRoot`. */
const writeGood = (fx: { dir: string; keysRoot: string }, stateRoot: string, n: number): void => {
  const { baseJson, txns, opts } = reading(fx);
  const snap = buildSnapshot(baseJson, causalPrefix(txns, n), fx.dir, opts);
  assert.notEqual(snap, null, "the fixture must be snapshottable by this reader");
  writeSnapshot(fx.dir, stateRoot, snap!, txns, opts);
};

test("a good snapshot is used, and its document matches a full replay", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "open-record-good");
  writeGood(fx, stateRoot, 3);

  const out = openRecord(fx.dir, stateRoot, { keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, true, out.reason ?? "no reason given");
  assert.equal(out.reason, null);
  assert.equal(sameDocument(out.doc, fromTheLog(fx)), null);
  assert.ok(existsSync(snapshotPathFor(fx.dir, stateRoot)), "a good snapshot must survive its use");
});

test("with no snapshot at all, the log is read and the reader says so", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "open-record-none");

  const out = openRecord(fx.dir, stateRoot, { keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, false);
  assert.match(out.reason ?? "", /no usable snapshot/i);
  assert.equal(sameDocument(out.doc, fromTheLog(fx)), null);
});

/**
 * THE THREE CHECKS, EACH PROVED SUFFICIENT ALONE.
 *
 * They run cheapest first — high key, then absorbed-set membership, then digest — and all three
 * must pass. Each test below breaks exactly one and leaves the other two satisfied, so no later
 * check can be silently carrying an earlier one: if membership were doing the digest's work, the
 * digest test would pass with the digest check deleted.
 */

test("the high key alone drops the snapshot: a transaction sits below it", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "open-record-highkey");
  writeGood(fx, stateRoot, 3);

  // RAISE THE CLAIMED HIGH-WATER MARK, do not forge a transaction. An earlier version of this test
  // wrote a low-keyed file into `txns/` and proved nothing: a forged transaction changes the
  // record's epoch fold, so `readSnapshot` retired the snapshot before the high-key check ever ran
  // and the reason read "no usable snapshot". Tampering the snapshot's own field leaves membership,
  // digest and epoch tips all exactly as the builder wrote them, so this is the high key ALONE.
  tamper(snapshotPathFor(fx.dir, stateRoot), (s) => ({
    ...s, highKey: { ...(s.highKey as Record<string, unknown>), seq: 9999 },
  }));

  const out = openRecord(fx.dir, stateRoot, { keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, false);
  assert.match(out.reason ?? "", /high-water mark/i);
  assert.equal(existsSync(snapshotPathFor(fx.dir, stateRoot)), false, "the snapshot must be dropped");
  assert.equal(sameDocument(out.doc, fromTheLog(fx)), null);
});

test("membership alone drops the snapshot: it claims a transaction that is not on disk", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "open-record-membership");
  writeGood(fx, stateRoot, 3);

  tamper(snapshotPathFor(fx.dir, stateRoot), (s) => ({
    ...s, absorbed: [...(s.absorbed as string[]), "ghost/seat:0-0"].sort(),
  }));

  const out = openRecord(fx.dir, stateRoot, { keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, false);
  assert.match(out.reason ?? "", /on disk/i);
  assert.equal(existsSync(snapshotPathFor(fx.dir, stateRoot)), false);
  assert.equal(sameDocument(out.doc, fromTheLog(fx)), null);
});

test("the digest alone drops the snapshot: identities agree and bytes do not", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "open-record-digest");
  writeGood(fx, stateRoot, 3);

  // The one failure IDENTITY CAN NEVER SEE. Every absorbed transaction is present, under the same
  // `{agent, range}`, and the high key is unchanged — only the fingerprint disagrees.
  tamper(snapshotPathFor(fx.dir, stateRoot), (s) => ({ ...s, digest: "0".repeat(64) }));

  const out = openRecord(fx.dir, stateRoot, { keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, false);
  assert.match(out.reason ?? "", /fingerprint|digest/i);
  assert.equal(existsSync(snapshotPathFor(fx.dir, stateRoot)), false);
  assert.equal(sameDocument(out.doc, fromTheLog(fx)), null);
});

/**
 * THE SECOND LAYER OF THE MIS-NAMED SEAL.
 *
 * `snapshot-store.test.ts` proves the primitive THROWS rather than decrypting to nothing. This
 * proves what the reader does over that throw: the record still opens, from its log, with the bad
 * file gone and a reason that says authentication — so a repeat reads as a defect or an attack
 * rather than as ordinary staleness.
 */
test("a snapshot sealed under the wrong name is dropped, and the reason names authentication", (t) => {
  const fx = signedSealedRecord();
  const stateRoot = tmpDirFor(t, "open-record-authn");
  writeGood(fx, stateRoot, 3);
  const path = snapshotPathFor(fx.dir, stateRoot);

  const { txns } = reading(fx);
  const cls = classifyRecord(txns);
  assert.equal(cls.kind, "signed");
  const salt = cls.kind === "signed" ? cls.salt! : "";
  const stored = JSON.parse(readFileSync(path, "utf8")) as { base: string };
  const envelope = JSON.parse(stored.base) as { tv: number; epoch: string; enc: string };

  const seat = seatsWithKeys(cls.kind === "signed" ? cls : (() => { throw new Error("unsigned"); })(), fx.keysRoot)[0]!;
  const epochKey = heldEpochsFor(txns, seat, fx.keysRoot, () => {}).get(envelope.epoch)!;
  assert.ok(epochKey, "the fixture's own seat must hold the tip epoch's key");

  // Re-seal the SAME plaintext under a DIFFERENT name: what `sealContent` would produce if someone
  // "corrected" the store to seal under the snapshot's own path.
  const plaintext = JSON.stringify({ any: "bytes" });
  const resealed = sealContent({
    epochKey, recordSalt: salt, epochName: envelope.epoch,
    fileName: "snapshots/deadbeef.json", plaintext,
  });
  writeFileSync(path, JSON.stringify({
    ...JSON.parse(readFileSync(path, "utf8")),
    base: JSON.stringify({ ...envelope, enc: resealed }),
  }), "utf8");

  const out = openRecord(fx.dir, stateRoot, { keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, false);
  assert.match(out.reason ?? "", /authentication/i);
  assert.equal(existsSync(path), false, "a cache that fails authentication must not survive");
  assert.equal(sameDocument(out.doc, fromTheLog(fx)), null, "the record must still open, from its log");
});

/**
 * THE COLLISION, WHICH IS NOT A CACHE FAULT.
 *
 * `lateArrival` throws on equality rather than picking a side. Dropping the snapshot does not fix
 * a double-sold counter and rebuilding meets it again — and the full replay does NOT complain,
 * because `insertSorted` splices both in, ordered by arrival (`store.ts:291-303`). So this reason
 * is the only place a reader will ever hear about it.
 */
test("a counter collision is reported as a LOG defect, and the record still opens", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "open-record-collision");
  const { txns } = reading(fx);
  writeGood(fx, stateRoot, 2);

  const stored = JSON.parse(readFileSync(snapshotPathFor(fx.dir, stateRoot), "utf8")) as {
    snapshot: { highKey: { seq: number; agent: string; counter: number } };
  };
  const hi = stored.snapshot.highKey;
  // Identity is `{agent, range}` while the causal key takes the range's START, so "5-7" and "5-999"
  // are two different transactions at one key. Real records do not do this.
  const twin: TxnFile = {
    name: `${hi.agent}.${hi.counter}-999.json`,
    json: JSON.stringify({ ...JSON.parse(txns[0]!.json), agent: hi.agent, seq: hi.seq, range: `${hi.counter}-999` }),
  };
  assert.equal(compareOrder(orderKeyOf(parseAnyTxn(twin.json)), hi), 0, "the twin must really tie");
  writeFileSync(join(fx.dir, "txns", twin.name), twin.json, "utf8");

  const out = openRecord(fx.dir, stateRoot, { keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, false);
  assert.match(out.reason ?? "", /counter collision/i);
  assert.match(out.reason ?? "", /log/i, "the reason must name the LOG, not the cache");
  assert.equal(existsSync(snapshotPathFor(fx.dir, stateRoot)), false);
  // NOT AN ERROR. The record opens; the collision is reported in words.
  assert.ok(out.doc !== null && out.doc !== undefined);
});
