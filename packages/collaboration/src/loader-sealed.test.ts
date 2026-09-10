// TASK 6 GATE (spec §4.6, §6, §8.1, §10). `loadDoc` unseals through an INJECTED `Unsealer` — it
// never touches a key itself. Three things this file proves:
//
//   - a file this reader holds no wrap for is a NAMED ABSENCE ("sealed to others", spec §4.6):
//     it never stops the fold, it is reported through `onSealed`, and the doc is exactly what it
//     would be had that file never existed;
//   - the sealed base (spec §6) unseals the same way, with the same absence shape when this
//     reader holds no wrap for epoch zero;
//   - unsealing is memoized per (reader, name, sealed-bytes hash) for the process's life — a
//     second read of the same file BY THE SAME READER never calls the injected unsealer again
//     (spec §8.1, §10's cost gate);
//   - a reader who cannot open the BASE reads nothing at all — every eligible txn is reported
//     sealed-to-others too, none of them applied, none of them quarantined (task-6 review,
//     Important 3): a member holding later epochs but not epoch zero reads nothing until
//     re-wrapped, and a false quarantine there would read as corruption.
//
// Fixtures are RE-DECLARED here (test files don't import test files) from identity-v2.test.ts's
// `sealedFile`/`sealedBirth` shapes, generalized to take an arbitrary `{meta, ops}` half instead
// of a hardcoded `ops: []` — this file needs REAL content to tell "the fold saw this file" apart
// from "the fold didn't."
//
// The memo (spec §8.1) is MODULE-LEVEL and keyed on `(reader, name, sealed-bytes hash)` — fix 1
// from the task-6 review. It is NOT keyed on the `Unsealer` object identity, only on its `reader`
// STRING, because in production that string is a fingerprint of the seat + box key, minted by the
// keystore, not the JS object. Two DIFFERENT logical readers (different `reader` strings) reading
// the identical bytes therefore never share a cache entry — proven below by a test that reads the
// SAME record first with a founder unsealer, then with a nik unsealer, and checks nik's call was
// a real invocation, not a hit on the founder's cached plaintext. Every test below that exercises
// unsealing still builds its OWN record with FRESH keys/salt/content by default (via
// `buildRecord()`) to keep tests independent of each other and of run order; the cross-reader test
// is the one place two DIFFERENT `reader` strings deliberately share one record's bytes on purpose.
import { test } from "vitest";
import assert from "node:assert/strict";
import { serialize, doc as emptyDoc, type Op } from "@zettel/model";
import {
  loadDoc, docDigest, unsealCountForTests,
  type TxnFile, type QuarantinedTxn, type Unsealer, type SealedAbsence,
} from "./doc-dir.ts";
import { Client } from "./client-core.ts";
import {
  mintKeypair, signSealedTxnFile, sealedHalfOf, parseSealedHalf,
  type GrantV2, type Mint, type TxnEnvelopeV2,
} from "./identity.ts";
import {
  mintBoxKeypair, mintEpochKey, mintRecordSalt, sealContent, sealBase, parseSealedBase,
  unsealContent, wrapEpochKey, BASE_FILE_NAME, type Wrap,
} from "./seal.ts";
import { txnFromJson, type TxnMeta } from "./txn-io.ts";

const noQuarantine = (bad: readonly QuarantinedTxn[]): void => {
  if (bad.length > 0) throw new Error(`unexpected quarantine: ${bad.map((b) => `${b.name}: ${b.reason}`).join("; ")}`);
};
const noSkips = (): void => {};

type Half = { readonly meta: TxnMeta; readonly ops: readonly Op[] };
const controlHalf: Half = { meta: { agent: "julian", origin: "test" }, ops: [] };

const BIRTH = "julian.0.json";
const HEAL = "julian.1.json";
const C1 = "julian.2.json";
const C2 = "julian.3.json";

const makeUnsealer = (reader: string, recordSalt: string, epochKeys: Readonly<Record<string, Buffer>>): Unsealer => ({
  reader,
  unsealTxn: (env: TxnEnvelopeV2, name: string) => {
    const key = epochKeys[env.epoch];
    if (key === undefined) return null;
    return parseSealedHalf(unsealContent({ epochKey: key, recordSalt, epochName: env.epoch, fileName: name, enc: env.enc }));
  },
  unsealBase: (json: string) => {
    const sb = parseSealedBase(json);
    if (sb === null) return null;
    const key = epochKeys[sb.epoch];
    if (key === undefined) return null;
    return unsealContent({ epochKey: key, recordSalt, epochName: sb.epoch, fileName: BASE_FILE_NAME, enc: sb.enc });
  },
});

