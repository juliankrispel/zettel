import { expect, test } from "vitest";
import { txnIdentity, identitySetOf, sigDigestOf } from "./txn-identity.js";

// Shapes taken from real envelopes, 2026-09-24: a sealed transaction carries agent/range/sig in
// the clear alongside its ciphertext, which is the whole reason identity and the digest need no key.
const clear = JSON.stringify({ agent: "julian", range: "1-914", seq: 2, tv: 2, sig: "sig-a", ops: [], meta: {} });
const sealed = JSON.stringify({ agent: "claude", range: "0-87", seq: 93, tv: 2, epoch: "julian.0.json", sig: "sig-b", enc: "…" });
const f = (name: string, json: string) => ({ name, json });

test("identity is agent and range, and a sealed envelope needs no unsealing", () => {
  expect(txnIdentity(clear)).toBe("julian:1-914");
  expect(txnIdentity(sealed)).toBe("claude:0-87");
});

test("identity does not depend on the filename", () => {
  // The same transaction under a different filename is the same transaction. This is why identity
  // exists: when segments land (row 107) one file may hold many transactions.
  expect(txnIdentity(f("whatever.json", clear).json)).toBe(txnIdentity(f("other.json", clear).json));
});

test("a set of identities is order-independent", () => {
  const a = f("julian.5-7.json", clear), b = f("claude.0-87.json", sealed);
  expect(identitySetOf([a, b])).toEqual(identitySetOf([b, a]));
});

test("the digest is order-independent but byte-sensitive", () => {
  const a = f("a.json", clear), b = f("b.json", sealed);
  expect(sigDigestOf([a, b])).toBe(sigDigestOf([b, a]));
  const tampered = f("a.json", JSON.stringify({ ...JSON.parse(clear) as object, sig: "sig-z" }));
  expect(sigDigestOf([tampered, b])).not.toBe(sigDigestOf([a, b]));
});

test("the digest separates its fields, so two sets cannot collide by concatenation", () => {
  // Without a separator, {agent:"a", range:"1", sig:"2"} and {agent:"a", range:"12", sig:""} would
  // both render as "a:12". The delimiters are load-bearing, not decoration.
  const one = f("x.json", JSON.stringify({ agent: "a", range: "1", sig: "2" }));
  const two = f("y.json", JSON.stringify({ agent: "a", range: "12", sig: "" }));
  expect(sigDigestOf([one])).not.toBe(sigDigestOf([two]));
});

test("an envelope missing agent, range or sig throws rather than inventing a name", () => {
  expect(() => txnIdentity(JSON.stringify({ agent: "julian" }))).toThrow(/range/);
  expect(() => txnIdentity(JSON.stringify({ range: "0" }))).toThrow(/agent/);
  expect(() => sigDigestOf([f("x.json", JSON.stringify({ agent: "a", range: "0" }))])).toThrow(/sig/);
});
