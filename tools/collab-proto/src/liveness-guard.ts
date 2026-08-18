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

const key = (p: PositionId): string => `${p.agent} ${p.counter}`;

interface Claim { readonly live: boolean; readonly holder?: PositionId }

/**
 * Liveness claims for exactly the positions in `wanted`, in ONE pass over the runs.
 *
 * Deliberately not a per-id lookup. The obvious shape -- walk the runs once per deleted id -- is
 * O(deletes x runs), which is unnoticeable for a CLI door writing once but is the wrong cost on
 * the editor's keystroke path, where this now runs on every commit: a paste-delete of 800
 * positions against a 1200-run document would do ~1M run visits per keypress. Collecting the
 * wanted ids first and scanning once makes it O(positions), independent of how much is deleted.
 *
 * A position absent from the result was never in the doc at all. An entry with no `holder` has
 * never had its liveness written (conceptually minus-infinity), which any delete outranks.
 */
const claimsFor = (doc: Doc, wanted: ReadonlySet<string>): Map<string, Claim> => {
  const out = new Map<string, Claim>();
  if (wanted.size === 0) return out;
  for (const r of doc.store.runs()) {
    const start = r.kind === "text" ? r.startId : r.id;
    const len = r.kind === "text" ? r.text.length : 1;
    for (let i = 0; i < len; i++) {
      const k = `${start.agent} ${start.counter + i}`;
      if (!wanted.has(k) || out.has(k)) continue;
      out.set(k, r.livenessId === undefined
        ? { live: r.deleted !== true }
        : { live: r.deleted !== true, holder: r.livenessId });
    }
    if (out.size === wanted.size) break; // every wanted position resolved; the rest cannot help
  }
  return out;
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
  const wanted = new Set<string>();
  for (const op of txn.ops) {
    if (op.op !== "splice" || op.livenessId === undefined) continue;
    for (const id of op.deleteIds) wanted.add(key(id));
  }
  const claims = claimsFor(doc, wanted);
  const out: BlockedDelete[] = [];
  const seen = new Set<string>();
  for (const op of txn.ops) {
    if (op.op !== "splice" || op.livenessId === undefined) continue;
    for (const id of op.deleteIds) {
      const k = key(id);
      if (seen.has(k)) continue;
      const claim = claims.get(k);
      if (claim === undefined || !claim.live || claim.holder === undefined) continue;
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
 * The same predicate, read AFTER a transaction has been integrated: the deletes that did not take.
 *
 * Identical arithmetic, different tense, and both readings are true of one function -- before the
 * write it says "these cannot win", after it says "these did not". The editor needs the second
 * because it cannot use the first: `commitLocal` hands over an already-built transaction on the
 * keystroke path, where a refusal would abort a keypress and lose typing. So the browser gets an
 * ORACLE instead of a guard -- it does not block the edit, it announces that the record now holds
 * something other than what was typed. Same two-layer shape as the CLI, minus the refusal that
 * typing cannot afford.
 */
export const lostDeletes = blockedDeletes;

/** One line for a reader, not a diagnostic: what happened, whose stamp, and what to do. */
export const lostDeleteNotice = (lost: readonly BlockedDelete[]): { label: string; detail: string } => {
  const seats = [...new Set(lost.map((b) => b.heldBy))].sort();
  return {
    label: "not removed",
    detail:
      `${lost.length} character${lost.length === 1 ? "" : "s"} you deleted ${lost.length === 1 ? "is" : "are"} ` +
      `still in the record: ${seats.join(", ")} ${seats.length === 1 ? "holds" : "hold"} ${lost.length === 1 ? "it" : "them"} ` +
      "and this seat cannot remove them. What you typed was added, so the text you see may now mix " +
      `both versions. Reload to see what the record actually holds, and ask ${seats.join(" / ")} to remove the rest.`,
  };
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
