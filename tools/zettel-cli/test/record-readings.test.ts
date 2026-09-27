import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { materialize } from "@zettel/model";
import { dirname, join } from "node:path";
import {
  Client, classifyCountForTests, classifyRecord, mintEpochKey, sameDocument, sealContent,
  sealedHalfOf, signSealedTxnFile, txnFromJson, wrapEpochKey, type SealedAbsence, type TxnFile,
} from "@zettel/collaboration";
import { keyFor } from "../src/keystore.ts";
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

test("an appended transaction is applied onto the held document, not replayed from the base", (t) => {
  // WHAT THIS DOES AND DOES NOT CLAIM. It does NOT claim a free read: `grow` folds the chain, so
  // an append costs the SAME one `classifyRecord` a rebuild costs (measured, both regimes). The
  // fold is what makes the tail's own signatures and authorization checked at all — see
  // `appendOnly`'s "WHAT THIS NO LONGER HAS TO CHECK". What it claims is that the DOCUMENT was
  // not rebuilt: `tails` moved, `rebuilds` did not, so the base was never deserialized again and
  // nothing already absorbed was applied twice.
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "tail") });
  readings.of(fx.dir);
  const cold = readings.stats().rebuilds;
  appendToFixture(fx, "A paragraph that must appear.");

  const before = classifyCountForTests();
  const after = readings.of(fx.dir);
  const folds = classifyCountForTests() - before;

  assert.equal(readings.stats().tails, 1, "the append did not take the grow path");
  assert.equal(readings.stats().rebuilds, cold, "the append rebuilt the document from the base");
  assert.equal(folds, 1, "growing a reading must fold the chain exactly once -- no more, and never zero");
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

  const before = readings.stats();
  const after = readings.of(fx.dir);

  // THE DOCUMENT FIRST. Appending this arrival forward is not merely wasteful, it is WRONG: with
  // the high-key guard removed this reads "character 195 differs: cc/fixture-peer:73 vs
  // julian:129" — the held transaction's text interleaved at the wrong place, under a reading
  // that reported success.
  const fresh = reading(fx);
  assert.equal(sameDocument(after.doc, replayRecord(fresh.baseJson, fresh.txns, fx.dir, fresh.opts).doc), null);
  // COUNTERS, NOT FOLDS. Since fix round 1 the grow path folds the chain too, so a fold count
  // cannot tell the two paths apart; `tails` against `rebuilds` is what can.
  assert.equal(readings.stats().tails, before.tails, "an early arrival was appended instead of rebuilt");
  assert.equal(readings.stats().rebuilds, before.rebuilds + 1, "the early arrival did not force a rebuild");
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

  const before = readings.stats();
  readings.of(fx.dir);
  assert.equal(readings.stats().tails, before.tails, "a grant was appended instead of rebuilt");
  assert.equal(readings.stats().rebuilds, before.rebuilds + 1, "the grant did not force a rebuild");
});

test("a count that went DOWN rebuilds", (t) => {
  const fx = signedClearRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "down") });
  const first = readings.of(fx.dir);
  rmSync(join(fx.dir, "txns", first.txns[first.txns.length - 1]!.name));
  const before = readings.stats();
  readings.of(fx.dir);
  assert.equal(readings.stats().tails, before.tails, "a shrinking record was treated as an append");
  assert.equal(readings.stats().rebuilds, before.rebuilds + 1, "the shrinking record did not force a rebuild");
});

/**
 * A chain-INVALID file, placed in `txns/` the way something other than a door would place it, and
 * shaped so that every one of `appendOnly`'s guards waves it through: a brand-new identity, no
 * grant, no revoke, and a causal key above everything already absorbed.
 *
 * Built by signing a real carrier and then tampering the signed bytes, so the ops inside are
 * genuine and would apply CLEANLY if anything ever applied them — a forgery that throws on apply
 * would be quarantined by accident and could not tell a closed bypass from an open one.
 */
const forgedAbove = (fx: Fixture, text: string, seq: number, range: string): string => {
  const carrier = mintHeld(fx, text, fx.seat);
  const verdict = acceptTxn(fx.keysRoot)(fx.dir, carrier.name, carrier.json);
  if (!verdict.ok) throw new Error(`the door refused the carrier: ${verdict.refusal}`);
  // Signed correctly, then altered: `seq` and `range` are outside the signature's canonical form,
  // so `verifySignature` refuses and a fresh fold quarantines the file.
  const tampered = JSON.stringify({ ...(JSON.parse(verdict.bytes) as object), seq, range });
  const name = `${fx.seat}.${range}.json`;
  writeFileSync(join(fx.dir, "txns", name), tampered, "utf8");
  return name;
};

