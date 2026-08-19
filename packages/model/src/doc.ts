import type { PositionId } from "./ids.js";
import type { MarkOp } from "./marks.js";
import type { RunStore } from "./store.js";
import type { IslandRun } from "./runs.js";

// Doc talks only to its store — never a raw run array. This makes Doc
// store-agnostic (rider 3): today `store` is an ArrayStore, but any
// RunStore-conformant backend (e.g. a future SumTree) is a drop-in.
export interface Doc {
  readonly store: RunStore;
  readonly markOps: readonly MarkOp[];
  // Unplaced islands (spec 2026-08-18): current island state keyed by serializePositionId(id) —
  // the same relationship `store` has to the txn log. NON-OPTIONAL by ruling: every {store,
  // markOps} rebuild must be forced by the compiler to decide what happens to this map.
  // Retirement is NOT stored here — it folds from markOps via retiredSet (ADR 019).
  readonly unplaced: ReadonlyMap<string, IslandRun>;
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
