import { classifyRecord, sigDigestOf, type TxnFile } from "@zettel/collaboration";
import type { Doc } from "@zettel/model";
import type { QuarantinedTxn, LoadSkip } from "@zettel/collaboration";
import { readDir } from "./doc-io.ts";
import { applyFrom, replayRecord, type ReadOpts, type ReadRecord } from "./read-record.ts";
import { defaultStateDir } from "./discovery.ts";
import { tailOf, absorbedOnDisk, lateArrival, snapshotFrom, type Snapshot, type Unresolved } from "./snapshot.ts";
import { readSnapshot, dropSnapshot, writeSnapshot } from "./snapshot-store.ts";

/**
 * Open a record, through a snapshot when one can be trusted and from the log when it cannot.
 *
 * THE CACHE MAY NEVER MAKE A RECORD LESS OPENABLE THAN IT WAS WITHOUT ONE. Every throw anywhere on
 * the snapshot path — unsealing it, digesting it, `lateArrival`, applying the tail — is caught here
 * and answered the same way: drop the snapshot, replay the whole log, and say why in words. A
 * snapshot is a derived cache; the one thing it must never do is turn a readable record into an
 * error.
 */

export interface Opened extends ReadRecord {
  /** Which PATH ran, not merely whether the answer was right. A fallback test that cannot tell the
   *  two apart passes when the snapshot is silently never used — which would hide the whole feature
   *  failing closed. */
  readonly usedSnapshot: boolean;
  /** Why the snapshot was not used, in a sentence. `null` when it was. */
  readonly reason: string | null;
}

/**
 * TWO KINDS OF THROW, AND THE REASON MUST TELL THEM APART.
 *
 * Most name a defect in the CACHE — stale, corrupt, unreadable — and the right response is silent
 * repair: drop it and rebuild on the next write. Two do not:
 *
 *   - **Authentication.** A snapshot whose ciphertext fails its GCM tag is not stale, it is wrong:
 *     sealed under a different name, or tampered with. `unsealContent` throws there rather than
 *     returning nothing (the plan said "decrypts to nothing, silently"; it does not — audit row 3),
 *     and this is the reader that catches it. Dropping is still right, but the reason says
 *     authentication so a repeat is read as an attack or a bug, not as ordinary churn.
 *   - **A counter collision.** `lateArrival`'s equality throw names a defect in the LOG, not the
 *     cache: two transactions from one agent at one seq and one start counter, the shape the reload
 *     fix closed (`store.ts:75-79`). Dropping the snapshot does not fix it and rebuilding meets it
 *     again — worse, the full replay does NOT complain, because `insertSorted` replaces only an
 *     empty sealed placeholder at an equal key and otherwise splices both in, ordered by arrival
 *     (`store.ts:291-303`). So this reason is the only place a reader will ever hear about it, and
 *     it must be a sentence that gets the record FILED rather than the read RETRIED.
 */
const reasonFor = (err: unknown, where: string): string => {
  const text = err instanceof Error ? err.message : String(err);
  if (/authenticate|auth tag|unsupported state/i.test(text)) {
    return `the snapshot failed AUTHENTICATION while ${where}: its ciphertext does not verify under `
      + `this record's key and name, so it was sealed differently or altered. Dropped; the log was `
      + `read in full. A repeat is a defect, not staleness (${text})`;
  }
  if (/one place in the causal order|carries the absorbed high key/i.test(text)) {
    return `two transactions share a causal key; the record's LOG has a counter collision. This is `
      + `not a cache fault — dropping and rebuilding will meet it again, and a full replay accepts `
      + `both silently. File the record (${text})`;
  }
  return `the snapshot could not be used while ${where}, so the log was read in full (${text})`;
};

/** Every claim the snapshot makes, checked against disk. `null` when all of them hold.
 *
 *  CHEAPEST FIRST, AND ALL THREE MUST PASS. High key, then absorbed-set membership, then digest —
 *  each one alone is enough to drop, and `open-record.test.ts` proves that separately for each, so
 *  no later check can be silently carrying an earlier one. */
