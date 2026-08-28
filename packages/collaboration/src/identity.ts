import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify, type KeyObject } from "node:crypto";
import { canonicalJson } from "@zettel/model";
import { opToPlain, plainToOp, txnFromJson, type TxnEnvelope, type TxnMeta } from "./txn-io.ts";

// THE tv:1 ENVELOPE (ADR 027). tv:0 is txn-io's and untouched; this module owns the signed
// dialect: key (signer pubkey, spki-der-b64url), optional grant, sig over the canonical
// serialization WITH SIG ABSENT. For signed records the canonical signed form IS the stored
// form — the fixed point — so this module's writer is the only writer of tv:1 bytes.

export interface Grant { readonly seat: string; readonly keys: readonly string[] }
export interface TxnEnvelopeV1 extends Omit<TxnEnvelope, "tv"> {
  readonly tv: 1;
  readonly key: string;
  readonly grant?: Grant;
  readonly sig?: string;
}

const b64url = (b: Buffer): string => b.toString("base64url");

export const mintKeypair = (): { publicKey: string; privateKeyPem: string } => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: b64url(publicKey.export({ type: "spki", format: "der" }) as Buffer),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
  };
};

// The ONE plain-ops mapping, reused from txn-io (opToPlain/plainToOp are exported there as a
// pure visibility change — no behavior change to tv:0) so tv:1 never re-derives the Doc-slot
// walk (splice inserts' island runs, island-file's own island).
export const txnToJsonV1 = (env: Omit<TxnEnvelopeV1, "tv">): string =>
  canonicalJson({
    tv: 1, agent: env.agent, range: env.range, seq: env.seq, meta: env.meta,
    ops: env.ops.map(opToPlain),
    key: env.key,
    ...(env.grant !== undefined ? { grant: env.grant } : {}),
    ...(env.sig !== undefined ? { sig: env.sig } : {}),
  });

// The exact tv:1 top-level field set (ADR 027). Strict-reject anything else (ADR 014 strict-parse
// precedent: reject, never normalize) — a lossy parse that silently drops unrecognized fields
// would let `verifySignature`'s re-canonicalization launder a junk field the signer never saw.
const TV1_FIELDS = new Set(["tv", "agent", "range", "seq", "meta", "ops", "key", "grant", "sig"]);

export const parseAnyTxn = (json: string): TxnEnvelope | TxnEnvelopeV1 => {
  const o = JSON.parse(json) as Record<string, unknown>;
  const tv = o["tv"];
  if (tv === 0) return txnFromJson(json);
  if (tv !== 1) throw new Error(`identity: unsupported txn format tv ${String(tv)} (this build speaks tv 0 and 1)`);
  for (const k of Object.keys(o))
    if (!TV1_FIELDS.has(k)) throw new Error(`identity: tv:1 envelope has unknown field \`${k}\``);
  if (typeof o["agent"] !== "string") throw new Error("identity: tv:1 envelope missing string `agent`");
  if (typeof o["range"] !== "string") throw new Error("identity: tv:1 envelope missing string `range`");
  if (typeof o["seq"] !== "number") throw new Error("identity: tv:1 envelope missing number `seq`");
  if (o["meta"] === null || typeof o["meta"] !== "object") throw new Error("identity: tv:1 envelope missing object `meta`");
  if (!Array.isArray(o["ops"])) throw new Error("identity: tv:1 envelope `ops` must be an array");
  if (typeof o["key"] !== "string") throw new Error("identity: tv:1 envelope missing string `key` (the signer's public key)");

  let grant: Grant | undefined;
  if (o["grant"] !== undefined) {
    const g = o["grant"] as Record<string, unknown> | null;
    if (
      g === null || typeof g !== "object" ||
      typeof g["seat"] !== "string" ||
      !Array.isArray(g["keys"]) || !(g["keys"] as unknown[]).every((k) => typeof k === "string")
    )
      throw new Error("identity: tv:1 envelope `grant` must be `{ seat: string, keys: string[] }`");
    grant = { seat: g["seat"], keys: g["keys"] as readonly string[] };
  }

  let sig: string | undefined;
  if (o["sig"] !== undefined) {
    if (typeof o["sig"] !== "string") throw new Error("identity: tv:1 envelope `sig` must be a string when present");
    sig = o["sig"];
  }

  return {
    tv: 1,
    agent: o["agent"],
    range: o["range"],
    seq: o["seq"],
    meta: o["meta"] as TxnMeta,
    ops: (o["ops"] as readonly unknown[]).map(plainToOp),
    key: o["key"],
    ...(grant !== undefined ? { grant } : {}),
    ...(sig !== undefined ? { sig } : {}),
  };
};

