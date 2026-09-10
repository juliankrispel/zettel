// THE EPOCH DAG FOLD AND THE WRITER DECISION (spec §4.3–§4.7). Fixture helpers mirror
// identity-fold.test.ts; sealed files are built with Task 4's signSealedTxnFile. The seal
// content is irrelevant to the fold (it never decrypts), so every file's `enc` is a fixed "AA".
import { expect, test } from "vitest";
import { doc as emptyDocOf, serialize } from "@zettel/model";
import { classifyRecord, mintKeypair, signSealedTxnFile, signTxnFile, type TxnFile } from "./index.ts";
import { mintBoxKeypair, mintEpochKey, mintRecordSalt, wrapEpochKey } from "./seal.ts";
import { Client } from "./client-core.ts";
import { decideForWriter, epochsOf } from "./epochs.ts";

const kp = { julian: mintKeypair(), nik: mintKeypair(), ada: mintKeypair(), wen: mintKeypair() };
const box = { julian: mintBoxKeypair(), nik: mintBoxKeypair(), ada: mintBoxKeypair(), wen: mintBoxKeypair() };
const salt = mintRecordSalt();
const keys: Record<string, Buffer> = {};
const wrap = (epoch: string, granter: string, to: string) =>
  wrapEpochKey({ epochKey: keys[epoch] ??= mintEpochKey(), recordSalt: salt, epochName: epoch, granterSeat: granter, granteeSeat: to, granteeBox: box[to as keyof typeof box].publicKey });
const file = (seat: keyof typeof kp, range: string, seq: number, epoch: string, extra: Parameters<typeof signSealedTxnFile>[1] extends infer O ? Partial<O> : never = {}): TxnFile =>
  signSealedTxnFile({ name: `${seat}.${range}.json`, sealed: { epoch, enc: "AA" } }, { agent: seat, range, seq, key: kp[seat].publicKey, ...extra }, kp[seat].privateKeyPem);

const birth = file("julian", "0", 1, "julian.0.json", { grant: { seat: "julian", keys: [kp.julian.publicKey], box: box.julian.publicKey }, mint: { parents: [], salt }, wraps: [wrap("julian.0.json", "julian", "julian")] });
const grant = (granter: keyof typeof kp, range: string, seq: number, to: keyof typeof kp, epochs: string[]) =>
  file(granter, range, seq, epochs[epochs.length - 1]!, { grant: { seat: to, keys: [kp[to].publicKey], box: box[to].publicKey }, wraps: epochs.map((e) => wrap(e, granter, to)) });
const revoke = (revoker: keyof typeof kp, range: string, seq: number, grantFile: string, frontier: number, parents: string[], survivors: (keyof typeof kp)[]) => {
  const name = `${revoker}.${range}.json`;
  return file(revoker, range, seq, name, { revoke: { grant: grantFile, frontier }, mint: { parents }, wraps: survivors.map((s) => wrap(name, revoker, s)) });
};
const heal = (healer: keyof typeof kp, range: string, seq: number, parents: string[], members: (keyof typeof kp)[], rewrap: { epoch: string; to: keyof typeof kp }[] = []) => {
  const name = `${healer}.${range}.json`;
  return file(healer, range, seq, name, { mint: { parents }, wraps: [...members.map((s) => wrap(name, healer, s)), ...rewrap.map((r) => wrap(r.epoch, healer, r.to))] });
};
const signed = (files: TxnFile[]) => { const c = classifyRecord(files); if (c.kind !== "signed") throw new Error(c.kind); return c; };

test("a quiet record has one tip, full coverage, nothing owed", () => {
  const files = [birth, grant("julian", "1", 2, "nik", ["julian.0.json"]), grant("julian", "2", 3, "ada", ["julian.0.json"])];
  const v = epochsOf(signed(files), files);
  expect(v.tips).toEqual(["julian.0.json"]);
  expect([...v.coverage.get("julian.0.json")!].sort()).toEqual(["ada", "julian", "nik"]);
  expect(v.healOwed).toBe(false);
});

