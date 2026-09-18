import {
  classifyRecord, clearEnvelopeOf, decideForWriter, envelopeOf, epochsOf, foundingTxnFile,
  FOUNDER_EXEMPT_NOTE, healOwedRefusal, mintEpochKey, nextCounterFor, parseAnyTxn, rangeEnd,
  recordIdOf, revokeEvictionSentence, sealContent, sealedHalfOf, sealedUnderReceipt,
  signSealedTxnFile, signTxnFile, txnFromJson, txnToJson, wrapEpochKey,
  type EpochView, type Mint, type RecordClass, type Revoke, type TxnFile, type Wrap,
} from "@zettel/collaboration";
import { readDir, writeTxn } from "./doc-io.ts";
import { heldEpochsFor, membersOf } from "./epoch-keys.ts";
import { seatAvatarReading } from "./read-record.ts";
import { hasKeyFor, introductionOf, keyFor, type SeatKey } from "./keystore.ts";
import { matchRunner, readRunnersChecked } from "./runners-config.ts";
import { loadBinding } from "./sync-state.ts";

// KASTEN SIGNS AT THE DOOR (spec §4, §5, §7). `writeAtDoor` is the one place mcp-tools.ts's
// write tools route their mint(s) through instead of calling doc-io's `writeTxn` directly.
// `grantAtDoor` is the one place spec §3a's grant rules are enforced on WRITE (chain-validity
// enforces them again on READ, inside `classifyRecord`'s fold — this is the door-side refusal,
// firing with a sentence BEFORE anything is minted) — curried so the SAME function serves both
// `zettel_grant` here and (Task 7) the butler's `POST /.well-known/zettel/records/grant` route:
// "two doors, one law," not two independently-drifting refusal ladders.

// THE ONE BELL (task 6, spec §6): every producer of a locally-landed write rings this SAME
// `OnLanded` hook, naming which door it came through. `"door"` is every write THIS host's own
// keystore signed and landed — `writeAtDoor`, `grantAtDoor`, and `POST /txn`'s own
// `wrappedAcceptTxn` (serve-verb.ts). `"sync"` is a file the host's own sync engine FETCHED from
// a relay (serve-verb.ts's `runSync` wrapper, over `syncOnce`'s own `report.fetched`) — never
// minted at this door, so `writeAtDoor`/`grantAtDoor` never ring it themselves. The provenance is
// what lets a consumer (serve-verb.ts's own outbound push, today; dispatch, Task 7) tell "I just
// wrote this" from "I just learned this landed somewhere else" — the two have opposite obligations
// (a door write must propagate outward; a sync fetch must NOT be re-pushed back to where it came
// from, or every fetch becomes a push in a loop).
export type Provenance = "door" | "sync";
export type OnLanded = (dir: string, files: readonly string[], provenance: Provenance) => void;

/** Every key chain-valid-authorized for `seat` in this record, or `[]` when the record carries
 *  no live trust chain to consult at all — unsigned, or a broken/malformed signed chain; neither
 *  has an `authorized` map, so nothing is ever authorized against it. */
const authorizedKeysFor = (cls: RecordClass, seat: string): readonly string[] =>
  cls.kind === "signed" ? cls.authorized.get(seat) ?? [] : [];

// Exported so `txn-door.ts`'s `POST /txn` door (Task 7) refuses with the IDENTICAL sentence
// this door does -- one wording for "you hold no key here," not two that could drift.
export const noKeySentence = (seat: string): string =>
  `${seat} holds no granted key in this record; ask a member to zettel_grant one`;

// THE VERBATIM PENDING SENTENCE (spec §6, Julian's binding amendment): "the pending state is
// visible and honest, not a spinner." A defect if paraphrased anywhere it fires.
export const pendingSentence = (granterSeat: string): string =>
  `your join is pending — ${granterSeat} has not countersigned yet; if it never lands, redeem the ` +
  "invite again (a flooded relay join box drops the oldest claims)";

// UPGRADES `noKeySentence` when the true cause is a redeemed-but-not-yet-countersigned invite
// (spec §6), rather than "nobody ever invited this seat at all." Deliberately does NOT import
// invite.ts (which itself imports `checkGrantRules` from THIS file) — importing it back here
// would be a cycle, so the small "is this seat's own pending claim still unmatched" test is
// inlined instead of shared as `pendingSeatsFor` (invite.ts's own copy, used by the LISTINGS
// side, which has no such constraint). `sync` is optional and additive, exactly like `identity`:
// a caller with no sync root gets today's bare `noKeySentence`, byte-identical to before.
const pendingSentenceIfJoined = (
  dir: string, cls: SignedRecordClass, seat: string, txns: readonly TxnFile[], sync?: { readonly syncRoot: string },
): string | undefined => {
  if (sync === undefined) return undefined;
  const recordId = recordIdOf(txns);
  if (recordId === null) return undefined;
  const binding = loadBinding(sync.syncRoot, recordId, [], dir);
  if (binding === null) return undefined;
  if ((cls.authorized.get(seat) ?? []).length > 0) return undefined; // already granted -- not pending
  if (!binding.pendingInvites.some((p) => p.seat === seat)) return undefined;
  return pendingSentence(cls.founder);
};

// ---- SEALING AT THE DOORS (E2EE spec §2.2, §4.2, §4.4, §4.5) ---------------------------------
//
// Three doors mint into a sealed record — `writeAtDoor`, `grantAtDoor`, `revokeAtDoor` — plus
// `txn-door.ts`'s `acceptTxn` for bytes off the wire. They differ in what they CARRY (nothing, a
// grant, a revoke) and agree on everything else: the epoch is chosen by the fold's writer rule,
// the plaintext is `{meta, ops}` and nothing else, and the signature covers the ciphertext. That
// agreement lives here, in two functions, rather than four times over.

