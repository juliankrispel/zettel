import { createHash, randomBytes } from "node:crypto";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { existsSync } from "node:fs";
import { classifyRecord, type TxnFile } from "@zettel/collaboration";
import { checkGrantRules } from "./identity-door.ts";
import { recordDirName } from "./shelf.ts";
import type { SyncBinding } from "./sync-state.ts";

// INVITES (spec §6): mint a one-time pasteable blob, redeem it into a fresh held copy of the
// shared record, countersign it (serve-verb.ts) into a real grant. "Possession is identity" —
// whoever holds the blob IS the invitee (Julian's binding amendment) — so the blob itself is the
// ONLY thing that needs to travel; nothing here signs on the invitee's behalf, and nothing here
// trusts the relay's own copy of a join claim without checking it against the hash this host
// itself minted (relay-store.ts's own doc: "claims, not truths").

export interface InviteBlob {
  readonly v: 1;
  readonly relay: string;
  readonly recordId: string;
  readonly seat: string;
  readonly secret: string;
}

/**
 * `sha256(secret + "\n" + pubkey + "\n" + box)`, hex — binds both signing and reading keys.
 * Legacy clear claims without a box keep the two-field construction. The ONE
 * construction both the joiner (`redeemPayload`, posts it) and the countersigner
 * (`serve-verb.ts`'s `runCountersign`, recomputes it over the POSTED pubkey) compute, so they can
 * never drift into two different notions of "this claim is genuine."
 *
 * Before this, `zettel_join` posted the raw one-time SECRET to the relay's join box — a route
 * authenticated by nothing but the record id, which spec §3 makes public by design. Anyone who
 * could read the box could read the secret, and the box's own 64-entry oldest-evicted-first bound
 * let a flood of cheap posts evict the honest claim and rebind the promised seat to an attacker's
 * key (final-review C1). Binding the claim to the invitee's OWN key closes that: a proof is a
 * one-way digest of the secret AND a specific pubkey, so reading the box (or intercepting a
 * proof) buys nothing — a proof recomputed over any OTHER pubkey never matches. The secret itself
 * never leaves the inviter's own host (its binding keeps it, see `pendingInvites` below); only
 * this digest ever crosses the wire.
 *
 * The separator is a literal `"\n"`, which cannot appear inside either field: `secret` is 32
 * `randomBytes` in base64url, and `pubkey` is an Ed25519 public key in base64url — both are
 * already-encoded, delimiter-free strings, so the two concatenation orders can never collide into
 * the same digest.
 */
export const redeemProof = (secret: string, pubkey: string, box?: string): string =>
  createHash("sha256").update(box === undefined ? `${secret}\n${pubkey}` : `${secret}\n${pubkey}\n${box}`).digest("hex");

// A key that can never be any seat's REAL granted key (it isn't valid base64url key material at
// all) — used ONLY to exercise `checkGrantRules`' rule 2 (one seat, one key) at MINT time, before
// the invitee's real key exists (it is minted on the INVITEE's own host, at join time, spec §6).
// Its only job is to be "a key that is never already grantee's bound key," so an already-bound (or
// already-invited-with-a-different-key) seat refuses exactly as rule 2 intends — never written
// anywhere, never compared for equality against anything but itself.
const MINT_PLACEHOLDER_KEY = "invite/mint-time-placeholder — never a real key";

/**
 * Mint one invite. `granterSeat` is whoever is minting this invite (their identity is what §3a's
 * rank rule is judged against); `seat` is the PROMISED seat the invitee will claim. Refuses
 * BEFORE any secret is generated when §3a forbids `granterSeat` granting `seat` — rank (non-
 * founders may only invite seats sorting below their own), an already-bound seat, or a self-grant
 * — with `checkGrantRules`' own verbatim sentence (Julian's binding amendment: §3a is validated at
 * MINT time, never deferred to a stranger standing in the doorway at redemption).
 */
export const mintInvite = (opts: {
  readonly binding: SyncBinding;
  readonly seat: string;
  readonly granterSeat: string;
  readonly files: readonly TxnFile[];
}): { readonly blob: string; readonly secret: string } => {
  const cls = classifyRecord(opts.files);
  if (cls.kind !== "signed") {
    throw new Error("invite: this record carries no live signed trust chain to invite into");
  }
  const check = checkGrantRules(cls, opts.granterSeat, opts.seat, [MINT_PLACEHOLDER_KEY]);
  if (!check.ok) throw new Error(check.refusal);

  const secret = randomBytes(32).toString("base64url");
  const blob: InviteBlob = { v: 1, relay: opts.binding.relay, recordId: opts.binding.recordId, seat: opts.seat, secret };
  // The MINTING host keeps the raw secret in its own `pendingInvites` entry (mcp-tools.ts's
  // `zettel_invite`) — it never leaves this host except inside the blob itself, which travels
  // over a channel the inviter trusts (spec §6). Only a PROOF over it, never the secret, ever
  // crosses the relay (`redeemPayload`/`redeemProof` above).
  return { blob: Buffer.from(JSON.stringify(blob), "utf8").toString("base64url"), secret };
};

