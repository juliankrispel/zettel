// THE SEALING PRIMITIVES. Pure functions over bytes; no I/O, no state, node:crypto only.
// Spec: docs/superpowers/specs/2026-09-02-colophon-e2ee-design.md §2.2, §2.3, §3, §6.
// Every construction here has a frozen vector in fixtures/e2ee-vectors/; change an info
// string and the vector suite goes red. That is the interoperability contract between hosts.
import {
  createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman,
  generateKeyPairSync, hkdfSync, randomBytes,
} from "node:crypto";
import { canonicalJson } from "@zettel/model";

export const SEAL_INFO = "zettel/seal/v1";
export const WRAP_INFO = "zettel/wrap/v1";
export const BASE_FILE_NAME = "base.json";
// Keep module initialization browser-safe; only hosts call the crypto functions.
const SEP = new Uint8Array([0]);
const X25519_SPKI_PREFIX = new Uint8Array([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0]);

export interface Wrap {
  readonly epoch: string;
  readonly to: string;
  readonly eph: string; // base64url of the raw 32-byte ephemeral public key
  readonly ct: string;  // base64url of 32-byte ciphertext ‖ 16-byte tag
}

const b64 = (b: Buffer): string => b.toString("base64url");
const utf8 = (s: string): Buffer => Buffer.from(s, "utf8");
const infoOf = (...parts: readonly (string | Buffer)[]): Buffer => {
  const chunks: Uint8Array[] = [];
  parts.forEach((p, i) => {
    if (i > 0) chunks.push(SEP);
    chunks.push(typeof p === "string" ? utf8(p) : p);
  });
  return Buffer.concat(chunks);
};

export const mintBoxKeypair = (): { publicKey: string; privateKeyPem: string } => {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return {
    publicKey: b64(publicKey.export({ type: "spki", format: "der" }) as Buffer),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
  };
};
export const mintEpochKey = (): Buffer => randomBytes(32);
export const mintRecordSalt = (): string => b64(randomBytes(16));

export const boxRaw32 = (spkiB64url: string): Buffer => {
  const der = createPublicKey({ key: Buffer.from(spkiB64url, "base64url"), format: "der", type: "spki" })
    .export({ type: "spki", format: "der" }) as Buffer;
  if (der.length !== 44 || !der.subarray(0, 12).equals(X25519_SPKI_PREFIX)) throw new Error("seal: not an X25519 SPKI key");
  return Buffer.from(der.subarray(12));
};
const boxPublicFromRaw = (raw: Buffer) =>
  createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });

// node:crypto's createPublicKey() does not accept a private KeyObject in @types/node's
// ambient signature (only PublicKeyInput | RawPublicKeyInput | JsonWebKeyInput | BinaryLike),
// so the public half of an X25519 private key is recovered via its JWK "x" field instead.
const spkiOfX25519Private = (privateKeyPem: string): string => {
  const jwk = createPrivateKey(privateKeyPem).export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("seal: private key export missing X25519 public part");
  const raw = Buffer.from(jwk.x, "base64url");
  if (raw.length !== 32) throw new Error("seal: X25519 public part must be 32 bytes");
  return b64(Buffer.concat([X25519_SPKI_PREFIX, raw]));
};

const hkdf = (ikm: Buffer, info: Buffer, length: number): Buffer =>
  Buffer.from(hkdfSync("sha256", ikm, Buffer.alloc(0), info, length));

export const contentSubkey = (a: { epochKey: Buffer; recordSalt: string; epochName: string; fileName: string }): Buffer =>
  hkdf(a.epochKey, infoOf(SEAL_INFO, a.recordSalt, a.epochName, a.fileName), 32);

const contentAad = (recordSalt: string, fileName: string): Buffer => infoOf(recordSalt, fileName);

export const sealContent = (a: {
  epochKey: Buffer; recordSalt: string; epochName: string; fileName: string; plaintext: string; nonce?: Buffer;
}): string => {
  const nonce = a.nonce ?? randomBytes(12);
  if (nonce.length !== 12) throw new Error("seal: nonce must be 12 bytes");
  const key = contentSubkey(a);
  const c = createCipheriv("aes-256-gcm", key, nonce);
  c.setAAD(contentAad(a.recordSalt, a.fileName));
  const body = Buffer.concat([c.update(utf8(a.plaintext)), c.final()]);
  return b64(Buffer.concat([nonce, body, c.getAuthTag()]));
};

export const unsealContent = (a: { epochKey: Buffer; recordSalt: string; epochName: string; fileName: string; enc: string }): string => {
  const bytes = Buffer.from(a.enc, "base64url");
  if (bytes.length < 12 + 16) throw new Error("seal: ciphertext too short");
  const nonce = bytes.subarray(0, 12);
  const tag = bytes.subarray(bytes.length - 16);
  const body = bytes.subarray(12, bytes.length - 16);
  const d = createDecipheriv("aes-256-gcm", contentSubkey(a), nonce);
  d.setAAD(contentAad(a.recordSalt, a.fileName));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString("utf8"); // throws on tag failure
};

