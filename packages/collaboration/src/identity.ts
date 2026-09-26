import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify, type KeyObject } from "node:crypto";
import { canonicalJson, type Op } from "@zettel/model";
import { opToPlain, plainToOp, rangeEnd, txnFromJson, type TxnEnvelope, type TxnMeta } from "./txn-io.ts";
import type { Wrap } from "./seal.ts";
import {
  GRANT_WITHOUT_BOX_REASON, REGIME_CLEAR_IN_SEALED_REASON, REGIME_SEALED_IN_CLEAR_REASON,
} from "./sentences.ts";

// THE tv:1 ENVELOPE (ADR 027). tv:0 is txn-io's and untouched; this module owns the signed
// dialect: key (signer pubkey, spki-der-b64url), optional grant, sig over the canonical
// serialization WITH SIG ABSENT. For signed records the canonical signed form IS the stored
// form — the fixed point — so this module's writer is the only writer of tv:1 bytes.

export interface Grant { readonly seat: string; readonly keys: readonly string[] }
// The revoke field (spec §5 / ADR 027 amendment 2026-08-29): retirement-by-name (ADR 019)
// applied to keys. `grant` is the FILENAME of the grant txn being retired — never "the seat's
// current key," never anything resolved by arrival order. `frontier` is the highest counter of
// the revoked seat's writes the revoker's replica held at revocation time; it is the revoker's
// CLAIM, unverifiable by construction (spec §5, "the honest limit").
export interface Revoke { readonly grant: string; readonly frontier: number }
export interface TxnEnvelopeV1 extends Omit<TxnEnvelope, "tv"> {
  readonly tv: 1;
  readonly key: string;
  readonly grant?: Grant;
  readonly revoke?: Revoke;
  readonly mint?: Mint;
  readonly sig?: string;
}

// THE tv:2 ENVELOPE (E2EE spec §2.1). A tv:1 transaction with `ops` and `meta` lifted out of the
// clear and sealed into `enc`, plus the fields that carry key material. Everything the FOLD reads
// stays clear by construction — that is what lets a relay that cannot read a word of the content
// keep verifying signatures and enforcing the chain (spec §1, ruling 3).
//
// `mint` names a new epoch, whose NAME is this transaction's own file name (spec §4.1: epoch
// identity is a transaction, never a counter). `salt` rides on the founding transaction only
// (§2.3: every info string binds to it, and the record id cannot be it because the id is the hash
// of the founding bytes). `wraps` carry that epoch key to one seat each (§3.3).
// Clear foundings reuse this shape for identity uniqueness, without creating an encryption epoch.
export interface Mint { readonly parents: readonly string[]; readonly salt?: string }
// The grantee's X25519 box public key (spec §3.1), published in the clear beside the signing key.
// Optional in the TYPE because tv:1 grants have none; REQUIRED in a sealed record, where a grant
// without it is refused — a member who cannot be wrapped cannot read.
export interface GrantV2 extends Grant { readonly box?: string }
export interface TxnEnvelopeV2 {
  readonly tv: 2;
  readonly agent: string;
  readonly range: string;
  readonly seq: number;
  readonly key: string;
  readonly grant?: GrantV2;
  readonly revoke?: Revoke;
  readonly mint?: Mint;
  readonly wraps?: readonly Wrap[];
  readonly epoch: string;
  readonly enc: string;
  readonly sig?: string;
}

// Every envelope dialect this build speaks, and the two that carry a signature.
export type AnyEnvelope = TxnEnvelope | TxnEnvelopeV1 | TxnEnvelopeV2;
export type SignedEnvelope = TxnEnvelopeV1 | TxnEnvelopeV2;
// A record's regime is a BIRTH property (spec §2.5, ruling 5): the founding transaction's `tv`
// fixes it forever, exactly the way signing is fixed at birth.
export type Regime = "sealed" | "clear";

// tv:2 carries no clear `ops`/`meta` — they are ciphertext in `enc`. Every caller that
// materializes a document from an envelope needs that pair, so this is the one narrowing they
// share: a sealed envelope refuses BY NAME rather than substituting empty ops (house law: absence
// refuses, it never substitutes). Unsealing is the host's job, not a parser's.
export const clearEnvelopeOf = (env: AnyEnvelope): TxnEnvelope | TxnEnvelopeV1 => {
  if (env.tv === 2)
    throw new Error(
      `identity: ${env.agent}.${env.range} is a sealed (tv:2) transaction — its \`ops\` and \`meta\` are ` +
      "ciphertext, not clear fields; unseal it before replay (spec §2.2).",
    );
  return env;
};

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
    ...(env.revoke !== undefined ? { revoke: env.revoke } : {}),
    ...(env.mint !== undefined ? { mint: env.mint } : {}),
    ...(env.sig !== undefined ? { sig: env.sig } : {}),
  });

// The exact tv:1 top-level field set (ADR 027: revoke amendment, then founding mint in row 143b).
// Strict-reject anything else (ADR 014 strict-parse precedent: reject, never normalize) — a lossy
// parse that silently drops unrecognized fields would let `verifySignature`'s re-canonicalization
// launder a junk field the signer never saw.
const TV1_FIELDS = new Set(["tv", "agent", "range", "seq", "meta", "ops", "key", "grant", "revoke", "mint", "sig"]);

// The exact tv:2 top-level field set (spec §2.1). `pack` and `snapshot` are RESERVED for the two
// riders designed in §9 and built in neither slice — their absence here is the refusal: the
// generic `unknown field` sentence turns a file from a build that ships them into a named
// quarantine rather than a silently-dropped field.
const TV2_FIELDS = new Set([
  "tv", "agent", "range", "seq", "key", "grant", "revoke", "mint", "wraps", "epoch", "enc", "sig",
]);

// The one writer of tv:2 bytes — the same fixed point tv:1 keeps (ADR 027): `canonicalJson` sorts
// the keys, so the literal order below is documentation, never the byte order.
export const txnToJsonV2 = (env: Omit<TxnEnvelopeV2, "tv">): string =>
  canonicalJson({
    tv: 2, agent: env.agent, range: env.range, seq: env.seq, key: env.key,
    ...(env.grant === undefined ? {} : { grant: env.grant }),
    ...(env.revoke === undefined ? {} : { revoke: env.revoke }),
    ...(env.mint === undefined ? {} : { mint: env.mint }),
    ...(env.wraps === undefined ? {} : { wraps: env.wraps }),
    epoch: env.epoch, enc: env.enc,
    ...(env.sig === undefined ? {} : { sig: env.sig }),
  });

/** The sealed half (spec §2.2): canonical `{meta, ops}` exactly as tv:1 carries them, islands
 * walked by the SAME `opToPlain` — so a transaction's plaintext is byte-identical to the two
 * fields a tv:1 file would have shown in the clear, and nothing else goes inside. */
export const sealedHalfOf = (env: { meta: TxnMeta; ops: readonly Op[] }): string =>
  canonicalJson({ meta: env.meta, ops: env.ops.map(opToPlain) });

export const parseSealedHalf = (json: string): { meta: TxnMeta; ops: readonly Op[] } => {
  const o = JSON.parse(json) as Record<string, unknown>;
  if (typeof o["meta"] !== "object" || o["meta"] === null || !Array.isArray(o["ops"]))
    throw new Error("identity: sealed half is not `{meta, ops}`");
  if (Object.keys(o).length !== 2) throw new Error("identity: sealed half carries an unknown field");
  return { meta: o["meta"] as TxnMeta, ops: (o["ops"] as readonly unknown[]).map(plainToOp) };
};

