import { pidEquals, type PositionId } from "./ids.js";
import type { SlotId } from "./props.js";
import type { Doc } from "./doc.js";
import { arrayStore } from "./array-store.js";
import type { IslandRun } from "./runs.js";

export interface IslandStep {
  readonly islandId: PositionId;
  readonly slotId: SlotId;
}
export type Path = readonly IslandStep[];

// Deferred (not a top-level constant): islands.ts <-> array-store.ts <-> ops.ts form an
// import cycle (type-only mostly, but array-store.ts is a value import here), so calling
// arrayStore() eagerly at module-eval time risks a TDZ depending on load order. Building
// the empty Doc lazily, inside a function body, keeps the call safely deferred.
export const emptyDoc = (): Doc => ({ store: arrayStore([]), markOps: [], unplaced: new Map() });

// Resolve the slot Doc reached by walking `path` (each step: the island run with
// islandId, then its slots[slotId]; a missing island/slot yields an empty doc).
// Empty path returns the doc itself. Mirrors applyOp's own path recursion, read-only.
// The last GENERIC island primitive core keeps — every table-shaped slot helper now lives
// in the reference module (view-dom/islands/table.ts), so core names no table concept.
export const docAtPath = (doc: Doc, path: Path): Doc => {
  let d = doc;
  for (const step of path) {
    const isl = [...d.store.runs()].find((r) => r.kind === "island" && pidEquals(r.id, step.islandId)) as IslandRun | undefined;
    d = isl?.slots[step.slotId] ?? emptyDoc();
  }
  return d;
};
