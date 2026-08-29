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

// A follow-up write by `seat` using `kp`, seq high enough to sort after birth. `label` (task-2
// fix-round minor) lets two writes from the SAME seat carry distinct markdown, hence distinct
// allocator ranges, hence distinct file names — a real directory can't produce two files with
// the same name, so a fixture that does is a degenerate case classifyRecord's name-keyed maps
// don't need to handle (see identity-fold review, Minor 2/3).
const writeBy = (seat: string, kp: { publicKey: string; privateKeyPem: string }, seq = 5, label = ""): F => {
  const c = new Client(seat, base);
  const f = c.append("hello from " + seat + label, "test/fold", 0);
  const bumped = { name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: kp.publicKey }, kp.privateKeyPem);
};

// Note (task-2 adaptation, per controller ruling): the brief's grantBy contained a no-op
// `.replace(granter, granter)` on the filename — dropped here since it changes nothing.
//
// `carrier` (task-2 fix-round addition, same reasoning as writeBy's `label`): two grantBy calls
// from the SAME granter default to identical carrier text "." and therefore an identical
// allocator range and file NAME, silently colliding in classifyRecord's name-keyed maps — a
// fixture artifact a real directory can't produce. Existing call sites keep the default (no
// behavior change); new fixtures where one granter issues two grants pass distinct carriers.
const grantBy = (
  granter: string, granterKp: { publicKey: string; privateKeyPem: string }, grantee: string, granteeKey: string,
  seq = 3, carrier = ".",
): F => {
  const c = new Client(granter, base);
  const f = c.append(carrier, "test/fold", 0); // carrier txn; the grant rides the envelope
  const bumped = { name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: granterKp.publicKey, grant: { seat: grantee, keys: [granteeKey] } }, granterKp.privateKeyPem);
};

// Like grantBy, but with an EXPLICIT name and range — for hand-crafting a canonical-order tie
// (task-2 review Finding 2): a real Client can't emit two files with the same (seq, agent,
// from-counter) triple, but nothing validates that on read, and a hostile/careless member could
// hand-write overlapping-range files. `name` is set independently of the natural allocator name
// so two crafted files can coexist in one record (real filenames are unique by construction; the
// crafted ones here stand in for that).
const grantAt = (
  granter: string, granterKp: { publicKey: string; privateKeyPem: string }, grantee: string, granteeKey: string,
  seq: number, range: string, name: string,
): F => {
  const c = new Client(granter, base);
  const f = c.append(".", "test/fold", 0);
  const edited = f.json
    .replace(/"range":"[^"]*"/, `"range":"${range}"`)
    .replace(/"seq":\s*\d+/, `"seq": ${seq}`);
  return signTxnFile({ name, json: edited }, { key: granterKp.publicKey, grant: { seat: grantee, keys: [granteeKey] } }, granterKp.privateKeyPem);
};

// Explicit range/name write (spec §5 tests): a real Client always starts fresh at counter 0 per
// fixture call (see grantAt's comment above), so two writes from the SAME seat that must straddle
// a chosen revocation frontier need explicit range control — the same reasoning as grantAt.
const writeAt = (
  seat: string, kp: { publicKey: string; privateKeyPem: string },
  seq: number, range: string, name: string, text = "x",
): F => {
  const c = new Client(seat, base);
  const f = c.append(text, "test/fold", 0);
  const edited = f.json
    .replace(/"range":"[^"]*"/, `"range":"${range}"`)
    .replace(/"seq":\s*\d+/, `"seq": ${seq}`);
  return signTxnFile({ name, json: edited }, { key: kp.publicKey }, kp.privateKeyPem);
};

// A revoke txn by `revoker`, retiring `grantFile` at `frontier` (spec §5). `carrier` disambiguates
// the filename the same way grantBy's does, for the common case where the revoke's OWN range is
// irrelevant to the test.
const revokeBy = (
  revoker: string, revokerKp: { publicKey: string; privateKeyPem: string },
  grantFile: string, frontier: number, seq = 3, carrier = ".",
): F => {
  const c = new Client(revoker, base);
  const f = c.append(carrier, "test/fold", 0);
  const bumped = { name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: revokerKp.publicKey, revoke: { grant: grantFile, frontier } }, revokerKp.privateKeyPem);
};