/** What a write door hands back: the file it wrote, and — only when a debt stands — the receipt
 *  sentence spec §4.4 fixes by wording. `note` is ABSENT, never empty, when nothing is owed: a
 *  caller prints what it is given, and an empty string is not a sentence.
 *
 *  `minted` is what the DOOR itself created beside the caller's own file — today, the heal (§4.4).
 *  It is always present, empty on the quiet path, because a caller holding a LIVE `Client` must
 *  reserve those counters: the heal is drawn from the writer's own counter space, and a Client
 *  that mints a second file without knowing about it would re-sell the range the heal just spent
 *  (fix round 1, Critical 1 — the reverse direction of the same bug). */
export interface WriteReceipt {
  readonly name: string;
  readonly note?: string;
  readonly minted: readonly TxnFile[];
}

/** The seat's published box key, or a refusal that names the seat. A seat with no box in the fold
 *  is a seat that cannot be wrapped, and wrapping to a key we invented would admit a member who
 *  could never read (spec §3.1) — absence refuses, it never substitutes. */
const boxOfMember = (view: EpochView, seat: string): string => {
  const box = view.boxOf.get(seat);
  if (box === undefined) {
    throw new Error(
      `epochs: ${seat} publishes no box key in this record, so no epoch can be wrapped to it ` +
      "(spec §3.1); nothing was written.",
    );
  }
  return box;
};

/**
 * ONE MINTING SHAPE, THREE CASES (spec §4.2). A minting transaction names a NEW epoch by its own
 * file name, lists the tips it observed as `parents`, carries the new key wrapped to every seat
 * that may read it, and seals its own (empty) half under the epoch it just minted.
 *
 * `rewrap` is §4.5's second half: a member who lacks a wrap for one of the parents gets one here,
 * so the heal carries history forward instead of merely closing the fork. That is what makes
 * eligibility "holds every tip" rather than "holds one".
 *
 * BUILDS, never writes: the callers land it themselves, because `writeAtDoor` must classify the
 * heal TOGETHER with the write it precedes and refuse both or land both. (`epochKey` rides back
 * out for exactly that caller — the write is sealed under the key this just minted.)
 */
const mintEpochFile = (
  txns: readonly TxnFile[],
  cls: SignedRecordClass,
  salt: string,
  minter: string,
  keysRoot: string,
  spec: {
    readonly parents: readonly string[];
    readonly wrapTo: readonly string[];
    readonly rewrap: readonly { readonly epoch: string; readonly to: string }[];
    readonly revoke?: Revoke;
    /** Names already claimed by this same write but not yet on disk — the counter ledger is the
     *  filenames' range tokens, so a heal minted beside a write must not re-sell the write's. */
    readonly reserved?: readonly string[];
  },
): { readonly file: TxnFile; readonly name: string; readonly wrapped: number; readonly epochKey: Buffer } => {
  const view = epochsOf(cls, txns);
  const held = heldEpochsFor(txns, minter, keysRoot);
  const key = keyFor(minter, keysRoot);
  const range = String(nextCounterFor([...txns.map((t) => t.name), ...spec.reserved ?? []], minter));
  const name = `${minter}.${range}.json`; // the file name IS the epoch name (spec §4.1)
  const epochKey = mintEpochKey();

  const wraps: Wrap[] = spec.wrapTo.map((to) => wrapEpochKey({
    epochKey, recordSalt: salt, epochName: name,
    granterSeat: minter, granteeSeat: to, granteeBox: boxOfMember(view, to),
  }));
  for (const r of spec.rewrap) {
    const parentKey = held.get(r.epoch);
    if (parentKey === undefined) {
      throw new Error(
        `epochs: ${minter} holds no wrap for epoch ${r.epoch}, so it cannot re-wrap it to ${r.to} ` +
        "(spec §4.5); nothing was written.",
      );
    }
    wraps.push(wrapEpochKey({
      epochKey: parentKey, recordSalt: salt, epochName: r.epoch,
      granterSeat: minter, granteeSeat: r.to, granteeBox: boxOfMember(view, r.to),
    }));
  }

  const mint: Mint = { parents: spec.parents };
  const file = signSealedTxnFile(
    {
      name,
      sealed: {
        epoch: name,
        enc: sealContent({
          epochKey, recordSalt: salt, epochName: name, fileName: name,
          plaintext: sealedHalfOf({ meta: { agent: minter, origin: "epoch" }, ops: [] }),
        }),
      },
    },
    {
      agent: minter, range, seq: nextSeq(txns), key: key.publicKey, mint, wraps,
      ...(spec.revoke === undefined ? {} : { revoke: spec.revoke }),
    },
    key.privateKeyPem,
  );
  return { file, name, wrapped: spec.wrapTo.length, epochKey };
};

/**
 * THE WRITER RULE, APPLIED (spec §4.4). Decide, then seal — and when the decision is
 * `heal-then-seal`, mint the heal first and seal under it, because "an eligible writer always
 * heals when a heal is owed, whatever the cause" is what makes "the next write heals"
 * unconditionally true.
 *
 * Refusal is a THROW, before anything is built: the write door's callers already treat a throw as
 * "nothing was written", and the sentence says so in the spec's own words.
 *
 * EXPORTED for `txn-door.ts`'s `POST /txn`, which is the same act from the other side: the wire
 * posts CLEAR bytes and this host seals them (spec §8.4, "Newsprint posts clear operations and
 * the host seals and signs"). One writer rule, one sealing, two doors.
 */
