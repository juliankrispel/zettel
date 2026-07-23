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
const emptyDoc = (): Doc => ({ store: arrayStore([]), markOps: [] });
const pk = (p: PositionId) => `${p.agent}:${p.counter}`;
export const cellKey = (rowId: PositionId, colId: PositionId): SlotId => `${pk(rowId)}|${pk(colId)}`;

// The table-shaped slice of props the still-in-core readers below consume. The exported
// TableProps type + the structural ops moved to the reference module (view-dom/islands/
// table.ts) this task; liveRowIds/liveColIds/cellAt/tableCells move there in the
// projection/view slices. Kept structural (an inline cast, matching the props opacity)
// so core names no table type.
type LiveProps = {
  readonly rowIds: readonly PositionId[];
  readonly colIds: readonly PositionId[];
  readonly deletedRows?: readonly PositionId[];
  readonly deletedCols?: readonly PositionId[];
};

const hasId = (list: readonly PositionId[] | undefined, id: PositionId): boolean => (list ?? []).some((p) => pidEquals(p, id));
const liveIds = (all: readonly PositionId[], dead: readonly PositionId[] | undefined): PositionId[] => all.filter((p) => !hasId(dead, p));

// The visible (live) row/column ids — full list minus tombstones.
export const liveRowIds = (island: IslandRun): PositionId[] => { const p = island.props as unknown as LiveProps; return liveIds(p.rowIds, p.deletedRows); };
export const liveColIds = (island: IslandRun): PositionId[] => { const p = island.props as unknown as LiveProps; return liveIds(p.colIds, p.deletedCols); };

export const cellAt = (island: IslandRun, rowId: PositionId, colId: PositionId): Doc =>
  island.slots[cellKey(rowId, colId)] ?? emptyDoc();

// Reachable (live) cells = live rows × live cols; tombstoned rows/cols are excluded.
export const tableCells = (
  island: IslandRun,
): { rowId: PositionId; colId: PositionId; doc: Doc }[] => {
  const rows = liveRowIds(island), cols = liveColIds(island);
  const out: { rowId: PositionId; colId: PositionId; doc: Doc }[] = [];
  for (const rowId of rows) for (const colId of cols) out.push({ rowId, colId, doc: cellAt(island, rowId, colId) });
  return out;
};

// Resolve the slot Doc reached by walking `path` (each step: the island run with
// islandId, then its slots[slotId]; a missing island/slot yields an empty doc).
// Empty path returns the doc itself. Mirrors applyOp's own path recursion, read-only.
export const docAtPath = (doc: Doc, path: Path): Doc => {
  let d = doc;
  for (const step of path) {
    const isl = [...d.store.runs()].find((r) => r.kind === "island" && pidEquals(r.id, step.islandId)) as IslandRun | undefined;
    d = isl?.slots[step.slotId] ?? emptyDoc();
  }
  return d;
};
