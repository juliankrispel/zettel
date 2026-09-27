// THE HOST KEY RING (spec §8.1, §8.2). What this host can actually OPEN, as opposed to what the
// record says it was WRAPPED for — the two are different facts and the split is deliberate:
// `epochsOf` (packages/collaboration/src/epochs.ts) folds the record's own clear fields and never
// touches a key; this module is the only place a private key meets a wrap.
//
// Nothing here PROJECTS a document. It reads transaction ENVELOPES (clear fields), the record
// directory's bytes, and the keystore, and answers three questions: which epoch keys does seat X
// hold, can this terminal read this record at all, and what does each file look like unsealed.
// `read-record.ts` is the only caller that turns the first two into a projected reading; the
// unsealed VIEWS at the foot of this file are bytes for surfaces that fold for themselves, and
// the one document they ever construct is the EMPTY one that stands for a base they cannot open.
import { createHash } from "node:crypto";
import { doc as emptyDocOf, serialize, type Op } from "@zettel/model";
import {
  classifyRecord, epochsOf, parseAnyTxn, parseSealedBase, parseSealedHalf, txnToJsonV1,
  unsealBase as unsealBaseContent, unsealContent, unwrapEpochKey, unsealBaseCached, unsealTxnCached,
  type EpochView, type RecordClass, type TxnEnvelopeV2, type TxnFile, type TxnMeta,
  type Unsealer,
} from "@zettel/collaboration";
import { readDir } from "./doc-io.ts";
import { hasKeyFor, keyFor } from "./keystore.ts";

type Signed = Extract<RecordClass, { readonly kind: "signed" }>;

/** The line a wrap that will not open produces. Injected (default `console.warn`) so a caller —
 *  a test, a CLI verb collecting stderr, a host logging per record — can take it somewhere. A
 *  wrap that fails its tag is SKIPPED, never fatal: the other epochs this seat holds still open,
 *  and the files sealed under the failed one become named absences (spec §4.6) rather than a
 *  dead record. But it is never silent (ADR 021): a wrap addressed to a seat this host holds the
 *  key for, that does not open, is either a keystore/record mismatch or tampering, and both are
 *  facts a reader deserves. */
export type Warn = (line: string) => void;

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// The fold's "member" — authorized minus revoked, the same rule `epochsOf` computes coverage
// over (spec §4.3, §4.5). `cls.authorized` keeps a revoked seat's entry forever (its founding
// grant stays chain-valid; only its future writes are blocked, spec §5), so membership is this
// subtraction, never `authorized` alone. Exported because the minting doors (identity-door.ts)
// need the SAME set to decide who a new epoch is wrapped to — one definition, not two.
export const membersOf = (cls: Signed): readonly string[] =>
  [...cls.authorized.keys()].filter((s) => !cls.revoked.has(s)).sort();

/**
 * Every epoch key `seat` can actually unwrap in this record, from the keystore at `keysRoot`.
 *
 * The grantee box used for the unwrap is the seat's OWN PUBLISHED BOX from the fold
 * (`view.boxOfAll`), never the keystore's public half. They are normally the same key, and where
 * they are NOT — a keystore restored from a different machine, a seat re-granted under a new box,
 * a record that was never this host's — the wrap's AAD binds the published one, so the tag fails
 * and the wrap is skipped by name. Substituting the keystore's own box there would silently
 * derive a different shared secret and fail anyway, but with no evidence of WHICH key was wrong.
 *
 * Never mints: a seat with no signing key in this keystore answers with an empty map rather than
 * having `keyFor` create one as a side effect of a question (the `hasKeyFor` guard, mirroring
 * `serve-verb.ts`'s own use of it). A seat that DOES have a signing key but no box key beside it
 * gains one lazily from `keyFor` — that is the keystore's documented read-or-mint, and the fresh
 * box simply will not open anyone's wraps until it is granted.
 */
