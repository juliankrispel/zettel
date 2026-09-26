import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { stripComments } from "../../../scripts/whole-record-scan.ts";
import { join } from "node:path";
import {
  classifyRecord, sameDocument, sealContent, orderKeyOf, parseAnyTxn, type TxnFile,
} from "@zettel/collaboration";
import { compareOrder } from "@zettel/editor-core";
import { replayRecord } from "../src/read-record.ts";
import { buildSnapshot, snapshotFrom } from "../src/snapshot.ts";
import { snapshotPathFor, writeSnapshot } from "../src/snapshot-store.ts";
import { openRecord, REBUILD_AFTER } from "../src/open-record.ts";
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

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, true, out.reason ?? "no reason given");
  assert.equal(out.reason, null);
  assert.equal(sameDocument(out.doc, fromTheLog(fx)), null);
  assert.ok(existsSync(snapshotPathFor(fx.dir, stateRoot)), "a good snapshot must survive its use");
});

test("with no snapshot at all, the log is read and the reader says so", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "open-record-none");

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });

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

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });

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

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });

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

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });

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

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });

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

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, false);
  assert.match(out.reason ?? "", /counter collision/i);
  assert.match(out.reason ?? "", /log/i, "the reason must name the LOG, not the cache");
  assert.equal(existsSync(snapshotPathFor(fx.dir, stateRoot)), false);
  // NOT AN ERROR. The record opens; the collision is reported in words.
  assert.ok(out.doc !== null && out.doc !== undefined);
});

/**
 * THE FALLBACK SUITE — every way a snapshot can be untrustworthy, proved at the READER.
 *
 * The store's own tests prove `readSnapshot` answers null for these. That is not the same claim:
 * null is only useful if the reader above turns it into the log's document rather than an error.
 * Each case below therefore asserts three things — which path ran, what the reader SAID, and that
 * the document equals a full replay taken after the sabotage.
 *
 * Asserting the reason is what the plan asked for as "read every failure and confirm it fails
 * because of the sabotage, not a broken fixture". Written as an assertion, it keeps holding after
 * the day someone reads it once.
 */

test("a corrupt snapshot file falls back to the log", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "open-record-corrupt");
  writeGood(fx, stateRoot, 3);
  writeFileSync(snapshotPathFor(fx.dir, stateRoot), "{not json", "utf8");

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, false, "must NOT have trusted the snapshot");
  assert.match(out.reason ?? "", /no usable snapshot/i);
  assert.equal(sameDocument(out.doc, fromTheLog(fx)), null);
});

test("a snapshot from a store version this build does not know falls back", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "open-record-version");
  writeGood(fx, stateRoot, 3);
  const path = snapshotPathFor(fx.dir, stateRoot);
  const stored = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, JSON.stringify({ ...stored, store: 99 }), "utf8");

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, false);
  assert.match(out.reason ?? "", /no usable snapshot/i);
  assert.equal(sameDocument(out.doc, fromTheLog(fx)), null);
});

test("a snapshot built under a retired epoch falls back", (t) => {
  const fx = signedSealedRecord();
  const stateRoot = tmpDirFor(t, "open-record-epoch");
  writeGood(fx, stateRoot, 3);

  // `epochTips`, a sorted tip SET — not `epoch`. The plan's snippet set a field that does not
  // exist, which leaves the real one valid and passes while proving nothing (audit row 4). So
  // assert the field is there before moving it.
  const path = snapshotPathFor(fx.dir, stateRoot);
  const before = (JSON.parse(readFileSync(path, "utf8")) as { snapshot: { epochTips: string[] } }).snapshot.epochTips;
  assert.ok(Array.isArray(before) && before.length > 0, "fixture has no epoch tips to retire");
  tamper(path, (s) => ({ ...s, epochTips: ["epoch-that-never-was"] }));

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, false);
  assert.match(out.reason ?? "", /no usable snapshot/i);
  assert.equal(sameDocument(out.doc, fromTheLog(fx)), null);
});

