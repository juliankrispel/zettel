import { test } from "vitest";
import assert from "node:assert/strict";
import { serialize, doc as emptyDocOf } from "@zettel/model";
import { loadDoc, docDigest, type QuarantinedTxn } from "./doc-dir.ts";
import { Client } from "./client-core.ts";
import { classifyRecord, mintKeypair, signTxnFile } from "./identity.ts";

// TASK 3 GATE (spec §2 trichotomy, §4 read-side enforcement). `loadDoc` must classify a txn set
// with `classifyRecord` BEFORE its own parse/sort/apply, and route by signedness:
//   - signed        -> only chain-valid (`classified.valid`) files apply; everything else
//                       quarantines with the fold's own reason. The Transaction the model sees
//                       is `{ ops, meta }` only — `key`/`grant`/`sig` never reach `apply`.
//   - malformed-signed -> every file withheld under one storm reason; the doc is the bare base.
//   - unsigned      -> byte-identical to today on tv:0 content; a smuggled tv:1 file quarantines
//                       with the fold's "signing is a birth property" receipt instead of loadDoc's
//                       own generic parse-failure message.
//
// Fixtures are RE-DECLARED here (test files don't import test files) from identity-fold.test.ts's
// birthOf/writeBy/grantBy shapes, with one deliberate adaptation: identity-fold.test.ts never
// calls `apply()` (`classifyRecord` only inspects envelope/signature/grant structure), so its
// habit of minting a FRESH `new Client(seat, base)` per helper call is safe there — two fresh
// clients for the SAME seat both allocate starting at counter 0, a collision invisible to
// `classifyRecord` but real once `loadDoc` actually replays the ops into a Doc. Every seat below
// therefore keeps ONE continuous `Client` across every txn it authors (birth then a grant carrier,
// or a grant carrier then a write), chaining commits so real position allocation never collides.
// `seq` is still overridden by regex BEFORE signing, exactly as identity-fold.test.ts's helpers
// do, since each fresh Client's own Lamport clock restarts at 1 and the record needs one GLOBAL
// canonical order across seats.

const base = serialize(emptyDocOf());
type F = { name: string; json: string };
const founder = mintKeypair();

const bumpSeq = (f: F, seq: number): F => ({ name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) });

// Founding self-grant: `c` must be the seat's very first commit (birth is only valid as the
// canonically-first txn of the whole record, spec §2).
const birthOf = (c: Client, kp: { publicKey: string; privateKeyPem: string }, seq: number): F =>
  signTxnFile(
    bumpSeq(c.birth("test/loader-identity", 0), seq),
    { key: kp.publicKey, grant: { seat: c.agent, keys: [kp.publicKey] } },
    kp.privateKeyPem,
  );

// A grant, carried by an ordinary append from `c` (continuing `c`'s own chain).
const grantBy = (
  c: Client, kp: { publicKey: string; privateKeyPem: string }, grantee: string, granteeKey: string,
  seq: number, carrier = ".",
): F =>
  signTxnFile(
    bumpSeq(c.append(carrier, "test/loader-identity", 0), seq),
    { key: kp.publicKey, grant: { seat: grantee, keys: [granteeKey] } },
    kp.privateKeyPem,
  );

// An ordinary signed write, continuing `c`'s own chain.
const writeBy = (c: Client, kp: { publicKey: string; privateKeyPem: string }, seq: number, markdown: string): F =>
  signTxnFile(bumpSeq(c.append(markdown, "test/loader-identity", 0), seq), { key: kp.publicKey }, kp.privateKeyPem);

const shuffles = <T>(xs: readonly T[], n = 10): T[][] => {
  // Deterministic LCG permutations — no Math.random, reproducible failures.
  let s = 7;
  const rnd = (): number => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  return Array.from({ length: n }, () => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [a[i], a[j]] = [a[j]!, a[i]!];
    }
    return a;
  });
};

// (a) A signed record loads and applies to the SAME doc as the identical op sequence loaded as a
// plain tv:0 record — the whole point of "the Transaction never sees key/grant/sig".
test("signed record applies identically to the same ops loaded as a plain tv:0 record", () => {
  const plainClient = new Client("julian", base);
  const birthFile = plainClient.birth("test/loader-identity", 0);
  const writeFile = plainClient.append("hello from julian", "test/loader-identity", 0);
  const plainDigest = docDigest(loadDoc(base, [birthFile, writeFile]));

  const signedClient = new Client("julian", base);
  const sBirth = signTxnFile(
    bumpSeq(signedClient.birth("test/loader-identity", 0), 1),
    { key: founder.publicKey, grant: { seat: "julian", keys: [founder.publicKey] } },
    founder.privateKeyPem,
  );
  const sWrite = signTxnFile(
    bumpSeq(signedClient.append("hello from julian", "test/loader-identity", 0), 2),
    { key: founder.publicKey },
    founder.privateKeyPem,
  );

  const q: QuarantinedTxn[] = [];
  const loaded = loadDoc(base, [sBirth, sWrite], (bad) => q.push(...bad));
  assert.equal(q.length, 0, "signed record incorrectly quarantined a chain-valid file");
  assert.equal(docDigest(loaded), plainDigest, "signed record digest differs from the identical plain tv:0 ops");

  // Cross-check: classifyRecord itself agrees this set is fully chain-valid.
  const classified = classifyRecord([sBirth, sWrite]);
  assert.equal(classified.kind, "signed");
  if (classified.kind === "signed") {
    assert.equal(classified.quarantined.length, 0);
    assert.equal(classified.valid.size, 2);
  }
});