test("a chain-invalid file in the tail is withheld, not applied because an older fold had not seen it", (t) => {
  // THE VERIFICATION BYPASS, CLOSED (2026-09-26 fix round 1). `loadOnto` builds its exclusion set
  // from the fold's `quarantined` names, so a fold computed BEFORE a file existed cannot exclude
  // it -- it names only the files it saw. Carrying that fold across an append therefore applied
  // the new file with neither its signature nor its key's authorization ever checked, where a
  // full replay withholds it. `grow` folds the fresh log for exactly this reason.
  //
  // CLEAR ON PURPOSE. A tampered tv:2 file fails to unseal (the ciphertext binds the filename),
  // so a sealed fixture would quarantine the forgery for the wrong reason and pass either way.
  const fx = signedClearRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "forged") });
  const held = readings.of(fx.dir);
  const hi = highKeyOf(held.txns)!;

  const name = forgedAbove(fx, "Forged: this text must never reach a reader.", hi.seq + 5, "900-900");
  const quarantined: string[] = [];
  const after = readings.of(fx.dir);

  // The grow path really did run -- otherwise this proves only that a rebuild is correct, which
  // the rest of the file already proves.
  assert.equal(readings.stats().tails, 1, "the forgery was rebuilt past, so the bypass is untested");
  assert.equal(/Forged: this text must never reach a reader\./.test(materialize(after.doc)), false,
    "a chain-invalid transaction was applied onto the held document");
  const fresh = reading(fx);
  assert.equal(
    sameDocument(after.doc, replayRecord(fresh.baseJson, fresh.txns, fx.dir, {
      ...fresh.opts, onQuarantine: (bad) => { quarantined.push(...bad.map((b) => b.name)); },
    }).doc),
    null,
  );
  assert.deepEqual(quarantined, [name], "the oracle replay did not withhold the forgery either");
});

/**
 * A chain-VALID transaction this reader can never open: well-formed `tv:2`, signed by an
 * authorized key, sealed under an epoch nobody wrapped to anyone. The fold keeps it, the
 * projection cannot see it, and it lands in `sealedAbsent` — which is the only way to make that
 * list non-empty with a keystore that legitimately holds every real epoch. Same shape as
 * `read-record.test.ts`'s "a file sealed to others is a named absence".
 */
const orphanSealed = (
  fx: Fixture,
  spec: { readonly range: string; readonly seq: number; readonly text: string; readonly epochKey?: Buffer },
): SealedAbsence & { readonly epochKey: Buffer; readonly salt: string } => {
  const cls = classifyRecord(readDir(fx.dir).txns);
  if (cls.kind !== "signed" || cls.salt === null) throw new Error("orphanSealed needs a salted signed record");
  const key = keyFor(fx.seat, fx.keysRoot);
  const env = txnFromJson(mintHeld(fx, spec.text, fx.seat).json);
  const name = `${fx.seat}.${spec.range}.json`;
  const epoch = `${fx.seat}.99999.json`; // named by no `mint`; no wrap exists for it, for anyone
  const epochKey = spec.epochKey ?? mintEpochKey();
  const file = signSealedTxnFile(
    {
      name,
      sealed: {
        epoch,
        enc: sealContent({
          epochKey, recordSalt: cls.salt, epochName: epoch, fileName: name,
          plaintext: sealedHalfOf({ meta: env.meta, ops: env.ops }),
        }),
      },
    },
    { agent: fx.seat, range: spec.range, seq: spec.seq, key: key.publicKey },
    key.privateKeyPem,
  );
  writeFileSync(join(fx.dir, "txns", name), file.json, "utf8");
  return { name, epoch, epochKey, salt: cls.salt };
};

/**
 * §4.5's REWRAP HEAL, as a file: a chain-valid `tv:2` transaction carrying a `wraps` entry that
 * hands `epochKey` to a seat this keystore holds. From the next read on, everything sealed under
 * that epoch opens — including transactions absorbed LONG AGO as absences.
 *
 * It carries no `grant` and no `revoke`, because a heal does not need either
 * (`identity-door.ts:146-162` builds `wraps` beside a `mint`, and `epochsOf` ingests `env.wraps`
 * from ANY chain-valid tv:2 file, `epochs.ts:72-82`). That is exactly why `appendOnly`'s guards
 * cannot see it coming, and why the guard this fixture exists to prove is about the HELD
 * reading's absences rather than about the tail's contents.
 */