/**
 * DISAGREEMENT — the failure identity can never see, forged on DISK rather than in the snapshot.
 *
 * The digest test above tampers the snapshot's stored digest, which proves the comparison runs.
 * This proves the thing the comparison is FOR: a transaction whose bytes changed while its
 * `{agent, range}` did not. The snapshot still names it, it is still on disk, the high key is
 * unchanged — and only the signature fingerprint disagrees. The log wins (Pin 4), and nothing in
 * `txns/` is touched on the way: a cache may delete itself, never a record.
 */
test("disagreement: same identity, different bytes, the log wins and keeps every transaction", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "open-record-disagree");
  const { txns } = reading(fx);
  writeGood(fx, stateRoot, 3);

  // NOT the causally first transaction: that is the FOUNDING SELF-GRANT, and breaking its
  // signature destroys the record's whole classification, so the epoch fold moves and
  // `readSnapshot` retires the snapshot before the digest is ever compared — the reason read
  // "no usable snapshot". The victim must be an ordinary absorbed edit.
  const victim = causalPrefix(txns, 3)[2]!;
  const before = readdirSync(join(fx.dir, "txns")).sort();
  const env = JSON.parse(victim.json) as { sig: string };
  assert.equal(typeof env.sig, "string", "the digest is over `sig`; a fixture without one proves nothing");
  const flipped = env.sig[0] === "A" ? `B${env.sig.slice(1)}` : `A${env.sig.slice(1)}`;
  writeFileSync(join(fx.dir, "txns", victim.name), JSON.stringify({ ...env, sig: flipped }), "utf8");

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, false);
  assert.match(out.reason ?? "", /fingerprint/i, "the reason must name the digest, not staleness");
  assert.equal(existsSync(snapshotPathFor(fx.dir, stateRoot)), false, "the cache must drop itself");
  assert.deepEqual(readdirSync(join(fx.dir, "txns")).sort(), before, "the record lost a transaction");
  assert.equal(sameDocument(out.doc, fromTheLog(fx)), null);
});

/**
 * THE READER, ON THE SHAPE EVERY REAL RECORD HAS.
 *
 * `a good snapshot is used` above uses a CLEAR fixture, and every sealed test in this file
 * exercises a path where the snapshot is DISCARDED. So nothing proved that `openRecord` can
 * actually USE a snapshot on a sealed record — and until `basePlaintext` it could not: the base a
 * snapshot carries is `serialize(doc)`, and `loadDoc` demanded a sealed envelope.
 *
 * This is the assertion that would have failed. `usedSnapshot` is what makes it an assertion
 * rather than a coincidence: without it the test passes on the fallback path, which is exactly how
 * the gap survived.
 */
test("a SEALED record opens through its snapshot, not merely to the right document", (t) => {
  const fx = signedSealedRecord();
  const stateRoot = tmpDirFor(t, "open-record-sealed-happy");
  writeGood(fx, stateRoot, 3);

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, true, out.reason ?? "no reason given");
  assert.equal(out.reason, null);
  assert.equal(sameDocument(out.doc, fromTheLog(fx)), null);
});

/**
 * ONE CLASSIFICATION PER OPEN.
 *
 * `classifyRecord` verifies the whole signature chain — 316ms of Guru Board's 1176ms, measured
 * 2026-09-25. A snapshot shortens application and never validation, so one is unavoidable; a
 * second is pure loss, and a second is very easy to write, because `const cls = classifyRecord(…)`
 * inside the try block SHADOWS the outer one perfectly legally. It type-checks, every test passes,
 * and the open costs twice the floor. That is exactly what happened: it survived until a phase
 * measurement refused to add up (steps 586ms, function 910ms).
 *
 * A source gate, not a behavioural one, because ESM gives no seam to count calls through. It
 * strips comments first — the prose above says `classifyRecord` several times, and a naive grep
 * would count those and pass while the code had five.
 */