export const sealForWriter = (
  file: TxnFile,
  seat: string,
  seatKey: SeatKey,
  txns: readonly TxnFile[],
  cls: SignedRecordClass,
  salt: string,
  keysRoot: string,
  // Names already spent that are NOT yet on disk — the other files this writer's own `Client`
  // has minted in the same turn. The counter ledger is the filenames' range tokens, so a heal
  // that consulted only the directory would name itself into a sibling's range (fix round 1,
  // Critical 1: `zettel_comment` mints two files from one Client before either lands).
  reserved: readonly string[] = [],
): { readonly file: TxnFile; readonly heal: TxnFile | null; readonly note?: string } => {
  const view = epochsOf(cls, txns);
  const held = heldEpochsFor(txns, seat, keysRoot);
  const decision = decideForWriter(view, cls, seat, new Set(held.keys()));
  if (decision.kind === "refuse") throw new Error(healOwedRefusal(decision.epoch, decision.healer));

  let heal: TxnFile | null = null;
  let epoch: string;
  let epochKey: Buffer;
  let note: string | undefined;
  if (decision.kind === "heal-then-seal") {
    const minted = mintEpochFile(txns, cls, salt, seat, keysRoot, {
      parents: decision.parents, wrapTo: decision.wrapTo, rewrap: decision.rewrap,
      reserved: [file.name, ...reserved],
    });
    heal = minted.file;
    epoch = minted.name;
    epochKey = minted.epochKey;
  } else {
    epoch = decision.epoch;
    const key = held.get(epoch);
    // Unreachable: `decideForWriter` only ever returns a `seal` epoch drawn from `held` itself.
    // Named rather than asserted away, so a future divergence between the two fails here loudly
    // instead of sealing under a key nobody can open.
    if (key === undefined) throw new Error(`epochs: ${seat} holds no key for epoch ${epoch}; nothing was written.`);
    epochKey = key;
    if (decision.receiptDebt !== null) {
      note = sealedUnderReceipt(epoch, decision.receiptDebt.healer, decision.receiptDebt.cannotRead);
    }
  }

  const env = clearEnvelopeOf(parseAnyTxn(file.json));
  const sealedFile = signSealedTxnFile(
    {
      name: file.name,
      sealed: {
        epoch,
        enc: sealContent({
          epochKey, recordSalt: salt, epochName: epoch, fileName: file.name,
          plaintext: sealedHalfOf({ meta: env.meta, ops: env.ops }),
        }),
      },
    },
    { agent: env.agent, range: env.range, seq: env.seq, key: seatKey.publicKey },
    seatKey.privateKeyPem,
  );
  return note === undefined ? { file: sealedFile, heal } : { file: sealedFile, heal, note };
};

// THE WRITE DOOR (spec §4/§5). `txns` is the SAME bytes the caller's own `clientFor` already
// read via `readDir` to build its `Client` — classification is a pure in-memory fold over data
// already read, never a second `readDir`. An unsigned record's write is unchanged: today's
// byte-identical `tv:0` path, untouched. A signed (or malformed-signed, e.g. a tampered/deleted
// birth) record's write is refused UNLESS `identity` is configured AND the seat's own keystore
// key is already `authorized` in the record's own trust chain — in which case the file is
// signed with that key (the founding-self-grant-free form: no `grant`, an ordinary write) before
// `writeTxn` ever sees it, so it passes `writeTxn`'s `tv:0`-into-signed choke as `tv:1`.
//
// `sync` (spec §6, task 6): optional and additive, exactly like `identity` — every caller that
// passes none sees today's bare `noKeySentence` on refusal, byte-identical to before this task.
// `serve-verb.ts`'s real wiring passes it (via `mcp-tools.ts`'s `zettelTools`), so a seat that
// redeemed an invite but has not yet been countersigned reads the honest pending sentence instead
// of the generic "nobody granted you anything" one.
// THE DOOR CARRIES THE SEAT'S PICTURE (ADR 030). A seat that introduced itself here with a picture
// gets it stamped as `meta.avatar` on its next write into a record whose own reading for that seat
// differs -- so a picture costs one stamp per record, plus one per change, and every later write
// carries nothing. Stamped on the tv:0 carrier, BEFORE signing and sealing, so it is signed by the
// seat's key in a signed record and rides inside the ciphertext in a sealed one. The record's
// reading is taken over the seat's OWN files only, unsealed where they are sealed; a sealed file
// this host cannot open reads as no claim, which at worst restamps (never skips) a picture.
// A seat whose introduction holds no `avatar` key is never stamped: a picture some other host set
// stays standing.
export const withSeatAvatar = (file: TxnFile, seat: string, txns: readonly TxnFile[], keysRoot: string): TxnFile => {
  const wanted = introductionOf(seat, keysRoot)?.avatar;
  if (wanted === undefined) return file;
  const env = txnFromJson(file.json);
  if (env.agent !== seat) return file;
  if (seatAvatarReading(txns, seat, keysRoot) === wanted) return file;
  return { name: file.name, json: txnToJson({ ...env, meta: { ...env.meta, avatar: wanted } }) };
};