// A fresh sealed record every call: two members (julian, the founder; nik, granted mid-record),
// a "heal" (spec §4.5) that mints epoch1 wrapped to both AND re-wraps epoch0 to nik (so BIRTH and
// HEAL are readable to both), and a final write (C2) sealed under a freshly-minted epoch2 wrapped
// ONLY to julian — the one file "sealed to others" from nik's side. Content is real (built
// through a real `Client`, seeded from a non-empty base so unsealing the base is load-bearing for
// the final digest, not indistinguishable from a bug that silently fell back to empty).
const buildRecord = () => {
  const founder = mintKeypair();
  const founderBox = mintBoxKeypair();
  const nik = mintKeypair();
  const nikBox = mintBoxKeypair();
  const salt = mintRecordSalt();
  const epoch0 = mintEpochKey();
  const epoch1 = mintEpochKey();
  const epoch2 = mintEpochKey();

  const sealedFile = (
    fileName: string, epochKey: Buffer, epochName: string, half: Half,
    opts: {
      agent: string; range: string; seq: number;
      grant?: { seat: string; keys: string[]; box?: string }; mint?: Mint; wraps?: Wrap[];
    },
  ): TxnFile => {
    const enc = sealContent({ epochKey, recordSalt: salt, epochName, fileName, plaintext: sealedHalfOf(half) });
    return signSealedTxnFile(
      { name: fileName, sealed: { epoch: epochName, enc } },
      { ...opts, key: founder.publicKey },
      founder.privateKeyPem,
    );
  };
  const wrapTo = (epochKey: Buffer, epochName: string, granteeSeat: string, granteeBox: string): Wrap =>
    wrapEpochKey({ epochKey, recordSalt: salt, epochName, granterSeat: "julian", granteeSeat, granteeBox });

  const birth = sealedFile(BIRTH, epoch0, BIRTH, controlHalf, {
    agent: "julian", range: "0", seq: 1,
    grant: { seat: "julian", keys: [founder.publicKey], box: founderBox.publicKey },
    mint: { parents: [], salt },
    wraps: [wrapTo(epoch0, BIRTH, "julian", founderBox.publicKey)],
  });
  const heal = sealedFile(HEAL, epoch1, HEAL, controlHalf, {
    agent: "julian", range: "1", seq: 2,
    grant: { seat: "nik", keys: [nik.publicKey], box: nikBox.publicKey },
    mint: { parents: [BIRTH] },
    wraps: [
      wrapTo(epoch0, BIRTH, "nik", nikBox.publicKey),
      wrapTo(epoch1, HEAL, "julian", founderBox.publicKey),
      wrapTo(epoch1, HEAL, "nik", nikBox.publicKey),
    ],
  });

  const seedClient = new Client("julian", serialize(emptyDoc()));
  seedClient.append("seeded content", "seed");
  const clearBaseJson = serialize(seedClient.doc);
  const sealedBaseJson = sealBase({ epochKey: epoch0, recordSalt: salt, epochName: BIRTH, baseJson: clearBaseJson });

  const contentClient = new Client("julian", clearBaseJson);
  const c1Env = txnFromJson(contentClient.append("hello from julian", "test/loader-sealed").json);
  const digestAfterC1 = contentClient.digest(); // the "one-file fold" — what nik should see
  const c2Env = txnFromJson(contentClient.append("more from julian, founder only", "test/loader-sealed").json);
  const digestAfterBoth = contentClient.digest(); // what the founder should see

  const write1 = sealedFile(C1, epoch1, HEAL, { meta: c1Env.meta, ops: c1Env.ops }, { agent: "julian", range: "2", seq: 3 });
  const write2 = sealedFile(C2, epoch2, C2, { meta: c2Env.meta, ops: c2Env.ops }, {
    agent: "julian", range: "3", seq: 4,
    mint: { parents: [HEAL] },
    wraps: [wrapTo(epoch2, C2, "julian", founderBox.publicKey)],
  });

  return {
    salt, epoch0, epoch1, epoch2,
    sealedBaseJson,
    allFiles: [birth, heal, write1, write2] as readonly TxnFile[],
    digestAfterC1,
    digestAfterBoth,
    // `reader` fingerprints a seat + box key (Task 8: `${seat}:${sha256(boxPublicKey)}`); these
    // stand-ins just need to be DISTINCT so the memo never crosses the two members.
    founderUnsealer: makeUnsealer("founder:" + founderBox.publicKey, salt, { [BIRTH]: epoch0, [HEAL]: epoch1, [C2]: epoch2 }),
    nikUnsealer: makeUnsealer("nik:" + nikBox.publicKey, salt, { [BIRTH]: epoch0, [HEAL]: epoch1 }), // no epoch2 — never wrapped to nik
  };
};

