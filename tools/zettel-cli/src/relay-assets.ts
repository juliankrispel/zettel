import { createHash, createHmac, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { epochsOf, sealContent, unsealContent, type RecordClass, type TxnFile } from "@zettel/collaboration";

export const MAX_ASSET_BYTES = 25 * 1024 * 1024;
// ponytail: buffered base64 twice reuses record sealing; stream binary if the 25 MiB ceiling grows.
export const MAX_ASSET_WIRE_BYTES = 48 * 1024 * 1024;
export const ASSET_NAME = /^assets\/[a-f0-9]{64}\.(?:bin|png|jpg|gif|webp)$/;
export const ASSET_ID = /^[a-f0-9]{64}$/;
type Signed = Extract<RecordClass, { kind: "signed" }>;
export interface AssetPacket {
  readonly av: 1;
  readonly recordId: string;
  readonly id: string;
  readonly epoch: string | null;
  readonly seat: string;
  readonly key: string;
  readonly data: string;
  readonly sig: string;
}
const payload = (p: Omit<AssetPacket, "sig">): Buffer => Buffer.from(JSON.stringify({
  av: p.av, recordId: p.recordId, id: p.id, epoch: p.epoch, seat: p.seat, key: p.key, data: p.data,
}));
export const assetHash = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
export const assetId = (recordId: string, name: string, epoch: string | null, epochKey?: Buffer): string =>
  epoch === null ? assetHash(Buffer.from(name)) : createHmac("sha256", epochKey!)
    .update(`zettel/asset-id/v1\0${recordId}\0${epoch}\0${name}`).digest("hex");

export const packAsset = (a: {
  recordId: string; name: string; bytes: Buffer; epoch: string | null; epochKey?: Buffer;
  salt: string | null; seat: string; key: string; privateKeyPem: string;
}): AssetPacket => {
  if (!ASSET_NAME.test(a.name) || a.bytes.length > MAX_ASSET_BYTES || assetHash(a.bytes) !== a.name.slice(7, 71))
    throw new Error("attachment: invalid name, size or content hash");
  const id = assetId(a.recordId, a.name, a.epoch, a.epochKey);
  const plaintext = a.bytes.toString("base64url");
  const data = a.epoch === null ? plaintext : sealContent({
    epochKey: a.epochKey!, recordSalt: a.salt!, epochName: a.epoch, fileName: `asset/${id}`, plaintext,
  });
  const packet = { av: 1 as const, recordId: a.recordId, id, epoch: a.epoch, seat: a.seat, key: a.key, data };
  return { ...packet, sig: sign(null, payload(packet), createPrivateKey(a.privateKeyPem)).toString("base64url") };
};

/** Writes require a current member. Previously stored packets remain readable after revocation. */
export const checkAssetPacket = (body: unknown, recordId: string, cls: Signed, txns: readonly TxnFile[], writing: boolean): AssetPacket => {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("attachment: expected a signed packet");
  const p = body as AssetPacket;
  if (Object.keys(p).sort().join(",") !== "av,data,epoch,id,key,recordId,seat,sig" || p.av !== 1 || p.recordId !== recordId
    || typeof p.id !== "string" || !ASSET_ID.test(p.id) || typeof p.seat !== "string" || typeof p.key !== "string"
    || typeof p.data !== "string" || typeof p.sig !== "string" || (p.epoch !== null && typeof p.epoch !== "string"))
    throw new Error("attachment: invalid packet fields");
  if (!cls.authorized.get(p.seat)?.includes(p.key) || (writing && cls.revoked.has(p.seat)))
    throw new Error("attachment: signer is not an authorized member");
  if ((cls.regime === "sealed") !== (p.epoch !== null) || (p.epoch !== null && !epochsOf(cls, txns).nodes.has(p.epoch)))
    throw new Error("attachment: wrong record encryption regime or unknown epoch");
  if (p.data.length > MAX_ASSET_WIRE_BYTES) throw new Error("attachment: packet exceeds size limit");
  const bytes = Buffer.from(p.data, "base64url");
  if (bytes.toString("base64url") !== p.data || (p.epoch === null ? bytes.length > MAX_ASSET_BYTES
    : bytes.length < 28 || bytes.length > Math.ceil(MAX_ASSET_BYTES * 4 / 3) + 28))
    throw new Error("attachment: invalid encoding or size over 25 MiB");
  if (p.sig.length !== 86 || !verify(null, payload(p), createPublicKey({ key: Buffer.from(p.key, "base64url"), format: "der", type: "spki" }), Buffer.from(p.sig, "base64url")))
    throw new Error("attachment: signature does not verify");
  return p;
};

export const unpackAsset = (p: AssetPacket, name: string, salt: string | null, epochKey?: Buffer): Buffer => {
  if (!ASSET_NAME.test(name) || p.id !== assetId(p.recordId, name, p.epoch, epochKey)) throw new Error("attachment: wrong reference");
  const plaintext = p.epoch === null ? p.data : unsealContent({
    epochKey: epochKey!, recordSalt: salt!, epochName: p.epoch, fileName: `asset/${p.id}`, enc: p.data,
  });
  const bytes = Buffer.from(plaintext, "base64url");
  if (bytes.length > MAX_ASSET_BYTES || bytes.toString("base64url") !== plaintext || assetHash(bytes) !== name.slice(7, 71))
    throw new Error("attachment: downloaded content hash or size does not match");
  return bytes;
};