export const writeAtDoor = (
  dir: string,
  carrier: TxnFile,
  seat: string,
  txns: readonly TxnFile[],
  identity?: { readonly keysRoot: string },
  sync?: { readonly syncRoot: string; readonly onLanded?: OnLanded },
  /** See `sealForWriter`'s own parameter: the names this writer's `Client` has minted in the same
   *  turn but not yet landed. Ignored on a clear or unsigned record, which mints nothing here. */
  reserved: readonly string[] = [],
): WriteReceipt => {
  const file = identity === undefined ? carrier : withSeatAvatar(carrier, seat, txns, identity.keysRoot);
  const cls = classifyRecord(txns);
  if (cls.kind === "unsigned") {
    writeTxn(dir, file);
    sync?.onLanded?.(dir, [file.name], "door");
    return { name: file.name, minted: [] };
  }
  const seatKey = identity === undefined ? null : keyFor(seat, identity.keysRoot);
  const authorizedKeys = authorizedKeysFor(cls, seat);
  if (seatKey === null || !authorizedKeys.includes(seatKey.publicKey)) {
    const pending = cls.kind === "signed" ? pendingSentenceIfJoined(dir, cls, seat, txns, sync) : undefined;
    throw new Error(pending ?? noKeySentence(seat));
  }
  // SEALING SITS BESIDE SIGNING AT THE SAME DOOR (spec §8.1). Which of the two happens is a
  // property of the RECORD, never of the caller: a sealed record's write is sealed and signed, a
  // clear one's is signed alone, and the caller hands over the same tv:0 carrier either way.
  const sealed = identity !== undefined && cls.kind === "signed" && cls.regime === "sealed" && cls.salt !== null
    ? sealForWriter(file, seat, seatKey, txns, cls, cls.salt, identity.keysRoot, reserved)
    : null;
  const signed = sealed === null
    ? signTxnFile(file, { key: seatKey.publicKey }, seatKey.privateKeyPem)
    : sealed.file;

  // THE FRONTIER (I2, final review): key authorization alone answers "is this seat CURRENTLY
  // granted at all" — it says nothing about a REVOKED seat's writes above the revoker's frontier.
  // Revocation does not remove a seat from `authorized` (identity.ts: a revoked seat's
  // at-or-under-frontier writes stay valid forever, in every replica) — so, unguarded, a revoked
  // seat's above-frontier write passed the check above and landed as permanently-quarantined
  // landfill, re-offered to the relay on every sync round. Mirrors the SAME set-level check
  // `txn-door.ts`'s `acceptTxn` and the relay's spam gate (relay-handlers.ts) both already run:
  // fold the bytes about to be written TOGETHER with the existing set, and refuse here — before
  // anything touches disk — rather than let a later read discover it.
  //
  // WHOLE-WRITE, HEAL INCLUDED: when a heal is owed the door has TWO files to land, and the fold
  // must see both — the write is sealed under the heal's own epoch, so classifying it without the
  // heal would be classifying a file whose epoch does not exist yet. Nothing touches disk until
  // both have passed.
  const heal = sealed?.heal ?? null;
  const arriving = heal === null ? [signed] : [heal, signed];
  const augmented = classifyRecord([...txns, ...arriving]);
  if (augmented.kind !== "signed") {
    throw new Error("identity: this record carries no live signed trust chain to write into.");
  }
  for (const f of arriving) {
    if (augmented.valid.has(f.name)) continue;
    const reason = augmented.quarantined.find((q) => q.name === f.name)?.reason ?? "identity: not chain-valid.";
    throw new Error(reason);
  }

  // The heal lands FIRST, and is named first: a reader (or a relay) that sees the write before the
  // epoch it is sealed under would hold a file it cannot place.
  for (const f of arriving) writeTxn(dir, f);
  sync?.onLanded?.(dir, arriving.map((f) => f.name), "door");
  const minted = heal === null ? [] : [heal];
  return sealed?.note === undefined
    ? { name: signed.name, minted }
    : { name: signed.name, note: sealed.note, minted };
};

export interface GrantArgs {
  readonly record: string;
  readonly seat: string;
  readonly grantee: string;
  readonly key?: string;
  /** The grantee's X25519 box public key (spec §3.1), published in the clear on the grant so the
   *  granter can wrap its epochs to it. Absent means the LOCAL-GRANTEE case — the grantee's own
   *  key lives in this host's keystore — and is read from there. A sealed record's grant without a
   *  box is refused by the fold: a member who cannot be wrapped cannot read. */
  readonly box?: string;
}
export type GrantResult =
  | { readonly ok: true; readonly receipt: string }
  | { readonly ok: false; readonly refusal: string };

export type SignedRecordClass = Extract<RecordClass, { readonly kind: "signed" }>;

// M1 (final review). §3a's rules (rank/founder-exemption rule 1, keys-length + one-seat-one-key
// rule 2, self-grant rule 3) — the SAME sentences `grantAtDoor` below refuses with, factored out
// so `txn-door.ts`'s `POST /txn` door can hold a grant-SHAPED body to the identical bar instead
// of accepting it as inert landfill (spec §3a says violations are "refused at the door on
// write"; a 201 for a body that can only ever quarantine is a misleading receipt). Deliberately
// NOT wired into `grantAtDoor` itself: that door's self-grant check fires before the record is
// even classified (no record state needed to catch a puppet grant), a different order than this
// combined checker's, and reordering it is out of scope for this fix — `grantAtDoor` keeps its
// own inline checks, untouched, so its behavior and its tests are unaffected by this extraction.
export const checkGrantRules = (
  cls: SignedRecordClass,
  granter: string,
  grantee: string,
  keys: readonly string[],
): { readonly ok: true } | { readonly ok: false; readonly refusal: string } => {
  // Rule 3 — self-grants exist only at birth (spec §3a).
  if (grantee === granter) {
    return {
      ok: false,
      refusal:
        `grant: ${granter} cannot grant a key to itself — self-grants exist only at birth ` +
        "(spec §3a rule 3); re-binding your own seat is rotation, which is deferred.",
    };
  }

  // Rule 1 — the rank rule binds every granter except the founder (spec §3a).
  const isFounder = granter === cls.founder;
  if (!isFounder && !(grantee < granter)) {
    return {
      ok: false,
      refusal:
        `grant: ${granter} cannot grant to ${grantee} — ${grantee} does not sort strictly below ` +
        `${granter} (spec §3a rule 1). ${FOUNDER_EXEMPT_NOTE}`,
    };
  }

  // Rule 2, keys-length half — a grant that does not carry exactly one key can never satisfy
  // one-seat-one-key; caught before indexing keys[0]. `grantAtDoor` never trips this itself (it
  // always mints a single-element array), but a POSTED body is caller-controlled.
  if (keys.length !== 1) {
    return {
      ok: false,
      refusal:
        `grant: ${grantee}'s grant carries ${keys.length} keys, not exactly one — one seat, one ` +
        "key (spec §3a rule 2).",
    };
  }
  const key = keys[0]!;

  // Rule 2, one-seat-one-key half — a seat, once bound, is bound; only a re-grant of the SAME
  // key is not a conflict.
  const already = cls.authorized.get(grantee);
  if (already !== undefined && !already.includes(key)) {
    return {
      ok: false,
      refusal:
        `grant: ${grantee} already holds a granted key in this record, different from the one ` +
        "offered — one seat, one key (spec §3a rule 2).",
    };
  }

  return { ok: true };
};