export const heldEpochsFor = (
  txns: readonly TxnFile[],
  seat: string,
  keysRoot: string,
  warn: Warn = console.warn,
): ReadonlyMap<string, Buffer> => {
  const cls = classifyRecord(txns);
  if (cls.kind !== "signed" || cls.regime !== "sealed" || cls.salt === null) return new Map();
  return heldFrom(epochsOf(cls, txns), cls.salt, seat, keysRoot, warn);
};

// The shared body, over an ALREADY-FOLDED record. Both the classification and the epoch fold are
// hoisted out and passed in: `unsealerFrom` builds ONE ring from N seats, and folding (or
// re-verifying every signature) once per seat would make a two-seat host pay twice for an answer
// that does not depend on the seat at all. `epochsOf` is a pure function of (cls, txns), so one
// view serves every seat in the same read.
const heldFrom = (
  view: EpochView,
  salt: string,
  seat: string,
  keysRoot: string,
  warn: Warn,
): ReadonlyMap<string, Buffer> => {
  const held = new Map<string, Buffer>();
  const wraps = view.wrapsFor(seat);
  if (wraps.length === 0) return held; // nothing addressed here — never touch the keystore for it
  // `boxOfAll`, not `boxOf` (spec §7): the box the seat's own grant published, whether or not the
  // seat is still a member. A revoked seat opens every wrap it was already given — "revocation
  // keeps history readable to <target> up to epoch(s) <tips>" is the sentence the revoke receipt
  // prints, and reading through `boxOf` would have made that sentence false at the one moment it
  // is printed. What revocation closes is the FUTURE: nothing mints a wrap to a revoked seat
  // again (`boxOf`, the minter's map, is still members-only).
  const granteeBox = view.boxOfAll.get(seat);
  if (granteeBox === undefined) return held; // never admitted: no published box to bind
  if (!hasKeyFor(seat, keysRoot)) return held;
  const box = keyFor(seat, keysRoot).box;
  for (const { wrap, granter } of wraps) {
    if (held.has(wrap.epoch)) continue; // one opened wrap per epoch is the whole answer
    try {
      held.set(wrap.epoch, unwrapEpochKey({
        wrap,
        recordSalt: salt,
        epochName: wrap.epoch,
        granterSeat: granter,
        granteeSeat: seat,
        granteeBox,
        granteeBoxPrivateKeyPem: box.privateKeyPem,
      }));
    } catch (e) {
      warn(
        `epoch-keys: the wrap of epoch ${wrap.epoch} to ${seat} (carried by ${granter}) did not ` +
        `open with this host's key for ${seat} (${reasonOf(e)}); skipped`,
      );
    }
  }
  return held;
};

/** Every seat this record has EVER admitted that this keystore holds a signing key for, sorted.
 *  The set spec §8.2 refuses on when it is empty: "this terminal holds no key for any of its
 *  seats." Read-only — `hasKeyFor` never mints.
 *
 *  Ever-admitted, not currently-member: a revoked seat still reads the history it was wrapped
 *  into (spec §7), and scoping this to `currentMembers` would refuse it the whole record — its
 *  own past included — one line after the revoke receipt promised the opposite. Every WRITING
 *  decision (coverage, eligibility, who a mint wraps to) stays members-only, in the fold. */
export const seatsWithKeys = (cls: Signed, keysRoot: string): readonly string[] =>
  [...cls.authorized.keys()].sort().filter((seat) => hasKeyFor(seat, keysRoot));

// The memo key `loadDoc` caches unsealed plaintext under (doc-dir.ts's `Unsealer.reader`): the
// READING IDENTITY, not the record. One process can hold several seats' keys, so a host unsealer
// that is the union of N seats must fingerprint all N — otherwise two different rings over the
// same bytes would share a cache entry and one reader would be served the other's plaintext.
// Seats are already sorted, so the same ring always produces the same key.
const readerIdOf = (seats: readonly string[], keysRoot: string): string =>
  seats
    .map((seat) => `${seat}:${createHash("sha256").update(keyFor(seat, keysRoot).box.publicKey).digest("hex")}`)
    .join("+");

