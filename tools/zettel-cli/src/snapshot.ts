import { serialize, type Doc } from "@zettel/model";
import {
  classifyRecord, epochsOf, txnIdentity, identitySetOf, sigDigestOf, orderKeyOf, parseAnyTxn,
  type OrderKey, type RecordClass, type SealedAbsence, type TxnFile, type QuarantinedTxn, type LoadSkip,
} from "@zettel/collaboration";
import { compareOrder } from "@zettel/editor-core";
import { replayRecord, type ReadOpts } from "./read-record.ts";

/**
 * A materialized reading of a record, plus the exact set of transactions it already contains.
 *
 * NOT COMPACTION. This is a cache written beside a record; nothing in `txns/` is ever rewritten,
 * merged or removed. If this and the log ever disagree, the log is right and this is deleted.
 */
export interface Snapshot {
  readonly version: 1;
  /**
   * The materialized state.
   *
   * NOT A DROP-IN FOR `base.json`, and this is the correction the whole design turns on. A signed
   * record's chain is rooted in the founding self-grant, which lives in the TRANSACTIONS, so a
   * base carrying document state alone has no birth to trust: handed to `replayRecord` with a tail,
   * it classifies the tail, finds no grant and withholds everything — six real records replayed to
   * the wrong document that way (`dfc117a3`). Apply this through `applyFrom` with a classification
   * computed over the WHOLE log. A snapshot shortens application, never validation.
   */
  readonly baseJson: string;
  /** `{agent, range}` identities, sorted. Never filenames: see `txnIdentity`. */
  readonly absorbed: readonly string[];
  /** Fingerprint over the absorbed set's signatures — what catches a file whose bytes changed
   *  while its identity did not, which identity alone can never see. */
  readonly digest: string;
  /** The record's epoch TIPS, sorted — not a single epoch. `EpochView` has no "current": epochs
   *  form a DAG and a record can stand on several at once. `null` when the record has no epoch
   *  fold (unsigned). Any change to this set invalidates the snapshot, so a revoke retires it. */
  readonly epochTips: readonly string[] | null;
  /**
   * The highest causal key absorbed — the Store's own rewind, persisted.
   *
   * Stored as the TRIPLE, never as a joined string. A string invites a future reader to compare it
   * lexicographically, which is row 171's bug ("10-12" sorting before "5-7") reappearing inside the
   * cache built to honour that ruling.
   *
   * `null` when nothing was absorbed: an empty snapshot has no high-water mark and the rewind rule
   * never fires. That is said in the type rather than by a sentinel value, because every sentinel
   * eventually gets compared as if it were a key.
   */
  readonly highKey: OrderKey | null;
}

/**
 * The record's epoch tips as a sorted set, or null when it has no fold.
 *
 * Read from `epochsOf`, never from the newest envelope's `epoch` field: a rotation with no write
 * after it leaves every existing transaction still naming the OLD epoch, so a snapshot keyed on
 * that would happily validate under a retired one.
 */
export const epochTipsOf = (
  txns: readonly TxnFile[], cls: RecordClass = classifyRecord(txns),
): readonly string[] | null => {
  if (cls.kind !== "signed") return null;
  return [...epochsOf(cls, txns).tips].sort();
};

/** The highest causal key in a set, or null for an empty one. */
export const highKeyOf = (txns: readonly TxnFile[]): OrderKey | null =>
  txns.reduce<OrderKey | null>((hi, t) => {
    const k = orderKeyOf(parseAnyTxn(t.json));
    return hi === null || compareOrder(k, hi) > 0 ? k : hi;
  }, null);

/** Everything a replay could not resolve. Any one of them makes a snapshot unsafe to build. */
export interface Unresolved {
  readonly sealedAbsent: readonly SealedAbsence[];
  readonly quarantined: readonly QuarantinedTxn[];
  readonly skips: readonly LoadSkip[];
}

/**
 * Why a snapshot must NOT be built, or null when it may be.
 *
 * THE ONE FAILURE THE "LOG WINS" FALLBACK CANNOT CATCH. Absorbing a transaction whose content was
 * never applied records its IDENTITY while dropping its EFFECT — and a later reader skips it as
 * already absorbed, with identity AND digest both matching, because both are computed from clear
 * fields that were readable all along. Nothing downstream can see it, so it is refused here.
 *
 * Generalised from `sealedAbsent` alone: a quarantined file and a skipped op are the same failure
 * wearing different clothes — the replay resolved less than the log says it contains.
 */
export const snapshotRefusal = (u: Unresolved): string | null => {
  const parts: string[] = [];
  if (u.sealedAbsent.length > 0) parts.push(`${u.sealedAbsent.length} sealed transaction(s) this reader could not open`);
  if (u.quarantined.length > 0) parts.push(`${u.quarantined.length} quarantined transaction(s)`);
  if (u.skips.length > 0) parts.push(`${u.skips.length} skipped op(s)`);
  return parts.length === 0 ? null
    : `a snapshot would record as absorbed what this replay did not resolve: ${parts.join(", ")}`;
};