// --- (Task 4's owed round-trip gate) ------------------------------------------------------------

test("parseSealedHalf(sealedHalfOf(x)) round-trips a non-trivial op set (an insert with content and a delete)", () => {
  const rt = new Client("julian", serialize(emptyDoc()));
  const insertEnv = txnFromJson(rt.append("hello world", "test").json);
  const deleteEnv = txnFromJson(rt.deleteRange(0, 5, "test").json); // deletes "hello"
  const half: Half = { meta: { agent: "julian", origin: "roundtrip-test" }, ops: [...insertEnv.ops, ...deleteEnv.ops] };
  assert.ok(half.ops.length >= 2, "fixture sanity: must actually carry an insert AND a delete op");
  assert.deepStrictEqual(parseSealedHalf(sealedHalfOf(half)), half);
});

// --- Absence refuses -----------------------------------------------------------------------

test("loadDoc on a sealed record with no unsealer throws — absence refuses", () => {
  const { sealedBaseJson, allFiles } = buildRecord();
  assert.throws(() => loadDoc(sealedBaseJson, allFiles), /doc-dir: a sealed record needs an unsealer/);
});

// task-6 review, Important 2: this refusal (a sealed record whose base.json isn't even a sealed
// base — a DEFECT, never an absence) had no test. A real `Unsealer` is passed so the failure can
// only be the base-shape check, not the "no unsealer" refusal above.
test("a sealed record with a clear base.json throws — that is a defect, not an absence", () => {
  const { allFiles, founderUnsealer } = buildRecord();
  const clearBaseJson = serialize(emptyDoc());
  assert.throws(
    () => loadDoc(clearBaseJson, allFiles, noQuarantine, noSkips, { unseal: founderUnsealer }),
    /doc-dir: sealed record has a clear base\.json/,
  );
});

test("the seal argument is never consulted for a clear signed record", () => {
  const c = new Client("julian", serialize(emptyDoc()));
  c.append("plain content", "test");
  const clearFiles = c.files();
  const throwing: Unsealer = {
    reader: "irrelevant",
    unsealTxn: () => { throw new Error("must not be called"); },
    unsealBase: () => { throw new Error("must not be called"); },
  };
  const withSeal = loadDoc(serialize(emptyDoc()), clearFiles, noQuarantine, noSkips, { unseal: throwing });
  const withoutSeal = loadDoc(serialize(emptyDoc()), clearFiles, noQuarantine, noSkips);
  assert.equal(docDigest(withSeal), docDigest(withoutSeal));
});

test("the seal argument is never consulted for an unsigned (tv:0) record", () => {
  const c = new Client("julian", serialize(emptyDoc()));
  c.append("plain content", "test");
  const plainFiles = c.files();
  const throwing: Unsealer = {
    reader: "irrelevant",
    unsealTxn: () => { throw new Error("must not be called"); },
    unsealBase: () => { throw new Error("must not be called"); },
  };
  const withSeal = loadDoc(serialize(emptyDoc()), plainFiles, noQuarantine, noSkips, { unseal: throwing });
  assert.equal(docDigest(withSeal), c.digest());
});

// --- (a)/(b)/(c): the fold, from both sides ---------------------------------------------------

test("the founder's unsealer reads everything: no absences, the base and every file fold in", () => {
  const { sealedBaseJson, allFiles, founderUnsealer, digestAfterBoth } = buildRecord();
  const absences: SealedAbsence[] = [];
  const founderDoc = loadDoc(sealedBaseJson, allFiles, noQuarantine, noSkips, {
    unseal: founderUnsealer, onSealed: (a) => absences.push(...a),
  });
  assert.deepStrictEqual(absences, []);
  assert.equal(docDigest(founderDoc), digestAfterBoth);
});

test("the other member's unsealer reports the founder-only file as a named absence; the doc is the one-file fold", () => {
  const { sealedBaseJson, allFiles, nikUnsealer, digestAfterC1 } = buildRecord();
  const absences: SealedAbsence[] = [];
  const nikDoc = loadDoc(sealedBaseJson, allFiles, noQuarantine, noSkips, {
    unseal: nikUnsealer, onSealed: (a) => absences.push(...a),
  });
  assert.deepStrictEqual(absences, [{ name: C2, epoch: C2 }]);
  assert.equal(docDigest(nikDoc), digestAfterC1);
});