test("the partition: two concurrent revokes fork, both tips taint, the next eligible write heals", () => {
  const g1 = grant("julian", "1", 2, "nik", ["julian.0.json"]);
  const g2 = grant("julian", "2", 3, "ada", ["julian.0.json"]);
  const g3 = grant("julian", "3", 4, "wen", ["julian.0.json"]);
  // julian revokes nik at range 4 (wrapping julian, ada, wen — the survivors as julian saw them);
  // concurrently, at the same Lamport seq, julian's OTHER live session revokes wen at range 5
  // (wrapping julian, ada, nik) — the two revokes are the founder's own concurrent forks, neither
  // aware of the other, so both wrap a member the other has just revoked and both tips taint.
  const k1 = revoke("julian", "4", 5, g1.name, 10, ["julian.0.json"], ["julian", "ada", "wen"]);
  const k2 = revoke("julian", "5", 5, g3.name, 10, ["julian.0.json"], ["julian", "ada", "nik"]);
  const files = [birth, g1, g2, g3, k1, k2];
  const v = epochsOf(signed(files), files);
  expect([...v.tips].sort()).toEqual([k1.name, k2.name].sort());
  expect([...v.tainted].sort()).toEqual([k1.name, k2.name].sort()); // k1 wrapped wen (revoked by k2); k2 wrapped nik (revoked by k1)
  expect(v.healOwed).toBe(true);
  expect(v.eligible).toEqual(["ada", "julian"]);
  expect(v.expectedHealer).toBe("ada");
  const d = decideForWriter(v, signed(files), "ada", new Set(["julian.0.json", k1.name, k2.name]));
  expect(d.kind).toBe("heal-then-seal");
  if (d.kind !== "heal-then-seal") return;
  expect([...d.parents].sort()).toEqual([k1.name, k2.name].sort());
  expect([...d.wrapTo].sort()).toEqual(["ada", "julian"]);
  // after the heal, nothing is owed — the honest assertion is that the new tip is untainted, not
  // that `coverage` lacks nik/wen (coverage is members-only by construction, so that could never
  // fail regardless of whether the heal actually forgot them; see fix round 1, Important 4).
  const h = heal("ada", "0", 6, [...d.parents], ["ada", "julian"]);
  const v2 = epochsOf(signed([...files, h]), [...files, h]);
  expect(v2.tips).toEqual([h.name]);
  expect(v2.healOwed).toBe(false);
  expect(v2.tainted.size).toBe(0);
});

test("concurrent grant and revoke: the single untainted tip is under-covered; an eligible writer heals and re-wraps", () => {
  const g1 = grant("julian", "1", 2, "nik", ["julian.0.json"]);
  const g2 = grant("julian", "2", 3, "ada", ["julian.0.json"]);
  // julian grants wen (range 4, concurrent with julian's own revoke below) — a non-founder
  // granting wen would fail the rank rule (wen does not sort below any of nik/ada), so the
  // founder mints this admission; julian's revoke of nik proceeds unaware of it.
  const gWen = grant("julian", "4", 4, "wen", ["julian.0.json"]);
  const k2 = revoke("julian", "3", 4, g1.name, 10, ["julian.0.json"], ["julian", "ada"]); // julian revokes nik, unaware of wen
  const files = [birth, g1, g2, gWen, k2];
  const v = epochsOf(signed(files), files);
  expect(v.tips).toEqual([k2.name]);
  expect(v.tainted.size).toBe(0);
  expect([...v.underCovered]).toEqual([k2.name]);
  expect(v.healOwed).toBe(true);
  const d = decideForWriter(v, signed(files), "julian", new Set(["julian.0.json", k2.name]));
  expect(d.kind).toBe("heal-then-seal");
  if (d.kind !== "heal-then-seal") return;
  expect(d.rewrap).toEqual([{ epoch: k2.name, to: "wen" }]);
  // wen is ineligible (wrapped for epoch zero only, never for k2, the sole tip) and its host
  // holds nothing beyond epoch zero either — it cannot heal and it holds no safe tip to seal
  // under, so the write refuses and names the eligible healer.
  const dw = decideForWriter(v, signed(files), "wen", new Set(["julian.0.json"]));
  expect(dw.kind).toBe("refuse");
  if (dw.kind !== "refuse") return;
  expect(dw.healer).toBe("ada"); // canonically-first eligible member: ada and julian both hold every tip; "ada" < "julian"
});