/**
 * A snapshot of a document ALREADY IN HAND — no replay.
 *
 * This is what makes the rebuild trigger affordable enough to run synchronously on a read: the
 * reader has just produced `doc`, so the only costs are one `serialize`, one identity set and one
 * signature digest. `buildSnapshot` below is this function plus the replay that produces `doc`.
 *
 * `unresolved` must describe the SAME reading that produced `doc`. Recording as absorbed what a
 * replay did not resolve is the one failure the "log wins" fallback cannot catch, because identity
 * and digest both match while the effect is missing.
 */
export const snapshotFrom = (
  doc: Doc, txns: readonly TxnFile[], unresolved: Unresolved, cls: RecordClass = classifyRecord(txns),
): Snapshot | null => {
  if (snapshotRefusal(unresolved) !== null) return null;
  // A RECORD THIS CANNOT FINGERPRINT IS REFUSED, NOT THROWN AT — an unsigned record has no `sig`,
  // and an unsigned record is a legitimate record. The contract is `Snapshot | null`.
  const digest = ((): string | null => {
    try { return sigDigestOf(txns); } catch { return null; }
  })();
  if (digest === null) return null;
  return {
    version: 1,
    baseJson: serialize(doc),
    absorbed: [...identitySetOf(txns)].sort(),
    digest,
    epochTips: epochTipsOf(txns, cls),
    highKey: highKeyOf(txns),
  };
};

export const buildSnapshot = (
  baseJson: string, txns: readonly TxnFile[], subject: string, opts: ReadOpts = {},
): Snapshot | null => {
  const quarantined: QuarantinedTxn[] = [];
  const skips: LoadSkip[] = [];
  const { doc, sealedAbsent } = replayRecord(baseJson, txns, subject, {
    ...opts,
    onQuarantine: (bad) => { quarantined.push(...bad); opts.onQuarantine?.(bad); },
    onSkips: (s) => { skips.push(...s); opts.onSkips?.(s); },
  });
  return snapshotFrom(doc, txns, { sealedAbsent, quarantined, skips });
};

/** Every transaction the snapshot did NOT absorb, in the order given. Set membership, never a
 *  name comparison — a filename comparison is what row 171 removed. */
export const tailOf = (snapshot: Snapshot, txns: readonly TxnFile[]): TxnFile[] => {
  const absorbed = new Set(snapshot.absorbed);
  return txns.filter((t) => !absorbed.has(txnIdentity(t.json)));
};

/** The files on disk whose identities the snapshot claims — what the reader re-digests before
 *  trusting any of it. */
export const absorbedOnDisk = (snapshot: Snapshot, txns: readonly TxnFile[]): TxnFile[] => {
  const absorbed = new Set(snapshot.absorbed);
  return txns.filter((t) => absorbed.has(txnIdentity(t.json)));
};

/**
 * A transaction that arrived late — unabsorbed, yet causally BELOW what the snapshot absorbed.
 *
 * The Store rewinds when a peer's transaction lands behind the log's head, because everything after
 * it must be re-applied in causal order. A snapshot is that log's head made durable, so the same
 * arrival invalidates it: applying the tail forward onto a base that already absorbed later work
 * would order the two wrongly and yield a document no replica would agree with.
 *
 * STRICTLY BELOW, and equality is a DEFECT rather than a tie. An unabsorbed transaction cannot
 * carry a key equal to an absorbed one: identity is unique and the Lamport clock advances per
 * transaction, so an equal key means two different transactions claim one place in the order. That
 * is not a case to pick a side in — it is refused, with both keys named, because silently choosing
 * either one would make a wrong document look like a correct one.
 *
 * Returns the offending transaction, or null when the snapshot still leads its tail.
 */
export const lateArrival = (snapshot: Snapshot, txns: readonly TxnFile[]): TxnFile | null => {
  const hi = snapshot.highKey;
  if (hi === null) return null; // nothing absorbed: no high-water mark, so nothing can be behind it
  for (const t of tailOf(snapshot, txns)) {
    const k = orderKeyOf(parseAnyTxn(t.json));
    const c = compareOrder(k, hi);
    if (c === 0) {
      throw new Error(
        `snapshot: ${txnIdentity(t.json)} is not absorbed yet carries the absorbed high key ` +
        `(seq ${k.seq}, agent ${k.agent}, counter ${k.counter}) — two transactions cannot hold one ` +
        `place in the causal order; refusing rather than choosing between them`,
      );
    }
    if (c < 0) return t;
  }
  return null;
};