// The shape checkers the two signed dialects SHARE (spec §2.1: "`grant`: as tv:1, plus `box`";
// "`revoke`: as tv:1"). Extracted rather than duplicated so a tv:2 grant can never drift from a
// tv:1 one; `tv` rides in only to keep each dialect's sentence naming its own version.
const checkGrantShape = (o: Record<string, unknown>, tv: 1 | 2): GrantV2 | undefined => {
  if (o["grant"] === undefined) return undefined;
  const g = o["grant"] as Record<string, unknown> | null;
  if (
    g === null || typeof g !== "object" ||
    typeof g["seat"] !== "string" ||
    !Array.isArray(g["keys"]) || !(g["keys"] as unknown[]).every((k) => typeof k === "string")
  )
    throw new Error(`identity: tv:${tv} envelope \`grant\` must be \`{ seat: string, keys: string[] }\``);
  if (tv === 1) return { seat: g["seat"], keys: g["keys"] as readonly string[] };
  // tv:2 only: the grantee's box key (spec §3.1). A tv:1 envelope that carries `box` drops it
  // here and then fails verifySignature's fixed-point check — the same defense the top-level
  // allowlist gives every other stray field.
  if (g["box"] !== undefined && typeof g["box"] !== "string")
    throw new Error("identity: tv:2 envelope `grant.box` must be a string when present (the grantee's X25519 public key)");
  return {
    seat: g["seat"],
    keys: g["keys"] as readonly string[],
    ...(g["box"] === undefined ? {} : { box: g["box"] as string }),
  };
};

const checkRevokeShape = (o: Record<string, unknown>, tv: 1 | 2): Revoke | undefined => {
  if (o["revoke"] === undefined) return undefined;
  const rv = o["revoke"] as Record<string, unknown> | null;
  if (
    rv === null || typeof rv !== "object" ||
    typeof rv["grant"] !== "string" ||
    typeof rv["frontier"] !== "number" || !Number.isInteger(rv["frontier"]) || rv["frontier"] < 0 ||
    Object.keys(rv).length !== 2
  )
    throw new Error(
      `identity: tv:${tv} envelope \`revoke\` must be \`{ grant: string, frontier: number }\` with ` +
      "`frontier` a non-negative integer and no extra keys",
    );
  return { grant: rv["grant"], frontier: rv["frontier"] };
};

const checkSigShape = (o: Record<string, unknown>, tv: 1 | 2): string | undefined => {
  if (o["sig"] === undefined) return undefined;
  if (typeof o["sig"] !== "string") throw new Error(`identity: tv:${tv} envelope \`sig\` must be a string when present`);
  return o["sig"];
};

// Both signed dialects carry the same mint shape; never drop a signed nested field.
const checkMintShape = (o: Record<string, unknown>, tv: 1 | 2): Mint | undefined => {
  let mint: Mint | undefined;
  if (o["mint"] !== undefined) {
    const m = o["mint"] as Record<string, unknown> | null;
    if (
      m === null || typeof m !== "object" ||
      !Array.isArray(m["parents"]) || !(m["parents"] as unknown[]).every((x) => typeof x === "string") ||
      (m["salt"] !== undefined && typeof m["salt"] !== "string") ||
      Object.keys(m).some((k) => k !== "parents" && k !== "salt")
    )
      throw new Error(
        `identity: tv:${tv} envelope \`mint\` must be \`{ parents: string[], salt?: string }\` with no extra keys`,
      );
    mint = {
      parents: m["parents"] as readonly string[],
      ...(m["salt"] === undefined ? {} : { salt: m["salt"] as string }),
    };
  }
  return mint;
};

// The SEALED dialect's parse (spec §2.1). Mirrors the tv:1 arm field for field: strict allowlist
// first, then every clear field checked by shape. Nothing here decrypts: `enc` is an opaque
// base64url string to this module, exactly as it is to the relay.
const parseV2 = (o: Record<string, unknown>): TxnEnvelopeV2 => {
  for (const k of Object.keys(o))
    if (!TV2_FIELDS.has(k)) throw new Error(`identity: tv:2 envelope has unknown field \`${k}\``);
  if (typeof o["agent"] !== "string") throw new Error("identity: tv:2 envelope missing string `agent`");
  if (typeof o["range"] !== "string") throw new Error("identity: tv:2 envelope missing string `range`");
  if (typeof o["seq"] !== "number") throw new Error("identity: tv:2 envelope missing number `seq`");
  if (typeof o["key"] !== "string") throw new Error("identity: tv:2 envelope missing string `key` (the signer's public key)");
  if (typeof o["epoch"] !== "string") throw new Error("identity: tv:2 envelope missing string `epoch` (the epoch its `enc` is sealed under)");
  if (typeof o["enc"] !== "string") throw new Error("identity: tv:2 envelope missing string `enc` (the sealed half)");

  const grant = checkGrantShape(o, 2);
  const revoke = checkRevokeShape(o, 2);

  const mint = checkMintShape(o, 2);

  let wraps: readonly Wrap[] | undefined;
  if (o["wraps"] !== undefined) {
    if (!Array.isArray(o["wraps"])) throw new Error("identity: tv:2 envelope `wraps` must be an array");
    wraps = (o["wraps"] as readonly unknown[]).map((w) => {
      const r = w as Record<string, unknown> | null;
      if (
        r === null || typeof r !== "object" ||
        typeof r["epoch"] !== "string" || typeof r["to"] !== "string" ||
        typeof r["eph"] !== "string" || typeof r["ct"] !== "string" ||
        Object.keys(r).length !== 4
      )
        throw new Error(
          "identity: tv:2 envelope `wraps` must be a list of `{ epoch, to, eph, ct }` strings with no extra keys",
        );
      return { epoch: r["epoch"], to: r["to"], eph: r["eph"], ct: r["ct"] };
    });
  }

  const sig = checkSigShape(o, 2);

  return {
    tv: 2,
    agent: o["agent"],
    range: o["range"],
    seq: o["seq"],
    key: o["key"],
    ...(grant !== undefined ? { grant } : {}),
    ...(revoke !== undefined ? { revoke } : {}),
    ...(mint !== undefined ? { mint } : {}),
    ...(wraps !== undefined ? { wraps } : {}),
    epoch: o["epoch"],
    enc: o["enc"],
    ...(sig !== undefined ? { sig } : {}),
  };
};

export const parseAnyTxn = (json: string): AnyEnvelope => {
  const o = JSON.parse(json) as Record<string, unknown>;
  const tv = o["tv"];
  if (tv === 0) return txnFromJson(json);
  if (tv === 2) return parseV2(o);
  // The version dispatch fires BEFORE any allowlist, so a build that predates a dialect refuses
  // the file by version and quarantines it by name (spec §2.5) instead of reporting a field it
  // has simply never heard of.
  if (tv !== 1) throw new Error(`identity: unsupported txn format tv ${String(tv)} (this build speaks tv 0, 1 and 2)`);
  for (const k of Object.keys(o))
    if (!TV1_FIELDS.has(k)) throw new Error(`identity: tv:1 envelope has unknown field \`${k}\``);
  if (typeof o["agent"] !== "string") throw new Error("identity: tv:1 envelope missing string `agent`");
  if (typeof o["range"] !== "string") throw new Error("identity: tv:1 envelope missing string `range`");
  if (typeof o["seq"] !== "number") throw new Error("identity: tv:1 envelope missing number `seq`");
  if (o["meta"] === null || typeof o["meta"] !== "object") throw new Error("identity: tv:1 envelope missing object `meta`");
  if (!Array.isArray(o["ops"])) throw new Error("identity: tv:1 envelope `ops` must be an array");
  if (typeof o["key"] !== "string") throw new Error("identity: tv:1 envelope missing string `key` (the signer's public key)");

  const grant = checkGrantShape(o, 1);
  const revoke = checkRevokeShape(o, 1);
  const mint = checkMintShape(o, 1);
  const sig = checkSigShape(o, 1);

  return {
    tv: 1,
    agent: o["agent"],
    range: o["range"],
    seq: o["seq"],
    meta: o["meta"] as TxnMeta,
    ops: (o["ops"] as readonly unknown[]).map(plainToOp),
    key: o["key"],
    ...(grant !== undefined ? { grant } : {}),
    ...(revoke !== undefined ? { revoke } : {}),
    ...(mint !== undefined ? { mint } : {}),
    ...(sig !== undefined ? { sig } : {}),
  };
};

