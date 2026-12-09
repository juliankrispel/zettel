import { blockContent } from "./block-reading.js";
import type { PositionId } from "./ids.js";
import type { MarkOp } from "./marks.js";
import type { RunStore } from "./store.js";

// Doc talks only to its store, never a raw run array, so any RunStore backend is a drop-in.
/** A document: its blocks, text and islands, deleted ones included, and the marks on them. A host
 *  gets one from `editor.doc`, `deserialize` or `docFrom` and reads it with `project`, `serialize`
 *  or `toMarkdown`; a document never changes, and each edit makes a new one. */
export interface Doc {
  /** Its positions, live and deleted, in document order. */
  readonly store: RunStore;
  /** Every mark change it holds, retired ones included: a mark's value is read by folding them,
   *  so the last in the list need not be the one that wins. */
  readonly markOps: readonly MarkOp[];
}

// LIVE space: count live positions only
export const positionCount = (doc: Doc): number => doc.store.liveLength();

// LIVE space: walk live positions, return id at live offset
export const positionIdAt = (doc: Doc, offset: number): PositionId => doc.store.positionIdAt(offset);

// LIVE space for live ids, collapse-point for dead ids: scans FULL space, returns LIVE offset
export const offsetOf = (doc: Doc, id: PositionId): number | null => doc.store.offsetOf(id);

// FULL space: check if id is in a deleted run
export const isDeleted = (doc: Doc, id: PositionId): boolean => doc.store.isDeleted(id);

// LIVE space: materialize skips dead runs
export const materialize = (doc: Doc): string =>
  [...doc.store.runs()]
    .filter((r) => !r.deleted)
    .map((r) => (r.kind === "text" ? r.text : r.kind === "marker" ? " " : "￼"))
    .join("");

/** The ids of the document's live block markers, in document order. O(document): the renderer
 *  calls it only for a slot document that changed. */
export const liveBlockIds = (doc: Doc): PositionId[] =>
  [...doc.store.runs()].flatMap((r) => (r.kind === "marker" && r.deleted !== true ? [r.id] : []));

// The same live materialization as above, bounded to a requested range. Anchored readers must
// not materialize unrelated prose merely to quote a passage whose two endpoints they know.
export const materializeRange = (doc: Doc, from: number, to: number): string => {
  let cursor = Math.max(0, from);
  const end = Math.min(doc.store.liveLength(), to);
  let out = "";
  while (cursor < end) {
    const marker = doc.store.blockAt(cursor + 1);
    const block = marker === null ? null : blockContent(doc, marker);
    if (block && marker) {
      const start = doc.store.offsetOf(marker)!;
      const stop = Math.min(end, start + block.width);
      out += block.materialized.slice(cursor - start, stop - start);
      cursor = stop;
      continue;
    }
    // Markerless prefixes are legal model input. They have no block scope, so read only the
    // requested range directly; initialized records acquire a marker in their birth transaction.
    const id = doc.store.positionIdAt(cursor);
    const run = doc.store.runsFrom(id)[Symbol.iterator]().next().value!;
    const skip = run.kind === "text" ? id.counter - run.startId.counter : 0;
    const value = run.kind === "text" ? run.text : run.kind === "marker" ? " " : "￼";
    const part = value.slice(skip, skip + end - cursor);
    out += part;
    cursor += part.length;
  }
  return out;
};
