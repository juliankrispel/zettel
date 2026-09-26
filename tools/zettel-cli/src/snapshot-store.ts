import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { classifyRecord, epochsOf, sealBase, type RecordClass, type TxnFile } from "@zettel/collaboration";
import { heldEpochsFor, seatsWithKeys } from "./epoch-keys.ts";
import type { Snapshot } from "./snapshot.ts";
import { unsealerOver, type ReadOpts } from "./read-record.ts";

/**
 * Where a snapshot lives, and under whose regime.
 *
 * A snapshot is a DERIVED CACHE beside a record, never inside one. Nothing in `txns/` is touched,
 * and if the cache and the log ever disagree the log is right and the cache is deleted.
 */

/** The snapshot file's version, bumped when its on-disk shape changes. A file naming any other
 *  version is ignored rather than migrated: rebuilding costs one open. */
const STORE_VERSION = 1 as const;

/**
 * OUTSIDE THE RECORD DIRECTORY, ALWAYS.
 *
 * A snapshot must never appear in `txns/`, in the record folder, in an export, or in git — it is
 * not part of the record and a reader that met one there would have to decide whether to trust it.
 * The path is keyed by a hash of the record's RESOLVED directory, so two records with the same
 * basename in different roots cannot collide, and nothing a record is named can escape `stateRoot`
 * by traversal.
 */
export const snapshotPathFor = (recordDir: string, stateRoot: string): string => {
  const key = createHash("sha256").update(resolve(recordDir)).digest("hex").slice(0, 32);
  return join(stateRoot, "snapshots", `${key}.json`);
};

/** The record's epoch tips, sorted, or null when it has no fold (unsigned). */
const tipsOf = (cls: RecordClass, txns: readonly TxnFile[]): readonly string[] | null => {
  if (cls.kind !== "signed") return null;
  return [...epochsOf(cls, txns).tips].sort();
};

/**
 * The epoch key this reader holds for `epoch`, or null.
 *
 * Built from the package's own seat discovery rather than a second one: `seatsWithKeys` decides
 * which seats this keystore can speak for, and `heldEpochsFor` folds each seat's ring. A private
 * re-implementation of either is the shape that has already cost this repo four copies of the
 * replay comparator and three of `fromCounter`.
 */
const keyForEpoch = (
  txns: readonly TxnFile[], epoch: string, opts: ReadOpts,
): Buffer | null => {
  const cls = classifyRecord(txns);
  if (cls.kind !== "signed" || cls.regime !== "sealed" || cls.salt === null) return null;
  if (opts.keysRoot === undefined) return null;
  const warn = opts.warn ?? (() => {});
  for (const seat of seatsWithKeys(cls, opts.keysRoot)) {
    const key = heldEpochsFor(txns, seat, opts.keysRoot, warn).get(epoch);
    if (key !== undefined) return key;
  }
  return null;
};

/** What is written to disk: the snapshot, with its base possibly sealed. */
interface StoredSnapshot {
  readonly store: typeof STORE_VERSION;
  readonly snapshot: Omit<Snapshot, "baseJson">;
  /** Plaintext for a clear record; a `SealedBase` envelope for a sealed one. */
  readonly base: string;
  readonly sealed: boolean;
}

/**
 * Write a snapshot beside the record, under the record's own regime.
 *
 * THE SEAL IS BOUND TO THE FILENAME, NOT THE PATH — and the way this file honours that is by
 * calling `sealBase`, which takes no filename at all: it hardcodes `BASE_FILE_NAME` internally
 * (`seal.ts:148`), as does `unsealBase` (`seal.ts:160`). So the mistake the plan warned about —
 * sealing under the snapshot's own path, which puts a different string into both the HKDF key
 * derivation and the GCM additional data — is UNCONSTRUCTIBLE here rather than merely avoided.
 *
 * It is worth being explicit about why, because the tempting "improvement" is to reach for
 * `sealContent` and pass the path: that compiles, writes a file, and then fails authentication on
 * every read (`Unsupported state or unable to authenticate data`). `snapshot-store.test.ts`'s
 * tripwire asserts exactly that throw, so a refactor which "corrects" the name to match the path
 * fails a test instead of breaking every sealed record's open.
 */
