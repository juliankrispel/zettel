import type { Doc } from "./doc.js";
import { clockOf } from "./ids.js";
import { getIslandModel } from "./island-registry.js";
import type { Op } from "./ops.js";
import type { IslandRun, Run } from "./runs.js";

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

const walkRun = (run: Run): number =>
  run.kind === "island" ? walkIsland(run) : clockOf(run.livenessId);

const walk = (doc: Doc): number => {
  let high = 0;
  for (const run of doc.store.runs()) high = Math.max(high, walkRun(run));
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

// The highest clock in content a transaction's ops insert (inserted runs, recursively through
// island props and slots, and each filed island): bounded by the transaction, never the document.
const insertedHigh = (ops: readonly Op[]): number => {
  let high = 0;
  for (const op of ops) {
    if (op.op === "splice") for (const run of op.insert?.content ?? []) high = Math.max(high, walkRun(run));
    else if (op.op === "island-file") high = Math.max(high, walkIsland(op.island));
  }
  return high;
};

// Called by `apply`: if `before`'s value is already known, `after`'s is the max of it, the
// transaction's clock and the clocks of content its ops insert; no walk of the document.
export const carryHighClock = (before: Doc, after: Doc, clock: number, ops: readonly Op[]): void => {
  if (after === before) return;
  const known = memo.get(before);
  if (known === undefined) return;
  memo.set(after, Math.max(known, clock, insertedHigh(ops)));
};
