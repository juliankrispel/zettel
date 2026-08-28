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