// THE RING: the union of every epoch key `seats` can open, over ONE epoch fold. Extracted from
// `unsealerFrom` because the unsealed VIEWS below need the same union without the `Unsealer`
// wrapper around it — two rings built from two folds over the same bytes would be the same
// answer paid for twice, and could drift.
const ringOver = (
  seats: readonly string[],
  cls: Signed,
  salt: string,
  txns: readonly TxnFile[],
  keysRoot: string,
  warn: Warn,
): ReadonlyMap<string, Buffer> => {
  const view = epochsOf(cls, txns); // ONE fold for the whole ring, however many seats it holds
  const held = new Map<string, Buffer>();
  for (const seat of seats) {
    for (const [epoch, key] of heldFrom(view, salt, seat, keysRoot, warn)) {
      if (!held.has(epoch)) held.set(epoch, key);
    }
  }
  return held;
};

/**
 * The host's unsealer for one record: the UNION of every epoch key every member seat this
 * keystore holds can open (spec §8.1). A host is one machine and one user; a record it holds two
 * seats in is read with both, because refusing to use a key it demonstrably has would invent an
 * absence that is not there.
 *
 * `null` means REFUSE, and exactly one thing: this keystore holds no key for any current member,
 * so there is no reading to attempt (spec §8.2's sentence, which `read-record.ts` raises). A
 * keystore that holds a member's key but opens no wraps is NOT null — that member is simply
 * sealed to others for now, which is a reading (every file a named absence, spec §4.6), and a
 * later grant or heal changes it without changing this answer.
 *
 * A clear or unsigned record also answers `null`: it needs no unsealer, and building one for it
 * would be a claim about a record that has no epochs at all.
 */
export const unsealerFor = (
  txns: readonly TxnFile[],
  keysRoot: string,
  warn: Warn = console.warn,
): Unsealer | null => {
  const cls = classifyRecord(txns);
  if (cls.kind !== "signed" || cls.regime !== "sealed" || cls.salt === null) return null;
  return unsealerFrom(cls, cls.salt, txns, keysRoot, warn);
};

/** `unsealerFor` over an already-classified sealed record — `read-record.ts` classifies once for
 *  its own regime check and must not pay for a second fold and a second round of signature
 *  verification to build the ring. */
export const unsealerFrom = (
  cls: Signed,
  salt: string,
  txns: readonly TxnFile[],
  keysRoot: string,
  warn: Warn = console.warn,
): Unsealer | null => {
  const seats = seatsWithKeys(cls, keysRoot);
  if (seats.length === 0) return null;
  const held = ringOver(seats, cls, salt, txns, keysRoot, warn);
  return {
    reader: readerIdOf(seats, keysRoot),
    // `null` is the named absence (no wrap for this epoch in the ring); a THROW is a tag failure
    // and doc-dir turns it into a quarantine. Neither is invented here: both come straight from
    // whether `held` has the epoch, and from `unsealContent`'s own authentication.
    unsealTxn: (env: TxnEnvelopeV2, name: string) => {
      const epochKey = held.get(env.epoch);
      if (epochKey === undefined) return null;
      return parseSealedHalf(unsealContent({
        epochKey, recordSalt: salt, epochName: env.epoch, fileName: name, enc: env.enc,
      }));
    },
    unsealBase: (sealedBaseJson: string) => {
      const sb = parseSealedBase(sealedBaseJson);
      if (sb === null) return null; // doc-dir refuses a clear base first; this is belt, not path
      const epochKey = held.get(sb.epoch);
      if (epochKey === undefined) return null;
      return unsealBaseContent({ epochKey, recordSalt: salt, sealedBaseJson });
    },
  };
};