// verifySignature reads the FILE (never the in-memory object that produced it, ADR 027 gate 2):
// parse via parseAnyTxn, refuse tv:0 (no signature to carry), recompute the signed payload —
// canonical serialization WITH sig ABSENT — and check it under the envelope's own embedded key.
export const verifySignature = (
  fileJson: string,
): { ok: true; env: SignedEnvelope } | { ok: false; reason: string } => {
  let env: AnyEnvelope;
  try {
    env = parseAnyTxn(fileJson);
  } catch (e) {
    return { ok: false, reason: `identity: cannot parse envelope (${(e as Error).message})` };
  }
  if (env.tv === 0) return { ok: false, reason: "identity: a tv:0 envelope carries no signature" };
  const signed = env;
  if (signed.sig === undefined) return { ok: false, reason: "identity: envelope has no `sig` to verify" };
  // ADR 027's fixed point, enforced rather than merely claimed: the stored bytes must BE the
  // canonical signed form, not just re-canonicalize to something a signature would verify over.
  // This runs BEFORE any crypto and catches what a lossy round-trip cannot: reordered keys,
  // incidental whitespace, or (defense in depth alongside parseAnyTxn's strict allowlist above)
  // any other on-disk deviation from the one canonical writer's output.
  const canonical = signed.tv === 2 ? txnToJsonV2(signed) : txnToJsonV1(signed);
  if (canonical !== fileJson)
    return { ok: false, reason: "identity: stored bytes are not the canonical signed form" };
  const payload = signed.tv === 2 ? txnToJsonV2({ ...signed, sig: undefined }) : txnToJsonV1({ ...signed, sig: undefined });
  let publicKey: KeyObject;
  try {
    publicKey = createPublicKey({ key: Buffer.from(signed.key, "base64url"), format: "der", type: "spki" });
  } catch (e) {
    return { ok: false, reason: `identity: envelope's \`key\` is not a valid Ed25519 SPKI key (${(e as Error).message})` };
  }
  const verified = edVerify(null, Buffer.from(payload, "utf8"), publicKey, Buffer.from(signed.sig, "base64url"));
  if (!verified)
    return { ok: false, reason: `identity: signature does not verify under the envelope's key for ${signed.agent}.${signed.range}` };
  return { ok: true, env: signed };
};

// signTxnFile upgrades a tv:0 (or tv:1-unsigned) file to a signed tv:1 file: parse, attach the
// signer's `key` and optional `grant`, sign the canonical payload with sig absent, then emit the
// canonical form WITH sig — the same writer, so signed-payload bytes and stored bytes agree by
// construction (the fixed point ADR 027 names).
export const signTxnFile = (
  file: { name: string; json: string },
  opts: { key: string; grant?: Grant; revoke?: Revoke; mint?: Mint },
  signWith: string,
): { name: string; json: string } => {
  // A sealed transaction is signed by `signSealedTxnFile`, never here: this writer re-emits
  // `ops` and `meta` in the clear, which is exactly what tv:2 exists not to do.
  const parsed = clearEnvelopeOf(parseAnyTxn(file.json));
  const unsigned: Omit<TxnEnvelopeV1, "tv" | "sig"> = {
    agent: parsed.agent,
    range: parsed.range,
    seq: parsed.seq,
    meta: parsed.meta,
    ops: parsed.ops,
    key: opts.key,
    ...(opts.grant !== undefined ? { grant: opts.grant } : {}),
    ...(opts.revoke !== undefined ? { revoke: opts.revoke } : {}),
    ...(opts.mint !== undefined ? { mint: opts.mint } : {}),
  };
  const payload = txnToJsonV1(unsigned);
  const sig = b64url(edSign(null, Buffer.from(payload, "utf8"), createPrivateKey(signWith)));
  return { name: file.name, json: txnToJsonV1({ ...unsigned, sig }) };
};

// signSealedTxnFile is signTxnFile's sealed twin (spec §2.1, §2.2): the caller has already sealed
// `{meta, ops}` into `enc` under the epoch it names, and this attaches identity — seat, range,
// seq, signing key, and whatever key material this transaction carries (grant, revoke, mint,
// wraps) — then signs the canonical form with `sig` absent. The signature covers the CIPHERTEXT,
// so a relay that holds no key still catches tampering, before any unsealing (spec §2.1).
export const signSealedTxnFile = (
  file: { name: string; sealed: { epoch: string; enc: string } },
  opts: {
    agent: string; range: string; seq: number; key: string;
    grant?: GrantV2; revoke?: Revoke; mint?: Mint; wraps?: readonly Wrap[];
  },
  signWith: string,
): { name: string; json: string } => {
  const unsigned: Omit<TxnEnvelopeV2, "tv" | "sig"> = { ...opts, epoch: file.sealed.epoch, enc: file.sealed.enc };
  const payload = txnToJsonV2(unsigned);
  const sig = b64url(edSign(null, Buffer.from(payload, "utf8"), createPrivateKey(signWith)));
  return { name: file.name, json: txnToJsonV2({ ...unsigned, sig }) };
};

// THE TRICHOTOMY + THE FOLD (spec §2, §3, §3a). classifyRecord answers ONE question — is this
// txn set unsigned (case 3), a tampered/deleted-birth denial (case 2), or a signed record with a
// live trust chain (case 1) — and, for case 1, computes chain validity as a least fixpoint over
// grant edges. Every step below is a function of the SET; the only order consulted anywhere is
// the canonical total order (seq, agent, from-counter, full range, name), itself a set property,
// and only where the spec names it: choosing the founding txn, and rule 2's one-seat-one-key
// tiebreak. Rule 2 is GLOBAL over the settled closure (task-2 review Finding 1 — the brief's own
// "per pass" reading was overruled by the controller: the spec's "canonically first wins" is
// unconditional, not scoped to a fixpoint pass). See `classifyRecord`'s case-1 branch below for
// the closure-then-global-adjudication mechanism and its termination argument.

// A seat's revocation (spec §5): the WINNING chain-valid revoke for that seat, once the
// canonical-first adjudication (reused from §3a rule 2, below) has settled among any competing
// revokes. `grant` is the filename of the grant txn it retires — retirement by name (ADR 019),
// never "the seat's current key."
export interface RevokeInfo { readonly frontier: number; readonly by: string; readonly grant: string }

export type RecordClass =
  | { readonly kind: "unsigned"; readonly skipped: readonly { readonly name: string; readonly reason: string }[] }
  | {
      readonly kind: "signed";
      readonly founder: string;
      readonly authorized: ReadonlyMap<string, readonly string[]>;
      readonly valid: ReadonlySet<string>;
      readonly quarantined: readonly { readonly name: string; readonly reason: string }[];
      readonly revoked: ReadonlyMap<string, RevokeInfo>;
      // Regime and salt are BIRTH properties, read off the founding transaction (spec §2.5,
      // §2.3): `sealed` iff that transaction is tv:2. Both signed regimes carry a birth salt;
      // sealed records also bind encryption to it. Legacy clear records have no salt (`null`).
      readonly regime: Regime;
      readonly salt: string | null;
    }
  | { readonly kind: "malformed-signed"; readonly reason: string; readonly withheld: readonly string[] };

// Reused verbatim wherever a rank-rule refusal or explanation needs the founder-exemption
// sentence (this fold's own reasons, and any later door-refusal surface).
export const FOUNDER_EXEMPT_NOTE =
  "The founder's grants are exempt from the rank rule: only the founder may admit a seat that " +
  "outranks their own; every other granter's grant.seat must sort strictly below the granter's own seat.";

const RANK_REASON = (granter: string, seat: string): string =>
  `identity: grant from ${granter} to ${seat} violates the rank rule — ${seat} does not sort ` +
  `strictly below ${granter} (spec §3a rule 1). ${FOUNDER_EXEMPT_NOTE}`;

const SELF_GRANT_REASON = (agent: string): string =>
  `identity: a self-grant by ${agent} after the founding transaction is not chain-valid — ` +
  "self-grants exist only at birth; re-binding your own seat is rotation, which is deferred (spec §3a rule 3).";

// Deliberately NOT directional ("earlier"/"later"): task-2 review Finding 1 caught a version of
// this message claiming the standing binding was earlier when, under the per-pass bug, it
// sometimes wasn't. The true relationship (the winner IS the global canonical-first, always) is
// stated once, without leaning on the specific loser's own position.
const ONE_KEY_REASON = (seat: string): string =>
  `identity: grant to ${seat} does not carry the canonically-first binding for that seat — one ` +
  "seat, one key; among every grant that is chain-valid but for this rule, the canonically-first " +
  "one wins (spec §3a rule 2).";

