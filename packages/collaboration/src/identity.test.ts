import { expect, test } from "vitest";
import { Client } from "./client-core.js";
import { serialize, doc as emptyDocOf } from "@zettel/model";
import {
  classifyRecord, mintKeypair, parseAnyTxn, signTxnFile, txnToJsonV1, verifySignature,
} from "./identity.js";

import { mintRecordSalt } from "./seal.ts";
import { hashOf, recordIdOf } from "./sync-manifest.ts";

const base = serialize(emptyDocOf());
const someTxn = () => new Client("julian", base).birth("test/identity", 0);

test("signTxnFile upgrades tv:0 to a signed tv:1 whose signature verifies against the produced bytes", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey }, privateKeyPem);
  const back = verifySignature(signed.json);
  expect(back.ok).toBe(true);
  if (back.ok) {
    expect(back.env.tv).toBe(1);
    expect(back.env.key).toBe(publicKey);
    expect(back.env.agent).toBe("julian");
  }
});

test("the canonical signed form is idempotent — re-serializing the parsed envelope is byte-identical (ADR 027 gate 1)", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey, grant: { seat: "julian", keys: [publicKey] } }, privateKeyPem);
  const env = parseAnyTxn(signed.json);
  expect(env.tv).toBe(1);
  const again = txnToJsonV1(env as never);
  expect(again).toBe(signed.json);
});

test("one flipped byte in the stored form fails verification with a sentence", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey }, privateKeyPem);
  // Mutate a digit inside the KNOWN `seq` field (no new field, so this survives strict-parse and
  // still lands within the canonical form -- the tamper must be caught by the crypto check, not
  // by the field allowlist or the canonical-form check).
  const tampered = signed.json.replace(/"seq":(\d+)/, (_m, n: string) => `"seq":${Number(n) + 1}`);
  expect(tampered).not.toBe(signed.json);
  const back = verifySignature(tampered);
  expect(back.ok).toBe(false);
  if (!back.ok) expect(back.reason).toMatch(/signature/i);
});

test("a spliced-in unknown field is refused — parseAnyTxn throws naming it, and verifySignature refuses (ADR 027 fixed point, finding 2)", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey }, privateKeyPem);
  const tampered = signed.json.replace("\"agent\":", "\"evil\":\"payload\",\"agent\":");
  expect(() => parseAnyTxn(tampered)).toThrow(/evil/);
  const back = verifySignature(tampered);
  expect(back.ok).toBe(false);
});