const disagreement = (snap: Snapshot, txns: readonly TxnFile[]): string | null => {
  // 1. HIGH KEY. A transaction that arrived causally below what the snapshot absorbed rewinds it:
  //    applying the tail forward onto a base that already absorbed later work orders the two
  //    wrongly. Throws on equality, which `reasonFor` turns into the collision sentence above.
  const late = lateArrival(snap, txns);
  if (late !== null) {
    return `a transaction arrived below the snapshot's high-water mark (${late.name}), so the `
      + `snapshot's base already absorbed work that must be re-applied after it`;
  }
  // 2. MEMBERSHIP. The snapshot names identities that are no longer on disk.
  const claimed = absorbedOnDisk(snap, txns);
  if (claimed.length !== snap.absorbed.length) {
    return `the snapshot claims ${snap.absorbed.length} absorbed transaction(s) but only `
      + `${claimed.length} are on disk`;
  }
  // 3. DIGEST. The identities match and the bytes do not — the log wins. Identity alone can never
  //    see this: a file whose content changed while its `{agent, range}` did not looks absorbed.
  if (sigDigestOf(claimed) !== snap.digest) {
    return "the absorbed transactions' signatures no longer fingerprint to the snapshot's digest; "
      + "a file's bytes changed while its identity did not";
  }
  return null;
};

/**
 * Rebuild the snapshot after an open whose TAIL exceeded this many transactions.
 *
 * MEASURED, not chosen. N is `rebuildCost / perTransactionApplyCost`, and both were fitted by
 * least squares over tail lengths {0,16,32,64,128,256} on the real records (2026-09-25, R² in
 * brackets):
 *
 *     Guru Board        2955 txns   rebuild 63.5ms   0.291 ms/txn   N=219  [0.972]
 *     Colophon Roadmap  2145 txns   rebuild 12.6ms   0.082 ms/txn   N=154  [0.982]
 *     meki              1654 txns   rebuild 81.8ms   0.757 ms/txn   N=109  [0.986]
 *     Nik demo           200 txns   rebuild  1.4ms   0.062 ms/txn   N=24   [0.997]
 *     Rafyo board        316 txns   rebuild  2.5ms   0.132 ms/txn   N=19   [0.844]
 *
 * So the true N is per-record and spans 19..219. 128 sits inside the band the LARGE records set,
 * which is where the choice matters: rebuilding early on a big record adds its full rebuild cost
 * to an open (63.5ms on a 609ms open), while rebuilding late on a small one costs a few
 * milliseconds of apply on an open already under 70ms. The error is asymmetric, so the constant
 * leans late.
 *
 * Do not "tidy" this to a round guess. A first attempt estimated the slope from two points and
 * produced a NEGATIVE marginal cost on Colophon Roadmap (64 transactions apparently cheaper than
 * 8) and N=2122 on Guru Board: both points were dominated by the fixed cost of deserializing the
 * snapshot base, so their difference was noise. Re-measure with a fit, or leave it alone.
 */
export const REBUILD_AFTER = 128;

export interface OpenOpts extends ReadOpts {
  /**
   * Where the snapshot cache lives. Defaults to `defaultStateDir()` — machine-local process
   * state, the directory whose own note says such facts "never belong in a document's append-only
   * transaction history", which is exactly what a derived, deletable cache is.
   */
  readonly stateRoot?: string;
  /**
   * Override `REBUILD_AFTER` for this open.
   *
   * Exists so the trigger can be PROVEN to fire. Every fixture in this repo is shorter than 128
   * transactions, so without this the only tests possible are "it did not fire", which is the
   * shape of a test that passes while the mechanism is broken. A host may also tune it.
   */
  readonly rebuildAfter?: number;
}

/**
 * A DROP-IN FOR `readRecord`, which is why it returns the same shape plus two fields. Migrating a
 * caller is one word; anything more and the sites that matter would not have been migrated.
 */
