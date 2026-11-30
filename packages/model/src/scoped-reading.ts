import { findIsland } from "./resolve-island.js";
import type { Doc } from "./doc.js";
import type { Op } from "./ops.js";
import { serializePositionId, type PositionId } from "./ids.js";

// Scopes describe dependencies, never another representation of the record. Applying an op
// carries surviving memo VALUES to the new immutable Doc; it retains neither a predecessor
// Doc nor a transaction chain. A cold read always runs the same fold as a cache miss.
export type ReadingScope = "sequence" | "structure" | "marks" | "island-membership" | `block:${string}`;
interface Memo { readonly scopes: readonly ReadingScope[]; readonly value: unknown }
const memos = new WeakMap<Doc, Map<string, Memo>>();
const folds = { record: 0, block: 0 };
export const scopedFoldCounts = (): Readonly<typeof folds> => ({ ...folds });

export const scopedReading = <T>(
  doc: Doc, key: string, scopes: readonly ReadingScope[], fold: () => T,
): T => {
  let entries = memos.get(doc);
  const hit = entries?.get(key);
  if (hit !== undefined) return hit.value as T;
  const grain = scopes.some(s => s.startsWith("block:")) ? "block" : "record";
  folds[grain]++;
  const value = fold();
  entries = memos.get(doc);
  if (entries === undefined) { entries = new Map(); memos.set(doc, entries); }
  entries.set(key, { scopes: [...scopes], value });
  return value;
};

// Called at the shared apply seam, including slot recursion and hypothetical/undo applies.
// Classification is deliberately about model facts, with no knowledge of any reading's name.
// Both sides of a boundary edit contribute dependencies: deleting a marker merges blocks,
// and inserting one splits them. Ordinary text edits name just their containing block.
export const touchedReadingScopes = (before: Doc, after: Doc, op: Op): ReadonlySet<ReadingScope> => {
  const touched = new Set<ReadingScope>();
  const block = (doc: Doc, id: PositionId): void => {
    const off = doc.store.offsetOf(id);
    if (off === null) return;
    const marker = doc.store.blockAt(off + (doc.store.isDeleted(id) ? 0 : 1));
    if (marker !== null) touched.add(`block:${serializePositionId(marker)}`);
  };
  if (op.path?.length || op.op === "island") {
    const id = op.path?.[0]?.islandId ?? (op as Extract<Op, { op: "island" }>).islandId;
    block(before, id);
    if (!op.path?.length && op.op === "island") {
      const old = findIsland(before, id)?.island, next = findIsland(after, id)?.island;
      if (old?.islandType !== next?.islandType || old?.deleted !== next?.deleted || old?.livenessId !== next?.livenessId) {
        touched.add("island-membership");
      }
    }
  } else if (op.op === "mark") {
    touched.add("marks");
  } else {
    touched.add("sequence");
    for (const id of [...op.deleteIds, ...(op.reviveIds ?? [])]) {
      block(before, id);
      block(after, id);
      // runsFrom seeks the containing run, including tombstones. Looking at exactly that run
      // distinguishes text liveness from a changed boundary without walking the record.
      const run = before.store.runsFrom(id)[Symbol.iterator]().next().value;
      if (run?.kind === "marker") touched.add("structure");
      if (run?.kind === "island") touched.add("island-membership");
    }
    if (op.insert) {
      for (const run of op.insert.content) {
        block(after, run.kind === "text" ? run.startId : run.id);
        if (run.kind === "marker") touched.add("structure");
        if (run.kind === "island") touched.add("island-membership");
      }
      if (op.insert.after !== "doc-start") block(before, op.insert.after);
    }
  }
  return touched;
};

export const carryReadings = (before: Doc, after: Doc, op: Op): Doc => {
  if (before === after) return after;
  const entries = memos.get(before);
  if (entries === undefined) return after;
  const touched = touchedReadingScopes(before, after, op);
  // ponytail: copying costs O(active memos) per op. Use the repo's persistent maps if this
  // bookkeeping becomes measurable; no retained document chain is needed for the simple form.
  const surviving = new Map<string, Memo>();
  for (const [key, entry] of entries) {
    if (!entry.scopes.some(scope => touched.has(scope))) surviving.set(key, entry);
  }
  if (surviving.size) memos.set(after, surviving);
  return after;
};
