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

// THE TRICHOTOMY + THE FOLD (spec §2, §3, §3a). classifyRecord answers ONE question — is this
// txn set unsigned (case 3), a tampered/deleted-birth denial (case 2), or a signed record with a
// live trust chain (case 1) — and, for case 1, computes chain validity as a least fixpoint over
// grant edges. Every step below is a function of the SET; the only order consulted anywhere is
// the canonical total order (seq, agent, from-counter), itself a set property, and only where
// the spec names it: choosing the founding txn, and rule 2's one-seat-one-key tiebreak.

export type RecordClass =
  | { readonly kind: "unsigned"; readonly skipped: readonly { readonly name: string; readonly reason: string }[] }
  | {
      readonly kind: "signed";
      readonly founder: string;
      readonly authorized: ReadonlyMap<string, readonly string[]>;
      readonly valid: ReadonlySet<string>;
      readonly quarantined: readonly { readonly name: string; readonly reason: string }[];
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

const ONE_KEY_REASON = (seat: string): string =>
  `identity: grant to ${seat} conflicts with an earlier canonical binding for that seat — ` +
  "one seat, one key; a seat, once bound, is bound (spec §3a rule 2).";

const KEY_LENGTH_REASON = (seat: string, n: number): string =>
  `identity: grant to ${seat} carries ${n} keys, not exactly one — one seat, one key (spec §3a rule 2).`;

const UNAUTHORIZED_KEY_REASON = (agent: string): string =>
  `identity: key not authorized for seat ${agent} — the signing key is not in authorized[${agent}] ` +
  "(spec §3, chain validity requires key ∈ authorized[agent]).";

const SIGNATURE_REASON = (name: string, reason: string): string =>
  `identity: ${name} does not chain-validate — signature check failed (${reason}).`;

const TV0_IN_SIGNED_REASON = "identity: a tv:0 transaction in a signed record is not chain-valid.";

const PARSE_FAILURE_REASON = (err: string | undefined): string =>
  `identity: cannot parse envelope (${err ?? "unknown error"}).`;

const fromCounter = (range: string): number => Number(range.split("-")[0]);

interface Parsed {
  readonly name: string;
  readonly raw: string;
  readonly env: TxnEnvelope | TxnEnvelopeV1 | null;
  readonly err?: string;
}

// The founding self-grant test (§2): the canonically-first txn must itself be a chain-valid
// self-grant naming its own agent, exactly one key matching its own signing key.
const isFoundingSelfGrant = (p: Parsed): boolean => {
  if (p.env === null || p.env.tv !== 1) return false;
  const e = p.env;
  if (e.grant === undefined) return false;
  if (e.grant.seat !== e.agent || e.grant.keys.length !== 1 || e.grant.keys[0] !== e.key) return false;
  return verifySignature(p.raw).ok;
};

export const classifyRecord = (txns: readonly { name: string; json: string }[]): RecordClass => {
  const parsed: Parsed[] = txns.map((t) => {
    try {
      return { name: t.name, raw: t.json, env: parseAnyTxn(t.json) };
    } catch (e) {
      return { name: t.name, raw: t.json, env: null, err: (e as Error).message };
    }
  });

  // The canonical total order — (seq, agent, from-counter) — a pure function of the parsed
  // set, never of the `txns` array's arrival order. Files that fail to parse at all sort last
  // (they cannot found a record and are opaque quarantine candidates in a signed one).
  const orderKey = (p: Parsed): readonly [number, string, number] =>
    p.env === null ? [Number.MAX_SAFE_INTEGER, p.name, 0] : [p.env.seq, p.env.agent, fromCounter(p.env.range)];
  const sorted = [...parsed].sort((a, b) => {
    const ka = orderKey(a);
    const kb = orderKey(b);
    return ka[0] - kb[0] || (ka[1] < kb[1] ? -1 : ka[1] > kb[1] ? 1 : 0) || ka[2] - kb[2];
  });
  // Canonical position of every file by name — used ONLY for rule 2's tiebreak, never to walk
  // the set in any other order.
  const position = new Map<string, number>(sorted.map((p, i) => [p.name, i]));
  const byPosition = <T extends { readonly name: string }>(xs: readonly T[]): T[] =>
    [...xs].sort((a, b) => (position.get(a.name) ?? 0) - (position.get(b.name) ?? 0));

  if (sorted.length === 0) return { kind: "unsigned", skipped: [] };
  const first = sorted[0]!;

  // Case 3: the record is unsigned iff its canonically-first txn is tv:0 (or unparseable — an
  // unparseable first file cannot be a chain-valid founding self-grant either).
  if (first.env === null || first.env.tv === 0) {
    const skipped = byPosition(
      parsed
        .filter((p) => p !== first && p.env !== null && p.env.tv === 1)
        .map((p) => ({
          name: p.name,
          reason: "`tv:1` transaction in an unsigned record — skipped: signing is a birth property",
        })),
    );
    return { kind: "unsigned", skipped };
  }

  // first.env.tv === 1 from here.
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

  // Case 1: signed record. The fixpoint fold (spec §3).
  const founderSeat = first.env.agent;
  const authorized = new Map<string, string[]>([[founderSeat, [first.env.key]]]);
  const valid = new Set<string>([first.name]);
  const quarantined = new Map<string, string>();

  // tv:0 files and unparseable files never become chain-valid regardless of the fixpoint —
  // decide them immediately, order-free.
  const pending: (Parsed & { env: TxnEnvelopeV1 })[] = [];
  for (const p of parsed) {
    if (p === first) continue;
    if (p.env === null) {
      quarantined.set(p.name, PARSE_FAILURE_REASON(p.err));
      continue;
    }
    if (p.env.tv === 0) {
      quarantined.set(p.name, TV0_IN_SIGNED_REASON);
      continue;
    }
    pending.push(p as Parsed & { env: TxnEnvelopeV1 });
  }

  let changed = true;
  while (changed) {
    changed = false;
    // Snapshot `authorized` at the START of the pass: every candidate this pass is judged
    // against the SAME membership state, so the result cannot depend on the order `pending`
    // happens to be iterated in — only on how many passes the transitive chain actually needs,
    // which is itself a set property (dependency depth), not an artifact of arrival order.
    const snapshot = new Map<string, readonly string[]>([...authorized].map(([k, v]) => [k, [...v]]));
    const stillPending: (Parsed & { env: TxnEnvelopeV1 })[] = [];
    const candidates: { p: Parsed & { env: TxnEnvelopeV1 }; grant: Grant }[] = [];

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
      candidates.push({ p, grant: g });
    }

    // Rule 2, adjudicated SET-WISE for this pass: collect every candidate binding per seat
    // FIRST, then resolve — never first-seen-wins during iteration (the order-dependent shape
    // the spec names for killing).
    const bySeat = new Map<string, { p: Parsed & { env: TxnEnvelopeV1 }; grant: Grant }[]>();
    for (const c of candidates) {
      const list = bySeat.get(c.grant.seat) ?? [];
      list.push(c);
      bySeat.set(c.grant.seat, list);
    }
    for (const [seat, group] of bySeat) {
      const already = authorized.get(seat);
      if (already !== undefined) {
        // Seat already bound (in an earlier pass, or by the founding txn) — every candidate
        // this pass is judged against the STANDING binding, not against each other.
        for (const c of group) {
          const key = c.grant.keys[0]!;
          if (already.includes(key)) valid.add(c.p.name);
          else quarantined.set(c.p.name, ONE_KEY_REASON(seat));
          changed = true;
        }
        continue;
      }
      // Seat not yet bound: the canonical-earliest candidate in THIS pass's batch wins.
      const ranked = byPosition(group.map((c) => ({ name: c.p.name, c })));
      const winner = ranked[0]!.c;
      authorized.set(seat, [winner.grant.keys[0]!]);
      valid.add(winner.p.name);
      for (const loser of ranked.slice(1)) quarantined.set(loser.c.p.name, ONE_KEY_REASON(seat));
      changed = true;
    }

    pending.length = 0;
    pending.push(...stillPending);
  }

  // Fixpoint stable: anything still pending will never become chain-valid — its granter's key
  // never entered `authorized`, directly or transitively.
  for (const p of pending) quarantined.set(p.name, UNAUTHORIZED_KEY_REASON(p.env.agent));

  return {
    kind: "signed",
    founder: founderSeat,
    authorized,
    valid,
    quarantined: byPosition([...quarantined].map(([name, reason]) => ({ name, reason }))),
  };
};