export const openRecord = (recordDir: string, opts: OpenOpts = {}): Opened => {
  const stateRoot = opts.stateRoot ?? defaultStateDir();
  const { baseJson, txns } = readDir(recordDir);

  // ONE CLASSIFICATION, THREADED, and declared before every closure that captures it.
  //
  // It verifies the whole signature chain and is the single most expensive thing an open does —
  // 316ms of Guru Board's 1176ms. A snapshot shortens application and never validation, so this is
  // paid either way; what must not happen is paying it more than once, which is what made the
  // snapshot path SLOWER than the replay it replaced.
  //
  // It sits above `rebuildIfWorthIt` and `full` rather than between them because both capture it:
  // below them it is still correct, since neither runs before this line, but only by accident of
  // call order — move one call earlier and it throws `Cannot access 'cls' before initialization`
  // at runtime, with nothing at compile time to say so.
  const cls = classifyRecord(txns);

  // Everything this reading could not resolve, gathered so the rebuild below can refuse to record
  // as absorbed what was never applied. The caller's own handlers still fire: this observes, it
  // does not intercept.
  const quarantined: QuarantinedTxn[] = [];
  const skips: LoadSkip[] = [];
  const watched: ReadOpts = {
    ...opts,
    onQuarantine: (bad) => { quarantined.push(...bad); opts.onQuarantine?.(bad); },
    onSkips: (s) => { skips.push(...s); opts.onSkips?.(s); },
  };

  /**
   * Write a fresh snapshot when the tail this open had to apply was long enough to be worth not
   * applying again. Never throws and never changes what this function returns: a cache that
   * cannot be written is a slower next open, never a failed read.
   */
  const rebuildIfWorthIt = (doc: Doc, tailLength: number, unresolved: Unresolved): void => {
    if (tailLength <= (opts.rebuildAfter ?? REBUILD_AFTER)) return;
    try {
      const fresh = snapshotFrom(doc, txns, unresolved, cls);
      if (fresh !== null) writeSnapshot(recordDir, stateRoot, fresh, txns, opts);
    } catch { /* the cache is optional; the reading already succeeded */ }
  };
  const full = (reason: string | null): Opened => {
    // `applyFrom` with the WHOLE log as both chain and apply-set -- which is precisely what
    // `replayRecord` does, except that `replayRecord` computes its own classification. Calling it
    // here folded the chain a SECOND time on every cache miss: 22% slower than plain `readRecord`
    // across a 38-record sweep, measured, which is the opposite of the point.
    const { doc, sealedAbsent } = applyFrom(baseJson, txns, cls, txns, recordDir, watched);
    // THE COLD START, and the case that pays for the feature: the tail is the whole log.
    rebuildIfWorthIt(doc, txns.length, { sealedAbsent, quarantined, skips });
    return { doc, txns, baseJson, cls, sealedAbsent, usedSnapshot: false, reason };
  };
  const drop = (reason: string): Opened => { dropSnapshot(recordDir, stateRoot); return full(reason); };

  let snap: Snapshot | null;
  try {
    snap = readSnapshot(recordDir, stateRoot, txns, cls, opts);
  } catch (err) {
    return drop(reasonFor(err, "reading the snapshot"));
  }
  if (snap === null) return full("no usable snapshot for this record");

  try {
    const no = disagreement(snap, txns);
    if (no !== null) return drop(no);
  } catch (err) {
    return drop(reasonFor(err, "checking the snapshot against the log"));
  }

  try {
    // VALIDATE OVER THE LOG, APPLY THE TAIL. `replayRecord(snap.baseJson, tail, ...)` would
    // classify the TAIL, find no founding self-grant and withhold every transaction — and it does
    // so WITHOUT THROWING, so the catch below would never fire and this would return a WRONG
    // document under `usedSnapshot: true`. That is the one failure this design must not have, and
    // it is why `applyFrom` takes the classification separately (`read-record.ts:100-126`).
    //
    // `cls` is the ONE computed at the top of this function. A `const cls = classifyRecord(txns)`
    // here shadows it perfectly legally, type-checks, passes every test, and costs a second full
    // chain verification — 317ms of Guru Board's 910ms. It was there until a phase measurement
    // refused to add up: the steps summed to 586ms and the function took 910ms.
    // `true`: a snapshot's base is plaintext by construction, on a sealed record too.
    const tail = tailOf(snap, txns);
    const { doc, sealedAbsent } = applyFrom(snap.baseJson, tail, cls, txns, recordDir, watched, true);
    // A SNAPSHOT THAT KEEPS BEING USED STILL GOES STALE. Without this the tail grows without
    // bound, because a usable snapshot means the full-replay path never runs again.
    rebuildIfWorthIt(doc, tail.length, { sealedAbsent, quarantined, skips });
    // `sealedAbsent` covers the TAIL only, and that is complete rather than partial: a snapshot is
    // built only from a reading with no absences at all (`snapshotRefusal`), so the absorbed
    // portion had none by construction.
    return { doc, txns, baseJson, cls, sealedAbsent, usedSnapshot: true, reason: null };
  } catch (err) {
    return drop(reasonFor(err, "applying the tail"));
  }
};