/** `1 + the highest seq present`, over EVERY file in the set regardless of chain-validity — the
 *  same Lamport discipline every append-only txn writer in this house follows (CLAUDE.md's
 *  sneakernet protocol: "before every write, re-scan all txn files and set seq = 1 + the highest
 *  seq present"), generalized to the grant carrier. A file that fails to parse contributes no
 *  seq (classifyRecord already quarantines it on read; this is not that check's job). */
const nextSeq = (txns: readonly TxnFile[]): number => {
  let max = -1;
  for (const t of txns) {
    try {
      const seq = parseAnyTxn(t.json).seq;
      if (seq > max) max = seq;
    } catch {
      // an unparseable file names no seq to fold in
    }
  }
  return max + 1;
};

// A SEALED GRANT IS A WRAP (spec §3.1, §4.2's grant row): admitting a member means handing over
// every epoch key the granter holds. A granter that can open none has nothing to hand over, so it
// refuses by name rather than minting a grant that admits a seat who could never read a word —
// which is the same lie §3.1 refuses a box-less grant for, arriving from the other side.
// A SEALED CLASSIFICATION WITH NO SALT IS A DEFECT, NOT A REGIME (fix round 1, minor 6).
// `isFoundingSelfGrant` proves a tv:2 birth carries `mint.salt`, so this is unconstructible from
// a well-formed record — which is exactly why it must REFUSE rather than fall through to the
// clear path. Falling through would write a `tv:1` grant or revoke into a record the fold has
// already called sealed: regime landfill, minted by the door that exists to refuse it.
export const sealedWithoutSaltRefusal = (verb: "grant" | "revoke"): string =>
  `sealed record without a salt: refusing to write a clear ${verb} into it`;

export const noEpochToWrapSentence = (granter: string, grantee: string): string =>
  `grant: ${granter} holds no epoch key it can open in this record, so it cannot wrap anything to ` +
  `${grantee}; a member who cannot be wrapped cannot read (spec §3.1). Nothing was written.`;

// THE GRANT DOOR (spec §3a, §7). Curried on (ctx, keysRoot) so the returned function is exactly
// the `(args) => { ok, ... }` shape `ServeOptions.grantAtDoor` wants (Task 7) — `zettel_grant`'s
// MCP tool and the HTTP grant route call the IDENTICAL function.
/** What the grant doors say about a namespaced grantee this host has never met (row 139). */
export const unmetGranteeRefusal = (grantee: string): string =>
  `${grantee} has not met this host; it introduces itself (zettel_introduce) before anyone can grant it.`;