test("duplicate heals off one tip, one under-covered: an ineligible writer holding the fully-covered tip seals with a debt receipt", () => {
  const g2 = grant("julian", "1", 2, "ada", ["julian.0.json"]);
  const gWen = grant("julian", "2", 3, "wen", ["julian.0.json"]);
  // Two heals mint concurrently off epoch zero: julian's covers every member, ada's forgets wen.
  const h1 = heal("julian", "3", 4, [birth.name], ["julian", "ada", "wen"]);
  const h2 = heal("ada", "0", 4, [birth.name], ["julian", "ada"]);
  const files = [birth, g2, gWen, h1, h2];
  const v = epochsOf(signed(files), files);
  expect([...v.tips].sort()).toEqual([h1.name, h2.name].sort());
  expect(v.tainted.size).toBe(0);
  expect([...v.underCovered]).toEqual([h2.name]);
  expect(v.healOwed).toBe(true);
  expect(v.eligible).toEqual(["ada", "julian"]); // both hold every tip; wen lacks h2
  // wen holds h1 (it was wrapped there) but not h2 — not eligible (it lacks a tip), and not
  // safe under h2 either way since it holds no wrap for it. It IS safe under h1.
  const d = decideForWriter(v, signed(files), "wen", new Set([birth.name, h1.name]));
  expect(d.kind).toBe("seal");
  if (d.kind !== "seal") return;
  expect(d.epoch).toBe(h1.name);
  expect(d.receiptDebt).toEqual({ healer: "ada", cannotRead: 0 }); // h1 covers every member
});

test("duplicate heals: two untainted fully covered tips, nothing owed, canonically-first chosen", () => {
  const g1 = grant("julian", "1", 2, "nik", ["julian.0.json"]);
  const g2 = grant("julian", "2", 3, "ada", ["julian.0.json"]);
  const k = revoke("julian", "3", 4, g1.name, 10, ["julian.0.json"], ["julian", "ada"]);
  const h1 = heal("julian", "4", 5, [k.name], ["julian", "ada"]);
  const h2 = heal("ada", "0", 5, [k.name], ["julian", "ada"]);
  const files = [birth, g1, g2, k, h1, h2];
  const v = epochsOf(signed(files), files);
  expect([...v.tips].sort()).toEqual([h1.name, h2.name].sort());
  expect(v.healOwed).toBe(false);
  const d = decideForWriter(v, signed(files), "julian", new Set(["julian.0.json", k.name, h1.name, h2.name]));
  expect(d.kind).toBe("seal");
  if (d.kind !== "seal") return;
  expect(d.epoch).toBe([h1.name, h2.name].sort()[0]); // canonically-first tip by name
});

test("lingering taint: tips {k untainted, h tainted}; an eligible writer heals; owed goes to no", () => {
  const g1 = grant("julian", "1", 2, "nik", ["julian.0.json"]);
  const g2 = grant("julian", "2", 3, "ada", ["julian.0.json"]);
  const k = revoke("julian", "3", 4, g1.name, 10, ["julian.0.json"], ["julian", "ada"]);
  const h = heal("ada", "0", 4, ["julian.0.json"], ["julian", "ada", "nik"]); // concurrent with the revoke, wrapped nik
  const files = [birth, g1, g2, k, h];
  const v = epochsOf(signed(files), files);
  expect([...v.tainted]).toEqual([h.name]);
  expect(v.healOwed).toBe(true);
  const d = decideForWriter(v, signed(files), "julian", new Set(["julian.0.json", k.name, h.name]));
  expect(d.kind).toBe("heal-then-seal");
});

// --- fix round 1 additions (controller review of the first pass) -------------------------------

test("a self-parenting mint still counts as its own tip — a self or unknown parent is not an edge", () => {
  // A malformed-but-otherwise-chain-valid mint whose `mint.parents` names both the real prior tip
  // (birth) AND itself. Without the self-parent guard in `epochsOf`, this node would count as its
  // own child and vanish from `tips`, even though it plainly IS the record's one live epoch.
  const selfParent = file("julian", "1", 2, "julian.1.json", {
    mint: { parents: [birth.name, "julian.1.json"] },
    wraps: [wrap("julian.1.json", "julian", "julian")],
  });
  const files = [birth, selfParent];
  const v = epochsOf(signed(files), files);
  expect(v.tips).toEqual([selfParent.name]);
});

test("decideForWriter throws by name on a view with no tips — a clear (unsealed) signed record has none", () => {
  const clearFounder = mintKeypair();
  const clearBase = serialize(emptyDocOf());
  const clearBirth = signTxnFile(
    new Client("julian", clearBase).birth("test/epochs", 0),
    { key: clearFounder.publicKey, grant: { seat: "julian", keys: [clearFounder.publicKey] } },
    clearFounder.privateKeyPem,
  );
  const cls = classifyRecord([clearBirth]);
  if (cls.kind !== "signed") throw new Error(cls.kind);
  expect(cls.regime).toBe("clear");
  const v = epochsOf(cls, [clearBirth]);
  expect(v.tips).toEqual([]); // no tv:2 mint ever occurred — nothing to seal under
  expect(() => decideForWriter(v, cls, "julian", new Set())).toThrow(
    "epochs: no epochs to seal under — decideForWriter is for sealed records only",
  );
});