// verifySignature reads the FILE (never the in-memory object that produced it, ADR 027 gate 2):
// parse via parseAnyTxn, refuse tv:0 (no signature to carry), recompute the signed payload —
// canonical serialization WITH sig ABSENT — and check it under the envelope's own embedded key.
export const verifySignature = (
  fileJson: string,
): { ok: true; env: TxnEnvelopeV1 } | { ok: false; reason: string } => {
  let env: TxnEnvelope | TxnEnvelopeV1;
  try {
    env = parseAnyTxn(fileJson);
  } catch (e) {
    return { ok: false, reason: `identity: cannot parse envelope (${(e as Error).message})` };
  }
  if (env.tv === 0) return { ok: false, reason: "identity: a tv:0 envelope carries no signature" };
  const v1 = env;
  if (v1.sig === undefined) return { ok: false, reason: "identity: envelope has no `sig` to verify" };
  // ADR 027's fixed point, enforced rather than merely claimed: the stored bytes must BE the
  // canonical signed form, not just re-canonicalize to something a signature would verify over.
  // This runs BEFORE any crypto and catches what a lossy round-trip cannot: reordered keys,
  // incidental whitespace, or (defense in depth alongside parseAnyTxn's strict allowlist above)
  // any other on-disk deviation from the one canonical writer's output.
  if (txnToJsonV1(v1) !== fileJson)
    return { ok: false, reason: "identity: stored bytes are not the canonical signed form" };
  const payload = txnToJsonV1({ ...v1, sig: undefined });
  let publicKey: KeyObject;
  try {
    publicKey = createPublicKey({ key: Buffer.from(v1.key, "base64url"), format: "der", type: "spki" });
  } catch (e) {
    return { ok: false, reason: `identity: envelope's \`key\` is not a valid Ed25519 SPKI key (${(e as Error).message})` };
  }
  const verified = edVerify(null, Buffer.from(payload, "utf8"), publicKey, Buffer.from(v1.sig, "base64url"));
  if (!verified)
    return { ok: false, reason: `identity: signature does not verify under the envelope's key for ${v1.agent}.${v1.range}` };
  return { ok: true, env: v1 };
};

// signTxnFile upgrades a tv:0 (or tv:1-unsigned) file to a signed tv:1 file: parse, attach the
// signer's `key` and optional `grant`, sign the canonical payload with sig absent, then emit the
// canonical form WITH sig — the same writer, so signed-payload bytes and stored bytes agree by
// construction (the fixed point ADR 027 names).
export const signTxnFile = (
  file: { name: string; json: string },
  opts: { key: string; grant?: Grant },
  signWith: string,
): { name: string; json: string } => {
  const parsed = parseAnyTxn(file.json);
  const unsigned: Omit<TxnEnvelopeV1, "tv" | "sig"> = {
    agent: parsed.agent,
    range: parsed.range,
    seq: parsed.seq,
    meta: parsed.meta,
    ops: parsed.ops,
    key: opts.key,
    ...(opts.grant !== undefined ? { grant: opts.grant } : {}),
  };
  const payload = txnToJsonV1(unsigned);
  const sig = b64url(edSign(null, Buffer.from(payload, "utf8"), createPrivateKey(signWith)));
  return { name: file.name, json: txnToJsonV1({ ...unsigned, sig }) };
};