test("openRecord classifies the record exactly once", () => {
  const src = stripComments(readFileSync(new URL("../src/open-record.ts", import.meta.url), "utf8"));
  const calls = src.match(/\bclassifyRecord\s*\(/g) ?? [];
  assert.equal(calls.length, 1,
    `open-record.ts calls classifyRecord ${calls.length} time(s); exactly one is correct. A second `
    + `is usually a shadowing 'const cls' inside the snapshot branch — pass the outer one down.`);

  // NON-VACUITY: the stripper must not simply be deleting everything.
  assert.ok(src.includes("openRecord"), "stripComments removed the code, so the count means nothing");
  assert.ok(!src.includes("shadows it perfectly legally"), "comments were not stripped");
});

/**
 * THE REBUILD TRIGGER.
 *
 * Not wall-clock age — a record nobody writes to never needs rebuilding. Not explicit-only —
 * nobody runs maintenance verbs, so the prize would sit unclaimed. After any successful open
 * whose TAIL exceeded `REBUILD_AFTER`, including a full replay with no snapshot, where the tail
 * is the whole log.
 *
 * The fixtures here are small, so these tests drive the boundary by moving `REBUILD_AFTER`'s
 * comparison rather than by minting hundreds of transactions: `openRecord` is called on a record
 * whose log is longer and shorter than a threshold passed in. Since the constant is not injectable,
 * the two cases are expressed with the fixture's real length against the real constant.
 */

test("a cold open of a short record writes NO snapshot", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "open-record-nobuild");
  const { txns } = reading(fx);
  assert.ok(txns.length <= REBUILD_AFTER,
    `fixture has ${txns.length} txns, which is above the threshold — this test proves nothing`);

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });

  assert.equal(out.usedSnapshot, false);
  assert.equal(existsSync(snapshotPathFor(fx.dir, stateRoot)), false,
    "a short log was cached, so every trivial read now pays a write");
});

test("a rebuilt snapshot produces the same document the log does", (t) => {
  // The property that matters about any rebuild, whatever triggers it. Driven through
  // `snapshotFrom` directly — the same function the trigger calls — because the fixtures are
  // deliberately small and a 129-transaction fixture would test the constant, not the mechanism.
  const fx = signedSealedRecord();
  const stateRoot = tmpDirFor(t, "open-record-rebuild");
  const { baseJson, txns, cls, opts } = reading(fx);
  const replayed = replayRecord(baseJson, txns, fx.dir, opts);

  const fresh = snapshotFrom(replayed.doc, txns, {
    sealedAbsent: replayed.sealedAbsent, quarantined: [], skips: [],
  }, cls);
  assert.notEqual(fresh, null, "a fully-resolved sealed reading must be snapshottable");
  writeSnapshot(fx.dir, stateRoot, fresh!, txns, opts);

  const out = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot });
  assert.equal(out.usedSnapshot, true, out.reason ?? "");
  assert.equal(sameDocument(out.doc, fromTheLog(fx)), null);
});

test("snapshotFrom and buildSnapshot agree — the replay is the only difference", () => {
  // `buildSnapshot` is `snapshotFrom` plus the replay that produces the doc. If they ever
  // disagreed, the trigger would be writing a different cache from the one the tests exercise.
  const fx = signedSealedRecord();
  const { baseJson, txns, cls, opts } = reading(fx);
  const replayed = replayRecord(baseJson, txns, fx.dir, opts);

  const viaBuild = buildSnapshot(baseJson, txns, fx.dir, opts);
  const viaFrom = snapshotFrom(replayed.doc, txns, {
    sealedAbsent: replayed.sealedAbsent, quarantined: [], skips: [],
  }, cls);

  assert.notEqual(viaBuild, null);
  assert.deepEqual(viaFrom, viaBuild);
});

test("an unresolved reading is never cached, however long its tail", () => {
  // The one failure "the log wins" cannot catch: absorbing a transaction whose content was never
  // applied records its IDENTITY while dropping its EFFECT, and a later reader skips it as
  // already absorbed because identity and digest both match.
  const fx = signedClearRecord();
  const { baseJson, txns, cls, opts } = reading(fx);
  const replayed = replayRecord(baseJson, txns, fx.dir, opts);

  assert.equal(snapshotFrom(replayed.doc, txns, {
    sealedAbsent: [], quarantined: [], skips: [{ code: "unregistered-island-type", detail: "x", file: "f.json" }],
  }, cls), null, "a reading with a skipped op was cached");

  assert.equal(snapshotFrom(replayed.doc, txns, {
    sealedAbsent: [], quarantined: [{ name: "f.json", reason: "bad" }], skips: [],
  }, cls), null, "a reading with a quarantined file was cached");

  // NON-VACUITY: with nothing unresolved, the same call DOES produce a snapshot.
  assert.notEqual(snapshotFrom(replayed.doc, txns, {
    sealedAbsent: replayed.sealedAbsent, quarantined: [], skips: [],
  }, cls), null);
});