test("re-ordered (but value-identical) stored bytes are refused as non-canonical, even though the re-canonicalized signature would verify (ADR 027 fixed point, finding 2)", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey, grant: { seat: "julian", keys: [publicKey] } }, privateKeyPem);
  // Rebuild the SAME top-level field/value set in reverse-alphabetical order: JSON.parse then a
  // plain JSON.stringify round-trip preserves source insertion order (already alphabetical, so it
  // would be a no-op); reversing the key list is what actually produces different on-disk bytes
  // with identical content, to isolate "order changed" from "a value changed."
  const parsed = JSON.parse(signed.json) as Record<string, unknown>;
  const reversedKeys = Object.keys(parsed).reverse();
  const reordered = `{${reversedKeys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(parsed[k])}`).join(",")}}`;
  expect(reordered).not.toBe(signed.json); // the reorder must actually have moved something
  const back = verifySignature(reordered);
  expect(back.ok).toBe(false);
  if (!back.ok) expect(back.reason).toMatch(/canonical/i);
});

test("a signature under a DIFFERENT key fails, naming the rule", () => {
  const a = mintKeypair(); const b = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: a.publicKey }, b.privateKeyPem); // claims a, signed by b
  const back = verifySignature(signed.json);
  expect(back.ok).toBe(false);
});

test("parseAnyTxn still parses tv:0 unchanged, and refuses tv:3 with a sentence", () => {
  const t = someTxn();
  const env = parseAnyTxn(t.json);
  expect(env.tv).toBe(0);
  expect(() => parseAnyTxn(t.json.replace("\"tv\":0", "\"tv\":3"))).toThrow(/tv/);
});

test("grant.keys must be a list — length is the caller's rule, the format carries a list (ADR 027)", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey, grant: { seat: "nik", keys: [publicKey] } }, privateKeyPem);
  const env = parseAnyTxn(signed.json) as { grant?: { keys: readonly string[] } };
  expect(Array.isArray(env.grant?.keys)).toBe(true);
});

// --- revoke field (spec §5 / ADR 027 amendment) ---

test("a well-formed `revoke` field parses (spec §5)", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey, revoke: { grant: "julian.0.json", frontier: 12 } }, privateKeyPem);
  const env = parseAnyTxn(signed.json) as { revoke?: { grant: string; frontier: number } };
  expect(env.revoke).toEqual({ grant: "julian.0.json", frontier: 12 });
});

test("`revoke.grant` must be a string — a non-string grant is rejected with a named error", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey, revoke: { grant: "julian.0.json", frontier: 0 } }, privateKeyPem);
  const tampered = signed.json.replace('"grant":"julian.0.json"', '"grant":7');
  expect(() => parseAnyTxn(tampered)).toThrow(/revoke/);
});

test("`revoke.frontier` must be a non-negative integer — negative is rejected", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey, revoke: { grant: "julian.0.json", frontier: 0 } }, privateKeyPem);
  const tampered = signed.json.replace('"frontier":0', '"frontier":-1');
  expect(() => parseAnyTxn(tampered)).toThrow(/revoke/);
});

test("`revoke.frontier` must be a non-negative integer — a non-integer is rejected", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey, revoke: { grant: "julian.0.json", frontier: 0 } }, privateKeyPem);
  const tampered = signed.json.replace('"frontier":0', '"frontier":1.5');
  expect(() => parseAnyTxn(tampered)).toThrow(/revoke/);
});

test("extra keys inside `revoke` are rejected, distinct from the top-level allowlist check", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey, revoke: { grant: "julian.0.json", frontier: 0 } }, privateKeyPem);
  const tampered = signed.json.replace('"frontier":0', '"frontier":0,"extra":true');
  expect(() => parseAnyTxn(tampered)).toThrow(/revoke/);
});

test("the old unknown-field rejection still fires for `bogus: true` at the top level", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey }, privateKeyPem);
  const tampered = signed.json.replace('"agent":', '"bogus":true,"agent":');
  expect(() => parseAnyTxn(tampered)).toThrow(/bogus/);
});


test("a clear founding salt survives the signed fixed point and cannot be changed or stripped", () => {
  const key = mintKeypair();
  const salt = mintRecordSalt();
  const signed = signTxnFile(someTxn(), {
    key: key.publicKey, grant: { seat: "julian", keys: [key.publicKey] }, mint: { parents: [], salt },
  }, key.privateKeyPem);
  const env = parseAnyTxn(signed.json);
  expect(env.tv).toBe(1);
  if (env.tv !== 1) throw new Error("expected clear birth");
  expect(env.mint).toEqual({ parents: [], salt });
  expect(txnToJsonV1(env)).toBe(signed.json);
  expect(verifySignature(signed.json).ok).toBe(true);
  expect(recordIdOf([signed])).toBe(hashOf(signed.json));
  expect(classifyRecord([signed])).toMatchObject({ kind: "signed", regime: "clear", salt });
  expect(verifySignature(txnToJsonV1({ ...env, mint: { parents: [], salt: mintRecordSalt() } })).ok).toBe(false);
  expect(verifySignature(txnToJsonV1({ ...env, mint: undefined })).ok).toBe(false);
});

test("legacy unsalted clear bytes keep their identity and remain readable", () => {
  const key = mintKeypair();
  const legacy = signTxnFile(someTxn(), { key: key.publicKey, grant: { seat: "julian", keys: [key.publicKey] } }, key.privateKeyPem);
  const id = hashOf(legacy.json);
  const env = parseAnyTxn(legacy.json);
  if (env.tv !== 1) throw new Error("expected clear birth");
  expect(env.mint).toBeUndefined();
  expect(txnToJsonV1(env)).toBe(legacy.json);
  expect(verifySignature(legacy.json).ok).toBe(true);
  expect(classifyRecord([legacy])).toMatchObject({ kind: "signed", regime: "clear", salt: null });
  expect(recordIdOf([legacy])).toBe(id);
});

test.each([null, {}, { parents: [1] }, { parents: [], salt: 1 }, { parents: [], extra: true }])(
  "clear mint parsing rejects malformed or extra signed fields: %j", mint => {
    const json = JSON.parse(someTxn().json);
    expect(() => parseAnyTxn(JSON.stringify({ ...json, tv: 1, key: "key", mint }))).toThrow(/mint/);
  },
);

test.each([{ parents: [] }, { parents: ["other.0.json"], salt: mintRecordSalt() }])(
  "a clear founding with a mint needs a salt and no parents: %j", mint => {
    const key = mintKeypair();
    const file = signTxnFile(someTxn(), { key: key.publicKey, grant: { seat: "julian", keys: [key.publicKey] }, mint }, key.privateKeyPem);
    expect(recordIdOf([file])).toBeNull();
    expect(classifyRecord([file]).kind).toBe("malformed-signed");
  },
);
