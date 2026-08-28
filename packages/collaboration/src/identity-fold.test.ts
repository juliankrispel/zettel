import { expect, test } from "vitest";
import { Client } from "./client-core.js";
import { serialize, doc as emptyDocOf } from "@zettel/model";
import { classifyRecord, mintKeypair, signTxnFile } from "./identity.js";

const base = serialize(emptyDocOf());
type F = { name: string; json: string };

// A signed record fixture: founder birth + optional extra writes/grants, all properly signed.
const founder = mintKeypair();
const birthOf = (seat: string, kp = founder): F =>
  signTxnFile(new Client(seat, base).birth("test/fold", 0), { key: kp.publicKey, grant: { seat, keys: [kp.publicKey] } }, kp.privateKeyPem);

// A follow-up write by `seat` using `kp`, seq high enough to sort after birth.
const writeBy = (seat: string, kp: { publicKey: string; privateKeyPem: string }, seq = 5): F => {
  const c = new Client(seat, base);
  const f = c.append("hello from " + seat, "test/fold", 0);
  const bumped = { name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: kp.publicKey }, kp.privateKeyPem);
};

// Note (task-2 adaptation, per controller ruling): the brief's grantBy contained a no-op
// `.replace(granter, granter)` on the filename — dropped here since it changes nothing.
const grantBy = (granter: string, granterKp: { publicKey: string; privateKeyPem: string }, grantee: string, granteeKey: string, seq = 3): F => {
  const c = new Client(granter, base);
  const f = c.append(".", "test/fold", 0); // carrier txn; the grant rides the envelope
  const bumped = { name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: granterKp.publicKey, grant: { seat: grantee, keys: [granteeKey] } }, granterKp.privateKeyPem);
};

const shuffles = <T>(xs: readonly T[], n = 20): T[][] => {
  // deterministic LCG permutations — no Math.random, reproducible failures
  let s = 42; const rnd = () => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  return Array.from({ length: n }, () => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; }
    return a;
  });
};

test("case 1: founder birth + founder write = signed, all valid, none quarantined", () => {
  const set = [birthOf("julian"), writeBy("julian", founder)];
  const r = classifyRecord(set);
  expect(r.kind).toBe("signed");
  if (r.kind === "signed") { expect(r.quarantined).toHaveLength(0); expect(r.valid.size).toBe(2); }
});

test("SHUFFLED ARRIVAL: same set, twenty permutations, identical classification (spec §3's adversarial gate)", () => {
  const nik = mintKeypair(); const agent = mintKeypair();
  const set = [
    birthOf("julian"),
    grantBy("julian", founder, "nik", nik.publicKey, 3),
    grantBy("nik", nik, "cc/agent", agent.publicKey, 4),
    writeBy("nik", nik, 6),
    writeBy("cc/agent", agent, 7),
    // an intruder: signed by a key granted by NOBODY
    writeBy("intruder", mintKeypair(), 8),
  ];
  const first = classifyRecord(set);
  expect(first.kind).toBe("signed");
  const canon = JSON.stringify(first, (_k, v) => (v instanceof Map ? [...v.entries()].sort() : v instanceof Set ? [...v].sort() : v));
  for (const p of shuffles(set)) {
    const r = classifyRecord(p);
    expect(JSON.stringify(r, (_k, v) => (v instanceof Map ? [...v.entries()].sort() : v instanceof Set ? [...v].sort() : v))).toBe(canon);
  }
});