export const grantAtDoor = (
  ctx: { readonly resolveDir: (name: string) => { readonly dir: string } | null },
  keysRoot: string,
  // I1 (final review): the doorbell used to fire from exactly one door (`POST /txn`'s own
  // `wrappedAcceptTxn`, serve-verb.ts) — an MCP `zettel_grant` wrote straight to disk and
  // returned, so a grant minted through MCP never propagated until an unrelated raw write or a
  // restart happened. Optional and additive, exactly like `writeAtDoor`'s own `sync` param: every
  // caller that passes none (every pre-existing test, and any grant door with no sync root
  // configured) sees byte-identical behavior to before this fix.
  sync?: {
    readonly onLanded?: OnLanded;
    /**
     * THE STRANGER RULE, AT THE GRANT DOORS (row 139, 2026-09-14). `keyFor` below MINTS a grantee's
     * key when the keystore has none -- so granting a namespaced seat this host has never met would
     * hand it a key, and a key is exactly what the stranger gate (`withMetSeat`, mcp-tools.ts) reads
     * as "met". The `@` menu's "grant and mention" row would then be a back door into the rule it
     * was built beside. With `meet` present -- `zettel serve` passes it to both doors, the grant
     * route and `zettel_grant` -- a namespaced grantee with no key and no runners.json entry is
     * refused before any key use. Absent (every pre-existing fixture, the birth admitting the host's
     * human, the join countersign that carries the key it binds), nothing changes. A bare human
     * grantee is never checked: a person's key is minted on their first act, as it always was.
     */
    readonly meet?: { readonly configDir?: string | null };
  },
) => (args: GrantArgs): GrantResult => {
  const entry = ctx.resolveDir(args.record);
  if (entry === null) return { ok: false, refusal: `no record named ${JSON.stringify(args.record)} on this shelf` };
  const dir = entry.dir;
  const granter = args.seat;
  const grantee = args.grantee;

  // Rule 3 — self-grants exist only at birth (spec §3a). Checked first: it needs no record
  // state at all, and refusing a puppet grant before even touching the record is cheaper than
  // proving anything else about it first.
  if (grantee === granter) {
    return {
      ok: false,
      refusal:
        `grant: ${granter} cannot grant a key to itself — self-grants exist only at birth ` +
        "(spec §3a rule 3); re-binding your own seat is rotation, which is deferred.",
    };
  }

  const { txns } = readDir(dir);
  const cls = classifyRecord(txns);
  if (cls.kind !== "signed") {
    return {
      ok: false,
      refusal: `grant: ${JSON.stringify(args.record)} carries no live signed trust chain to grant into`,
    };
  }

  // Rule 1 — the rank rule binds every granter except the founder (spec §3a).
  const isFounder = granter === cls.founder;
  if (!isFounder && !(grantee < granter)) {
    return {
      ok: false,
      refusal:
        `grant: ${granter} cannot grant to ${grantee} — ${grantee} does not sort strictly below ` +
        `${granter} (spec §3a rule 1). ${FOUNDER_EXEMPT_NOTE}`,
    };
  }

  // The granter must itself hold a granted key in THIS record — a granter who cannot write
  // cannot grant either.
  const granterKeys = cls.authorized.get(granter) ?? [];
  const granterKey = keyFor(granter, keysRoot);
  if (!granterKeys.includes(granterKey.publicKey)) {
    return { ok: false, refusal: noKeySentence(granter) };
  }

  if (sync?.meet !== undefined && args.key === undefined && grantee.includes("/") && !hasKeyFor(grantee, keysRoot)) {
    const runners = readRunnersChecked({ configDir: sync.meet.configDir });
    const hired = runners.kind === "ok" && matchRunner(grantee, runners.entries) !== null;
    if (!hired) return { ok: false, refusal: unmetGranteeRefusal(grantee) };
  }

  const key = args.key ?? keyFor(grantee, keysRoot).publicKey;

  // Rule 2 — one seat, one key (spec §3a): a seat, once bound, is bound. A re-grant of the
  // SAME key is not a conflict (classifyRecord's own fold treats it as chain-valid, not
  // quarantined — task-6 review Finding 2 / controller Ruling 10 fixed the fold's "seat
  // unpinned" branch to match this door's claim, which is now exercised, not just asserted:
  // identity-fold.test.ts's "SAME-KEY re-grant" test and mcp-tools.test.ts's
  // "granting an already-bound seat" test) — only a DIFFERENT key for an already-bound seat is
  // refused.
  const already = cls.authorized.get(grantee);
  if (already !== undefined && !already.includes(key)) {
    return {
      ok: false,
      refusal:
        `grant: ${grantee} already holds a granted key in this record, different from the one ` +
        "offered — one seat, one key (spec §3a rule 2).",
    };
  }

  const names = txns.map((t) => t.name);
  const range = String(nextCounterFor(names, granter));
  const name = `${granter}.${range}.json`;

  // A SEALED GRANT (spec §4.2's grant row). It does NOT mint: the grantee joins the epochs that
  // already exist, one wrap per epoch the granter can open, and the grant's own (empty) half is
  // sealed under a tip the granter holds — so a grant is an ordinary write that happens to carry
  // key material, not a fourth minting case.
  if (cls.regime === "sealed" && cls.salt === null) {
    return { ok: false, refusal: sealedWithoutSaltRefusal("grant") };
  }
  if (cls.regime === "sealed" && cls.salt !== null) {
    const box = args.box ?? keyFor(grantee, keysRoot).box.publicKey;
    const held = heldEpochsFor(txns, granter, keysRoot);
    if (held.size === 0) return { ok: false, refusal: noEpochToWrapSentence(granter, grantee) };
    const view = epochsOf(cls, txns);
    // Never seal under a tainted tip (spec §4.4's confidentiality boundary), and never mint here:
    // a granter with no untainted tip it holds refuses with the writer rule's own sentence rather
    // than admitting a member under an epoch a revoked seat can read.
    const safe = view.tips.filter((t) => !view.tainted.has(t) && held.has(t));
    if (safe.length === 0) {
      const first = view.tips.find((t) => !held.has(t)) ?? view.tips[0] ?? "";
      return { ok: false, refusal: healOwedRefusal(first, view.expectedHealer) };
    }
    const epoch = safe[0]!;
    const wraps = [...held.keys()].sort().map((e) => wrapEpochKey({
      epochKey: held.get(e)!, recordSalt: cls.salt!, epochName: e,
      granterSeat: granter, granteeSeat: grantee, granteeBox: box,
    }));
    const sealedGrant = signSealedTxnFile(
      {
        name,
        sealed: {
          epoch,
          enc: sealContent({
            epochKey: held.get(epoch)!, recordSalt: cls.salt, epochName: epoch, fileName: name,
            plaintext: sealedHalfOf({ meta: { agent: granter, origin: "grant" }, ops: [] }),
          }),
        },
      },
      {
        agent: granter, range, seq: nextSeq(txns), key: granterKey.publicKey,
        grant: { seat: grantee, keys: [key], box }, wraps,
      },
      granterKey.privateKeyPem,
    );
    writeTxn(dir, sealedGrant);
    sync?.onLanded?.(dir, [sealedGrant.name], "door");
    return { ok: true, receipt: JSON.stringify({ granted: grantee, by: granter }) };
  }

  const carrier = envelopeOf({ ops: [], meta: { agent: granter, origin: "grant" } }, range, "grant/mcp", {
    seq: nextSeq(txns),
    time: Date.now(),
  });
  const unsigned: TxnFile = { name, json: txnToJson(carrier) };
  const signed = signTxnFile(
    unsigned,
    { key: granterKey.publicKey, grant: { seat: grantee, keys: [key] } },
    granterKey.privateKeyPem,
  );
  writeTxn(dir, signed);
  sync?.onLanded?.(dir, [signed.name], "door");
  return { ok: true, receipt: JSON.stringify({ granted: grantee, by: granter }) };
};

// --- Revocation (spec §5, task 7): retirement-by-name (ADR 019) applied to keys. ---

export interface RevokeArgs {
  readonly record: string;
  /** The revoker -- signs the revoke txn. */
  readonly seat: string;
  /** The seat being revoked. */
  readonly target: string;
}
export type RevokeResult =
  | { readonly ok: true; readonly receipt: string }
  | { readonly ok: false; readonly refusal: string };