// ---- UNSEALED VIEWS (spec §8.4, §8.3) --------------------------------------------------------
//
// A VIEW IS NOT A RECORD. It is the `tv:1`-SHAPED bytes a surface that cannot hold a key reads —
// the browser, which folds transactions itself (§8.4), and a plaintext export (§8.3). `sig` is
// OMITTED, deliberately and always: the signature covers the ciphertext, so it could never verify
// over the plaintext, and a signature that does not verify is worse than none — it invites a
// reader to check it and conclude the record is tampered. That omission is what makes the
// sentence in `PLAINTEXT_EXPORT_SENTENCE` true rather than merely printed.
//
// The clear identity fields (agent, range, seq, key, grant, revoke) carry through unchanged: they
// were never sealed, and a reading that dropped them would lose authorship. A `grant` keeps its
// `box` — tv:1's own parser drops that field on the way back in, so carrying it costs a reader
// nothing and tells a human looking at the file everything the record said in the clear.

/** One sealed transaction, as the `tv:1`-shaped JSON a keyless surface reads. A file whose epoch
 *  is not in `ring` becomes the NAMED ABSENCE (spec §4.6): no ops, and a `meta` that says why and
 *  under which epoch — never ciphertext, never a throw. A wrap this reader holds that does not
 *  authenticate DOES throw, from `unsealContent`: an absent key and a failed tag are different
 *  facts and must never collapse into one. */
export const viewFor = (
  env: TxnEnvelopeV2,
  name: string,
  ring: ReadonlyMap<string, Buffer>,
  salt: string,
  reader?: string,
  sourceJson: string = JSON.stringify(env),
): string => {
  const epochKey = ring.get(env.epoch);
  const half: { readonly meta: TxnMeta; readonly ops: readonly Op[] } = epochKey === undefined
    ? { meta: { agent: env.agent, origin: "sealed", message: env.epoch }, ops: [] }
    : unsealTxnCached(reader ?? createHash("sha256").update(epochKey).digest("hex"), name, sourceJson, () => parseSealedHalf(unsealContent({
        epochKey, recordSalt: salt, epochName: env.epoch, fileName: name, enc: env.enc,
      })))!;
  return txnToJsonV1({
    agent: env.agent, range: env.range, seq: env.seq,
    meta: half.meta, ops: half.ops, key: env.key,
    ...(env.grant === undefined ? {} : { grant: env.grant }),
    ...(env.revoke === undefined ? {} : { revoke: env.revoke }),
  });
};

// The base's view. A base this reader cannot open renders as the EMPTY DOCUMENT — the same
// family as a transaction's `ops: []`, and the same claim: "there is nothing here you can read."
// It is not a substitution dressed as content: a record sealed at birth by this host has an empty
// base anyway (spec §6), so for every record born here the two readings are the same bytes; for
// an imported record with content in its base, the empty document is the honest absence and the
// per-file markers say which epoch locked it.
const baseViewOf = (baseJson: string, ring: ReadonlyMap<string, Buffer>, salt: string, reader: string): string => {
  const sb = parseSealedBase(baseJson);
  if (sb === null) throw new Error("epoch-keys: sealed record has an unsealed base; refusing to read it");
  const epochKey = ring.get(sb.epoch);
  if (epochKey === undefined) return serialize(emptyDocOf());
  return unsealBaseCached(reader, "base.json", baseJson,
    () => unsealBaseContent({ epochKey, recordSalt: salt, sealedBaseJson: baseJson }))!;
};

/** What a reader says when the bytes are sealed and nothing in the record can say under what. */
export const SEALED_WITHOUT_SALT =
  "epoch-keys: sealed record without a salt — refusing to hand ciphertext back as a view";

export interface RecordViews {
  readonly regime?: "sealed" | "clear";
  readonly baseJson: string;
  readonly txns: readonly TxnFile[];
}