// task-6 review, Important 1 (the confirmed risk): the memo must never let one reader's cached
// plaintext answer a DIFFERENT reader's question about the same bytes. Read with the founder's
// unsealer FIRST — this is what makes the bug reachable, by memoizing C2's plaintext under bytes
// that are identical no matter who later asks — then read the SAME record with nik's unsealer and
// prove nik's own (more restricted) `unsealTxn` was actually invoked for C2, not served from the
// founder's cache: `unsealCountForTests()` must move, and the result must still be the absence.
test("the memo is keyed per reader: one reader's plaintext never leaks to a different reader with no wrap", () => {
  const { sealedBaseJson, allFiles, founderUnsealer, nikUnsealer, digestAfterC1 } = buildRecord();

  const founderAbsences: SealedAbsence[] = [];
  loadDoc(sealedBaseJson, allFiles, noQuarantine, noSkips, {
    unseal: founderUnsealer, onSealed: (a) => founderAbsences.push(...a),
  });
  assert.deepStrictEqual(founderAbsences, []); // sanity: the founder really did unseal (and cache) C2

  const beforeNik = unsealCountForTests();
  const nikAbsences: SealedAbsence[] = [];
  const nikDoc = loadDoc(sealedBaseJson, allFiles, noQuarantine, noSkips, {
    unseal: nikUnsealer, onSealed: (a) => nikAbsences.push(...a),
  });
  const afterNik = unsealCountForTests();

  assert.deepStrictEqual(nikAbsences, [{ name: C2, epoch: C2 }], "nik must see C2 as sealed to others, not the founder's cached content");
  assert.equal(docDigest(nikDoc), digestAfterC1);
  assert.ok(afterNik > beforeNik, "nik's own unsealer was actually invoked (a real call, answering null) — not served for free from the founder's cache entry");
});

// --- (d): a sealed base this reader holds no wrap for -------------------------------------------

test("an unsealer that cannot read the base yields the empty doc and an onSealed entry named base.json", () => {
  const { sealedBaseJson, allFiles } = buildRecord();
  const nullEverywhere: Unsealer = { reader: "null-everywhere", unsealTxn: () => null, unsealBase: () => null };
  const absences: SealedAbsence[] = [];
  const result = loadDoc(sealedBaseJson, allFiles, noQuarantine, noSkips, {
    unseal: nullEverywhere, onSealed: (a) => absences.push(...a),
  });
  assert.equal(docDigest(result), docDigest(emptyDoc()));
  assert.ok(absences.some((a) => a.name === BASE_FILE_NAME && a.epoch === BIRTH));
  // every txn file is also sealed-to-others under this unsealer — none of them is a quarantine.
  assert.equal(absences.length, 1 + allFiles.length);
});

// task-6 review, Important 3: the previous test's unsealer could not have opened the txns either,
// so it never distinguished "the base failure ALSO seals every txn" from "this unsealer just
// happens to fail everything." This one CAN open every txn (it reuses the founder's real
// `unsealTxn`) but still cannot open the base — and every txn must still land in `onSealed`,
// never applied, never quarantined, and (the stronger claim) `unsealTxn` must never even be
// CALLED for them: without the true base, a splice's `deleteIds` may not resolve, so the correct
// behavior is to not attempt it at all, not to attempt-and-catch.
test("an unsealer that can open every txn but not the base still seals every txn, without even attempting them", () => {
  const { sealedBaseJson, allFiles, founderUnsealer } = buildRecord();
  let txnCalls = 0;
  const baseFailsOnly: Unsealer = {
    reader: founderUnsealer.reader,
    unsealTxn: (env, name) => { txnCalls++; return founderUnsealer.unsealTxn(env, name); },
    unsealBase: () => null,
  };
  const quarantined: QuarantinedTxn[] = [];
  const absences: SealedAbsence[] = [];
  const result = loadDoc(sealedBaseJson, allFiles, (bad) => quarantined.push(...bad), noSkips, {
    unseal: baseFailsOnly, onSealed: (a) => absences.push(...a),
  });
  assert.equal(docDigest(result), docDigest(emptyDoc()));
  assert.equal(quarantined.length, 0, "a base this reader cannot open must never quarantine a txn it could otherwise have read");
  assert.equal(absences.length, 1 + allFiles.length);
  assert.deepStrictEqual(new Set(allFiles.map((f) => f.name)), new Set(absences.filter((a) => a.name !== BASE_FILE_NAME).map((a) => a.name)));
  assert.equal(txnCalls, 0, "the per-txn unsealer must never even be called once the base has failed");
});

