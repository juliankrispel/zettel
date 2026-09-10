import { expect, test } from "vitest";
import { createPublicKey } from "node:crypto";
import {
  boxRaw32, contentSubkey, mintBoxKeypair, mintEpochKey, mintRecordSalt,
  sealBase, sealContent, unsealBase, unsealContent, unwrapEpochKey, wrapEpochKey,
} from "./seal.ts";

const salt = mintRecordSalt();
const epochKey = mintEpochKey();

test("content seals and unseals under the per-file subkey; AAD binds record and file", () => {
  const enc = sealContent({ epochKey, recordSalt: salt, epochName: "julian.0.json", fileName: "julian.1.json", plaintext: '{"meta":{},"ops":[]}' });
  expect(unsealContent({ epochKey, recordSalt: salt, epochName: "julian.0.json", fileName: "julian.1.json", enc })).toBe('{"meta":{},"ops":[]}');
  expect(() => unsealContent({ epochKey, recordSalt: salt, epochName: "julian.0.json", fileName: "julian.2.json", enc })).toThrow();
  expect(() => unsealContent({ epochKey, recordSalt: mintRecordSalt(), epochName: "julian.0.json", fileName: "julian.1.json", enc })).toThrow();
});

test("a flipped ciphertext byte fails the tag", () => {
  const enc = sealContent({ epochKey, recordSalt: salt, epochName: "e", fileName: "f", plaintext: "hello" });
  const bytes = Buffer.from(enc, "base64url");
  bytes.writeUInt8(bytes.readUInt8(20) ^ 0x01, 20);
  expect(() => unsealContent({ epochKey, recordSalt: salt, epochName: "e", fileName: "f", enc: bytes.toString("base64url") })).toThrow();
});

test("two files never share a subkey; two seals of one file never share a nonce", () => {
  const a = contentSubkey({ epochKey, recordSalt: salt, epochName: "e", fileName: "julian.1.json" });
  const b = contentSubkey({ epochKey, recordSalt: salt, epochName: "e", fileName: "julian.2.json" });
  expect(a.equals(b)).toBe(false);
  const e1 = Buffer.from(sealContent({ epochKey, recordSalt: salt, epochName: "e", fileName: "f", plaintext: "x" }), "base64url");
  const e2 = Buffer.from(sealContent({ epochKey, recordSalt: salt, epochName: "e", fileName: "f", plaintext: "x" }), "base64url");
  expect(e1.subarray(0, 12).equals(e2.subarray(0, 12))).toBe(false);
});

test("a wrap unwraps for its grantee only, and is bound to the grantee's key bytes", () => {
  const alice = mintBoxKeypair();
  const bob = mintBoxKeypair();
  const w = wrapEpochKey({ epochKey, recordSalt: salt, epochName: "julian.0.json", granterSeat: "julian", granteeSeat: "alice", granteeBox: alice.publicKey });
  expect(w.epoch).toBe("julian.0.json"); expect(w.to).toBe("alice");
  const back = unwrapEpochKey({ wrap: w, recordSalt: salt, epochName: "julian.0.json", granterSeat: "julian", granteeSeat: "alice", granteeBox: alice.publicKey, granteeBoxPrivateKeyPem: alice.privateKeyPem });
  expect(back.equals(epochKey)).toBe(true);
  expect(() => unwrapEpochKey({ wrap: w, recordSalt: salt, epochName: "julian.0.json", granterSeat: "julian", granteeSeat: "alice", granteeBox: bob.publicKey, granteeBoxPrivateKeyPem: bob.privateKeyPem })).toThrow();
  expect(() => unwrapEpochKey({ wrap: w, recordSalt: salt, epochName: "julian.0.json", granterSeat: "nik", granteeSeat: "alice", granteeBox: alice.publicKey, granteeBoxPrivateKeyPem: alice.privateKeyPem })).toThrow();
});

test("an all-zero shared secret is refused (low-order point)", () => {
  // The X25519 public key whose scalar product with anything is the all-zero point (RFC 7748 §6.1 list, entry 0).
  const lowOrder = Buffer.alloc(32, 0);
  const spki = Buffer.concat([Buffer.from("302a300506032b656e032100", "hex"), lowOrder]).toString("base64url");
  // Node's OpenSSL provider refuses this point inside diffieHellman() itself (Provider routines:
  // failed during derivation), before our own all-zero check in sharedSecret() ever runs. The
  // spec's requirement is refusal, not the sentence, so we assert only that it throws.
  expect(() => wrapEpochKey({ epochKey, recordSalt: salt, epochName: "e", granterSeat: "a", granteeSeat: "b", granteeBox: spki })).toThrow();
});

test("boxRaw32 strips the 12-byte SPKI prefix", () => {
  const k = mintBoxKeypair();
  const der = createPublicKey({ key: Buffer.from(k.publicKey, "base64url"), format: "der", type: "spki" }).export({ type: "spki", format: "der" });
  expect(boxRaw32(k.publicKey).equals(Buffer.from(der).subarray(12))).toBe(true);
  expect(boxRaw32(k.publicKey).length).toBe(32);
});

test("the base seals as a tv:2 object under epoch zero and unseals", () => {
  const sealed = sealBase({ epochKey, recordSalt: salt, epochName: "julian.0.json", baseJson: '{"a":1}' });
  expect(JSON.parse(sealed)).toMatchObject({ tv: 2, epoch: "julian.0.json" });
  expect(unsealBase({ epochKey, recordSalt: salt, sealedBaseJson: sealed })).toBe('{"a":1}');
});
