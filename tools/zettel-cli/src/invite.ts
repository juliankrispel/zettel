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

/** `sha256(token)`, hex — the ONE hash both the mint side (stored in `pendingInvites`) and the
 *  countersign side (matched against each posted join claim) compute, so they can never drift
 *  into two different notions of "the same token." */
export const tokenHashOf = (token: string): string => createHash("sha256").update(token).digest("hex");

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
}): { readonly blob: string; readonly tokenHash: string } => {
  const cls = classifyRecord(opts.files);
  if (cls.kind !== "signed") {
    throw new Error("invite: this record carries no live signed trust chain to invite into");
  }
  const check = checkGrantRules(cls, opts.granterSeat, opts.seat, [MINT_PLACEHOLDER_KEY]);
  if (!check.ok) throw new Error(check.refusal);

  const secret = randomBytes(32).toString("base64url");
  const blob: InviteBlob = { v: 1, relay: opts.binding.relay, recordId: opts.binding.recordId, seat: opts.seat, secret };
  return { blob: Buffer.from(JSON.stringify(blob), "utf8").toString("base64url"), tokenHash: tokenHashOf(secret) };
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
  if (o["v"] !== 1) throw new Error(`invite: unsupported blob version ${JSON.stringify(o["v"])} (this Kasten speaks v1)`);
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

/** What `zettel_join` posts to the relay's join box (spec §6): the plaintext token (the inviter's
 *  host stored only its hash), the promised seat, and the invitee's freshly-minted PUBLIC key —
 *  the private half never leaves the invitee's own keystore. */
export const redeemPayload = (
  blob: InviteBlob, pubkey: string,
): { readonly token: string; readonly seat: string; readonly pubkey: string } =>
  ({ token: blob.secret, seat: blob.seat, pubkey });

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
  pendingInvites: readonly { readonly seat: string; readonly tokenHash: string }[],
): readonly string[] => {
  const cls = classifyRecord(txns);
  const authorized = cls.kind === "signed" ? cls.authorized : new Map<string, readonly string[]>();
  const seats = new Set(pendingInvites.map((p) => p.seat));
  return [...seats].filter((seat) => (authorized.get(seat) ?? []).length === 0);
};