// task-6 review, reviewer minor (a): a `null` ("sealed to others") result is never memoized, so
// the SAME reader can succeed later once it holds the key — the mirror of Important 1's test,
// which proved a DIFFERENT reader never benefits from a cache entry it shouldn't see.
test("a sealed-to-others result is never memoized: the same reader succeeds once it holds the key", () => {
  const { sealedBaseJson, allFiles, salt, epoch0, epoch1, epoch2, digestAfterBoth } = buildRecord();
  const reader = "late-joiner:some-box-key";

  const restricted = makeUnsealer(reader, salt, { [BIRTH]: epoch0, [HEAL]: epoch1 }); // C2 unreadable
  const restrictedAbsences: SealedAbsence[] = [];
  loadDoc(sealedBaseJson, allFiles, noQuarantine, noSkips, {
    unseal: restricted, onSealed: (a) => restrictedAbsences.push(...a),
  });
  assert.deepStrictEqual(restrictedAbsences, [{ name: C2, epoch: C2 }]);

  // Same `reader`, wider key set — as if this reader had just been re-wrapped for epoch2.
  const wide = makeUnsealer(reader, salt, { [BIRTH]: epoch0, [HEAL]: epoch1, [C2]: epoch2 });
  const wideAbsences: SealedAbsence[] = [];
  const doc = loadDoc(sealedBaseJson, allFiles, noQuarantine, noSkips, {
    unseal: wide, onSealed: (a) => wideAbsences.push(...a),
  });
  assert.deepStrictEqual(wideAbsences, [], "the earlier null for the same reader must not have been cached");
  assert.equal(docDigest(doc), digestAfterBoth);
});

// --- (e): a tag failure is a quarantine, never an absence --------------------------------------

test("a tag/auth failure from the unsealer is quarantined with its message, and never reported as sealed-to-others", () => {
  const { sealedBaseJson, allFiles, founderUnsealer } = buildRecord();
  const tagFail: Unsealer = {
    reader: founderUnsealer.reader,
    unsealTxn: (env, name) => {
      if (name === C1) throw new Error("seal: unable to authenticate data (tag mismatch)");
      return founderUnsealer.unsealTxn(env, name);
    },
    unsealBase: founderUnsealer.unsealBase,
  };
  const quarantined: QuarantinedTxn[] = [];
  const absences: SealedAbsence[] = [];
  loadDoc(sealedBaseJson, allFiles, (bad) => quarantined.push(...bad), noSkips, {
    unseal: tagFail, onSealed: (a) => absences.push(...a),
  });
  const q = quarantined.find((x) => x.name === C1);
  assert.ok(q !== undefined, "C1 must be quarantined");
  assert.match(q!.reason, /tag|auth/i);
  assert.ok(!absences.some((a) => a.name === C1), "a quarantined file must never also be reported as sealed-to-others");
});

// --- Cost (spec §10): a count gate, never a duration --------------------------------------------

test("reading the same sealed record twice unseals each file exactly once", () => {
  const { sealedBaseJson, allFiles, founderUnsealer } = buildRecord();
  const before = unsealCountForTests();
  loadDoc(sealedBaseJson, allFiles, noQuarantine, noSkips, { unseal: founderUnsealer });
  const afterFirst = unsealCountForTests();
  assert.equal(afterFirst - before, allFiles.length + 1, "one real unseal per txn file plus the base, on a cold memo");
  loadDoc(sealedBaseJson, allFiles, noQuarantine, noSkips, { unseal: founderUnsealer });
  assert.equal(unsealCountForTests(), afterFirst, "the second read must not call the unsealer again — everything was memoized");
});