test("rank rule: a MEMBER granting a higher-sorting seat is not chain-valid; the FOUNDER doing it is (spec §3a rule 1)", () => {
  const nik = mintKeypair(); const zz = mintKeypair();
  // founder julian grants nik (n > j: higher-sorting) — SUCCEEDS
  const good = [birthOf("julian"), grantBy("julian", founder, "nik", nik.publicKey, 3), writeBy("nik", nik, 5)];
  const g = classifyRecord(good);
  expect(g.kind).toBe("signed");
  if (g.kind === "signed") expect(g.quarantined).toHaveLength(0);
  // member cc/agent (granted by founder) grants "zz" (higher than cc/agent) — QUARANTINED
  const agent = mintKeypair();
  const bad = [
    birthOf("julian"),
    grantBy("julian", founder, "cc/agent", agent.publicKey, 3),
    grantBy("cc/agent", agent, "zz", zz.publicKey, 4),
    writeBy("zz", zz, 6),
  ];
  const b = classifyRecord(bad);
  expect(b.kind).toBe("signed");
  if (b.kind === "signed") {
    expect(b.quarantined.map((q) => q.reason).join(" ")).toMatch(/rank|outrank|sorts/i);
    expect(b.quarantined).toHaveLength(2); // the grant AND zz's write
  }
});

test("one seat one key: concurrent conflicting grants — canonical-order first wins, deterministically under shuffle (spec §3a rule 2)", () => {
  const k1 = mintKeypair(); const k2 = mintKeypair(); const nik = mintKeypair();
  const set = [
    birthOf("julian"),
    grantBy("julian", founder, "nik", nik.publicKey, 3),
    grantBy("julian", founder, "cc/x", k1.publicKey, 4),   // canonical earlier (seq 4)
    grantBy("nik", nik, "cc/x", k2.publicKey, 5),          // conflicting later binding
    writeBy("cc/x", k1, 7),                                // signed by the WINNING key
    writeBy("cc/x", k2, 8),                                // signed by the losing key
  ];
  const r = classifyRecord(set);
  expect(r.kind).toBe("signed");
  if (r.kind === "signed") {
    expect(r.authorized.get("cc/x")).toEqual([k1.publicKey]);
    const qNames = r.quarantined.map((q) => q.name);
    expect(qNames).toHaveLength(2); // the losing grant + the losing key's write
  }
  for (const p of shuffles(set, 10)) expect(JSON.stringify(classifyRecord(p))).toBe(JSON.stringify(r));
});

test("self-grants only at birth: a member re-binding their own seat is not chain-valid (spec §3a rule 3)", () => {
  const fresh = mintKeypair();
  const set = [birthOf("julian"), grantBy("julian", founder, "julian", fresh.publicKey, 3)];
  const r = classifyRecord(set);
  if (r.kind === "signed") expect(r.quarantined.map((q) => q.reason).join(" ")).toMatch(/self|rotation|birth/i);
});

test("case 2: birth deleted — every txn withheld under the denial storm (spec §2 case 2)", () => {
  const nik = mintKeypair();
  const full = [birthOf("julian"), grantBy("julian", founder, "nik", nik.publicKey, 3), writeBy("nik", nik, 5)];
  const tampered = full.slice(1); // birth gone
  const r = classifyRecord(tampered);
  expect(r.kind).toBe("malformed-signed");
  if (r.kind === "malformed-signed") {
    expect(r.withheld).toHaveLength(2);
    expect(r.reason).toMatch(/founding|birth/i);
  }
});

test("case 3: unsigned record + smuggled tv:1 file — tv:0 untouched, intruder skipped with the named receipt (spec §2 case 3)", () => {
  const c = new Client("julian", base);
  const plainBirth = c.birth("test/fold", 0);                 // tv:0
  const intruder = writeBy("smuggler", mintKeypair(), 9);     // tv:1, canonically later
  const r = classifyRecord([plainBirth, intruder]);
  expect(r.kind).toBe("unsigned");
  if (r.kind === "unsigned") {
    expect(r.skipped).toHaveLength(1);
    expect(r.skipped[0]!.reason).toMatch(/signing is a birth property/);
  }
});

test("wrong-key signature quarantines loudly with the rule named (tracer arm c)", () => {
  const nik = mintKeypair();
  const forged = signTxnFile(new Client("julian", base).append("forged", "test/fold", 0), { key: nik.publicKey }, nik.privateKeyPem);
  const bumped = { name: forged.name, json: forged.json }; // julian's seat, nik's unauthorized key
  const r = classifyRecord([birthOf("julian"), bumped]);
  if (r.kind === "signed") expect(r.quarantined.map((q) => q.reason).join(" ")).toMatch(/key|authorized/i);
});