export const writeSnapshot = (
  recordDir: string,
  stateRoot: string,
  snapshot: Snapshot,
  txns: readonly TxnFile[],
  opts: ReadOpts = {},
): void => {
  const cls = classifyRecord(txns);
  const sealed = cls.kind === "signed" && cls.regime === "sealed";
  const { baseJson, ...rest } = snapshot;
  let base = baseJson;
  if (sealed) {
    const tips = snapshot.epochTips ?? [];
    const epoch = tips[tips.length - 1];
    const salt = cls.kind === "signed" ? cls.salt : null;
    const epochKey = epoch === undefined ? null : keyForEpoch(txns, epoch, opts);
    // NO KEY, NO FILE. Writing a sealed record's state in the clear because this reader could not
    // seal it would put a plaintext copy of end-to-end encrypted content on disk — the one outcome
    // sealing exists to prevent. A snapshot is optional; a leak is not recoverable.
    if (epochKey === null || salt === null || epoch === undefined) return;
    base = sealBase({ epochKey, recordSalt: salt, epochName: epoch, baseJson });
  }
  const path = snapshotPathFor(recordDir, stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const stored: StoredSnapshot = { store: STORE_VERSION, snapshot: rest, base, sealed };
  // ATOMIC: temp file, then rename. Reads trigger writes now (the rebuild trigger), so two opens
  // of the same record can land here at once. `rename` within a directory is atomic on every
  // platform this runs on, so a concurrent reader sees either the old file or the new one and
  // never a half-written one — which would parse as rubbish, and be answered by a full replay,
  // but only after the reader had already decided to trust it. The unique suffix keeps the two
  // writers from sharing a temp path; both snapshots are correct, so whichever lands last wins.
  const temp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(stored), { encoding: "utf8", mode: 0o600 });
    renameSync(temp, path);
  } catch (err) {
    try { rmSync(temp, { force: true }); } catch { /* nothing to clean up */ }
    throw err;
  }
};

/**
 * Read the snapshot beside this record, or null.
 *
 * Null for every reason a cache can be untrustworthy: absent, unparseable, a store version this
 * build does not know, or a record whose epoch tips have moved since it was written. Never a throw
 * for those — they are ordinary and the answer is a full replay. A throw from `unsealBase` IS
 * allowed to propagate: it means the ciphertext failed authentication, which is a defect rather
 * than a staleness, and the reader above catches it, drops the file and says so.
 */
export const readSnapshot = (
  recordDir: string,
  stateRoot: string,
  txns: readonly TxnFile[],
  /**
   * The classification, computed ONCE by the caller.
   *
   * `classifyRecord` verifies the whole signature chain: 335ms on a 2955-transaction record,
   * measured 2026-09-25. This function used to compute two of its own -- one in `tipsOf`, one
   * inside `unsealerOver` -- and `openRecord` a third, so opening through a snapshot cost THREE
   * full chain verifications and came out SLOWER than the full replay it was meant to shorten
   * (0.9x on Guru Board, 0.5-0.7x on four others). Validation is the floor a snapshot cannot
   * lower; paying it three times is the part that was never necessary.
   */
  cls: RecordClass,
  opts: ReadOpts = {},
): Snapshot | null => {
  let stored: StoredSnapshot;
  try {
    stored = JSON.parse(readFileSync(snapshotPathFor(recordDir, stateRoot), "utf8")) as StoredSnapshot;
  } catch {
    return null; // absent or unparseable: ordinary, and a full replay is the answer
  }
  if (stored?.store !== STORE_VERSION) return null;

  // AN EPOCH CHANGE RETIRES THE SNAPSHOT. A revoke mints a new epoch, so this is what stops a
  // snapshot built before a revocation from outliving it.
  const now = tipsOf(cls, txns);
  const then = stored.snapshot.epochTips ?? null;
  if (JSON.stringify(now) !== JSON.stringify(then)) return null;

  let baseJson = stored.base;
  if (stored.sealed) {
    if (opts.keysRoot === undefined) return null;
    // THE RECORD'S OWN UNSEALER, BUILT WHERE EVERY UNSEALER IS BUILT. `read-record.ts` is the one
    // construction site and `read-record.test.ts` enforces it; this file was a second one until
    // that gate caught it. Its two outcomes are already the two this wants: `null` when the ring
    // holds no key for that epoch (not ours to read — ordinary, fall back), and a THROW on an
    // authentication failure (a defect — let the reader above drop the file and say so).
    const unsealer = unsealerOver(cls, txns, opts.keysRoot, opts.warn);
    const plain = unsealer === null ? null : unsealer.unsealBase(stored.base);
    if (plain === null) return null;
    baseJson = plain;
  }
  return { ...stored.snapshot, baseJson } as Snapshot;
};

/** Remove the snapshot beside this record. Never throws: dropping a cache that is already gone is
 *  the same outcome as dropping one that is there. */
export const dropSnapshot = (recordDir: string, stateRoot: string): void => {
  try { rmSync(snapshotPathFor(recordDir, stateRoot), { force: true }); } catch { /* already gone */ }
};
