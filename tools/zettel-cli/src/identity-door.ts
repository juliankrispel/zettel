import {
  classifyRecord, envelopeOf, foundingTxnFile, FOUNDER_EXEMPT_NOTE, nextCounterFor, parseAnyTxn, rangeEnd,
  recordIdOf, signTxnFile, txnToJson, type RecordClass, type TxnFile,
} from "@zettel/collaboration";
import { readDir, writeTxn } from "./doc-io.ts";
import { keyFor } from "./keystore.ts";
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
  cls: SignedRecordClass, seat: string, txns: readonly TxnFile[], sync?: { readonly syncRoot: string },
): string | undefined => {
  if (sync === undefined) return undefined;
  const recordId = recordIdOf(txns);
  if (recordId === null) return undefined;
  const binding = loadBinding(sync.syncRoot, recordId);
  if (binding === null) return undefined;
  if ((cls.authorized.get(seat) ?? []).length > 0) return undefined; // already granted -- not pending
  if (!binding.pendingInvites.some((p) => p.seat === seat)) return undefined;
  return pendingSentence(cls.founder);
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
export const writeAtDoor = (
  dir: string,
  file: TxnFile,
  seat: string,
  txns: readonly TxnFile[],
  identity?: { readonly keysRoot: string },
  sync?: { readonly syncRoot: string; readonly onLanded?: OnLanded },
): void => {
  const cls = classifyRecord(txns);
  if (cls.kind === "unsigned") {
    writeTxn(dir, file);
    sync?.onLanded?.(dir, [file.name], "door");
    return;
  }
  const seatKey = identity === undefined ? null : keyFor(seat, identity.keysRoot);
  const authorizedKeys = authorizedKeysFor(cls, seat);
  if (seatKey === null || !authorizedKeys.includes(seatKey.publicKey)) {
    const pending = cls.kind === "signed" ? pendingSentenceIfJoined(cls, seat, txns, sync) : undefined;
    throw new Error(pending ?? noKeySentence(seat));
  }
  const signed = signTxnFile(file, { key: seatKey.publicKey }, seatKey.privateKeyPem);

  // THE FRONTIER (I2, final review): key authorization alone answers "is this seat CURRENTLY
  // granted at all" — it says nothing about a REVOKED seat's writes above the revoker's frontier.
  // Revocation does not remove a seat from `authorized` (identity.ts: a revoked seat's
  // at-or-under-frontier writes stay valid forever, in every replica) — so, unguarded, a revoked
  // seat's above-frontier write passed the check above and landed as permanently-quarantined
  // landfill, re-offered to the relay on every sync round. Mirrors the SAME set-level check
  // `txn-door.ts`'s `acceptTxn` and the relay's spam gate (relay-handlers.ts) both already run:
  // fold the bytes about to be written TOGETHER with the existing set, and refuse here — before
  // anything touches disk — rather than let a later read discover it.
  const augmented = classifyRecord([...txns, { name: signed.name, json: signed.json }]);
  if (augmented.kind !== "signed") {
    throw new Error("identity: this record carries no live signed trust chain to write into.");
  }
  if (!augmented.valid.has(signed.name)) {
    const reason = augmented.quarantined.find((q) => q.name === signed.name)?.reason ?? "identity: not chain-valid.";
    throw new Error(reason);
  }

  writeTxn(dir, signed);
  sync?.onLanded?.(dir, [signed.name], "door");
};

export interface GrantArgs {
  readonly record: string;
  readonly seat: string;
  readonly grantee: string;
  readonly key?: string;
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

// THE GRANT DOOR (spec §3a, §7). Curried on (ctx, keysRoot) so the returned function is exactly
// the `(args) => { ok, ... }` shape `ServeOptions.grantAtDoor` wants (Task 7) — `zettel_grant`'s
// MCP tool and the HTTP grant route call the IDENTICAL function.
export const grantAtDoor = (
  ctx: { readonly resolveDir: (name: string) => { readonly dir: string } | null },
  keysRoot: string,
  // I1 (final review): the doorbell used to fire from exactly one door (`POST /txn`'s own
  // `wrappedAcceptTxn`, serve-verb.ts) — an MCP `zettel_grant` wrote straight to disk and
  // returned, so a grant minted through MCP never propagated until an unrelated raw write or a
  // restart happened. Optional and additive, exactly like `writeAtDoor`'s own `sync` param: every
  // caller that passes none (every pre-existing test, and any grant door with no sync root
  // configured) sees byte-identical behavior to before this fix.
  sync?: { readonly onLanded?: OnLanded },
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
  const carrier = envelopeOf({ ops: [], meta: { agent: granter, origin: "grant" } }, range, "grant/mcp", {
    seq: nextSeq(txns),
    time: Date.now(),
  });
  const unsigned: TxnFile = { name: `${granter}.${range}.json`, json: txnToJson(carrier) };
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
 *  `seat` is the founder (their "grant" IS the founding self-grant), else the one `cls.valid` tv:1
 *  file whose `grant.seat === seat`. `null` when no such file exists: never granted, or the
 *  record carries no chain to search at all. */
const grantFileFor = (cls: SignedRecordClass, txns: readonly TxnFile[], seat: string): string | null => {
  if (seat === cls.founder) {
    const founding = foundingTxnFile(txns);
    return founding === null ? null : founding.name;
  }
  for (const t of txns) {
    if (!cls.valid.has(t.name)) continue;
    let env: ReturnType<typeof parseAnyTxn>;
    try { env = parseAnyTxn(t.json); } catch { continue; }
    if (env.tv === 1 && env.grant !== undefined && env.grant.seat === seat) return t.name;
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
) => (args: RevokeArgs): RevokeResult => {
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

  const names = txns.map((t) => t.name);
  const range = String(nextCounterFor(names, revoker));
  const carrier = envelopeOf({ ops: [], meta: { agent: revoker, origin: "revoke" } }, range, "revoke/mcp", {
    seq: nextSeq(txns),
    time: Date.now(),
  });
  const unsigned: TxnFile = { name: `${revoker}.${range}.json`, json: txnToJson(carrier) };
  const signed = signTxnFile(
    unsigned,
    { key: revokerKey.publicKey, revoke: { grant: grantFile, frontier } },
    revokerKey.privateKeyPem,
  );
  writeTxn(dir, signed);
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