const missingOrBadField = (blob: string, field: string): Error =>
  new Error(`invite: the blob ${JSON.stringify(blob)} is missing "${field}" (or it is not a non-empty string)`);

/** Strict: every field present, the right type, the right version — a defect anywhere else in
 *  this codebase that starts trusting a partially-shaped blob is worse than a loud refusal here. */
export const parseInvite = (blob: string): InviteBlob => {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(blob, "base64url").toString("utf8"));
  } catch (e) {
    throw new Error(`invite: cannot parse the invite blob (${(e as Error).message})`);
  }
  if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
    throw new Error("invite: the blob does not decode to a JSON object");
  }
  const o = decoded as Record<string, unknown>;
  if (o["v"] !== 1) throw new Error(`invite: unsupported blob version ${JSON.stringify(o["v"])} (this Colophon speaks v1)`);
  for (const field of ["relay", "recordId", "seat", "secret"] as const) {
    if (typeof o[field] !== "string" || o[field] === "") throw missingOrBadField(blob, field);
  }
  return {
    v: 1,
    relay: o["relay"] as string,
    recordId: o["recordId"] as string,
    seat: o["seat"] as string,
    secret: o["secret"] as string,
  };
};

/**
 * What `zettel_join` posts to the relay's join box (spec §6, C1 fix): NEVER the raw secret — a
 * key-bound proof over the invitee's own freshly-minted PUBLIC key (the private half never leaves
 * the invitee's own keystore), plus the promised seat and that same public key so the
 * countersigner can recompute the identical proof and compare.
 *
 * "Possession is identity" (spec §6) still holds — whoever holds the blob can still redeem it —
 * but redemption now BINDS to the redeemer's own key. Interception (or reading the relay's public
 * joins box, which is exactly what final-review C1 exploited) lets an attacker join AS
 * THEMSELVES, with their own key; it can never rebind the legitimate invitee's promised seat to
 * the attacker's key, because a proof recomputed over a DIFFERENT pubkey never matches the one
 * the honest invitee posted.
 *
 * `box` (task 11, spec §5): the invitee's own X25519 box public key, minted on the INVITEE's own
 * host, alongside `pubkey`. Bound into the proof alongside `pubkey`: a relay must never substitute its own box
 * while replaying a legitimate proof. Clear records still accept old claims without a box. Without
 * it, the countersigner's `grantAtDoor` falls back to minting a LOCAL box for the grantee (a wrap
 * the remote joiner can never open — `identity-door.ts`'s own `box?` doc comment); with it, the
 * countersign wraps every epoch the founder holds to the joiner's REAL key, on the joiner's own
 * machine.
 */
export const redeemPayload = (
  blob: InviteBlob, pubkey: string, box: string,
): { readonly proof: string; readonly seat: string; readonly pubkey: string; readonly box: string } =>
  ({ proof: redeemProof(blob.secret, pubkey, box), seat: blob.seat, pubkey, box });

/**
 * A fresh, contained directory name under `heldRoot` for a joined record — mirrors custody.ts's
 * `birth()` naming/containment discipline exactly (a joined record is not a birth, so it cannot
 * reuse that function, but it owes the shelf the identical guarantees: a single segment, no `.`/
 * `..`, and a resolved path that is a direct child of `heldRoot`).
 */
export const joinHeldDir = (heldRoot: string, typed: string): string => {
  if (typed.includes("/") || typed.includes("\\")) {
    throw new Error(`a held record's name is a single segment; ${JSON.stringify(typed)} is not`);
  }
  if (typed === "." || typed === "..") {
    throw new Error(`a held record's name is a single segment inside the held root; ${JSON.stringify(typed)} is not`);
  }
  const named = recordDirName(join(heldRoot, typed));
  if (named.kind === "refused") throw new Error(named.reason);
  const dir = named.path;
  if (dirname(resolvePath(dir)) !== resolvePath(heldRoot)) {
    throw new Error(`a held record's name is a single segment inside the held root; ${JSON.stringify(typed)} is not`);
  }
  if (existsSync(dir)) throw new Error(`a held record already lives at ${basename(dir)}`);
  return dir;
};

/**
 * The seats a binding's `pendingInvites` names that carry NO chain-valid grant yet — the honest,
 * derived `sync.pending` list (spec §6: "derived from the record's own bytes, never stored").
 * Works on either side of an invite unmodified: on the granter's own binding it is "invites I've
 * extended, not yet countersigned"; on the joiner's own binding (it stores its own mirror entry
 * too, spec §6 amendment) it is "my own join, not yet granted" — both collapse to the SAME rule,
 * "pending == promised, not (yet) authorized," so neither side ever has to clean the array up
 * once a grant lands: it just stops matching.
 */
export const pendingSeatsFor = (
  txns: readonly TxnFile[],
  pendingInvites: readonly { readonly seat: string; readonly secret: string }[],
): readonly string[] => {
  const cls = classifyRecord(txns);
  const authorized = cls.kind === "signed" ? cls.authorized : new Map<string, readonly string[]>();
  const seats = new Set(pendingInvites.map((p) => p.seat));
  return [...seats].filter((seat) => (authorized.get(seat) ?? []).length === 0);
};
