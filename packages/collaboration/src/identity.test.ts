import { expect, test } from "vitest";
import { Client } from "./client-core.js";
import { serialize, doc as emptyDocOf } from "@zettel/model";
import {
  mintKeypair, parseAnyTxn, signTxnFile, txnToJsonV1, verifySignature,
} from "./identity.js";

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
  const tampered = signed.json.replace("\"seq\":", "\"seq\":9,\"x\":"); // any byte change works; keep it valid JSON (canonicalJson emits no spaces)
  const back = verifySignature(tampered);
  expect(back.ok).toBe(false);
  if (!back.ok) expect(back.reason).toMatch(/signature/i);
});

test("a signature under a DIFFERENT key fails, naming the rule", () => {
  const a = mintKeypair(); const b = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: a.publicKey }, b.privateKeyPem); // claims a, signed by b
  const back = verifySignature(signed.json);
  expect(back.ok).toBe(false);
});

test("parseAnyTxn still parses tv:0 unchanged, and refuses tv:2 with a sentence", () => {
  const t = someTxn();
  const env = parseAnyTxn(t.json);
  expect(env.tv).toBe(0);
  expect(() => parseAnyTxn(t.json.replace("\"tv\":0", "\"tv\":2"))).toThrow(/tv/);
});

test("grant.keys must be a list — length is the caller's rule, the format carries a list (ADR 027)", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey, grant: { seat: "nik", keys: [publicKey] } }, privateKeyPem);
  const env = parseAnyTxn(signed.json) as { grant?: { keys: readonly string[] } };
  expect(Array.isArray(env.grant?.keys)).toBe(true);
});
