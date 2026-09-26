import { classifyRecord, orderKeyOf, parseAnyTxn, type RecordClass, type TxnFile } from "@zettel/collaboration";
import { compareOrder } from "@zettel/editor-core";
import { readDir } from "../../src/doc-io.ts";
import type { ReadOpts } from "../../src/read-record.ts";

/**
 * READING A FIXTURE THE WAY A READER READS A RECORD.
 *
 * Two mistakes this module exists to make unavailable. Both were made while writing
 * `snapshot-store.test.ts`, and both produced failures that looked like defects in the code under
 * test:
 *
 *   - **Do not unseal before handing bytes to a replay.** `replayRecord` takes the record's
 *     ON-DISK bytes — ciphertext and all — plus `keysRoot`, and builds the unsealer itself, "because
 *     then the unsealer would be built in two places" (`read-record.ts:69`). Pre-unsealing with
 *     `viewsOf` and passing the result quarantines EVERY transaction: 12 of 12 on the sealed
 *     fixture, with `sealedAbsent` at zero, so the refusal names quarantine and says nothing about
 *     keys. `readDir` is therefore correct for every regime, and the only thing a sealed record
 *     additionally needs is `opts.keysRoot`.
 *   - **`txns.slice(0, n)` is a FILENAME prefix, not a causal one.** `readDir` returns filename
 *     order and the fixtures deliberately land a transaction out of causal order, so the two really
 *     differ. A filename prefix is what `buildSnapshot` refuses — and on a sealed record it fails
 *     one step earlier and more confusingly, because a prefix missing the founding self-grant
 *     classifies as unsealed, so nothing unseals the base and `deserialize` reports
 *     `unsupported doc format version undefined`.
 */

/**
 * A fixture's on-disk bytes, its classification, and the options that open it.
 *
 * `cls` is here because the read path takes it as an argument now: `classifyRecord` verifies the
 * whole signature chain and is the most expensive thing an open does, so it is computed once and
 * threaded. A test that computes its own second one is measuring a program the product does not
 * run.
 */
export const reading = (fx: { dir: string; keysRoot: string }): {
  baseJson: string; txns: readonly TxnFile[]; cls: RecordClass; opts: ReadOpts;
} => {
  const { baseJson, txns } = readDir(fx.dir);
  return { baseJson, txns, cls: classifyRecord(txns), opts: { keysRoot: fx.keysRoot } };
};

/** The first `n` transactions in CAUSAL order — a prefix a snapshot may legitimately absorb. */
export const causalPrefix = (txns: readonly TxnFile[], n: number): TxnFile[] =>
  [...txns]
    .sort((a, b) => compareOrder(orderKeyOf(parseAnyTxn(a.json)), orderKeyOf(parseAnyTxn(b.json))))
    .slice(0, n);

/** The first `n` in FILENAME order — what a careless slice gives, and what must be refused. */
export const nameOrderPrefix = (txns: readonly TxnFile[], n: number): TxnFile[] =>
  [...txns].sort((a, b) => a.name.localeCompare(b.name)).slice(0, n);