const sharedSecret = (privateKeyPem: string, peerRaw: Buffer): Buffer => {
  const s = diffieHellman({ privateKey: createPrivateKey(privateKeyPem), publicKey: boxPublicFromRaw(peerRaw) });
  if (s.every((x) => x === 0)) throw new Error("seal: all-zero shared secret (low-order point) refused");
  return s;
};

const wrapMaterial = (a: {
  shared: Buffer; recordSalt: string; epochName: string; granterSeat: string; granteeSeat: string; granteeRaw: Buffer; ephRaw: Buffer;
}): { key: Buffer; nonce: Buffer; aad: Buffer } => {
  const okm = hkdf(a.shared, infoOf(WRAP_INFO, a.recordSalt, a.epochName, a.granterSeat, a.granteeSeat, a.granteeRaw, a.ephRaw), 44);
  return { key: okm.subarray(0, 32), nonce: okm.subarray(32, 44), aad: infoOf(a.recordSalt, a.epochName, a.granteeSeat) };
};

export const wrapEpochKey = (a: {
  epochKey: Buffer; recordSalt: string; epochName: string; granterSeat: string; granteeSeat: string; granteeBox: string; ephPrivateKeyPem?: string;
}): Wrap => {
  const eph = a.ephPrivateKeyPem === undefined ? mintBoxKeypair() : {
    privateKeyPem: a.ephPrivateKeyPem,
    publicKey: spkiOfX25519Private(a.ephPrivateKeyPem),
  };
  const granteeRaw = boxRaw32(a.granteeBox);
  const ephRaw = boxRaw32(eph.publicKey);
  const m = wrapMaterial({ shared: sharedSecret(eph.privateKeyPem, granteeRaw), ...a, granteeRaw, ephRaw });
  const c = createCipheriv("aes-256-gcm", m.key, m.nonce);
  c.setAAD(m.aad);
  const body = Buffer.concat([c.update(a.epochKey), c.final(), c.getAuthTag()]);
  return { epoch: a.epochName, to: a.granteeSeat, eph: b64(ephRaw), ct: b64(body) };
};

export const unwrapEpochKey = (a: {
  wrap: Wrap; recordSalt: string; epochName: string; granterSeat: string; granteeSeat: string; granteeBox: string; granteeBoxPrivateKeyPem: string;
}): Buffer => {
  if (a.wrap.epoch !== a.epochName || a.wrap.to !== a.granteeSeat) throw new Error("seal: wrap is addressed elsewhere");
  const ephRaw = Buffer.from(a.wrap.eph, "base64url");
  if (ephRaw.length !== 32) throw new Error("seal: ephemeral key must be 32 bytes");
  const granteeRaw = boxRaw32(a.granteeBox);
  const m = wrapMaterial({ shared: sharedSecret(a.granteeBoxPrivateKeyPem, ephRaw), ...a, granteeRaw, ephRaw });
  const ct = Buffer.from(a.wrap.ct, "base64url");
  if (ct.length !== 48) throw new Error("seal: wrapped key must be 48 bytes");
  const d = createDecipheriv("aes-256-gcm", m.key, m.nonce);
  d.setAAD(m.aad);
  d.setAuthTag(ct.subarray(32));
  const key = Buffer.concat([d.update(ct.subarray(0, 32)), d.final()]);
  if (key.length !== 32) throw new Error("seal: unwrapped key is not 32 bytes");
  return key;
};

export interface SealedBase { readonly tv: 2; readonly epoch: string; readonly enc: string }

export const sealBase = (a: { epochKey: Buffer; recordSalt: string; epochName: string; baseJson: string }): string =>
  canonicalJson({ tv: 2, epoch: a.epochName, enc: sealContent({ ...a, fileName: BASE_FILE_NAME, plaintext: a.baseJson }) });

export const parseSealedBase = (json: string): SealedBase | null => {
  let o: unknown;
  try { o = JSON.parse(json); } catch { return null; }
  if (typeof o !== "object" || o === null) return null;
  const r = o as Record<string, unknown>;
  if (r["tv"] !== 2 || typeof r["epoch"] !== "string" || typeof r["enc"] !== "string") return null;
  if (Object.keys(r).length !== 3) return null;
  return { tv: 2, epoch: r["epoch"], enc: r["enc"] };
};

export const unsealBase = (a: { epochKey: Buffer; recordSalt: string; sealedBaseJson: string }): string => {
  const sb = parseSealedBase(a.sealedBaseJson);
  if (sb === null) throw new Error("seal: not a sealed base");
  return unsealContent({ epochKey: a.epochKey, recordSalt: a.recordSalt, epochName: sb.epoch, fileName: BASE_FILE_NAME, enc: sb.enc });
};