// THE VERBATIM REVOCATION SENTENCES (spec §5, task-7 brief) -- a defect if paraphrased anywhere
// they fire. `revokeFrontierSentence` interpolates the revoked seat and the frontier; the other
// two are fixed prose. Every successful revoke receipt carries all three, so a caller reads the
// honest limits of what just happened without having to go find them elsewhere: the frontier is
// the revoker's unverifiable CLAIM (a false-low one vandalizes the reading, never the record),
// and revocation is write-only -- reading never stops (spec §5's biggest surprise, said plainly).
export const revokeFrontierSentence = (target: string, frontier: number): string =>
  `revoked ${target} at frontier ${frontier}: their transactions numbered above ${frontier} are ` +
  "quarantined everywhere this revocation reaches";
export const revokeClaimSentence =
  "the frontier is your claim of the highest counter you held; a false-low frontier vandalizes the reading, not the record";
export const revokeReadForeverSentence =
  "revocation does not revoke reading: anyone holding this record's id can read everything it ever writes; " +
  "read-eviction needs a new record (succession) or E2E encryption (future slice)";
// ...and E2E encryption is now that slice. A SEALED record's revoke REPLACES the sentence above
// with `revokeEvictionSentence` (spec §7): the future really does close, so printing "revocation
// does not revoke reading" beside the epoch that just closed it would be two receipts contradicting
// each other. Clear records keep the old sentence verbatim; it was always true of them.

/** `revokeAtDoor`'s curried signature, kept in one place because two doors call it. */
export type RevokeDoor = (args: RevokeArgs) => RevokeResult;

// §5's authority rule -- "mirrors granting": the founder revokes anyone, a non-founder revokes
// only a seat sorting strictly below their own (the SAME comparison §3a rule 1 uses), and any
// seat may revoke itself (graceful departure) regardless of rank. Exported so a future door
// (an HTTP revoke route, mirroring `checkGrantRules`'s relationship to `grantAtDoor`/`POST /txn`)
// can hold a revoke-shaped body to the identical bar instead of growing its own copy.
export const checkRevokeRules = (
  cls: SignedRecordClass,
  revoker: string,
  target: string,
): { readonly ok: true } | { readonly ok: false; readonly refusal: string } => {
  const isFounder = revoker === cls.founder;
  const isSelf = target === revoker;
  if (!isFounder && !isSelf && !(target < revoker)) {
    return {
      ok: false,
      refusal:
        `revoke: ${revoker} cannot revoke ${target} — ${target} does not sort strictly below ${revoker}, ` +
        `and ${revoker} is neither the founder nor revoking themselves (spec §5: authority mirrors granting ` +
        "— the founder revokes anyone, a non-founder revokes only seats sorting strictly below their own, " +
        "and self-revocation is always allowed).",
    };
  }
  return { ok: true };
};

/** The chain-valid grant filename retiring `seat`'s admission -- the founding txn itself when
 *  `seat` is the founder (their "grant" IS the founding self-grant), else the one `cls.valid`
 *  SIGNED file (tv:1 or tv:2 — a sealed record's grants are just as clear in this field, which is
 *  the whole point of §2.1's allowlist) whose `grant.seat === seat`. `null` when no such file
 *  exists: never granted, or the record carries no chain to search at all. */
const grantFileFor = (cls: SignedRecordClass, txns: readonly TxnFile[], seat: string): string | null => {
  if (seat === cls.founder) {
    const founding = foundingTxnFile(txns);
    return founding === null ? null : founding.name;
  }
  for (const t of txns) {
    if (!cls.valid.has(t.name)) continue;
    let env: ReturnType<typeof parseAnyTxn>;
    try { env = parseAnyTxn(t.json); } catch { continue; }
    if (env.tv !== 1 && env.tv !== 2) continue; // tv:0 carries no grant at all
    if (env.grant !== undefined && env.grant.seat === seat) return t.name;
  }
  return null;
};

/** `frontier = max(rangeEnd(range))` over every file `seat` itself signed that is currently
 *  chain-valid in THIS replica (spec §5: "the highest counter of the revoked seat's writes the
 *  revoker's replica held at revocation time") -- 0 when `seat` holds no valid file at all. This
 *  is a claim, not a proof: the revoker's own local view, unverifiable by construction. */
const frontierFor = (cls: SignedRecordClass, txns: readonly TxnFile[], seat: string): number => {
  let max = 0;
  for (const t of txns) {
    if (!cls.valid.has(t.name)) continue;
    let env: ReturnType<typeof parseAnyTxn>;
    try { env = parseAnyTxn(t.json); } catch { continue; }
    if (env.agent !== seat) continue;
    const end = rangeEnd(env.range);
    if (end > max) max = end;
  }
  return max;
};