// task-6 review, reviewer minor (b): `unsealCountForTests()` counts every INVOCATION of the
// injected unsealer, a `null` ("sealed to others") answer included — not just successful unseals.
// A `null` is never memoized (a later grant can change the answer), so repeating the SAME null
// question must keep costing a real invocation each time, unlike a success (proven above).
test("a sealed-to-others null answer counts as an invocation too, every time — it is just never memoized", () => {
  const { sealedBaseJson, allFiles, nikUnsealer } = buildRecord(); // nik cannot open C2
  const before = unsealCountForTests();
  loadDoc(sealedBaseJson, allFiles, noQuarantine, noSkips, { unseal: nikUnsealer });
  const afterFirst = unsealCountForTests();
  assert.ok(afterFirst > before, "the null answer for C2 must itself count as an invocation");
  loadDoc(sealedBaseJson, allFiles, noQuarantine, noSkips, { unseal: nikUnsealer });
  const afterSecond = unsealCountForTests();
  // Every SUCCESS (base, BIRTH, HEAL, write1) is now memoized and costs nothing again; only C2's
  // unmemoized null repeats — exactly one more invocation, not zero and not a full second cold read.
  assert.equal(afterSecond - afterFirst, 1, "the unmemoized null for C2 costs one more real invocation; every successful entry is now free");
});

// The memo bound (spec §8.1: "for the process's life"; the brief's own resolution: bounded to
// 4096 entries, plain FIFO). Proved BLACK-BOX, without reaching into the module-private Map: feed
// the memo 4098 distinct entries (a base plus 4097 txn files) in ONE cold read — one more than
// capacity allows, so the two OLDEST insertions (the base, unsealed before any txn; then the
// founding txn, replayed first) are evicted. A small follow-up read touching just those two
// then costs two real unseals, not zero — the only outcome consistent with a real bound (an
// unbounded memo would cost zero; a much smaller one would cost more). A second FULL read of all
// 4098 is deliberately NOT used to prove this: replayed in the same order they were inserted, it
// would evict its own not-yet-looked-up entries as it goes (a sequential scan defeats a
// capacity-bound FIFO), which would prove the bound is real but not usefully bound its size.
test("the unseal memo is bounded to 4096 entries — evicting the oldest lets it be re-unsealed", () => {
  const bigFounder = mintKeypair();
  const bigBox = mintBoxKeypair();
  const bigSalt = mintRecordSalt();
  const bigEpoch = mintEpochKey();
  const N = 4096; // + the founding txn + the base = 4098 distinct memo entries, 2 over the 4096 cap

  const bigSealedFile = (
    fileName: string, half: Half,
    opts: { agent: string; range: string; seq: number; grant?: GrantV2; mint?: Mint; wraps?: Wrap[] },
  ): TxnFile => {
    const enc = sealContent({ epochKey: bigEpoch, recordSalt: bigSalt, epochName: BIRTH, fileName, plaintext: sealedHalfOf(half) });
    return signSealedTxnFile(
      { name: fileName, sealed: { epoch: BIRTH, enc } },
      { ...opts, key: bigFounder.publicKey },
      bigFounder.privateKeyPem,
    );
  };

  const bigBirth = bigSealedFile(BIRTH, controlHalf, {
    agent: "julian", range: "0", seq: 1,
    grant: { seat: "julian", keys: [bigFounder.publicKey], box: bigBox.publicKey },
    mint: { parents: [], salt: bigSalt },
    wraps: [wrapEpochKey({
      epochKey: bigEpoch, recordSalt: bigSalt, epochName: BIRTH, granterSeat: "julian", granteeSeat: "julian", granteeBox: bigBox.publicKey,
    })],
  });
  const bigTxns: TxnFile[] = [bigBirth];
  for (let i = 1; i <= N; i++) {
    bigTxns.push(bigSealedFile(`julian.${i}.json`, controlHalf, { agent: "julian", range: String(i), seq: i + 1 }));
  }
  const bigBaseJson = sealBase({ epochKey: bigEpoch, recordSalt: bigSalt, epochName: BIRTH, baseJson: serialize(emptyDoc()) });
  const bigUnsealer = makeUnsealer("big-reader", bigSalt, { [BIRTH]: bigEpoch });

  const before = unsealCountForTests();
  loadDoc(bigBaseJson, bigTxns, noQuarantine, noSkips, { unseal: bigUnsealer });
  const afterFirst = unsealCountForTests();
  assert.equal(afterFirst - before, bigTxns.length + 1, "cold memo: base + every txn is a real unseal");

  // Just the base + the founding txn: both were the earliest insertions, so both should have
  // been evicted by the 4096 later txns. `loadDoc` always touches the base, so this call costs
  // exactly 2 real unseals if the bound held, 0 if it did not.
  const beforeSpotCheck = unsealCountForTests();
  loadDoc(bigBaseJson, [bigBirth], noQuarantine, noSkips, { unseal: bigUnsealer });
  const afterSpotCheck = unsealCountForTests();
  assert.equal(afterSpotCheck - beforeSpotCheck, 2, "the base and the founding txn were both evicted by the 4096-entry cap");
});