const KEY_LENGTH_REASON = (seat: string, n: number): string =>
  `identity: grant to ${seat} carries ${n} keys, not exactly one — one seat, one key (spec §3a rule 2).`;

const UNAUTHORIZED_KEY_REASON = (agent: string): string =>
  `identity: key not authorized for seat ${agent} — the signing key is not in authorized[${agent}] ` +
  "(spec §3, chain validity requires key ∈ authorized[agent]).";

const SIGNATURE_REASON = (name: string, reason: string): string =>
  `identity: ${name} does not chain-validate — signature check failed (${reason}).`;

const TV0_IN_SIGNED_REASON = "identity: a tv:0 transaction in a signed record is not chain-valid.";

// --- Revocation reasons (spec §5 / ADR 027 amendment 2026-08-29). The two reason FRAGMENTS below
// are VERBATIM API (task-1 brief): later doors compose their own sentences around these exact
// substrings, so wording either fragment differently is a defect, not a style choice.

const REVOKE_FRONTIER_REASON = (name: string, frontier: number): string =>
  `identity: ${name} is not chain-valid — revoked at frontier ${frontier}: range ends above it ` +
  "(spec §5: at-or-under a revocation's frontier stays valid forever; above it, never, in every replica and every arrival order).";

const REVOKE_RETIRED_REGRANT_REASON = (seat: string): string =>
  `identity: grant to ${seat} is not chain-valid — grant retired by revocation (spec §5: a ` +
  "revoked seat name is never re-granted; one-seat-one-key's canonical-first binding already forbids it).";

const REVOKE_BAD_TARGET_REASON = (grantName: string): string =>
  `identity: revoke names \`${grantName}\`, which is not a chain-valid grant in this record — ` +
  "a revoke's `revoke.grant` must name a chain-valid grant file by filename (spec §5, retirement by name).";

const REVOKE_RANK_REASON = (revoker: string, revokedSeat: string): string =>
  `identity: revoke by ${revoker} of ${revokedSeat} violates the rank rule — ${revokedSeat} does ` +
  `not sort strictly below ${revoker}, and ${revoker} is not the founder and not revoking themselves ` +
  "(spec §5: authority mirrors granting — the founder revokes anyone, a non-founder revokes only " +
  "seats sorting strictly below their own, and self-revocation is always allowed).";

const REVOKE_DUPLICATE_REASON = (seat: string): string =>
  `identity: revoke of ${seat} does not carry the canonically-first retirement for that seat — ` +
  "where two chain-valid revokes retire the same seat, the canonically-first wins (spec §5, " +
  "reusing §3a rule 2's adjudication).";

// Fix round 2 (task-1 review Findings 4/5, controller ruling): the paradox-resolution reason.
// `self-defeating revocation: voided` is a verbatim fragment worth pinning — a permanently voided
// revoke instrument is deterministically chosen over letting the fold oscillate forever, the same
// way canonical-first is chosen over a tie, never by consulting arrival order.
const REVOKE_VOIDED_REASON = (name: string): string =>
  `identity: ${name} is not chain-valid — self-defeating revocation: voided (spec §5 amendment: a ` +
  "revoke that would invalidate itself through the frontier it declares is deterministically void " +
  "— the record reads as if that instrument were never written — chosen over oscillation the same " +
  "way canonical-first is chosen over ties; never by consulting arrival order).";

// Ruling 12 (task-7 review, Important): ADR 027 claims a renamed file "fails verification by
// construction," but nothing checked it — `verifySignature` takes only the file's bytes, never
// its name, and `classifyRecord` used `p.name` solely as a map key / canonical-order tiebreak.
// `POST /txn` (Task 7) is the first surface where an external caller supplies the filename and
// the body independently, so a `julian`-signed body posted under `nik.<range>.json` classified
// VALID and polluted `nik`'s counter ledger (`nextCounterFor` derives purely from filenames).
// This is the mechanism that makes the ADR's sentence true: a `tv:1` file's name must be EXACTLY
// its own envelope's `<agent>.<range>.json` (string equality — a slash seat's `/` already lives
// inside the `TxnFile.name` convention, so this needs no special-casing) or it is not chain-valid.
const expectedTxnName = (env: { readonly agent: string; readonly range: string }): string =>
  `${env.agent}.${env.range}.json`;

// The grantee's box key, or undefined — the one narrowing the sealed-grant rule needs, since only
// a tv:2 grant has the field at all (spec §3.1).
const boxOf = (env: SignedEnvelope): string | undefined => (env.tv === 2 ? env.grant?.box : undefined);

const FILENAME_MISMATCH_REASON = (name: string, expected: string): string =>
  `identity: filename ${name} does not match its envelope's ${expected} — a renamed or forged file.`;

const TV1_IN_UNSIGNED_REASON =
  "`tv:1` transaction in an unsigned record — skipped: signing is a birth property";

const TV2_IN_UNSIGNED_REASON =
  "`tv:2` transaction in an unsigned record — skipped: sealing, like signing, is a birth property";

const PARSE_FAILURE_REASON = (err: string | undefined): string =>
  `identity: cannot parse envelope (${err ?? "unknown error"}).`;

const fromCounter = (range: string): number => Number(range.split("-")[0]);

interface Parsed {
  readonly name: string;
  readonly raw: string;
  readonly env: AnyEnvelope | null;
  readonly err?: string;
}

// The founding self-grant test (§2): the canonically-first txn must itself be a chain-valid
// self-grant naming its own agent, exactly one key matching its own signing key.
const isFoundingSelfGrant = (p: Parsed): boolean => {
  if (p.env === null || (p.env.tv !== 1 && p.env.tv !== 2)) return false;
  const e = p.env;
  if (e.grant === undefined) return false;
  if (e.grant.seat !== e.agent || e.grant.keys.length !== 1 || e.grant.keys[0] !== e.key) return false;
  // Legacy clear births have no mint; a supplied mint must have the founding shape.
  if (e.tv === 1 && e.mint !== undefined
    && (e.mint.parents.length !== 0 || typeof e.mint.salt !== "string")) return false;
  // A SEALED founding transaction carries three things nothing else can supply (spec §4.2's
  // founding row, §2.3, §3.1): the founder's box key, so a member exists who can be wrapped; the
  // record salt, which every derivation in the record binds to; and epoch zero — minted with no
  // parents, named by this very file, wrapped to the founder. A tv:2 first file missing any of
  // them founds nothing, and the record reads as case 2 (a tampered or missing birth) rather than
  // as a sealed record nobody holds a key to.
  if (e.tv === 2) {
    if (typeof e.grant?.box !== "string") return false;
    if (e.mint === undefined || e.mint.parents.length !== 0 || typeof e.mint.salt !== "string") return false;
    if (e.wraps === undefined || e.wraps.length !== 1) return false;
    const w = e.wraps[0]!;
    if (w.epoch !== p.name || w.to !== e.agent) return false;
  }
  // Ruling 12: the birth file is a signed file like any other -- a renamed founding file must not
  // found a record either.
  if (p.name !== expectedTxnName(e)) return false;
  return verifySignature(p.raw).ok;
};

// The canonical total order over a txn SET (spec §3a) — shared by classifyRecord's fold below
// and foundingTxnFile, so the trichotomy's own case-1 entry point and the founding-file lookup
// can never diverge. (seq, agent, from-counter), extended with the full `range` string and the
// file `name` as deterministic tail keys (task-2 review Finding 2: without them a tie on the
// first three components falls through to `Array.prototype.sort`'s stability, which silently
// preserves the input SET's arrival order — exactly the leak the spec's convergence promise
// forbids). A pure function of the parsed set. Files that fail to parse sort last.
const orderKey = (p: Parsed): readonly [number, string, number, string, string] =>
  p.env === null
    ? [Number.MAX_SAFE_INTEGER, p.name, 0, "", p.name]
    : [p.env.seq, p.env.agent, fromCounter(p.env.range), p.env.range, p.name];
const strCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const canonicalCompare = (a: Parsed, b: Parsed): number => {
  const ka = orderKey(a);
  const kb = orderKey(b);
  return ka[0] - kb[0] || strCmp(ka[1], kb[1]) || ka[2] - kb[2] || strCmp(ka[3], kb[3]) || strCmp(ka[4], kb[4]);
};