// THE REVOKE DOOR (spec §5, task 7). Same curry shape as `grantAtDoor` -- `(ctx, keysRoot) =>
// (args) => result` -- so `zettel_revoke`'s MCP tool is the one caller today, and any future
// HTTP revoke surface could be a second without a second refusal ladder.
export const revokeAtDoor = (
  ctx: { readonly resolveDir: (name: string) => { readonly dir: string } | null },
  keysRoot: string,
  // Optional and additive, exactly like `grantAtDoor`'s own `sync` param — and now owed rather
  // than merely nice: a sealed revoke MINTS an epoch, and a member who never learns of it cannot
  // read anything sealed after it. The pre-existing gap (the revoke door was the one door that
  // rang nothing) is closed here because this is the task that gave it something to say.
  sync?: { readonly onLanded?: OnLanded },
): RevokeDoor => (args: RevokeArgs): RevokeResult => {
  const entry = ctx.resolveDir(args.record);
  if (entry === null) return { ok: false, refusal: `no record named ${JSON.stringify(args.record)} on this shelf` };
  const dir = entry.dir;
  const revoker = args.seat;
  const target = args.target;

  const { txns } = readDir(dir);
  const cls = classifyRecord(txns);
  if (cls.kind !== "signed") {
    return {
      ok: false,
      refusal: `revoke: ${JSON.stringify(args.record)} carries no live signed trust chain to revoke from`,
    };
  }

  // Authority BEFORE minting (spec §5): founder / strictly-below / self.
  const rankCheck = checkRevokeRules(cls, revoker, target);
  if (!rankCheck.ok) return rankCheck;

  // The revoker must itself hold a granted key in THIS record -- a revoked (or never-granted)
  // seat cannot revoke either, mirroring `grantAtDoor`'s own granter-holds-a-key check.
  const revokerKeys = cls.authorized.get(revoker) ?? [];
  const revokerKey = keyFor(revoker, keysRoot);
  if (!revokerKeys.includes(revokerKey.publicKey)) {
    return { ok: false, refusal: noKeySentence(revoker) };
  }

  const grantFile = grantFileFor(cls, txns, target);
  if (grantFile === null) {
    return { ok: false, refusal: `revoke: ${target} holds no chain-valid grant in this record to revoke` };
  }

  const frontier = frontierFor(cls, txns, target);
  const revoke: Revoke = { grant: grantFile, frontier };

  const names = txns.map((t) => t.name);
  const range = String(nextCounterFor(names, revoker));

  // A SEALED REVOKE MINTS (spec §4.2's revoke row, §7). The new epoch's name is this very file;
  // its parents are every current tip; and it is wrapped to the merged member set MINUS the
  // target, which is the whole of read-eviction: a revoked seat is never wrapped again, so its
  // reading stops at the last tip it already holds.
  if (cls.regime === "sealed" && cls.salt === null) {
    return { ok: false, refusal: sealedWithoutSaltRefusal("revoke") };
  }
  if (cls.regime === "sealed" && cls.salt !== null) {
    const view = epochsOf(cls, txns);
    const held = heldEpochsFor(txns, revoker, keysRoot);
    // §4.4's unifying sentence binds the revoker too: if a heal is owed and this seat can heal,
    // the revoke IS the heal (same shape, one file — §4.2: "a revoke observed against a fork is a
    // heal that also revokes").
    //
    // AND IT BINDS HARDER THAN IT BINDS AN ORDINARY WRITE (fix round 1, Important 4). A revoke
    // MINTS, and a mint names EVERY current tip as its parent (§4.2's revoke row) — eligibility
    // is "holds every tip" precisely so that history can be carried across (§4.5). A revoker that
    // could merely SEAL under one safe tip would be claiming parenthood of tips it cannot open
    // and cannot re-wrap, leaving the debt standing under a receipt that says the future is
    // closed. So the only decision this door proceeds on is a `seal` with NOTHING owed, or a
    // `heal-then-seal` it can actually perform; everything else refuses in the writer rule's own
    // words, before anything is minted.
    const decision = decideForWriter(view, cls, revoker, new Set(held.keys()));
    if (decision.kind === "refuse") {
      return { ok: false, refusal: healOwedRefusal(decision.epoch, decision.healer) };
    }
    if (decision.kind === "seal" && decision.receiptDebt !== null) {
      return { ok: false, refusal: healOwedRefusal(decision.epoch, decision.receiptDebt.healer) };
    }
    const healed = decision.kind === "heal-then-seal";
    // Never re-wrap a parent's key to the seat being evicted, however the fold counted members:
    // `decideForWriter` reasons about the record as it stands, where the target is still a member.
    const rewrap = (healed ? decision.rewrap : []).filter((r) => r.to !== target);
    const wrapTo = membersOf(cls).filter((m) => m !== target);
    let minted;
    try {
      minted = mintEpochFile(txns, cls, cls.salt, revoker, keysRoot, {
        parents: view.tips, wrapTo, rewrap, revoke,
      });
    } catch (err) {
      return { ok: false, refusal: (err as Error).message };
    }
    writeTxn(dir, minted.file);
    sync?.onLanded?.(dir, [minted.name], "door");
    // What the target keeps: the tips it already holds a wrap for. Everything after the minted
    // epoch is closed to it, which is exactly what the sentence says.
    const targetHolds = view.wrapsFor(target).map((w) => w.wrap.epoch);
    const tipsHeldByTarget = view.tips.filter((t) => targetHolds.includes(t));
    return {
      ok: true,
      receipt: JSON.stringify({
        revoked: target,
        by: revoker,
        frontier,
        frontierSentence: revokeFrontierSentence(target, frontier),
        claimSentence: revokeClaimSentence,
        epoch: minted.name,
        wrapped: minted.wrapped,
        healed,
        evictionSentence: revokeEvictionSentence(target, tipsHeldByTarget, minted.name),
      }),
    };
  }

  const carrier = envelopeOf({ ops: [], meta: { agent: revoker, origin: "revoke" } }, range, "revoke/mcp", {
    seq: nextSeq(txns),
    time: Date.now(),
  });
  const unsigned: TxnFile = { name: `${revoker}.${range}.json`, json: txnToJson(carrier) };
  const signed = signTxnFile(unsigned, { key: revokerKey.publicKey, revoke }, revokerKey.privateKeyPem);
  writeTxn(dir, signed);
  sync?.onLanded?.(dir, [signed.name], "door");
  return {
    ok: true,
    receipt: JSON.stringify({
      revoked: target,
      by: revoker,
      frontier,
      frontierSentence: revokeFrontierSentence(target, frontier),
      claimSentence: revokeClaimSentence,
      readForeverSentence: revokeReadForeverSentence,
    }),
  };
};