// (b) Shuffled arrival: the same signed set (with one unauthorized intruder) in 10 permutations
// produces identical docDigest AND identical sorted quarantine name-lists, via a COLLECTING
// onQuarantine — the order-free law, exercised through the actual loader, not just the fold.
test("shuffled arrival: identical docDigest and identical quarantine name-list across 10 permutations", () => {
  const nikKp = mintKeypair();
  const agentKp = mintKeypair();
  const intruderKp = mintKeypair();

  const j = new Client("julian", base);
  const birth = birthOf(j, founder, 1);
  const grantNik = grantBy(j, founder, "nik", nikKp.publicKey, 3); // j's 2nd commit, continuing

  const n = new Client("nik", base);
  const grantAgent = grantBy(n, nikKp, "cc/agent", agentKp.publicKey, 4); // n's 1st commit
  const writeNik = writeBy(n, nikKp, 6, "hello from nik"); // n's 2nd commit, continuing

  const a = new Client("cc/agent", base);
  const writeAgent = writeBy(a, agentKp, 7, "hello from agent");

  const iC = new Client("intruder", base);
  const writeIntruder = writeBy(iC, intruderKp, 8, "hello from intruder"); // unauthorized signer

  const set = [birth, grantNik, grantAgent, writeNik, writeAgent, writeIntruder];

  const baseQ: QuarantinedTxn[] = [];
  const baseDoc = loadDoc(base, set, (bad) => baseQ.push(...bad));
  const baseDigest = docDigest(baseDoc);
  const baseNames = baseQ.map((x) => x.name).sort();
  assert.deepEqual(baseNames, [writeIntruder.name], "expected only the unauthorized intruder to be quarantined");

  for (const perm of shuffles(set, 10)) {
    const q: QuarantinedTxn[] = [];
    const loaded = loadDoc(base, perm, (bad) => q.push(...bad));
    assert.equal(docDigest(loaded), baseDigest, "digest differs under shuffled arrival");
    assert.deepEqual(q.map((x) => x.name).sort(), baseNames, "quarantine name-list differs under shuffled arrival");
  }
});

// (c) malformed-signed: the founding self-grant is deleted from an otherwise valid signed set.
// The whole record withholds — the doc is the bare base, every remaining file is quarantined,
// and the reason names "founding"/"birth" (spec §2 case 2).
test("malformed-signed (birth removed): doc is the bare base, every file quarantined, reason names founding/birth", () => {
  const j = new Client("julian", base);
  const birth = birthOf(j, founder, 1);
  const nikKp = mintKeypair();
  const grantNik = grantBy(j, founder, "nik", nikKp.publicKey, 2);

  const n = new Client("nik", base);
  const writeNik = writeBy(n, nikKp, 3, "hello from nik");

  const full = [birth, grantNik, writeNik];
  const tampered = full.slice(1); // birth gone

  const q: QuarantinedTxn[] = [];
  const loaded = loadDoc(base, tampered, (bad) => q.push(...bad));
  assert.equal(docDigest(loaded), docDigest(loadDoc(base, [])), "malformed-signed record did not fall back to the bare base doc");
  assert.equal(q.length, 2, "not every remaining file was quarantined");
  for (const x of q) assert.match(x.reason, /founding|birth/i, `reason for ${x.name} does not name founding/birth: ${x.reason}`);
});

// (d) unsigned + smuggled tv:1: the tv:0 content loads exactly as it would without the intruder,
// and the intruder is quarantined ONCE with the fold's named-skip receipt (spec §2 case 3).
test("unsigned record with a smuggled tv:1 file: digest unaffected, one quarantine matching the birth-property receipt", () => {
  const plain = new Client("julian", base);
  const plainBirth = plain.birth("test/loader-identity", 0); // tv:0

  const intruderKp = mintKeypair();
  const intruderClient = new Client("smuggler", base);
  const intruderRaw = bumpSeq(intruderClient.append("smuggled content", "test/loader-identity", 0), 9);
  const intruder = signTxnFile(intruderRaw, { key: intruderKp.publicKey }, intruderKp.privateKeyPem);

  const withoutIntruder = docDigest(loadDoc(base, [plainBirth]));
  const q: QuarantinedTxn[] = [];
  const loaded = loadDoc(base, [plainBirth, intruder], (bad) => q.push(...bad));

  assert.equal(docDigest(loaded), withoutIntruder, "smuggled tv:1 file changed the unsigned record's content");
  assert.equal(q.length, 1, "expected exactly one quarantine receipt");
  assert.match(q[0]!.reason, /signing is a birth property/, `reason does not match the fold's named-skip receipt: ${q[0]!.reason}`);
});
