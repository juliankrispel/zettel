import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify, type KeyObject } from "node:crypto";
import { canonicalJson } from "@zettel/model";
import { opToPlain, plainToOp, rangeEnd, txnFromJson, type TxnEnvelope, type TxnMeta } from "./txn-io.ts";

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
    ...(env.revoke !== undefined ? { revoke: env.revoke } : {}),
    ...(env.sig !== undefined ? { sig: env.sig } : {}),
  });

// The exact tv:1 top-level field set (ADR 027, amended 2026-08-29 to add `revoke` — spec §5).
// Strict-reject anything else (ADR 014 strict-parse precedent: reject, never normalize) — a lossy
// parse that silently drops unrecognized fields would let `verifySignature`'s re-canonicalization
// launder a junk field the signer never saw.
const TV1_FIELDS = new Set(["tv", "agent", "range", "seq", "meta", "ops", "key", "grant", "revoke", "sig"]);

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

  let revoke: Revoke | undefined;
  if (o["revoke"] !== undefined) {
    const rv = o["revoke"] as Record<string, unknown> | null;
    if (
      rv === null || typeof rv !== "object" ||
      typeof rv["grant"] !== "string" ||
      typeof rv["frontier"] !== "number" || !Number.isInteger(rv["frontier"]) || rv["frontier"] < 0 ||
      Object.keys(rv).length !== 2
    )
      throw new Error(
        "identity: tv:1 envelope `revoke` must be `{ grant: string, frontier: number }` with " +
        "`frontier` a non-negative integer and no extra keys",
      );
    revoke = { grant: rv["grant"], frontier: rv["frontier"] };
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
    ...(revoke !== undefined ? { revoke } : {}),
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
  opts: { key: string; grant?: Grant; revoke?: Revoke },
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
    ...(opts.revoke !== undefined ? { revoke: opts.revoke } : {}),
  };
  const payload = txnToJsonV1(unsigned);
  const sig = b64url(edSign(null, Buffer.from(payload, "utf8"), createPrivateKey(signWith)));
  return { name: file.name, json: txnToJsonV1({ ...unsigned, sig }) };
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

const FILENAME_MISMATCH_REASON = (name: string, expected: string): string =>
  `identity: filename ${name} does not match its envelope's ${expected} — a renamed or forged file.`;