// Like revokeBy, but with an explicit name/range — for a revoke whose OWN range must sit in a
// specific place relative to the frontier it declares (the "excludes itself" edge case).
const revokeAt = (
  revoker: string, revokerKp: { publicKey: string; privateKeyPem: string },
  grantFile: string, frontier: number, seq: number, range: string, name: string,
): F => {
  const c = new Client(revoker, base);
  const f = c.append(".", "test/fold", 0);
  const edited = f.json
    .replace(/"range":"[^"]*"/, `"range":"${range}"`)
    .replace(/"seq":\s*\d+/, `"seq": ${seq}`);
  return signTxnFile({ name, json: edited }, { key: revokerKp.publicKey, revoke: { grant: grantFile, frontier } }, revokerKp.privateKeyPem);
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
    writeBy("cc/x", k1, 7, " (k1)"),                       // signed by the WINNING key
    writeBy("cc/x", k2, 8, " (k2)"),                       // signed by the losing key — distinct label so the two writes don't share a filename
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

test("SAME-KEY re-grant: a duplicate grant binding the SAME key is chain-valid, not quarantined (spec §3a rule 2 scopes conflict to DIFFERENT keys; task-6 review Finding 2)", () => {
  const nik = mintKeypair();
  const set = [
    birthOf("julian"),
    grantBy("julian", founder, "nik", nik.publicKey, 3, "first"),  // distinct carrier -> distinct filename
    grantBy("julian", founder, "nik", nik.publicKey, 4, "second"), // SAME key, later seq -- an idempotent duplicate
    writeBy("nik", nik, 6),
  ];
  const r = classifyRecord(set);
  expect(r.kind).toBe("signed");
  if (r.kind === "signed") {
    expect(r.quarantined).toHaveLength(0); // neither grant is a "conflict" -- they bind the SAME key
    expect(r.authorized.get("nik")).toEqual([nik.publicKey]);
    expect(r.valid.size).toBe(set.length); // every file, including BOTH grants, chain-valid
  }
  for (const p of shuffles(set, 10)) expect(JSON.stringify(classifyRecord(p))).toBe(JSON.stringify(r));
});

test("self-grants only at birth: a member re-binding their own seat is not chain-valid (spec §3a rule 3)", () => {
  const fresh = mintKeypair();
  const set = [birthOf("julian"), grantBy("julian", founder, "julian", fresh.publicKey, 3)];
  const r = classifyRecord(set);
  expect(r.kind).toBe("signed"); // hard assertion (task-2 fix-round minor): no vacuous pass below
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
  expect(r.kind).toBe("signed"); // hard assertion (task-2 fix-round minor): no vacuous pass below
  if (r.kind === "signed") expect(r.quarantined.map((q) => q.reason).join(" ")).toMatch(/key|authorized/i);
});

// --- Fix round 1: task-2 review Finding 1 (rule 2 must be GLOBAL, not per-pass) ---

test("rule 2 is GLOBAL, not per-pass: a later-checkable but canonically-earlier grant still wins (review Finding 1)", () => {
  const mid = mintKeypair(); const k1 = mintKeypair(); const k2 = mintKeypair();
  // cc/mid grants cc/a -> k1 at seq 2 (canonically earliest binding for cc/a) — but cc/mid
  // itself isn't authorized until g3 lands, so this grant isn't CHECKABLE until a second pass.
  const g1 = grantBy("cc/mid", mid, "cc/a", k1.publicKey, 2);
  // julian (founder) grants cc/a -> k2 at seq 3 (canonically LATER) — but julian is authorized
  // from birth, so this is checkable immediately, in pass 1. A per-pass-only fold picks this as
  // cc/a's winner right away and never revisits it — the exact bug the review found.
  // (Distinct carrier text on g2/g3: julian issues both, and identical carrier text would give
  // them the identical file name — the same collision class writeBy's `label` avoids above.)
  const g2 = grantBy("julian", founder, "cc/a", k2.publicKey, 3, "to-cc/a");
  const g3 = grantBy("julian", founder, "cc/mid", mid.publicKey, 4, "to-cc/mid"); // authorizes cc/mid
  const w1 = writeBy("cc/a", k1, 7, " (k1)");
  const w2 = writeBy("cc/a", k2, 8, " (k2)");
  const set = [birthOf("julian"), g1, g2, g3, w1, w2];
  const r = classifyRecord(set);
  expect(r.kind).toBe("signed");
  if (r.kind !== "signed") return;
  // The spec's rule is unconditional canonical-first, not "first discovered": g1/k1 (seq 2)
  // must win over g2/k2 (seq 3) even though g2 was checkable a full pass earlier.
  expect(r.authorized.get("cc/a")).toEqual([k1.publicKey]);
  expect(r.valid.has(g1.name)).toBe(true);
  expect(r.valid.has(w1.name)).toBe(true);
  expect(r.quarantined.some((q) => q.name === g2.name)).toBe(true);
  expect(r.quarantined.some((q) => q.name === w2.name)).toBe(true);
  const canon = JSON.stringify(r);
  for (const p of shuffles(set, 10)) expect(JSON.stringify(classifyRecord(p))).toBe(canon);
});

test("cascade: a rule-2 restart re-resolves a downstream grant made by the losing key (review Finding 1's named hazard)", () => {
  const mid = mintKeypair();
  const k1 = mintKeypair(); // cc/mid's grant to cc/a — the TRUE (canonically earliest) winner
  const k2 = mintKeypair(); // julian's grant to cc/a — the per-pass-only trap, must lose
  const k3 = mintKeypair(); // seat "b", granted by the LOSING key — must end up unauthorized
  const k4 = mintKeypair(); // seat "c", granted by the WINNING key — must end up authorized

  const g1 = grantBy("cc/mid", mid, "cc/a", k1.publicKey, 2);
  const g2 = grantBy("julian", founder, "cc/a", k2.publicKey, 3, "to-cc/a");
  const g3 = grantBy("julian", founder, "cc/mid", mid.publicKey, 4, "to-cc/mid");
  // Downstream grant SIGNED BY THE LOSING KEY: if cc/a's provisional (wrong) binding to k2 were
  // left standing, this would wrongly authorize "b". Under the fix it must never resolve, since
  // authorized["cc/a"] converges to [k1], not [k2]. (Distinct-LENGTH carrier text from gWinner
  // below — same granter cc/a issues both, and same-LENGTH text allocates the same range, which
  // collides on file name just as readily as identical text does; "to-b"/"to-c" both being 4
  // chars is exactly this trap, caught only by running the fixture and inspecting the names.)
  const gLoser = grantBy("cc/a", k2, "b", k3.publicKey, 9, "granting to b");
  // Downstream grant signed by the TRUE winning key: must resolve once cc/a converges to k1.
  const gWinner = grantBy("cc/a", k1, "c", k4.publicKey, 10, "c");
  const wLoser = writeBy("b", k3, 11);
  const wWinner = writeBy("c", k4, 12);

  const set = [birthOf("julian"), g1, g2, g3, gLoser, gWinner, wLoser, wWinner];
  const r = classifyRecord(set);
  expect(r.kind).toBe("signed");
  if (r.kind !== "signed") return;

  expect(r.authorized.get("cc/a")).toEqual([k1.publicKey]);

  // The cascade: the restart that corrects cc/a's binding must also un-authorize everything
  // that only the DISCREDITED key had granted — "the downstream grant must re-resolve".
  expect(r.authorized.has("b")).toBe(false);
  expect(r.valid.has(gLoser.name)).toBe(false);
  expect(r.valid.has(wLoser.name)).toBe(false);
  expect(r.quarantined.some((q) => q.name === gLoser.name)).toBe(true);
  expect(r.quarantined.some((q) => q.name === wLoser.name)).toBe(true);

  // ...while the grant signed under the TRUE winning key resolves normally.
  expect(r.authorized.get("c")).toEqual([k4.publicKey]);
  expect(r.valid.has(gWinner.name)).toBe(true);
  expect(r.valid.has(wWinner.name)).toBe(true);

  // "From-scratch" comparison (review's own phrasing): an uncontested record that grants cc/a
  // directly with the winning key — no rule-2 contention to resolve at all — must reach the
  // SAME downstream state for the shared gWinner/wWinner files as the contested-and-restarted
  // record above. This is the proof that the restart converges to what an uncontested fold
  // would have produced, not to some restart-specific artifact.
  const clean = classifyRecord([birthOf("julian"), grantBy("julian", founder, "cc/a", k1.publicKey, 3), gWinner, wWinner]);
  expect(clean.kind).toBe("signed");
  if (clean.kind !== "signed") return;
  expect(clean.authorized.get("c")).toEqual(r.authorized.get("c"));
  expect(clean.valid.has(gWinner.name)).toBe(r.valid.has(gWinner.name));
  expect(clean.valid.has(wWinner.name)).toBe(r.valid.has(wWinner.name));
});

// --- Fix round 1: task-2 review Finding 2 (canonical order must be total, never leak arrival order) ---

test("canonical order is total: a tie on (seq, agent, from-counter) breaks on the full range string, not arrival order (review Finding 2)", () => {
  const k1 = mintKeypair(); const k2 = mintKeypair();
  // Two hand-crafted julian-signed grants for cc/a, same seq, same agent, same from-counter (90)
  // — an identical (seq, agent, from-counter) triple — but different full range strings and
  // different names, exactly as two independently-arriving files could never coincide in a real
  // directory but nothing on read enforces that.
  const gA = grantAt("julian", founder, "cc/a", k1.publicKey, 3, "90", "julian.90.json");
  const gB = grantAt("julian", founder, "cc/a", k2.publicKey, 3, "90-91", "julian.90-91.json");
  const set = [birthOf("julian"), gA, gB];
  const r = classifyRecord(set);
  expect(r.kind).toBe("signed");
  if (r.kind !== "signed") return;
  // "90" is a strict prefix of "90-91", so it sorts first — gA/k1 must be the canonical-first
  // winner, deterministically, regardless of which order the two files arrive in.
  expect(r.authorized.get("cc/a")).toEqual([k1.publicKey]);
  const canon = JSON.stringify(r);
  for (const p of shuffles(set, 20)) expect(JSON.stringify(classifyRecord(p))).toBe(canon);
});

// --- Fix round 2: task-7 review Ruling 12 (a renamed file must fail verification for real) ---

test("Ruling 12: a validly-signed envelope posted under a MISMATCHED filename quarantines, never valid — the reviewer's exact construction", () => {
  // The reviewer's live probe: a julian-signed, julian-authored envelope, physically named as
  // though it were nik's file. Before this fix `classifyRecord` used the filename only as a map
  // key/tiebreak and never compared it to the envelope's own `agent`/`range` — this landed
  // `valid`, silently binding range 1-22 in NIK's counter ledger despite nik never writing it and
  // never even being granted.
  const impostor = writeBy("julian", founder, 5);
  const renamed: F = { ...impostor, name: "nik.1-22.json" };
  const set = [birthOf("julian"), renamed];
  const r = classifyRecord(set);
  expect(r.kind).toBe("signed");
  if (r.kind !== "signed") return;
  expect(r.quarantined).toHaveLength(1);
  expect(r.valid.has("nik.1-22.json")).toBe(false);
  const reason = r.quarantined[0]!.reason;
  expect(r.quarantined[0]!.name).toBe("nik.1-22.json");
  expect(reason).toMatch(/does not match its envelope's/);
  expect(reason).toMatch(/nik\.1-22\.json/);
  // The envelope's OWN name -- julian's real range -- is what the reason must name as expected,
  // proving the check compares against the ENVELOPE, not some fixed template.
  expect(reason).toContain(impostor.name);

  // Shuffle-stable (spec §3's adversarial gate): mixed in with an unrelated legitimate write,
  // the mismatch is quarantined identically regardless of arrival order.
  const mixed = [birthOf("julian"), writeBy("julian", founder, 6, "-legit"), renamed];
  const first = classifyRecord(mixed);
  expect(first.kind).toBe("signed");
  if (first.kind !== "signed") return;
  expect(first.quarantined.map((q) => q.name)).toEqual(["nik.1-22.json"]);
  const canon = JSON.stringify(first, (_k, v) => (v instanceof Map ? [...v.entries()].sort() : v instanceof Set ? [...v].sort() : v));
  for (const p of shuffles(mixed, 20)) {
    const shuffled = classifyRecord(p);
    expect(JSON.stringify(shuffled, (_k, v) => (v instanceof Map ? [...v.entries()].sort() : v instanceof Set ? [...v].sort() : v))).toBe(canon);
  }
});

test("Ruling 12: the reverse direction stays safe — an UNGRANTED seat's envelope under a grammatically-legit filename still refuses", () => {
  // Confirms authorization was never the gap: only ATTRIBUTION (filename vs envelope) was.
  const intruder = mintKeypair();
  const forged = writeBy("intruder", intruder, 5);
  const set = [birthOf("julian"), forged];
  const r = classifyRecord(set);
  expect(r.kind).toBe("signed");
  if (r.kind !== "signed") return;
  expect(r.valid.has(forged.name)).toBe(false);
  expect(r.quarantined.map((q) => q.reason).join(" ")).toMatch(/authorized|not chain-valid/i);
});

test("Ruling 12: a renamed FOUNDING file cannot found a record either — denies as malformed-signed, never forges a birth", () => {
  const impostor = birthOf("julian");
  const renamed: F = { ...impostor, name: "nik.0.json" };
  const r = classifyRecord([renamed]);
  expect(r.kind).toBe("malformed-signed");
  if (r.kind !== "malformed-signed") return;
  expect(r.withheld).toEqual(["nik.0.json"]);
});

// --- Task 1 (kasten-sync slice 4): the `revoke` field and the frontier rule (spec §5) ---

test("revoke: founder revokes a granted seat at frontier F — at-or-under stays valid, above quarantines with the verbatim frontier reason (spec §5)", () => {
  const nik = mintKeypair();
  const grant = grantBy("julian", founder, "nik", nik.publicKey, 3);
  const below = writeAt("nik", nik, 5, "10-12", "nik.10-12.json");
  const above = writeAt("nik", nik, 6, "13-15", "nik.13-15.json");
  const revoke = revokeBy("julian", founder, grant.name, 12, 7, "rv1");
  const set = [birthOf("julian"), grant, below, above, revoke];
  const check = (r: ReturnType<typeof classifyRecord>): void => {
    expect(r.kind).toBe("signed");
    if (r.kind !== "signed") return;
    expect(r.valid.has(below.name)).toBe(true);
    expect(r.valid.has(above.name)).toBe(false);
    const q = r.quarantined.find((x) => x.name === above.name);
    expect(q?.reason).toMatch(/revoked at frontier 12: range ends above it/);
    expect(r.revoked.get("nik")).toEqual({ frontier: 12, by: "julian", grant: grant.name });
  };
  check(classifyRecord(set));
  for (const p of shuffles(set, 8)) check(classifyRecord(p));
});

test("revoke: third-replica convergence — set S = {birth, grant, straddling writes, revoke at F}; the above-F range quarantines in EVERY arrival order (tracer arm a, set-level, spec §5)", () => {
  const nik = mintKeypair();
  const grant = grantBy("julian", founder, "nik", nik.publicKey, 3);
  const early = writeAt("nik", nik, 5, "1-5", "nik.1-5.json"); // 1..F (F=5)
  const late = writeAt("nik", nik, 6, "6-8", "nik.6-8.json"); // F+1..F+3
  const revoke = revokeBy("julian", founder, grant.name, 5, 7, "rv2");
  const set = [birthOf("julian"), grant, early, late, revoke];
  const check = (r: ReturnType<typeof classifyRecord>): void => {
    expect(r.kind).toBe("signed");
    if (r.kind !== "signed") return;
    expect(r.valid.has(early.name)).toBe(true);
    expect(r.valid.has(late.name)).toBe(false);
  };
  check(classifyRecord(set));
  for (const p of shuffles(set, 8)) check(classifyRecord(p));
});

test("revoke authority mirrors granting: a non-founder revoking an equal/higher-sorting seat is not chain-valid; self-revocation is always allowed (spec §5)", () => {
  const nik = mintKeypair();
  const zz = mintKeypair();
  const grantNik = grantBy("julian", founder, "nik", nik.publicKey, 3, "to-nik");
  const grantZz = grantBy("julian", founder, "zz", zz.publicKey, 4, "to-zz");
  // "zz" does not sort strictly below "nik" -- nik has no authority to revoke it.
  const badRevoke = revokeBy("nik", nik, grantZz.name, 2, 6);
  const setBad = [birthOf("julian"), grantNik, grantZz, badRevoke];
  const rBad = classifyRecord(setBad);
  expect(rBad.kind).toBe("signed");
  if (rBad.kind === "signed") {
    expect(rBad.revoked.has("zz")).toBe(false);
    expect(rBad.quarantined.some((q) => q.name === badRevoke.name)).toBe(true);
  }

  // self-revoke: nik revoking nik's own grant is always allowed, even though nik is not the
  // founder. Frontier 10 comfortably covers the revoke's OWN natural range (carrier "self" -> "0-4")
  // so this is an ordinary successful self-revoke, not the self-defeating edge case pinned below.
  const selfRevoke = revokeBy("nik", nik, grantNik.name, 10, 6, "self");
  const setSelf = [birthOf("julian"), grantNik, selfRevoke];
  const rSelf = classifyRecord(setSelf);
  expect(rSelf.kind).toBe("signed");
  if (rSelf.kind === "signed") {
    expect(rSelf.revoked.get("nik")).toEqual({ frontier: 10, by: "nik", grant: grantNik.name });
    expect(rSelf.valid.has(selfRevoke.name)).toBe(true);
  }
});

test("revoke: dual chain-valid revokes retiring the same seat — canonical-first wins, deterministic under shuffle (spec §5, reusing §3a rule 2's adjudication)", () => {
  const nik = mintKeypair();
  const grant = grantBy("julian", founder, "nik", nik.publicKey, 3);
  const early = writeAt("nik", nik, 8, "1-5", "nik.1-5.json");
  const revokeEarly = revokeBy("julian", founder, grant.name, 10, 4, "first"); // canonically earlier (seq 4)
  const revokeLate = revokeBy("julian", founder, grant.name, 2, 5, "second"); // seq 5, later
  const set = [birthOf("julian"), grant, early, revokeEarly, revokeLate];
  const check = (r: ReturnType<typeof classifyRecord>): void => {
    expect(r.kind).toBe("signed");
    if (r.kind !== "signed") return;
    expect(r.revoked.get("nik")).toEqual({ frontier: 10, by: "julian", grant: grant.name });
    expect(r.valid.has(revokeEarly.name)).toBe(true);
    expect(r.valid.has(revokeLate.name)).toBe(false);
    expect(r.valid.has(early.name)).toBe(true); // range end 5 <= the WINNING frontier 10
  };
  check(classifyRecord(set));
  for (const p of shuffles(set, 8)) check(classifyRecord(p));
});

test("revoke: cascade — B revoked at F had granted C above F; C's grant falls, C's txns quarantine, restart converges (spec §5)", () => {
  const bKp = mintKeypair();
  const cKp = mintKeypair();
  const grantB = grantBy("julian", founder, "b", bKp.publicKey, 3);
  const grantC = grantAt("b", bKp, "c", cKp.publicKey, 5, "10-11", "b.10-11.json"); // rangeEnd 11 > F=5
  const revoke = revokeBy("julian", founder, grantB.name, 5, 6, "rv3");
  const writeC = writeAt("c", cKp, 7, "0-2", "c.0-2.json");
  const set = [birthOf("julian"), grantB, grantC, revoke, writeC];
  const check = (r: ReturnType<typeof classifyRecord>): void => {
    expect(r.kind).toBe("signed");
    if (r.kind !== "signed") return;
    expect(r.revoked.get("b")).toEqual({ frontier: 5, by: "julian", grant: grantB.name });
    expect(r.authorized.has("c")).toBe(false);
    expect(r.valid.has(grantC.name)).toBe(false);
    expect(r.valid.has(writeC.name)).toBe(false);
  };
  check(classifyRecord(set));
  for (const p of shuffles(set, 8)) check(classifyRecord(p));
});

test("revoke: a revoked seat is never re-granted — the new grant is not chain-valid with the verbatim reason (spec §5)", () => {
  const nik = mintKeypair();
  const nik2 = mintKeypair();
  const grant = grantBy("julian", founder, "nik", nik.publicKey, 3);
  const revoke = revokeBy("julian", founder, grant.name, 0, 4, "rv4");
  const regrant = grantBy("julian", founder, "nik", nik2.publicKey, 5, "regrant");
  const set = [birthOf("julian"), grant, revoke, regrant];
  const check = (r: ReturnType<typeof classifyRecord>): void => {
    expect(r.kind).toBe("signed");
    if (r.kind !== "signed") return;
    expect(r.valid.has(regrant.name)).toBe(false);
    const q = r.quarantined.find((x) => x.name === regrant.name);
    expect(q?.reason).toMatch(/grant retired by revocation/);
    expect(r.authorized.get("nik")).toEqual([nik.publicKey]); // original binding unaffected
  };
  check(classifyRecord(set));
  for (const p of shuffles(set, 8)) check(classifyRecord(p));
});

test("revoke: naming a grant file that does not exist in the set is not chain-valid — nothing retired (edge case)", () => {
  const revoke = revokeBy("julian", founder, "nobody.0.json", 3, 3);
  const set = [birthOf("julian"), revoke];
  const r = classifyRecord(set);
  expect(r.kind).toBe("signed");
  if (r.kind !== "signed") return;
  expect(r.revoked.size).toBe(0);
  expect(r.valid.has(revoke.name)).toBe(false);
});

test("revoke: the founder revoking themselves frontier-quarantines their later writes WITHOUT unfounding the record (pinned edge case: self-revoke of the founder)", () => {
  const birth = birthOf("julian");
  const laterBelow = writeAt("julian", founder, 3, "1-2", "julian.1-2.json");
  const laterAbove = writeAt("julian", founder, 4, "3-6", "julian.3-6.json");
  const revoke = revokeBy("julian", founder, birth.name, 2, 5);
  const set = [birth, laterBelow, laterAbove, revoke];
  const check = (r: ReturnType<typeof classifyRecord>): void => {
    expect(r.kind).toBe("signed"); // must NOT unfound: the founding txn's own validity is untouched
    if (r.kind !== "signed") return;
    expect(r.founder).toBe("julian");
    expect(r.valid.has(birth.name)).toBe(true); // range "0" <= any frontier >= 0, by construction
    expect(r.valid.has(laterBelow.name)).toBe(true);
    expect(r.valid.has(laterAbove.name)).toBe(false);
    expect(r.revoked.get("julian")).toEqual({ frontier: 2, by: "julian", grant: birth.name });
  };
  check(classifyRecord(set));
  for (const p of shuffles(set, 8)) check(classifyRecord(p));
});

test("revoke: a self-revoke whose OWN range sits above the frontier it declares is self-defeating — the revoke quarantines and the seat is never actually revoked, deterministic under shuffle (pinned edge case)", () => {
  const nik = mintKeypair();
  const grant = grantBy("julian", founder, "nik", nik.publicKey, 3);
  // nik revokes nik at frontier 2, but WRITES the revoke itself at range "5-6" (rangeEnd 6 > 2) --
  // a claim that excludes its own instrument. An ordinary later write by nik, also above frontier
  // 2, pins that nothing of nik's falls once the revoke is discovered to be self-defeating.
  const revoke = revokeAt("nik", nik, grant.name, 2, 5, "5-6", "nik.5-6.json");
  const laterWrite = writeAt("nik", nik, 6, "7-9", "nik.7-9.json");
  const set = [birthOf("julian"), grant, revoke, laterWrite];
  const check = (r: ReturnType<typeof classifyRecord>): void => {
    expect(r.kind).toBe("signed");
    if (r.kind !== "signed") return;
    expect(r.revoked.has("nik")).toBe(false); // the only revoke instrument invalidated itself
    expect(r.valid.has(revoke.name)).toBe(false); // the revoke txn itself quarantines
    expect(r.valid.has(laterWrite.name)).toBe(true); // nothing else of nik's is touched
    expect(r.authorized.get("nik")).toEqual([nik.publicKey]);
    // Fix round 2 (controller ruling): the paradox is resolved by deterministic voiding, not by
    // ratcheting a plain frontier violation — pin the verbatim reason fragment.
    const q = r.quarantined.find((x) => x.name === revoke.name);
    expect(q?.reason).toMatch(/self-defeating revocation: voided/);
  };
  check(classifyRecord(set));
  for (const p of shuffles(set, 8)) check(classifyRecord(p));
});

// --- Fix round 1 (task-1 review): a duplicate-loser revoke must NOT be permanently ratcheted ---

test("revoke: a duplicate-loser revoke becomes the winner once the revoke it lost to falls — the reviewer's Finding-1 construction (spec §5, deterministic under shuffle)", () => {
  const nik = mintKeypair();
  const zz = mintKeypair();
  const GN = grantBy("julian", founder, "nik", nik.publicKey, 3, "to-nik");
  const GZ = grantBy("julian", founder, "zz", zz.publicKey, 4, "to-zz");
  // R0: zz revokes nik via GN, own range end 5, seq 5 -- canonically FIRST among the two revokes
  // of nik, so it wins the round-1 tiebreak against R1 below. zz has authority ("nik" < "zz").
  const R0 = revokeAt("zz", zz, GN.name, 3, 5, "1-5", "zz.1-5.json");
  // R1: julian (founder) ALSO revokes nik via GN, at frontier 1, seq 6 -- canonically LATER, so it
  // loses the round-1 tiebreak against R0.
  const R1 = revokeBy("julian", founder, GN.name, 1, 6, "r1");
  // RZ: julian revokes zz via GZ at frontier 2. zz's own revoke R0 has range end 5 > 2, so R0
  // falls -- it was signed by a seat (zz) this record now establishes as revoked above its own
  // frontier. Once R0 falls, R1 is the ONLY surviving revoke of nik, and must become the winner --
  // NOT stay excluded under R0's now-stale "duplicate loser" verdict.
  const RZ = revokeBy("julian", founder, GZ.name, 2, 7, "rz");
  const set = [birthOf("julian"), GN, GZ, R0, R1, RZ];
  const check = (r: ReturnType<typeof classifyRecord>): void => {
    expect(r.kind).toBe("signed");
    if (r.kind !== "signed") return;
    expect(r.revoked.get("nik")).toEqual({ frontier: 1, by: "julian", grant: GN.name });
    expect(r.revoked.get("zz")).toEqual({ frontier: 2, by: "julian", grant: GZ.name });
    expect(r.valid.has(R1.name)).toBe(true); // the former loser is now the sole valid revoke of nik
    expect(r.valid.has(R0.name)).toBe(false); // R0 falls -- signed by zz, above zz's own frontier
    expect(r.valid.has(RZ.name)).toBe(true);
  };
  check(classifyRecord(set));
  for (const p of shuffles(set, 8)) check(classifyRecord(p));
});

test("revoke: a blocked re-grant un-blocks once the revocation that blocked it is itself invalidated (spec §5, Finding-3 fixture, deterministic under shuffle)", () => {
  const nik = mintKeypair();
  const zz = mintKeypair();
  const GN = grantBy("julian", founder, "nik", nik.publicKey, 3, "to-nik");
  const GZ = grantBy("julian", founder, "zz", zz.publicKey, 4, "to-zz");
  // zz revokes nik via GN, own range end 3, frontier 1 -- the ONLY revoke of nik.
  const Rzn = revokeAt("zz", zz, GN.name, 1, 5, "1-3", "zz.1-3.json");
  // julian revokes zz via GZ at frontier 0 -- Rzn (signed by zz, range end 3) falls (3 > 0), and
  // since it was nik's ONLY revoke instrument, nik ends up NOT revoked at all once this settles.
  const Rz = revokeBy("julian", founder, GZ.name, 0, 6, "rz");
  // A re-grant of nik with the SAME key as GN: while nik's revocation (via Rzn) still looks live,
  // Phase A's early "never re-granted" check blocks this transiently -- but it must un-block once
  // Rzn is found to have fallen, landing VALID as an ordinary same-key idempotent duplicate (rule
  // 2's own carve-out), never quarantined with the retirement reason.
  const regrant = grantBy("julian", founder, "nik", nik.publicKey, 7, "regrant");
  const set = [birthOf("julian"), GN, GZ, Rzn, Rz, regrant];
  const check = (r: ReturnType<typeof classifyRecord>): void => {
    expect(r.kind).toBe("signed");
    if (r.kind !== "signed") return;
    expect(r.revoked.has("nik")).toBe(false); // Rzn fell -- nik's only revoke instrument is gone
    expect(r.revoked.get("zz")).toEqual({ frontier: 0, by: "julian", grant: GZ.name });
    expect(r.valid.has(Rzn.name)).toBe(false);
    expect(r.valid.has(regrant.name)).toBe(true); // un-blocked, not stuck on the stale reason
    expect(r.authorized.get("nik")).toEqual([nik.publicKey]);
  };
  check(classifyRecord(set));
  for (const p of shuffles(set, 8)) check(classifyRecord(p));
});

test("revoke: frontier boundary — rangeEnd exactly F stays valid, F+1 quarantines (pin, deterministic under shuffle)", () => {
  const nik = mintKeypair();
  const grant = grantBy("julian", founder, "nik", nik.publicKey, 3);
  const atFrontier = writeAt("nik", nik, 5, "1-7", "nik.1-7.json"); // rangeEnd exactly 7
  const pastFrontier = writeAt("nik", nik, 6, "8-8", "nik.8-8.json"); // rangeEnd 8 = F+1
  const revoke = revokeBy("julian", founder, grant.name, 7, 7, "rvb");
  const set = [birthOf("julian"), grant, atFrontier, pastFrontier, revoke];
  const check = (r: ReturnType<typeof classifyRecord>): void => {
    expect(r.kind).toBe("signed");
    if (r.kind !== "signed") return;
    expect(r.valid.has(atFrontier.name)).toBe(true);
    expect(r.valid.has(pastFrontier.name)).toBe(false);
  };
  check(classifyRecord(set));
  for (const p of shuffles(set, 8)) check(classifyRecord(p));
});

// --- Fix round 2 (controller ruling): pure iteration, no consequence-ratcheting at all ---

test("revoke: a bad-target revoke becomes effective once its target grant becomes the rule-2 winner — the re-review's Finding-4 construction (spec §5, deterministic under shuffle)", () => {
  const nik1 = mintKeypair();
  const nik2 = mintKeypair();
  const birth = birthOf("julian");
  // G1: founder grants nik, canonically first (seq 3), rangeEnd 20 -- wins rule 2 today.
  const G1 = grantAt("julian", founder, "nik", nik1.publicKey, 3, "1-20", "julian.1-20.json");
  // G2: founder grants nik AGAIN, different key, seq 4 (later) -- loses rule 2's tiebreak today,
  // rangeEnd 2 (small, so it survives any frontier the founder later declares against themselves).
  const G2 = grantAt("julian", founder, "nik", nik2.publicKey, 4, "1-2", "julian.1-2.json");
  // The founder self-revokes (naming the founding txn) at frontier 15: G1 (signed by the
  // now-revoked founder, rangeEnd 20 > 15) falls; G2 (rangeEnd 2 <= 15) survives and becomes the
  // SOLE, and therefore winning, grant for nik. Distinct carrier LENGTHS from R2 below -- both are
  // julian-signed revokes, and same-length carrier text would allocate the same range/filename.
  const selfRevoke = revokeBy("julian", founder, birth.name, 15, 5, "self-rev");
  // R2 names G2 as its target -- bad-target on the VERY FIRST round (G2 is still rule-2's loser
  // then), but chain-valid once the fold converges and G2 has become nik's winning grant. Own
  // rangeEnd stays well under the founder's frontier (15) either way.
  const R2 = revokeBy("julian", founder, G2.name, 0, 6, "r2-revoke");
  const set = [birth, G1, G2, selfRevoke, R2];
  const check = (r: ReturnType<typeof classifyRecord>): void => {
    expect(r.kind).toBe("signed");
    if (r.kind !== "signed") return;
    expect(r.revoked.get("julian")).toEqual({ frontier: 15, by: "julian", grant: birth.name });
    expect(r.authorized.get("nik")).toEqual([nik2.publicKey]); // G2 is the converged winner
    expect(r.valid.has(G1.name)).toBe(false); // cascade-fell: signed by the now-revoked founder
    expect(r.valid.has(G2.name)).toBe(true);
    expect(r.valid.has(R2.name)).toBe(true); // R2 is effective, not permanently bad-target
    expect(r.revoked.get("nik")).toEqual({ frontier: 0, by: "julian", grant: G2.name });
  };
  check(classifyRecord(set));
  for (const p of shuffles(set, 8)) check(classifyRecord(p));
});

test("revoke: a grant-cascade exclusion un-falls once the revocation that caused it is itself invalidated — the re-review's Finding-5 construction (spec §5, deterministic under shuffle)", () => {
  const bb = mintKeypair();
  const zz = mintKeypair();
  const aa = mintKeypair();
  // Distinct carrier LENGTHS: both grants are julian-signed, so same-length carrier text would
  // allocate the same range and collide on filename (the class of bug the grantBy/writeBy `label`
  // comments already warn about above).
  const Gbb = grantBy("julian", founder, "bb", bb.publicKey, 3, "to-bb");
  const Gzz = grantBy("julian", founder, "zz", zz.publicKey, 4, "grant-to-zz");
  // bb grants aa (GC), rangeEnd 5. Explicit name matches the explicit range (agent.range.json).
  const GC = grantAt("bb", bb, "aa", aa.publicKey, 5, "1-5", "bb.1-5.json");
  // zz revokes bb via Gbb at frontier 2, own rangeEnd 10 -- GC (signed by bb, rangeEnd 5 > 2)
  // cascade-falls once this lands.
  const RB = revokeAt("zz", zz, Gbb.name, 2, 6, "1-10", "zz.1-10.json");
  // The founder then revokes zz via Gzz at frontier 1 -- RB (signed by zz, own rangeEnd 10 > 1)
  // itself falls, so bb is NEVER actually revoked in the converged answer, and GC must un-fall.
  const RZ = revokeBy("julian", founder, Gzz.name, 1, 7, "rz");
  const set = [birthOf("julian"), Gbb, Gzz, GC, RB, RZ];
  const check = (r: ReturnType<typeof classifyRecord>): void => {
    expect(r.kind).toBe("signed");
    if (r.kind !== "signed") return;
    expect(r.revoked.get("zz")).toEqual({ frontier: 1, by: "julian", grant: Gzz.name });
    expect(r.revoked.has("bb")).toBe(false); // RB fell -- bb was never actually revoked
    expect(r.valid.has(RB.name)).toBe(false);
    expect(r.valid.has(GC.name)).toBe(true); // un-fallen
    expect(r.authorized.get("aa")).toEqual([aa.publicKey]);
  };
  check(classifyRecord(set));
  for (const p of shuffles(set, 8)) check(classifyRecord(p));
});

test("revoke: a mutual self-defeating pair — void the canonically-LAST flipper, not the first (spec §5 amendment; sabotage target)", () => {
  const zz = mintKeypair();
  const GZ = grantBy("julian", founder, "zz", zz.publicKey, 3, "to-zz");
  const birth = birthOf("julian");
  // RAB: julian revokes zz via GZ, frontier 2, own rangeEnd 3, seq 10 -- canonically FIRST.
  const RAB = revokeAt("julian", founder, GZ.name, 2, 10, "1-3", "julian.1-3.json");
  // RBA: zz revokes julian via the founding txn, frontier 1, own rangeEnd 5, seq 11 --
  // canonically LAST. Whichever of RAB/RBA wins round 1 makes the OTHER's signer look revoked,
  // and the other's own range (3 for RAB against a frontier of 1; 5 for RBA against a frontier of
  // 2) exceeds that frontier either way -- a genuine mutual paradox, not resolvable by iteration
  // alone. The ruling: void the canonically-LAST flipper (RBA) -- zz ends up revoked via RAB,
  // julian is never revoked, RBA is the one that quarantines as voided.
  const RBA = revokeAt("zz", zz, birth.name, 1, 11, "1-5", "zz.1-5.json");
  const set = [birth, GZ, RAB, RBA];
  const check = (r: ReturnType<typeof classifyRecord>): void => {
    expect(r.kind).toBe("signed");
    if (r.kind !== "signed") return;
    expect(r.revoked.get("zz")).toEqual({ frontier: 2, by: "julian", grant: GZ.name });
    expect(r.revoked.has("julian")).toBe(false);
    expect(r.valid.has(RAB.name)).toBe(true);
    expect(r.valid.has(RBA.name)).toBe(false);
    const q = r.quarantined.find((x) => x.name === RBA.name);
    expect(q?.reason).toMatch(/self-defeating revocation: voided/);
  };
  check(classifyRecord(set));
  for (const p of shuffles(set, 8)) check(classifyRecord(p));
});
