import type { Doc } from "./doc.js";
import { clockOf } from "./ids.js";
import { getIslandModel } from "./island-registry.js";
import type { IslandRun } from "./runs.js";

// The highest Lamport clock a document contains: over every run's liveness stamp (tombstones
// included), every mark op's id, every id a registered island's `idsInProps` returns, and every
// slot of every placed and unplaced island, recursively. An editor engine mints its next write
// above this. A clockless document is 0.
//
// A deliberate whole-document walk, memoized per Doc value; `apply` carries the memo forward so
// the walk is paid once, not once per transaction.
const memo = new WeakMap<Doc, number>();

const walkIsland = (isl: IslandRun): number => {
  let high = clockOf(isl.livenessId);
  const ids = getIslandModel(isl.islandType)?.idsInProps?.(isl.props) ?? [];
  for (const id of ids) high = Math.max(high, clockOf(id));
  for (const slot of Object.values(isl.slots)) high = Math.max(high, walk(slot));
  return high;
};

const walk = (doc: Doc): number => {
  let high = 0;
  for (const run of doc.store.runs()) {
    high = Math.max(high, clockOf(run.livenessId));
    if (run.kind === "island") high = Math.max(high, walkIsland(run));
  }
  for (const op of doc.markOps) high = Math.max(high, clockOf(op.id));
  for (const isl of doc.unplaced.values()) high = Math.max(high, walkIsland(isl));
  return high;
};

export const highClock = (doc: Doc): number => {
  const known = memo.get(doc);
  if (known !== undefined) return known;
  const high = walk(doc);
  memo.set(doc, high);
  return high;
};

// Called by `apply`: if `before`'s value is already known, `after`'s is max(known, clock) with no walk.
export const carryHighClock = (before: Doc, after: Doc, clock: number): void => {
  if (after === before) return;
  const known = memo.get(before);
  if (known === undefined) return;
  memo.set(after, Math.max(known, clock));
};