const TV1_IN_UNSIGNED_REASON =
  "`tv:1` transaction in an unsigned record — skipped: signing is a birth property";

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
  // Ruling 12: the birth file is a tv:1 file like any other -- a renamed founding file must not
  // found a record either.
  if (p.name !== expectedTxnName(e)) return false;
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

  // The canonical total order — (seq, agent, from-counter), extended with the full `range`
  // string and the file name as deterministic tail keys (task-2 review Finding 2: without them,
  // a tie on the first three components fell through to `Array.prototype.sort`'s stability,
  // which silently preserves the `txns` array's ARRIVAL order — exactly the leak the spec's
  // convergence promise forbids. Two hand-crafted files can share `(seq, agent, from-counter)`
  // while differing in the full range or the name; both are set properties, so the order stays
  // total and arrival-free). A pure function of the parsed set. Files that fail to parse at all
  // sort last (they cannot found a record and are opaque quarantine candidates in a signed one).
  const orderKey = (p: Parsed): readonly [number, string, number, string, string] =>
    p.env === null
      ? [Number.MAX_SAFE_INTEGER, p.name, 0, "", p.name]
      : [p.env.seq, p.env.agent, fromCounter(p.env.range), p.env.range, p.name];
  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const sorted = [...parsed].sort((a, b) => {
    const ka = orderKey(a);
    const kb = orderKey(b);
    return ka[0] - kb[0] || cmp(ka[1], kb[1]) || ka[2] - kb[2] || cmp(ka[3], kb[3]) || cmp(ka[4], kb[4]);
  });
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
        .filter((p) => (allJunk ? p.env === null : p !== first && p.env !== null && p.env.tv === 1))
        .map((p) => ({
          name: p.name,
          reason: p.env === null ? PARSE_FAILURE_REASON(p.err) : TV1_IN_UNSIGNED_REASON,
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
    const pending: (Parsed & { env: TxnEnvelopeV1 })[] = [];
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
      const expected = expectedTxnName(p.env);
      if (p.name !== expected) {
        quarantined.set(p.name, FILENAME_MISMATCH_REASON(p.name, expected));
        continue;
      }
      pending.push(p as Parsed & { env: TxnEnvelopeV1 });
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
      const stillPending: (Parsed & { env: TxnEnvelopeV1 })[] = [];
      const freshCandidates: { p: Parsed & { env: TxnEnvelopeV1 }; grant: Grant }[] = [];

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
        // Spec §5: "a revoked seat name is never re-granted." Checked BEFORE rule 2's own
        // duplicate-key logic (below), and against every grant but the retained original —
        // because rule 2 alone is not enough: a re-grant using the SAME key as the retired
        // original would otherwise read as an "idempotent duplicate" (rule 2's own carve-out) and
        // land VALID, silently re-authorizing a revoked seat with its old key. `revoked` is empty
        // on the first outer round (revocation isn't known yet) and gets threaded in by the
        // revocation loop below once it is — this file only ever loses ground on a later round.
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

      const bySeat = new Map<string, { p: Parsed & { env: TxnEnvelopeV1 }; grant: Grant }[]>();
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
  // they themselves issued) that an earlier pass had already accepted. The safe shape (task-1
  // brief): run the grant fixpoint (`closureToFixpoint`, untouched machinery), adjudicate
  // chain-valid revokes canonical-first over the SETTLED result, quarantine everything the
  // revocation implies, and if that quarantine set contains anything NEW, restart the whole
  // closure with it permanently excluded — never merely patched in place, since an excluded
  // grant can itself have authorized things that must now unwind (the same cascade reasoning
  // rule-2's restart already relies on).
  //
  // `excluded` here is a RATCHET, not a recomputed set: once a file is excluded it is never
  // removed, even if a LATER round's fresh computation (over a DIFFERENT settled result) would no
  // longer independently justify excluding it. This is what makes a genuinely self-referential
  // construction converge instead of oscillate — a self-revoke whose own range sits above the
  // frontier it declares excludes ITSELF on discovery; once excluded, the seat it would have
  // revoked is no longer revoked at all (no valid revoke instrument remains), and the next round's
  // fresh computation finds nothing further to add — see identity-fold.test.ts's "self-defeating"
  // case. Termination: `excluded` only grows, is keyed by a finite set of file names (bounded by
  // `parsed.length`), so it reaches a fixed point in at most `parsed.length` outer restarts —
  // exactly the shape of the rule-2 restart bound above, one level up.
  const byName = new Map<string, Parsed>(parsed.map((p) => [p.name, p]));

  interface RevokeCandidate {
    readonly name: string;
    readonly agent: string;
    readonly frontier: number;
    readonly grantName: string;
    readonly position: number;
  }

  // `computeRevocation` finds the winning revoke per seat and everything its effect implies, over
  // one SETTLED closure result. It splits its findings in two, and the split is the load-bearing
  // design decision that makes a self-referential revocation (below) converge instead of
  // oscillate:
  //
  //   - STRUCTURAL exclusions: grant- or revoke-CARRYING files. These are "load-bearing" in the
  //     brief's sense — a grant feeds `authorized`, a revoke feeds `revoked`, so excluding one can
  //     change what OTHER files resolve to. These alone feed the ratchet restart below.
  //   - LEAF exclusions: plain writes (no `grant`, no `revoke`) frontier-violating a revoked
  //     seat. A plain write authorizes nothing and retires nothing, so excluding it can never
  //     change any OTHER file's resolution — it is computed ONCE, after the structural ratchet
  //     below has already reached ITS fixed point, directly from the final `revoked` map.
  //
  // Why the split matters: a self-revoke whose own range sits above the frontier it declares is
  // its own structural exclusion (it is revoke-carrying) — ratcheting it out is correct and
  // stable, since without it there is no revoke instrument left, so the seat was never revoked at
  // all. But a SEAT's ordinary later writes (leaf) are a CONSEQUENCE of whatever `revoked` turns
  // out to be, not a cause of anything — ratcheting them from an early, later-overturned `revoked`
  // guess would wrongly weld them out forever even after the revocation that would have excluded
  // them is itself found to be no revocation. Recomputing leaf exclusions fresh, once, from the
  // FINAL `revoked` map is what keeps this correct without needing leaf exclusions to
  // participate in the ratchet's restart at all.
  const computeRevocation = (
    settled: { readonly valid: ReadonlySet<string> },
  ): { revoked: Map<string, RevokeInfo>; structural: Map<string, string> } => {
    const structural = new Map<string, string>();
    const bySeat = new Map<string, RevokeCandidate[]>();

    for (const p of parsed) {
      if (!settled.valid.has(p.name)) continue;
      const env = p.env;
      if (env === null || env.tv !== 1 || env.revoke === undefined) continue;
      const grantName = env.revoke.grant;
      const target = byName.get(grantName);
      const targetIsValidGrant =
        target !== undefined && settled.valid.has(grantName) &&
        target.env !== null && target.env.tv === 1 && target.env.grant !== undefined;
      if (!targetIsValidGrant) {
        structural.set(p.name, REVOKE_BAD_TARGET_REASON(grantName));
        continue;
      }
      const revokedSeat = (target!.env as TxnEnvelopeV1).grant!.seat;
      const authorityOk = env.agent === founderSeat || revokedSeat === env.agent || revokedSeat < env.agent;
      if (!authorityOk) {
        structural.set(p.name, REVOKE_RANK_REASON(env.agent, revokedSeat));
        continue;
      }
      const list = bySeat.get(revokedSeat) ?? [];
      list.push({ name: p.name, agent: env.agent, frontier: env.revoke.frontier, grantName, position: position.get(p.name) ?? 0 });
      bySeat.set(revokedSeat, list);
    }

    // Canonical-first wins where two chain-valid revokes retire the same seat (spec §5, reusing
    // §3a rule 2's adjudication verbatim: the SAME `byPosition` canonical-order comparator, over
    // the fully SETTLED valid set — no per-pass artifact is possible here, unlike rule 2's own
    // restart, because every candidate is visible at once instead of arriving pass-by-pass).
    const revoked = new Map<string, RevokeInfo>();
    for (const [seat, candidates] of bySeat) {
      const ranked = byPosition(candidates);
      const winner = ranked[0]!;
      revoked.set(seat, { frontier: winner.frontier, by: winner.agent, grant: winner.grantName });
      for (const loser of ranked.slice(1)) structural.set(loser.name, REVOKE_DUPLICATE_REASON(seat));
    }

    // The frontier rule, restricted here to STRUCTURAL files (grant- or revoke-carrying) signed by
    // a revoked seat — this is what lets a cascade (B revoked above F had granted C above F) fall
    // through the ratchet below, and what lets a self-revoke's own above-frontier range exclude
    // ITSELF. Plain writes are deliberately excluded from this pass; see the final pass below.
    for (const p of parsed) {
      if (!settled.valid.has(p.name) || structural.has(p.name)) continue;
      const env = p.env;
      if (env === null || env.tv !== 1) continue;
      if (env.grant === undefined && env.revoke === undefined) continue; // leaf — handled after convergence
      const info = revoked.get(env.agent);
      if (info !== undefined && rangeEnd(env.range) > info.frontier) {
        structural.set(p.name, REVOKE_FRONTIER_REASON(p.name, info.frontier));
        continue;
      }
      if (env.grant !== undefined) {
        const targetInfo = revoked.get(env.grant.seat);
        if (targetInfo !== undefined && p.name !== targetInfo.grant) {
          structural.set(p.name, REVOKE_RETIRED_REGRANT_REASON(env.grant.seat));
        }
      }
    }

    return { revoked, structural };
  };

  const sameRevoked = (a: ReadonlyMap<string, RevokeInfo>, b: ReadonlyMap<string, RevokeInfo>): boolean => {
    if (a.size !== b.size) return false;
    for (const [seat, info] of a) {
      const other = b.get(seat);
      if (other === undefined || other.frontier !== info.frontier || other.by !== info.by || other.grant !== info.grant) return false;
    }
    return true;
  };

  let excluded = new Map<string, string>();
  let revoked = new Map<string, RevokeInfo>(); // fed INTO Phase A as the "never re-granted" check's view
  let settled = closureToFixpoint(excluded, revoked);
  const EXCLUDE_RESTART_CAP = parsed.length + 2; // termination argument above; hitting this is a bug
  let excludeRestarts = 0;
  for (;;) {
    const computed = computeRevocation(settled);
    const fresh = [...computed.structural].filter(([name]) => !excluded.has(name));
    // Converged when there is nothing NEW to structurally exclude AND feeding the freshly-derived
    // `revoked` map back into Phase A (for the early "never re-granted" check) would not change
    // what Phase A itself just produced — i.e., the `revoked` this round's `settled` was computed
    // WITH already matches the `revoked` this round's `settled` PRODUCES.
    if (fresh.length === 0 && sameRevoked(revoked, computed.revoked)) {
      revoked = computed.revoked;
      break;
    }
    excludeRestarts += 1;
    if (excludeRestarts > EXCLUDE_RESTART_CAP) {
      throw new Error(
        "identity: revocation's exclusion set did not reach a fixed point within the expected " +
        "bound — this is an implementation bug in classifyRecord, not a malformed record.",
      );
    }
    excluded = new Map([...excluded, ...fresh]);
    revoked = computed.revoked;
    settled = closureToFixpoint(excluded, revoked);
  }

  // The leaf pass (comment above `computeRevocation`): apply the frontier rule to plain writes,
  // once, from the now-FINAL `revoked` map — no restart needed, since a plain write's own
  // chain-validity never feeds back into `authorized` or `revoked`.
  const finalValid = new Set(settled.valid);
  const finalQuarantined = new Map(settled.quarantined);
  for (const p of parsed) {
    if (!finalValid.has(p.name)) continue;
    const env = p.env;
    if (env === null || env.tv !== 1 || env.grant !== undefined || env.revoke !== undefined) continue;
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
  };
};
