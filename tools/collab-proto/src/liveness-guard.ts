import { pidCompare, serializePositionId, type Doc, type PositionId, type Transaction } from "@zettel/model";

/**
 * REFUSE A DELETE THAT CANNOT WIN, BEFORE IT IS MINTED.
 *
 * Liveness is a last-writer-wins register compared by `pidCompare` -- agent NAME first, counter
 * only as a tiebreak (ADR 012 (d)). So a delete from a seat whose name sorts below whoever last
 * wrote a position's liveness does not merely lose a race: it can never win, at any counter, for
 * the life of the record. It is a **reachability bar**, not a race.
 *
 * That bar was silent until 2026-08-18, when a whole-block `revise` from `advisor/claude` over a
 * span `julian` had stamped lost all 227 of its deletes while every one of its inserts landed --
 * producing a block holding old and new text woven together character by character. `write-survivors.ts`
 * made that audible. This makes it *impossible*: an agent must not MINT the damage it then reports.
 *
 * The check belongs here, at the build seam, because here it is DETERMINISTIC rather than a race.
 * By the time a transaction is built, both halves of the comparison are known: the target runs'
 * current `livenessId`s, and the exact `livenessId` each op will carry. "These deletes cannot win"
 * is therefore a computable fact about the write, decided before a single id is persisted.
 *
 * Two layers, each covering what the other cannot:
 *   1. THIS -- refuse whole-write at build time, for every stamp already in the doc.
 *   2. `write-survivors.ts` -- re-read and report, for the residual TOCTOU window. A stamp that
 *      arrives between this seat's read and its write is unfixable in an append-only system with
 *      no compare-and-swap; that narrow window is exactly what a re-read receipt is for.
 *
 * NOT a policy about who *should* win, and deliberately not a fix for the ordering itself. The
 * ordering is the wrong knob: it is a naming accident either way (under a person-first seat grammar
 * `julian` sorts BELOW `julian/claude` -- a human losing to his own agent -- and `nik` outranks both),
 * so any ordering-based repair makes correctness a function of what people are called. The eventual
 * model fix is supersession by name: a delete that NAMES the stamp it supersedes wins unconditionally,
 * exactly as ADR 019 took supersession out of the mark register's popularity contest. That is a core
 * op-format change and is Julian-gated. See `docs/mark-lww-atemporality-finding.md`.
 */

/** A position a write bid to delete that its own `livenessId` cannot outrank. */
export interface BlockedDelete {
  readonly id: PositionId;
  /** The seat whose liveness claim outranks this write's. */
  readonly heldBy: string;
}

/**
 * Which seat holds `id`'s liveness register, and whether `id` is currently live.
 * `undefined` holder means nothing has ever claimed it (conceptually minus-infinity), which any
 * delete outranks -- so an unclaimed position is never blocked.
 */
const claimOf = (doc: Doc, id: PositionId): { live: boolean; holder?: PositionId } | null => {
  for (const r of doc.store.runs()) {
    const start = r.kind === "text" ? r.startId : r.id;
    const len = r.kind === "text" ? r.text.length : 1;
    if (start.agent !== id.agent) continue;
    if (id.counter < start.counter || id.counter >= start.counter + len) continue;
    return r.livenessId === undefined
      ? { live: r.deleted !== true }
      : { live: r.deleted !== true, holder: r.livenessId };
  }
  return null;
};

/**
 * Every position `txn` bids to delete that will still be LIVE afterwards because its liveness is
 * held by a claim this write cannot outrank.
 *
 * Only *live* positions count. A position already dead under a higher seat's stamp is not a
 * failure: the write wanted it gone and it is gone, so re-deleting it is satisfied, not blocked.
 * Counting those would refuse re-running a revise over a span containing anyone else's tombstones,
 * which is ordinary convergent traffic.
 */
export const blockedDeletes = (doc: Doc, txn: Transaction): BlockedDelete[] => {
  const out: BlockedDelete[] = [];
  const seen = new Set<string>();
  for (const op of txn.ops) {
    if (op.op !== "splice" || op.livenessId === undefined) continue;
    for (const id of op.deleteIds) {
      const k = `${id.agent} ${id.counter}`;
      if (seen.has(k)) continue;
      const claim = claimOf(doc, id);
      if (claim === null || !claim.live || claim.holder === undefined) continue;
      // The op's OWN id against the incumbent -- exact, not inferred from the agent name, because
      // the op carries the very `livenessId` the register write would use.
      if (pidCompare(op.livenessId, claim.holder) > 0) continue;
      seen.add(k);
      out.push({ id, heldBy: claim.holder.agent });
    }
  }
  return out;
};

/**
 * The refusal message. Names the count, the holder, and the two remedies that actually work --
 * because "this failed" without a way through is how an agent ends up hand-editing a record.
 *
 * Both remedies come straight from the comparator: a seat can always clear its OWN stamp (same
 * agent falls through to the counter, and a fresh counter is always higher), and any seat sorting
 * above the holder wins. In this repo every agent seat is namespaced and every namespace sorts
 * below the bare human seat, so in practice remedy one is the human's and remedy two is a
 * different, higher-sorting seat.
 */
export const blockedDeleteRefusal = (blocked: readonly BlockedDelete[], verb: string): string => {
  const seats = [...new Set(blocked.map((b) => b.heldBy))].sort();
  const sample = blocked.slice(0, 3).map((b) => serializePositionId(b.id)).join(", ");
  const more = blocked.length > 3 ? `, +${blocked.length - 3} more` : "";
  return (
    `zettel ${verb}: ${blocked.length} position${blocked.length === 1 ? "" : "s"} in this write carry a ` +
    `liveness stamp held by ${seats.join(", ")}, which outranks this seat. Liveness is decided by agent ` +
    "NAME, not by who wrote last, so these deletes cannot succeed at any counter -- re-running will " +
    "not help. Ask " + seats.join(" / ") + " to clear the stamp, or re-run from a seat that outranks " +
    `it. Blocked: ${sample}${more}. Nothing was written.`
  );
};
