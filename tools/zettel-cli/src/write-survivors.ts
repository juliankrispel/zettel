import { isDeleted, serializePositionId, type Doc, type PositionId } from "@zettel/model";
import { txnFromJson } from "../../collab-proto/src/txn-io.ts";
import type { TxnFile } from "../../collab-proto/src/doc-dir.ts";

/**
 * What a deleting write door says about the world AFTER its write.
 *
 * A delete is not an instruction, it is a BID. Liveness is a last-writer-wins register keyed by
 * `pidCompare`, which compares agent name first and counter only as a tiebreak (ADR 012 (d)), so a
 * delete takes effect only when its seat outranks whichever seat last wrote that position's
 * liveness. A seat whose name sorts below the incumbent's loses -- not for a moment, but for the
 * life of the record: no counter it can ever mint changes the comparison.
 *
 * Until now every deleting door reported its INTENT. `revise` printed `replaced:` followed by the
 * text it had read before writing, which is a true statement about what it asked for and silent
 * about what happened. In the field that silence read as success: on 2026-08-18 a whole-block
 * revise of `docs/threads-leave-the-sequence.zettel` lost all 227 of its deletes while every one of
 * its inserts landed, printed a clean `replaced:`, and left the block holding old and new text
 * woven together. The follow-up `remove` lost 632 of its 838 positions and said nothing either, so
 * the block that two receipts called gone is still in the reading.
 *
 * This is the same shape as `mark --set`'s `now holds:` line and exists for the same reason: an
 * append-only record has no compare-and-swap, so the only honest receipt is to look again.
 *
 * Deliberately mechanism-level rather than text-level. Comparing the block's rendered text against
 * the requested text would catch the whole-block case and miss the structural one, where the
 * marker's own delete can lose and leave the OLD block intact beside a newly inserted copy. Asking
 * "is every position I bid to delete actually dead?" covers both, and every future door too.
 */

/** A position the write asked to delete that is still live, and the seat whose claim outranks. */
export interface Survivor {
  readonly id: PositionId;
  /** The seat holding the position's liveness register, or null if nothing claims it. */
  readonly heldBy: string | null;
}

const key = (p: PositionId): string => `${p.agent} ${p.counter}`;

/** Every position id the transaction bid to delete, de-duplicated, in the order it named them. */
export const deleteBids = (file: TxnFile): PositionId[] => {
  const env = txnFromJson(file.json);
  const seen = new Set<string>();
  const out: PositionId[] = [];
  for (const op of env.ops as readonly { deleteIds?: readonly PositionId[] }[])
    for (const id of op.deleteIds ?? [])
      if (!seen.has(key(id))) { seen.add(key(id)); out.push(id); }
  return out;
};

/**
 * Which seat currently holds `id`'s liveness register. Null when nothing has ever claimed it --
 * an absent `livenessId` is minus-infinity, not a seat, and "held by nobody" is the true report.
 */
const holderOf = (doc: Doc, id: PositionId): string | null => {
  for (const r of doc.store.runs()) {
    const start = r.kind === "text" ? r.startId : r.id;
    const len = r.kind === "text" ? r.text.length : 1;
    if (start.agent !== id.agent) continue;
    if (id.counter < start.counter || id.counter >= start.counter + len) continue;
    return r.livenessId?.agent ?? null;
  }
  return null;
};

/** The positions this write bid to delete that are STILL LIVE in `doc`. Empty means the write took. */
export const survivorsOf = (doc: Doc, file: TxnFile): Survivor[] =>
  deleteBids(file)
    .filter((id) => !isDeleted(doc, id))
    .map((id) => ({ id, heldBy: holderOf(doc, id) }));

/**
 * The receipt lines. Empty when nothing survived, so a clean write stays quiet and the lines
 * themselves are the signal -- pure, so a test drives the claim rather than the plumbing around it.
 *
 * `bid` is the number of positions the write asked to delete, carried in rather than recomputed so
 * the ratio in the message is the door's own arithmetic and cannot drift from it.
 */
export const survivorLines = (survivors: readonly Survivor[], bid: number, verb: string): string[] => {
  if (survivors.length === 0) return [];
  const seats = [...new Set(survivors.map((s) => s.heldBy ?? "(unclaimed)"))].sort();
  const sample = survivors.slice(0, 3).map((s) => serializePositionId(s.id)).join(", ");
  return [
    `NOT REMOVED: ${survivors.length} of ${bid} position${bid === 1 ? "" : "s"} this ${verb} tried to ` +
    "delete are still live, so the old text is still in the reading.",
    `  Their liveness is held by: ${seats.join(", ")} -- and liveness is decided by agent NAME, not`,
    "  by who wrote last, so a seat sorting below the holder cannot delete them at any counter.",
    `  Still live: ${sample}${survivors.length > 3 ? `, +${survivors.length - 3} more` : ""}`,
    "  Re-read the block before trusting it. Repair needs a seat that outranks the holder.",
  ];
};