/**
 * Every file of the record at `dir`, as the views above.
 *
 * `null` is spec §8.2's refusal and means exactly what `unsealerFor`'s null means: this keystore
 * holds no key for any current member, so there is no reading to produce. A member who holds a
 * key but no wrap is NOT null — that reader gets a reading in which every file is a named
 * absence, which is a true reading and becomes a real one the moment someone wraps them in.
 *
 * A CLEAR or UNSIGNED record is handed back VERBATIM, bytes untouched: it has nothing sealed, so
 * its own files already are the view. That is what lets a caller ask for views unconditionally
 * instead of branching on regime first.
 */
export const viewsOf = (dir: string, keysRoot: string, warn: Warn = console.warn): RecordViews | null => {
  const { baseJson, txns } = readDir(dir);
  return viewsFrom(baseJson, txns, classifyRecord(txns), keysRoot, warn);
};

/**
 * `viewsOf`, entered one step later: the caller already read the directory and folded the chain.
 *
 * `viewsOf`'s first two lines are a `readDir` and a `classifyRecord`, and `dir` is used for
 * NOTHING ELSE — everything below works from the bytes and the classification. A caller holding a
 * reading already has all three, and re-deriving them is the most expensive thing an open does:
 * measured 2026-09-26 on a 2955-transaction record, 358ms for the fold and 43ms for the directory
 * read, per call.
 *
 * It also removes a TORN READ, which is worth more than the milliseconds. A caller that holds a
 * reading and then calls `viewsOf(dir, …)` reads the directory twice, and a file landing between
 * the two makes the reading and the views disagree about what the record contains. Passing one
 * set of bytes to both makes that impossible rather than unlikely.
 *
 * Same shape as `snapshotFrom`, `loadOnto` and `applyOnto`: the compute-it-yourself function is
 * the already-have-it one plus the derivation.
 */
export const viewsFrom = (
  baseJson: string,
  txns: readonly TxnFile[],
  cls: RecordClass,
  keysRoot: string,
  warn: Warn = console.warn,
): RecordViews | null => {
  const sealed = cls.kind === "signed" && cls.regime === "sealed" ? cls : null;
  if (sealed === null || sealed.salt === null) {
    // Nothing sealed: the record's own files ARE the view. But a SEALED BASE sitting on disk with
    // no salt to derive from is ciphertext this reader cannot open, and handing it back as "the
    // view" would be a substitution dressed as a reading (house law: absence refuses). Two ways
    // in: a sealed record whose founding transaction is tampered or missing, so the fold reports
    // no regime and no salt at all; and a `salt: null` on a sealed classification, which
    // `isFoundingSelfGrant` makes unconstructible and which would therefore be a defect, not a
    // regime. Both refuse in the same sentence rather than one refusing and one lying.
    if (parseSealedBase(baseJson) !== null) throw new Error(SEALED_WITHOUT_SALT);
    return { baseJson, txns, ...(cls.kind === "signed" ? { regime: cls.regime } : {}) };
  }
  const salt = sealed.salt;
  const seats = seatsWithKeys(sealed, keysRoot);
  if (seats.length === 0) return null;
  const ring = ringOver(seats, sealed, salt, txns, keysRoot, warn);
  const reader = readerIdOf(seats, keysRoot);
  const base = parseSealedBase(baseJson);
  // Match loadDoc: later operations cannot be applied without their true base.
  const readableRing = base !== null && !ring.has(base.epoch) ? new Map<string, Buffer>() : ring;
  return {
    regime: "sealed",
    baseJson: baseViewOf(baseJson, ring, salt, reader),
    txns: txns.flatMap((t) => {
      if (!sealed.valid.has(t.name)) {
        warn(`views: ${t.name}: ${sealed.quarantined.find((q) => q.name === t.name)?.reason ?? "not chain-valid"}; skipped`);
        return [];
      }
      const env = parseAnyTxn(t.json);
      if (env.tv !== 2) return [];
      try {
        return [{ name: t.name, json: viewFor(env, t.name, readableRing, salt, reader, t.json) }];
      } catch (err) {
        warn(`views: ${t.name}: ${reasonOf(err)}; skipped`);
        return [];
      }
    }),
  };
};
