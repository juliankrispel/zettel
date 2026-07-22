import { pidCompare, pidEquals, type PositionId } from "./ids.js";
import type { SlotId } from "./props.js";
import type { Doc } from "./doc.js";
import { arrayStore } from "./array-store.js";
import type { IslandRun } from "./runs.js";
import type { IslandChange } from "./ops.js"; // type-only cycle islands<->ops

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

export interface TableProps {
  // rowIds/colIds are the FULL ordered id-lists (including tombstoned ids, retained for
  // convergent ordering — see ADR 006); deletedRows/deletedCols mark which are dead.
  readonly rowIds: readonly PositionId[];
  readonly colIds: readonly PositionId[];
  readonly deletedRows?: readonly PositionId[];
  readonly deletedCols?: readonly PositionId[];
}

const hasId = (list: readonly PositionId[] | undefined, id: PositionId): boolean => (list ?? []).some((p) => pidEquals(p, id));
// The dead-set carries NO order meaning, so keep it in canonical (sorted) order — otherwise two
// agents removing DIFFERENT ids produce arrays in rebase-order-dependent order, and project()
// (which forwards props verbatim) would diverge cross-agent even though the live view converges.
const addDead = (list: readonly PositionId[] | undefined, id: PositionId): readonly PositionId[] =>
  hasId(list, id) ? (list ?? []) : [...(list ?? []), id].slice().sort(pidCompare);
const liveIds = (all: readonly PositionId[], dead: readonly PositionId[] | undefined): PositionId[] => all.filter((p) => !hasId(dead, p));

// The visible (live) row/column ids — full list minus tombstones.
export const liveRowIds = (island: IslandRun): PositionId[] => { const p = island.props as unknown as TableProps; return liveIds(p.rowIds, p.deletedRows); };
export const liveColIds = (island: IslandRun): PositionId[] => { const p = island.props as unknown as TableProps; return liveIds(p.colIds, p.deletedCols); };

export const tableIsland = (
  id: PositionId,
  rowIds: readonly PositionId[],
  colIds: readonly PositionId[],
  cells: Readonly<Record<SlotId, Doc>> = {},
): IslandRun => ({
  kind: "island",
  id,
  islandType: "table",
  props: { rowIds, colIds },
  slots: cells,
});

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

export type TableChange =
  | { readonly kind: "addRow" | "addColumn"; readonly id: PositionId; readonly after: PositionId | "start" }
  | { readonly kind: "removeRow" | "removeColumn"; readonly id: PositionId };

// deterministic ordered insert: place `id` after `after`, skipping subsequent ids that sort greater
const insertOrdered = (list: readonly PositionId[], id: PositionId, after: PositionId | "start"): PositionId[] => {
  const out = list.slice();
  let i = after === "start" ? 0 : out.findIndex((p) => pidEquals(p, after)) + 1;
  if (after !== "start" && i === 0) i = out.length; // after not found -> append
  while (i < out.length && pidCompare(out[i]!, id) > 0) i++;
  out.splice(i, 0, id);
  return out;
};
export const applyTableChange = (island: IslandRun, c: TableChange): IslandRun => {
  const p = island.props as unknown as TableProps;
  if (c.kind === "addRow") return { ...island, props: { ...p, rowIds: insertOrdered(p.rowIds, c.id, c.after) } };
  if (c.kind === "addColumn") return { ...island, props: { ...p, colIds: insertOrdered(p.colIds, c.id, c.after) } };
  // remove = TOMBSTONE: retain the id in rowIds/colIds (so a concurrent insert-after-it still
  // finds its exact ordered slot), mark it dead. Idempotent + order-independent -> convergent.
  if (c.kind === "removeRow") return { ...island, props: { ...p, deletedRows: addDead(p.deletedRows, c.id) } };
  return { ...island, props: { ...p, deletedCols: addDead(p.deletedCols, c.id) } };
};

const change = (islandId: PositionId, c: TableChange, path?: Path): IslandChange =>
  path && path.length ? { op: "island", islandId, change: c, path } : { op: "island", islandId, change: c };
export const addRow = (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): IslandChange => change(islandId, { kind: "addRow", id, after }, path);
export const addColumn = (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): IslandChange => change(islandId, { kind: "addColumn", id, after }, path);
export const removeRow = (islandId: PositionId, id: PositionId, path?: Path): IslandChange => change(islandId, { kind: "removeRow", id }, path);
export const removeColumn = (islandId: PositionId, id: PositionId, path?: Path): IslandChange => change(islandId, { kind: "removeColumn", id }, path);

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