// The founding txn FILE (spec §2: `recordId = sha256(founding self-grant file bytes)` — the raw
// FILE, never a re-serialization). The canonically-first txn in the set, when it also
// chain-validates as the founding self-grant (`isFoundingSelfGrant`, the identical test
// classifyRecord's case-1 entry point uses below). Exported so a caller that only needs the
// founding file — sync-manifest.ts's `recordIdOf` — never re-derives the canonical order or the
// self-grant test. `null` for an empty set, an unsigned set (case 3), or a malformed-signed set
// (case 2, a tampered/deleted birth) — `recordIdOf`'s "only signed records sync" contract (spec
// §2) falls out of this for free, with no separate case analysis of its own.
export const foundingTxnFile = (
  txns: readonly { name: string; json: string }[],
): { name: string; json: string } | null => {
  if (txns.length === 0) return null;
  const parsed: Parsed[] = txns.map((t) => {
    try {
      return { name: t.name, raw: t.json, env: parseAnyTxn(t.json) };
    } catch (e) {
      return { name: t.name, raw: t.json, env: null, err: (e as Error).message };
    }
  });
  const first = [...parsed].sort(canonicalCompare)[0]!;
  return isFoundingSelfGrant(first) ? { name: first.name, json: first.raw } : null;
};

let classifyCount = 0;
/**
 * Test-only instrument: how many times this process has actually folded a record's chain.
 *
 * Mirrors `unsealCountForTests` in `doc-dir.ts`, and exists for the same reason. Chain folding is
 * the most expensive thing a read does, and a gate that COUNTS CALL SITES IN ONE FILE cannot see
 * a second fold reached through a helper — which is exactly how `openRecord` came to classify
 * twice on its fallback path while a source-counting gate reported one. Count the work, not the
 * syntax.
 */
export const classifyCountForTests = (): number => classifyCount;