test("a cold open whose tail exceeds the threshold WRITES a snapshot, and the next open uses it", (t) => {
  const fx = signedSealedRecord();
  const stateRoot = tmpDirFor(t, "open-record-trigger");
  const { txns } = reading(fx);
  // Below the fixture's length, so the whole-log tail of a cold open clears it. The production
  // constant is 128 and every fixture here is shorter — see `rebuildAfter`'s note.
  const rebuildAfter = Math.max(1, txns.length - 2);

  const first = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot, rebuildAfter });
  assert.equal(first.usedSnapshot, false, "the first open has no cache to use");
  assert.ok(existsSync(snapshotPathFor(fx.dir, stateRoot)),
    "a cold open of a long log left no snapshot behind, so the next one pays in full again");

  const second = openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot, rebuildAfter });
  assert.equal(second.usedSnapshot, true, second.reason ?? "no reason given");
  assert.equal(sameDocument(second.doc, first.doc), null, "the cached open disagrees with the log");
  assert.equal(sameDocument(second.doc, fromTheLog(fx)), null);
});

test("the threshold is a floor, not a suggestion: a tail exactly at it does not rebuild", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "open-record-threshold");
  const { txns } = reading(fx);

  openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot, rebuildAfter: txns.length });
  assert.equal(existsSync(snapshotPathFor(fx.dir, stateRoot)), false, "exactly at the threshold must not rebuild");

  openRecord(fx.dir, { stateRoot, keysRoot: fx.keysRoot, rebuildAfter: txns.length - 1 });
  assert.ok(existsSync(snapshotPathFor(fx.dir, stateRoot)), "one above the threshold must rebuild");
});

/**
 * THE WIRING, not just the rule.
 *
 * `an unresolved reading is never cached` above calls `snapshotFrom` directly, so it proves the
 * RULE and says nothing about whether `openRecord` actually hands it the reading's real
 * unresolved set. It does not: replacing that argument with an empty one passed all nineteen
 * tests. This is the test that fails when the wire is cut.
 *
 * The unresolved element is a quarantined transaction — one byte of a non-founding signature —
 * because that is the cheapest defect a real reading can carry while still producing a document.
 */
test("a cold open that quarantined a transaction leaves NO snapshot behind", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "open-record-unresolved");
  const { txns } = reading(fx);

  const victim = causalPrefix(txns, 3)[2]!; // never the founding self-grant
  const env = JSON.parse(victim.json) as { sig: string };
  const flipped = env.sig[0] === "A" ? `B${env.sig.slice(1)}` : `A${env.sig.slice(1)}`;
  writeFileSync(join(fx.dir, "txns", victim.name), JSON.stringify({ ...env, sig: flipped }), "utf8");

  const seen: unknown[] = [];
  const out = openRecord(fx.dir, {
    stateRoot,
    keysRoot: fx.keysRoot, rebuildAfter: 1, onQuarantine: (bad) => seen.push(...bad),
  });

  // NON-VACUITY: the sabotage must actually have produced an unresolved reading, and the tail
  // must actually have cleared the threshold. Without both, "no snapshot" proves nothing.
  assert.ok(seen.length > 0, "the corrupted signature did not quarantine; this test is vacuous");
  assert.ok(txns.length > 1, "the tail must exceed rebuildAfter");
  assert.equal(out.usedSnapshot, false);

  assert.equal(existsSync(snapshotPathFor(fx.dir, stateRoot)), false,
    "a reading that quarantined a transaction was cached — its identity is recorded as absorbed "
    + "while its effect is missing, and no later reader can ever see that");
});
