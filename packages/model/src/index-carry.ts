import type { Doc } from "./doc.js";
import type { Op } from "./ops.js";
import type { IndexState } from "./reading-index.js";

// The reading index (reading.ts) a document was read with, carried to the document each `apply`
// makes from it when the op cannot change the index: text typed, deleted or revived, and any
// change inside an island's slot. Without the carry every keystroke's first read folds the
// transaction into the index: measured at 20,000 blocks, 1.46 ms against 0.003 ms, when a fold
// still copied the index (it no longer does; reading-fold-scaling.test.ts).
// The carry holds VALUES only, never a predecessor Doc.
const carried = new WeakMap<Doc, IndexState>();

export const carriedIndex = (doc: Doc): IndexState | undefined => carried.get(doc);
export const keepIndex = (doc: Doc, state: IndexState): void => { carried.set(doc, state); };

// Whether `op` can change the index: a mark op, or a splice that deletes, revives or inserts a
// block marker. `runsFrom` seeks the run containing an id, tombstones included, so looking at that
// one run tells a marker from text without walking the document.
const touchesIndex = (before: Doc, op: Op): boolean => {
  if (op.path?.length) return false;
  if (op.op !== "splice") return true;
  for (const id of [...op.deleteIds, ...(op.reviveIds ?? [])]) {
    if (before.store.runsFrom(id)[Symbol.iterator]().next().value?.kind === "marker") return true;
  }
  return op.insert?.content.some((run) => run.kind === "marker") ?? false;
};

// Called at the shared apply seam, including slot recursion and hypothetical or undo applies.
export const carryIndex = (before: Doc, after: Doc, op: Op): Doc => {
  if (before === after) return after;
  const state = carried.get(before);
  if (state !== undefined && !touchesIndex(before, op)) carried.set(after, state);
  return after;
};
