// THE EPOCH DAG FOLD AND THE WRITER DECISION (spec §4.3–§4.7). Fixture helpers mirror
// identity-fold.test.ts; sealed files are built with Task 4's signSealedTxnFile. The seal
// content is irrelevant to the fold (it never decrypts), so every file's `enc` is a fixed "AA".
import { expect, test } from "vitest";
import { classifyRecord, mintKeypair, signSealedTxnFile, type TxnFile } from "./index.ts";
import { mintBoxKeypair, mintEpochKey, mintRecordSalt, wrapEpochKey } from "./seal.ts";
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
  expect(v.tips.sort()).toEqual([k1.name, k2.name].sort());
  expect([...v.tainted].sort()).toEqual([k1.name, k2.name].sort()); // k1 wrapped wen (revoked by k2); k2 wrapped nik (revoked by k1)
  expect(v.healOwed).toBe(true);
  expect(v.eligible).toEqual(["ada", "julian"]);
  expect(v.expectedHealer).toBe("ada");
  const d = decideForWriter(v, signed(files), "ada", new Set(["julian.0.json", k1.name, k2.name]));
  expect(d.kind).toBe("heal-then-seal");
  if (d.kind !== "heal-then-seal") return;
  expect(d.parents.sort()).toEqual([k1.name, k2.name].sort());
  expect(d.wrapTo.sort()).toEqual(["ada", "julian"]);
  // after the heal, nothing is owed and neither nik nor wen is wrapped
  const h = heal("ada", "0", 6, d.parents, ["ada", "julian"]);
  const v2 = epochsOf(signed([...files, h]), [...files, h]);
  expect(v2.tips).toEqual([h.name]);
  expect(v2.healOwed).toBe(false);
  expect(v2.coverage.get(h.name)!.has("nik")).toBe(false);
  expect(v2.coverage.get(h.name)!.has("wen")).toBe(false);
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
  expect(v.tips.sort()).toEqual([h1.name, h2.name].sort());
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
  expect(v.tips.sort()).toEqual([h1.name, h2.name].sort());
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