export const classifyRecord = (txns: readonly { name: string; json: string }[]): RecordClass => {
  classifyCount++;
  const parsed: Parsed[] = txns.map((t) => {
    try {
      return { name: t.name, raw: t.json, env: parseAnyTxn(t.json) };
    } catch (e) {
      return { name: t.name, raw: t.json, env: null, err: (e as Error).message };
    }
  });

  // The canonical order — shared `canonicalCompare`/`orderKey` (module scope, above), never
  // re-derived here so this fold's case-1 entry point and `foundingTxnFile` can never diverge.
  const sorted = [...parsed].sort(canonicalCompare);
  // Canonical position of every file by name — used ONLY for rule 2's tiebreak, never to walk
  // the set in any other order.
  const position = new Map<string, number>(sorted.map((p, i) => [p.name, i]));
  const byPosition = <T extends { readonly name: string }>(xs: readonly T[]): T[] =>
    [...xs].sort((a, b) => (position.get(a.name) ?? 0) - (position.get(b.name) ?? 0));

  if (sorted.length === 0) return { kind: "unsigned", skipped: [] };
  const first = sorted[0]!;

  // Case 3: the record is unsigned iff its canonically-first txn is tv:0 (or unparseable — an
  // unparseable first file cannot be a chain-valid founding self-grant either). `first.env ===
  // null` can only happen when EVERY file failed to parse (any parseable file, having a finite
  // seq, would sort ahead of every unparseable one and become `first` instead) — an all-junk
  // set. Named per file (review Minor 2: an all-junk set previously classified as `unsigned`
  // with an EMPTY `skipped`, naming nothing — loud-never-silent per ADR 021 applies here too).
  if (first.env === null || first.env.tv === 0) {
    const allJunk = first.env === null;
    const skipped = byPosition(
      parsed
        .filter((p) => (allJunk ? p.env === null : p !== first && p.env !== null && p.env.tv !== 0))
        .map((p) => ({
          name: p.name,
          reason:
            p.env === null ? PARSE_FAILURE_REASON(p.err)
            : p.env.tv === 1 ? TV1_IN_UNSIGNED_REASON
            : TV2_IN_UNSIGNED_REASON,
        })),
    );
    return { kind: "unsigned", skipped };
  }

  // first.env.tv === 1 or 2 from here.
  if (!isFoundingSelfGrant(first)) {
    // Case 2: tampered-or-missing-birth denial storm — every transaction withheld, loudly.
    const withheld = byPosition(parsed.map((p) => ({ name: p.name })));
    return {
      kind: "malformed-signed",
      reason:
        "identity: signed transactions with no valid founding self-grant — likely a tampered or " +
        `deleted birth; ${parsed.length} transaction${parsed.length === 1 ? "" : "s"} withheld.`,
      withheld: withheld.map((w) => w.name),
    };
  }

  // Case 1: signed record. Chain validity is the least fixpoint of spec §3; rule 2 (one seat,
  // one key) is a GLOBAL property of the settled closure, not a per-pass artifact (task-2
  // review Finding 1 — the brief's own "collect candidates per seat... per pass" comment
  // diverges from §3a rule 2's unconditional "the one that comes first in the canonical total
  // order wins"; the controller ruled the spec wins). Fix: closure-then-global-adjudication,
  // iterated to a fixed point over `pins` (seat -> the globally-true winning key, once found).
  //
  // `runClosure(pins)` runs the ordinary fixpoint fold once: pinned seats are seeded into
  // `authorized` up front and never recontested within the run; UNPINNED seats still resolve
  // via a per-pass-local pick (the fastest way to make forward progress within one run) — but
  // EVERY grant that clears signature + rule 1 (rank) + rule 3 (self-grant) + keys-length,
  // whether it wins or loses its pass, is recorded into `seatCandidates`, pinned seat or not.
  // After a run settles, for each seat the TRUE global winner is the canonical-earliest entry
  // in `seatCandidates` — if that differs from what the run actually bound, the run's answer
  // for that seat was a per-pass artifact, not the spec's answer, so the seat is pinned to the
  // true winner and the WHOLE closure is recomputed from scratch (a rebinding can invalidate
  // grants the losing key had itself issued — a cascade — which is why this restarts the fold
  // rather than patching one seat's entry in place).
  //
  // Termination: a restart only fires when some seat's global truth (minimum canonical
  // position among its `seatCandidates`) is STRICTLY earlier than the position backing what
  // the run bound — so every restart strictly decreases, for at least one seat, the canonical
  // position backing its binding. Positions are drawn from a fixed, finite set (0..N-1, N = the
  // txn count), so the multiset of per-seat winning positions strictly (lexicographically)
  // decreases on every restart and cannot decrease forever: the loop reaches a fixed point in a
  // bounded number of restarts. The cap below is defensive — hitting it means this argument has
  // a bug, not that the record is malformed.
  const founderSeat = first.env.agent;
  const founderKey = first.env.key;
  // Spec §2.5: the founding transaction's `tv` fixes the regime for life, and every other file
  // must speak the same dialect. `regimeTv` is that dialect as a number, so the one comparison
  // below reads the same in both directions. `isFoundingSelfGrant` has already proved a sealed
  // birth carries `mint.salt`; new clear births carry it too, while legacy clear births do not.
  const regime: Regime = first.env.tv === 2 ? "sealed" : "clear";
  const regimeTv = first.env.tv === 2 ? 2 : 1;
  const recordSalt = first.env.mint?.salt ?? null;

  interface Candidate { readonly name: string; readonly key: string; readonly position: number }

  const runClosure = (
    pins: ReadonlyMap<string, string>,
    excluded: ReadonlyMap<string, string>,
    revoked: ReadonlyMap<string, RevokeInfo>,
  ): {
    authorized: Map<string, string[]>;
    valid: Set<string>;
    quarantined: Map<string, string>;
    seatCandidates: Map<string, Candidate[]>;
  } => {
    const authorized = new Map<string, string[]>([[founderSeat, [founderKey]]]);
    for (const [seat, key] of pins) authorized.set(seat, [key]);
    const valid = new Set<string>([first.name]);
    const quarantined = new Map<string, string>();
    const seatCandidates = new Map<string, Candidate[]>();
    const recordCandidate = (seat: string, c: Candidate): void => {
      const list = seatCandidates.get(seat) ?? [];
      list.push(c);
      seatCandidates.set(seat, list);
    };

    // tv:0 files, unparseable files, filename/envelope mismatches (Ruling 12), and files the
    // REVOCATION restart below has permanently excluded never become chain-valid regardless of
    // the fixpoint — decide them immediately, order-free, identically in every run: none of these
    // depend on `authorized` or any other pass state. `excluded` is fed in from the OUTER
    // revocation loop (spec §5) — a file frontier-quarantined or blocked as a re-grant of a
    // revoked seat, pre-decided so it can never re-enter `valid` on a later pass or restart.
    const pending: (Parsed & { env: SignedEnvelope })[] = [];
    for (const p of parsed) {
      if (p === first) continue;
      const excludedReason = excluded.get(p.name);
      if (excludedReason !== undefined) {
        quarantined.set(p.name, excludedReason);
        continue;
      }
      if (p.env === null) {
        quarantined.set(p.name, PARSE_FAILURE_REASON(p.err));
        continue;
      }
      if (p.env.tv === 0) {
        quarantined.set(p.name, TV0_IN_SIGNED_REASON);
        continue;
      }
      // REGIME (spec §2.5). One record, one dialect, decided at birth: a clear transaction in a
      // sealed record (or the mirror) is skipped with a loud receipt, never silently applied and
      // never fatal. Order-free and pass-independent like its neighbours here, so it is decided
      // once, identically in every run.
      if (p.env.tv !== regimeTv) {
        quarantined.set(
          p.name,
          p.env.tv === 1 ? REGIME_CLEAR_IN_SEALED_REASON : REGIME_SEALED_IN_CLEAR_REASON,
        );
        continue;
      }
      const expected = expectedTxnName(p.env);
      if (p.name !== expected) {
        quarantined.set(p.name, FILENAME_MISMATCH_REASON(p.name, expected));
        continue;
      }
      pending.push(p as Parsed & { env: SignedEnvelope });
    }

    let changed = true;
    while (changed) {
      changed = false;
      // Snapshot `authorized` at the START of the pass: every candidate this pass is judged
      // against the SAME membership state, so which candidates are checkable in a pass cannot
      // depend on the order `pending` happens to be iterated in — only on how many passes the
      // transitive chain actually needs, which is itself a set property (dependency depth), not
      // an artifact of arrival order.
      const snapshot = new Map<string, readonly string[]>([...authorized].map(([k, v]) => [k, [...v]]));
      const stillPending: (Parsed & { env: SignedEnvelope })[] = [];
      const freshCandidates: { p: Parsed & { env: SignedEnvelope }; grant: Grant }[] = [];

      for (const p of pending) {
        const env = p.env;
        const v = verifySignature(p.raw);
        if (!v.ok) {
          quarantined.set(p.name, SIGNATURE_REASON(p.name, v.reason));
          changed = true;
          continue;
        }
        const keys = snapshot.get(env.agent);
        if (keys === undefined || !keys.includes(env.key)) {
          stillPending.push(p);
          continue;
        }
        if (env.grant === undefined) {
          valid.add(p.name);
          changed = true;
          continue;
        }
        const g = env.grant;
        // Spec §3.1: in a SEALED record a grant must publish the grantee's box key. A member who
        // cannot be wrapped cannot read, so admitting them would be a lie about what membership
        // means — checked before the rank and self-grant rules because it is about whether this
        // is an admission at all, not about who may admit whom.
        if (regime === "sealed" && typeof boxOf(env) !== "string") {
          quarantined.set(p.name, GRANT_WITHOUT_BOX_REASON);
          changed = true;
          continue;
        }
        // Rule 3: self-grants exist only at birth.
        if (g.seat === env.agent) {
          quarantined.set(p.name, SELF_GRANT_REASON(env.agent));
          changed = true;
          continue;
        }
        // Rule 1: the rank rule binds every granter except the founder.
        if (env.agent !== founderSeat && !(g.seat < env.agent)) {
          quarantined.set(p.name, RANK_REASON(env.agent, g.seat));
          changed = true;
          continue;
        }
        if (g.keys.length !== 1) {
          quarantined.set(p.name, KEY_LENGTH_REASON(g.seat, g.keys.length));
          changed = true;
          continue;
        }
        // Spec §5: "a revoked seat name is never re-granted." Checked BEFORE rule 2's own
        // duplicate-key logic (below), and against every grant but the retained original. This
        // check is the ONLY thing in this design that catches a re-grant of a revoked seat — fix
        // round 1 (task-1 review Finding 3) deliberately removed the earlier draft's second,
        // computeRevocation-side check, so there is no backup here. Two distinct failure modes if
        // this check were absent: a re-grant using a DIFFERENT key than the retired original would
        // still be quarantined by rule 2's own duplicate-key logic below, but with the WRONG,
        // misleading reason (ONE_KEY_REASON, not this one); a re-grant using the SAME key as the
        // retired original would NOT be caught by anything else — rule 2 treats a same-key repeat
        // as a harmless idempotent duplicate (its own carve-out) and lands it VALID, silently
        // re-authorizing a revoked seat with its old key. `revoked` here is fed forward by the
        // revocation loop below, never ratcheted (fix round 1, Finding 3): it starts {} on the
        // first outer round (revocation isn't known yet), so this check activates only once a
        // round has established the seat's revocation, and it stops activating again the moment a
        // LATER round finds that revocation invalid — see the revocation loop's comment for why
        // that self-correction is safe and bounded.
        const revokeInfo = revoked.get(g.seat);
        if (revokeInfo !== undefined && p.name !== revokeInfo.grant) {
          quarantined.set(p.name, REVOKE_RETIRED_REGRANT_REASON(g.seat));
          changed = true;
          continue;
        }
        freshCandidates.push({ p, grant: g });
      }

      // Every grant that cleared signature + rule 1 + rule 3 + keys-length this pass is
      // "chain-valid but for rule 2" — recorded for the GLOBAL check after this run settles,
      // regardless of whether it wins or loses THIS pass, and regardless of whether its seat is
      // pinned. This is what lets the post-run check see candidates a per-pass-only fold would
      // have discarded the moment a seat's first winner was chosen.
      for (const c of freshCandidates) {
        recordCandidate(c.grant.seat, { name: c.p.name, key: c.grant.keys[0]!, position: position.get(c.p.name) ?? 0 });
      }

      const bySeat = new Map<string, { p: Parsed & { env: SignedEnvelope }; grant: Grant }[]>();
      for (const c of freshCandidates) {
        const list = bySeat.get(c.grant.seat) ?? [];
        list.push(c);
        bySeat.set(c.grant.seat, list);
      }
      for (const [seat, group] of bySeat) {
        const already = authorized.get(seat); // pinned seats are seeded here from round 1
        if (already !== undefined) {
          // Seat already bound (pinned, or bound earlier in this same run) — every candidate
          // this pass is judged against the STANDING binding, not against each other.
          for (const c of group) {
            const key = c.grant.keys[0]!;
            if (already.includes(key)) valid.add(c.p.name);
            else quarantined.set(c.p.name, ONE_KEY_REASON(seat));
            changed = true;
          }
          continue;
        }
        // Seat unpinned and not yet bound in this run: make LOCAL forward progress with the
        // earliest candidate in THIS pass's batch. This may not be the GLOBAL truth (Finding 1)
        // — that is exactly what the post-run check below corrects via a restart.
        const ranked = byPosition(group.map((c) => ({ name: c.p.name, c })));
        const winner = ranked[0]!.c;
        const winnerKey = winner.grant.keys[0]!;
        authorized.set(seat, [winnerKey]);
        valid.add(winner.p.name);
        // Rule 2 (spec §3a) scopes conflict to DIFFERENT keys binding the same seat — "where two
        // ... grants bind the same seat name to different keys". A same-pass candidate that binds
        // the SAME key as the winner is an idempotent duplicate, not a conflict: it wins nothing
        // new and quarantines nothing (task-6 review Finding 2 — this branch previously
        // quarantined every non-winner unconditionally, unlike the sibling "already bound" branch
        // above, which already made exactly this key-equality check).
        for (const loser of ranked.slice(1)) {
          const key = loser.c.grant.keys[0]!;
          if (key === winnerKey) valid.add(loser.c.p.name);
          else quarantined.set(loser.c.p.name, ONE_KEY_REASON(seat));
        }
        changed = true;
      }

      pending.length = 0;
      pending.push(...stillPending);
    }

    // Fixpoint stable: anything still pending will never become chain-valid — its granter's key
    // never entered `authorized`, directly or transitively.
    for (const p of pending) quarantined.set(p.name, UNAUTHORIZED_KEY_REASON(p.env.agent));

    return { authorized, valid, quarantined, seatCandidates };
  };

  // `closureToFixpoint(excluded, revoked)` runs `runClosure` under the rule-2 pins-restart loop
  // above to ITS OWN internal fixed point, for a given (fixed, for this call) `excluded` set and
  // `revoked` map. Extracted so the revocation loop below can call it fresh with a GROWN
  // `excluded` set (and a freshly-derived `revoked`) on each of ITS restarts — the rule-2
  // machinery inside is reused verbatim, unaware that anything above it is iterating too.
  const closureToFixpoint = (
    excluded: ReadonlyMap<string, string>,
    revoked: ReadonlyMap<string, RevokeInfo>,
  ): { authorized: Map<string, string[]>; valid: Set<string>; quarantined: Map<string, string> } => {
    let pins = new Map<string, string>();
    let result = runClosure(pins, excluded, revoked);
    const RESTART_CAP = parsed.length + 2; // termination argument above; hitting this is a bug
    let restarts = 0;
    for (;;) {
      const nextPins = new Map(pins);
      let repinned = false;
      for (const [seat, candidates] of result.seatCandidates) {
        if (seat === founderSeat) continue; // the founder's key is fixed at birth, never recontested
        const trueWinner = byPosition(candidates)[0]!;
        if (result.authorized.get(seat)?.[0] !== trueWinner.key) {
          nextPins.set(seat, trueWinner.key);
          repinned = true;
        }
      }
      if (!repinned) break;
      restarts += 1;
      if (restarts > RESTART_CAP) {
        throw new Error(
          "identity: rule-2 global adjudication did not reach a fixed point within the expected " +
          "bound — this is an implementation bug in classifyRecord, not a malformed record.",
        );
      }
      pins = nextPins;
      result = runClosure(pins, excluded, revoked);
    }
    return { authorized: result.authorized, valid: result.valid, quarantined: result.quarantined };
  };

  // REVOCATION (spec §5). This is a SECOND, OUTER fixed point layered on top of the rule-2 one
  // above — necessary because revocation is non-monotone with respect to the ordinary grant fold:
  // discovering a chain-valid revoke can retroactively invalidate txns (and cascade through grants
  // they themselves issued) that an earlier pass had already accepted.
  //
  // Fix round 2 (controller ruling, task-1 review Findings 4/5): fix round 1 ratcheted a SECOND
  // category permanently — bad-target/rank-fail revokes and grant-cascade frontier exclusions —
  // reasoning they were "stable" because a grant's validity only ever shrinks. Two live
  // constructions proved that false:
  //   - F4: founder grants nik twice, different keys (G1 canonical-first and rule-2's winner, G2
  //     the loser). A founder self-revoke at frontier 15 makes G1 (signed by the now-revoked
  //     founder, above 15) fall — and G2, previously LOSING rule 2, is now the sole surviving
  //     grant and WINS. A revoke naming G2 had been permanently BAD_TARGET-excluded back when G2
  //     was still losing; ratcheting that exclusion left the revoke inert even once its target
  //     became chain-valid.
  //   - F5: bb grants aa (GC). zz revokes bb at frontier 2 (RB); GC, signed by bb whose range
  //     exceeds 2, cascade-falls. A THIRD revoke then revokes zz at frontier 1, and RB (signed by
  //     zz, above 1) itself falls — bb was never actually revoked. But GC's fall had already been
  //     ratcheted off the now-dead RB, leaving aa permanently, wrongly unauthorized.
  // Both are the identical disease fix round 1 diagnosed for duplicate-loser revokes (Finding 1)
  // and re-grants (Finding 3), just one layer further down: NOTHING computed from a `revoked` map
  // is safe to treat as a permanent fact, because `revoked` itself is not monotone — any winner
  // can fall, and anything computed FROM that winner must be free to fall with it.
  //
  // The ruling: abandon consequence-ratcheting entirely. Revocation is PURE ITERATION on the
  // `revoked` map, computed by `runRound` below:
  //
  //   revoked_0 = {}. Each round, `runRound(revoked_n, voided)` recomputes EVERYTHING fresh —
  //   the grant closure (re-grant check and the frontier rule against revoked_n, applied to every
  //   grant- and revoke-carrying file), then revoke adjudication (bad-target, rank,
  //   canonical-first per seat) over THAT round's fresh valid set, skipping permanently `voided`
  //   revokes — producing revoked_{n+1}. Nothing from round n's exclusions carries into round
  //   n+1's computation; only `revoked_n` itself and the permanent `voided` set do. Converged when
  //   revoked_{n+1} equals revoked_n.
  //
  // The one thing pure iteration cannot resolve on its own is a genuine paradox: a revocation that
  // would invalidate the very instrument that established it (a self-revoke above its own declared
  // frontier is the simplest case — spec §5's "self-defeating" construction). That does not
  // converge; it OSCILLATES, `revoked` cycling between two or more states forever. The fix detects
  // this (a `revoked` state repeating within a segment without having converged) and resolves it
  // deterministically rather than looping: across the repeated cycle, find every revoke instrument
  // whose chain-validity as a CANDIDATE flips from one round to another (proof that its aliveness,
  // not just its winner status, depends on which round happens to be asked — the signature of the
  // paradox or a knock-on of it), and permanently VOID the canonically-LAST flipper — the same
  // comparator canonical-first uses elsewhere, never arrival order. Then restart the WHOLE
  // iteration from revoked = {}, carrying only `voided` forward. `voided` is the one thing in this
  // design that IS a permanent, monotonically-growing set — and it is sound to ratchet, unlike
  // fix round 1's mistake, because a voided file is never reconsidered as a candidate again by
  // ANY later computation, so there is nothing left that could depend on a stale answer about it.
  //
  // Termination: each void permanently removes one revoke-carrying file from ever being a
  // candidate again, so there are at most `revokeFiles.length` voids — each one restarts a fresh
  // segment. Within one segment, the `revoked` map is drawn from a finite universe (bounded by the
  // txn count), so a segment that does not converge must repeat a state within a bounded number of
  // rounds, at which point a void fires. The combined cap below — `(revokeFiles.length + 2) *
  // (parsed.length + 2)` — is generous on both axes; hitting it means this argument has a bug, not
  // that the record is malformed (the existing style: never silently non-terminate).
  const byName = new Map<string, Parsed>(parsed.map((p) => [p.name, p]));

  interface RevokeCandidate {
    readonly name: string;
    readonly agent: string;
    readonly frontier: number;
    readonly grantName: string;
    readonly position: number;
  }

  // Every revoke-carrying file in the record — the finite universe voiding draws from.
  const revokeFiles: readonly (Parsed & { env: SignedEnvelope })[] = parsed.filter(
    (p): p is Parsed & { env: SignedEnvelope } =>
      p.env !== null && p.env.tv !== 0 && p.env.revoke !== undefined,
  );

  const serializeRevoked = (m: ReadonlyMap<string, RevokeInfo>): string =>
    JSON.stringify(
      [...m.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([seat, info]) => [seat, info.frontier, info.by, info.grant]),
    );
  const sameRevoked = (a: ReadonlyMap<string, RevokeInfo>, b: ReadonlyMap<string, RevokeInfo>): boolean =>
    serializeRevoked(a) === serializeRevoked(b);

  interface Round {
    readonly settled: { authorized: Map<string, string[]>; valid: Set<string>; quarantined: Map<string, string> };
    readonly revokedOut: Map<string, RevokeInfo>;
    readonly aliveRevokeFiles: ReadonlySet<string>;
    readonly duplicateLosers: Map<string, string>;
    readonly badTargetOrRank: Map<string, string>;
  }

  // One round of the pure iteration: EVERYTHING recomputed fresh from `revokedIn` and the
  // permanent `voided` set — nothing from a previous round's exclusions is assumed (see the
  // section comment above; this is the fix for Findings 4 and 5).
  const runRound = (revokedIn: ReadonlyMap<string, RevokeInfo>, voided: ReadonlySet<string>): Round => {
    // Grant- or revoke-carrying files signed by a seat `revokedIn` marks revoked, above that
    // seat's frontier — recomputed FRESH from `revokedIn` alone every round, fed into Phase A as
    // its pre-quarantine set. Voided revokes are pre-quarantined here too, every round, forever.
    const excludedThisRound = new Map<string, string>();
    for (const p of parsed) {
      if (p === first) continue;
      if (voided.has(p.name)) {
        excludedThisRound.set(p.name, REVOKE_VOIDED_REASON(p.name));
        continue;
      }
      const env = p.env;
      if (env === null || env.tv === 0 || env.tv !== regimeTv) continue; // tv:0/unparseable/mismatch/wrong-dialect: runClosure's own job
      if (env.grant === undefined && env.revoke === undefined) continue; // plain writes: leaf pass below
      const info = revokedIn.get(env.agent);
      if (info !== undefined && rangeEnd(env.range) > info.frontier) {
        excludedThisRound.set(p.name, REVOKE_FRONTIER_REASON(p.name, info.frontier));
      }
    }
    const settled = closureToFixpoint(excludedThisRound, revokedIn);

    // Revoke adjudication over THIS round's fresh `settled.valid` — bad-target and rank are
    // recomputed every round (Finding 4's fix: a grant that loses rule 2 today can win it
    // tomorrow if today's winner falls, so a revoke naming it must be free to reconsider).
    const bySeat = new Map<string, RevokeCandidate[]>();
    const aliveRevokeFiles = new Set<string>();
    const badTargetOrRank = new Map<string, string>();
    for (const p of parsed) {
      if (!settled.valid.has(p.name)) continue;
      const env = p.env;
      if (env === null || env.tv === 0 || env.revoke === undefined) continue;
      const grantName = env.revoke.grant;
      const target = byName.get(grantName);
      const targetIsValidGrant =
        target !== undefined && settled.valid.has(grantName) &&
        target.env !== null && target.env.tv !== 0 && target.env.grant !== undefined;
      if (!targetIsValidGrant) {
        badTargetOrRank.set(p.name, REVOKE_BAD_TARGET_REASON(grantName));
        continue;
      }
      const revokedSeat = (target!.env as SignedEnvelope).grant!.seat;
      const authorityOk = env.agent === founderSeat || revokedSeat === env.agent || revokedSeat < env.agent;
      if (!authorityOk) {
        badTargetOrRank.set(p.name, REVOKE_RANK_REASON(env.agent, revokedSeat));
        continue;
      }
      aliveRevokeFiles.add(p.name);
      const list = bySeat.get(revokedSeat) ?? [];
      list.push({ name: p.name, agent: env.agent, frontier: env.revoke.frontier, grantName, position: position.get(p.name) ?? 0 });
      bySeat.set(revokedSeat, list);
    }

    // Canonical-first wins where two chain-valid revokes retire the same seat (spec §5, reusing
    // §3a rule 2's adjudication — the same `byPosition` comparator), recomputed fresh every round.
    const revokedOut = new Map<string, RevokeInfo>();
    const duplicateLosers = new Map<string, string>();
    for (const [seat, candidates] of bySeat) {
      const ranked = byPosition(candidates);
      const winner = ranked[0]!;
      revokedOut.set(seat, { frontier: winner.frontier, by: winner.agent, grant: winner.grantName });
      for (const loser of ranked.slice(1)) duplicateLosers.set(loser.name, REVOKE_DUPLICATE_REASON(seat));
    }

    return { settled, revokedOut, aliveRevokeFiles, duplicateLosers, badTargetOrRank };
  };

  // The outer iteration. `voided` is the ONLY permanent state across restarts — everything else
  // is recomputed from scratch every round of every segment (see the section comment above).
  const CAP = (revokeFiles.length + 2) * (parsed.length + 2); // termination argument above
  let totalRounds = 0;
  const voided = new Set<string>();

  let finalRound: Round | undefined;

  segments: for (;;) {
    let revokedState = new Map<string, RevokeInfo>();
    // Ordered history of every `revoked` state this segment has fed into a round, so a repeat can
    // be recognized and the cycle it closes read back out.
    const history: { readonly aliveRevokeFiles: ReadonlySet<string> }[] = [];
    const seenAt = new Map<string, number>(); // serialized revoked state -> index into `history`

    for (;;) {
      totalRounds += 1;
      if (totalRounds > CAP) {
        throw new Error(
          "identity: revocation's fixed point did not converge within the expected bound — this " +
          "is an implementation bug in classifyRecord, not a malformed record.",
        );
      }
      const key = serializeRevoked(revokedState);
      const repeatsAt = seenAt.get(key);
      if (repeatsAt !== undefined) {
        // CYCLE: this `revoked` state already produced a round earlier in this segment — spec
        // §5's paradox (a self-defeating revocation oscillating forever). Read the repeated cycle
        // back: a revoke instrument FLIPS if it was a live candidate in some round of the cycle
        // and not others — genuine chain-validity cannot depend on which round is asked, so a
        // flipper is provably the paradox (or a knock-on of it). Void the canonically-LAST
        // flipper and restart the segment from {}.
        const cycle = history.slice(repeatsAt);
        const firstRoundAlive = cycle[0]!.aliveRevokeFiles;
        const flipping = revokeFiles
          .map((p) => p.name)
          .filter((name) => !voided.has(name))
          .filter((name) => cycle.some((round) => round.aliveRevokeFiles.has(name) !== firstRoundAlive.has(name)));
        if (flipping.length === 0) {
          throw new Error(
            "identity: a revocation cycle repeated with no flipping revoke instrument — this is " +
            "an implementation bug in classifyRecord, not a malformed record.",
          );
        }
        const ranked = byPosition(flipping.map((name) => ({ name })));
        voided.add(ranked[ranked.length - 1]!.name);
        continue segments;
      }
      const round = runRound(revokedState, voided);
      history.push({ aliveRevokeFiles: round.aliveRevokeFiles });
      seenAt.set(key, history.length - 1);
      if (sameRevoked(round.revokedOut, revokedState)) {
        finalRound = round;
        break segments;
      }
      revokedState = round.revokedOut;
    }
  }

  // `finalRound` is always assigned before `break segments` above.
  const { settled, revokedOut: revoked, duplicateLosers, badTargetOrRank } = finalRound!;

  // Final, stateless passes over the now-FINAL `settled` + `revoked` — none feed back into
  // anything else, so none need another round:
  //   1. bad-target/rank-fail and duplicate-loser revokes from the converging round.
  //   2. the frontier rule applied to PLAIN writes (no `grant`, no `revoke`) — a plain write
  //      authorizes nothing and retires nothing, so its own chain-validity never feeds `authorized`
  //      or `revoked`, and computing it once, at the end, is sufficient and correct.
  const finalValid = new Set(settled.valid);
  const finalQuarantined = new Map(settled.quarantined);
  for (const [name, reason] of badTargetOrRank) {
    if (finalValid.has(name)) {
      finalValid.delete(name);
      finalQuarantined.set(name, reason);
    }
  }
  for (const [name, reason] of duplicateLosers) {
    if (finalValid.has(name)) {
      finalValid.delete(name);
      finalQuarantined.set(name, reason);
    }
  }
  for (const p of parsed) {
    if (!finalValid.has(p.name)) continue;
    const env = p.env;
    if (env === null || env.tv === 0 || env.grant !== undefined || env.revoke !== undefined) continue;
    const info = revoked.get(env.agent);
    if (info !== undefined && rangeEnd(env.range) > info.frontier) {
      finalValid.delete(p.name);
      finalQuarantined.set(p.name, REVOKE_FRONTIER_REASON(p.name, info.frontier));
    }
  }

  return {
    kind: "signed",
    founder: founderSeat,
    authorized: settled.authorized,
    valid: finalValid,
    quarantined: byPosition([...finalQuarantined].map(([name, reason]) => ({ name, reason }))),
    revoked,
    regime,
    salt: recordSalt,
  };
};
