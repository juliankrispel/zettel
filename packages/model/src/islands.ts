import type { PositionId } from "./ids.js";
import type { SlotId } from "./props.js";
import type { Doc } from "./doc.js";
import { arrayStore } from "./array-store.js";
import { findIsland, IslandAbsentError } from "./resolve-island.js";
import { ownSlot } from "./own-slot.js";

export interface IslandStep {
  readonly islandId: PositionId;
  readonly slotId: SlotId;
}
export type Path = readonly IslandStep[];

// Deferred (not a top-level constant): islands.ts <-> array-store.ts <-> ops.ts form an
// import cycle (type-only mostly, but array-store.ts is a value import here), so calling
// arrayStore() eagerly at module-eval time risks a TDZ depending on load order. Building
// the empty Doc lazily, inside a function body, keeps the call safely deferred.
export const emptyDoc = (): Doc => ({ store: arrayStore([]), markOps: [] });

// Resolve the slot Doc reached by walking `path` (each step: the island run with
// islandId, then its slots[slotId]). A missing ISLAND refuses (throws IslandAbsentError —
// absence is never silently substituted); a missing SLOT on a found island is lazily-created
// state, not an absence, so it yields an empty doc (spec §2 census).
// Empty path returns the doc itself. Mirrors applyOp's own path recursion, read-only.
// The last GENERIC island primitive core keeps — every table-shaped slot helper now lives
// in the reference module (view-dom/islands/table.ts), so core names no table concept.
export const docAtPath = (doc: Doc, path: Path): Doc => {
  let d = doc;
  for (const step of path) {
    const hit = findIsland(d, step.islandId);
    if (hit === undefined) throw new IslandAbsentError(step.islandId);
    d = ownSlot(hit.island, step.slotId) ?? emptyDoc();
  }
  return d;
};