const rewrapHeal = (
  fx: Fixture,
  orphan: { readonly epoch: string; readonly epochKey: Buffer; readonly salt: string },
  spec: { readonly range: string; readonly seq: number; readonly text: string },
): string => {
  const key = keyFor(fx.seat, fx.keysRoot);
  const env = txnFromJson(mintHeld(fx, spec.text, fx.seat).json);
  const name = `${fx.seat}.${spec.range}.json`;
  const file = signSealedTxnFile(
    {
      name,
      sealed: {
        epoch: orphan.epoch,
        enc: sealContent({
          epochKey: orphan.epochKey, recordSalt: orphan.salt, epochName: orphan.epoch, fileName: name,
          plaintext: sealedHalfOf({ meta: env.meta, ops: env.ops }),
        }),
      },
    },
    {
      agent: fx.seat, range: spec.range, seq: spec.seq, key: key.publicKey,
      wraps: [wrapEpochKey({
        epochKey: orphan.epochKey, recordSalt: orphan.salt, epochName: orphan.epoch,
        granterSeat: fx.seat, granteeSeat: fx.seat, granteeBox: key.box.publicKey,
      })],
    },
    key.privateKeyPem,
  );
  writeFileSync(join(fx.dir, "txns", name), file.json, "utf8");
  return name;
};

test("a tail's own unreadable transaction is reported on the grown reading", (t) => {
  // `applyOnto` reports absences for the TAIL only, and the grow path concatenates them onto the
  // held reading's. `mcp-tools.ts` reports this list to callers as "sealed to others", so a
  // reading that lost it would quietly claim to be fully readable.
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "absent") });

  const held = readings.of(fx.dir);
  assert.deepEqual(held.sealedAbsent, [], "the held reading must start fully readable, or it cannot grow at all");

  const inTail = orphanSealed(fx, { range: "501-501", seq: 501, text: "absent in the tail" });
  const grown = readings.of(fx.dir);

  assert.equal(readings.stats().tails, 1, "this went through a rebuild, so the tail's absences are untested");
  assert.deepEqual(grown.sealedAbsent, [{ name: inTail.name, epoch: inTail.epoch }]);
  // AND AGAINST THE ORACLE: a full replay of the same log reports the same list and document.
  const fresh = reading(fx);
  const oracle = replayRecord(fresh.baseJson, fresh.txns, fx.dir, fresh.opts);
  assert.deepEqual([...oracle.sealedAbsent], [...grown.sealedAbsent]);
  assert.equal(sameDocument(grown.doc, oracle.doc), null);
});

test("a reading that could not read part of the record refuses to grow, so a heal is never missed", (t) => {
  // THE SECOND VERIFICATION BYPASS OF THE SAME CLASS (2026-09-26 fix round 2).
  //
  // Re-folding fixed the QUARANTINE axis: the tail is classified before it is applied. It cannot
  // fix the other axis. A chain-valid `tv:2` file this reader could not open contributes NOTHING
  // to the document (`doc-dir.ts`'s `replay` skips it and records an absence) — and a later
  // rewrap heal makes it readable, at which point a full replay applies it and `grow`, which only
  // ever applies the tail, does not. The reading then serves a document missing a paragraph the
  // log contains, keeps reporting the file as "sealed to others", and NEVER self-heals: every
  // later append grows again.
  //
  // This is the rule `snapshot.ts:79-97` already enforces on disk — "absorbing a transaction whose
  // content was never applied records its IDENTITY while dropping its EFFECT… refused here". The
  // in-memory reading was doing what the on-disk one forbids.
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "heal") });

  const orphan = orphanSealed(fx, { range: "500-500", seq: 500, text: "Sealed to others, until the heal." });
  const held = readings.of(fx.dir);
  assert.deepEqual(held.sealedAbsent, [{ name: orphan.name, epoch: orphan.epoch }], "the fixture produced no absence");
  assert.equal(/Sealed to others, until the heal\./.test(materialize(held.doc)), false, "the orphan was readable all along");

  rewrapHeal(fx, orphan, { range: "501-501", seq: 501, text: "The heal itself." });
  const after = readings.of(fx.dir);

  // THE DOCUMENT IS THE PROPERTY. `tails` merely says which path ran; this says the answer is
  // right, and it is what fails when the guard is removed.
  const fresh = reading(fx);
  const oracle = replayRecord(fresh.baseJson, fresh.txns, fx.dir, fresh.opts);
  assert.match(materialize(oracle.doc), /Sealed to others, until the heal\./, "the heal did not actually heal");
  assert.equal(sameDocument(after.doc, oracle.doc), null, "the reading grew past a transaction it had never applied");
  assert.deepEqual([...after.sealedAbsent], [...oracle.sealedAbsent], "the healed file is still reported sealed to others");
  assert.equal(readings.stats().tails, 0, "a reading holding an absence must rebuild, never grow");
});
