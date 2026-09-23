// A CHANGE SET IS A SET OF WRITES, and a write's identity is the one the record already carries:
// an agent plus the counter range that batch consumed -- `julian.695-705.json`, the `{agent,
// range}` of its envelope (packages/collaboration/src/txn-io.ts:43). That range is the
// authoritative ledger of EVERY counter the batch spent -- runs, markOps, livenessIds, island
// seats alike (txn-io.ts:140-144) -- so membership of a PositionId is two integer comparisons,
// and no doc walk is needed to decide whether a position belongs to a write.
//
// Structural on purpose: this package depends on `@zettel/model` and nothing else, so the type
// lives here and the txn-filename parsing stays with the callers that own filenames.
import type { PositionId } from "@zettel/model";

/** One write: every counter in `[from, to]`, inclusive at both ends, minted by `agent`. */
export interface WriteRange {
  readonly agent: string;
  readonly from: number;
  readonly to: number;
}

export interface ChangeSet { readonly writes: readonly WriteRange[] }

/**
 * A membership test over a change set: O(log k) per call, k = writes by that agent.
 *
 * Built ONCE per change set (sorted and merged up front) because a reading calls it per run --
 * twice per run, for the run's own id and for its livenessId -- and a linear scan per call would
 * make the reading O(runs x writes), worst on exactly the records that have the most history.
 */
export const membershipOf = (changes: ChangeSet): ((id: PositionId) => boolean) => {
  const byAgent = new Map<string, { from: number; to: number }[]>();
  for (const w of changes.writes) {
    const list = byAgent.get(w.agent) ?? [];
    list.push({ from: w.from, to: w.to });
    byAgent.set(w.agent, list);
  }
  for (const [agent, list] of byAgent) {
    list.sort((a, b) => a.from - b.from);
    const merged: { from: number; to: number }[] = [];
    for (const r of list) {
      const last = merged[merged.length - 1];
      // `r.from <= last.to + 1` merges ADJACENT ranges too (…19 then 20…): counters are integers,
      // so there is no position between them at which the two answers could differ. A genuine
      // GAP is not merged -- that would report writes nobody named.
      if (last && r.from <= last.to + 1) last.to = Math.max(last.to, r.to);
      else merged.push({ from: r.from, to: r.to });
    }
    byAgent.set(agent, merged);
  }
  return (id) => {
    const list = byAgent.get(id.agent);
    if (list === undefined) return false;
    let lo = 0, hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, r = list[mid]!;
      if (id.counter < r.from) hi = mid - 1;
      else if (id.counter > r.to) lo = mid + 1;
      else return true;
    }
    return false;
  };
};

/** A stable key for memoizing a reading on its change set. Order-independent by construction. */
export const serializeChangeSet = (changes: ChangeSet): string =>
  changes.writes.map((w) => `${w.agent}:${w.from}-${w.to}`).sort().join(",");