test("decideForWriter's held conjunct: wrap-eligible but missing a held tip refuses; holding every tip heals", () => {
  const g1 = grant("julian", "1", 2, "nik", ["julian.0.json"]);
  const g2 = grant("julian", "2", 3, "ada", ["julian.0.json"]);
  const g3 = grant("julian", "3", 4, "wen", ["julian.0.json"]);
  const k1 = revoke("julian", "4", 5, g1.name, 10, ["julian.0.json"], ["julian", "ada", "wen"]);
  const k2 = revoke("julian", "5", 5, g3.name, 10, ["julian.0.json"], ["julian", "ada", "nik"]);
  const files = [birth, g1, g2, g3, k1, k2];
  const v = epochsOf(signed(files), files);
  // ada is wrap-eligible (the fold's knowledge: coverage has ada on every tip) but its HOST holds
  // only k1 — held is the host's own, separate knowledge (§4.4), so a missing key still refuses.
  const partial = decideForWriter(v, signed(files), "ada", new Set(["julian.0.json", k1.name]));
  expect(partial.kind).toBe("refuse");
  const full = decideForWriter(v, signed(files), "ada", new Set(["julian.0.json", k1.name, k2.name]));
  expect(full.kind).toBe("heal-then-seal");
});

test("coverage and eligibility never see a wrap carried by a quarantined file", () => {
  const g1 = grant("julian", "1", 2, "nik", ["julian.0.json"]);
  const g2 = grant("julian", "2", 3, "ada", ["julian.0.json"]);
  const baseline = [birth, g1, g2];
  const vBase = epochsOf(signed(baseline), baseline);
  // wen was never granted — this file's signature genuinely verifies (it IS wen's own key) but
  // wen's key is not in `authorized`, so classifyRecord quarantines it (unauthorized key); it
  // never enters `valid`, and its wraps must never enter coverage or eligibility.
  const rogue = heal("wen", "0", 5, [birth.name], ["wen"]);
  const withRogue = [...baseline, rogue];
  const clsWithRogue = classifyRecord(withRogue);
  if (clsWithRogue.kind !== "signed") throw new Error(clsWithRogue.kind);
  expect(clsWithRogue.valid.has(rogue.name)).toBe(false); // sanity: it really is quarantined
  const vRogue = epochsOf(clsWithRogue, withRogue);
  expect(vRogue.tips).toEqual(vBase.tips);
  expect([...vRogue.coverage.get("julian.0.json")!].sort()).toEqual([...vBase.coverage.get("julian.0.json")!].sort());
  expect(vRogue.eligible).toEqual(vBase.eligible);
});

test("wrapsFor names the granter of each wrap; boxOf covers current members only", () => {
  const g1 = grant("julian", "1", 2, "nik", ["julian.0.json"]);
  const g2 = grant("julian", "2", 3, "ada", ["julian.0.json"]);
  const k = revoke("julian", "3", 4, g1.name, 10, ["julian.0.json"], ["julian", "ada"]); // revokes nik
  const files = [birth, g1, g2, k];
  const v = epochsOf(signed(files), files);
  const nikWraps = v.wrapsFor("nik");
  expect(nikWraps.length).toBe(1);
  expect(nikWraps[0]!.granter).toBe("julian");
  expect(nikWraps[0]!.wrap.epoch).toBe("julian.0.json");
  expect([...v.boxOf.keys()].sort()).toEqual(["ada", "julian"]); // nik revoked, excluded
  expect(v.boxOf.get("julian")).toBe(box.julian.publicKey);
  expect(v.boxOf.get("ada")).toBe(box.ada.publicKey);
  expect(v.boxOf.has("nik")).toBe(false);
});

test("boxOf drops a revoked seat; boxOfAll keeps it — who may be wrapped and who may unwrap are different questions (§7)", () => {
  const g1 = grant("julian", "1", 2, "nik", ["julian.0.json"]);
  const k1 = revoke("julian", "2", 3, g1.name, 10, ["julian.0.json"], ["julian"]);
  const files = [birth, g1, k1];
  const v = epochsOf(signed(files), files);
  expect(v.boxOf.get("nik")).toBeUndefined(); // never wrapped again: the minter's map has dropped it
  expect(v.boxOfAll.get("nik")).toBe(box.nik.publicKey); // still opens the wraps it already holds
  expect(v.boxOfAll.get("julian")).toBe(box.julian.publicKey);
});
