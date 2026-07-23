// The table island — the readable REFERENCE module for the defineIsland* seam.
// Read top-to-bottom it is the whole extension: props shape, structural ops (each
// commenting the `props` field it touches, so a reader sees *why* concurrent edits
// converge), the convergent apply reducer, and the registration call that wires the
// model facet + (Task 2) the projection facet. The view facet is appended in Task 3.
//
// Pin 1: imports ONLY the public `@zettel/model` and `@zettel/projection` seams (the
// defineIsland* registries + public types) — never a core-internal path and never a
// relative `../` escape.
import { pidEquals, pidCompare, defineIslandModel, cellKey, liveRowIds, liveColIds, arrayStore } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, Path, IslandChange } from "@zettel/model";
// Pin 1 note (projection facet, TRANSITIONAL this task): `defineIslandProjection` is the
// registry seam from `@zettel/projection` — a sibling package, not a core-internal path.
// cellKey/liveRowIds/liveColIds still come from `@zettel/model` (they move here in Task 3).
import { defineIslandProjection } from "@zettel/projection";
import type { IslandNode, ProjTree, Repair } from "@zettel/projection";

export interface TableProps {
  // rowIds/colIds are the FULL ordered id-lists (including tombstoned ids, retained for
  // convergent ordering — see ADR 006); deletedRows/deletedCols mark which are dead.
  readonly rowIds: readonly PositionId[];
  readonly colIds: readonly PositionId[];
  readonly deletedRows?: readonly PositionId[];
  readonly deletedCols?: readonly PositionId[];
}

// A fresh empty table island. Cells are keyed by cellKey(rowId, colId) — that slot-id
// helper stays in core this task (projection/view still consume it); it moves here in
// the projection/view slices.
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

export type TableChange =
  | { readonly kind: "addRow" | "addColumn"; readonly id: PositionId; readonly after: PositionId | "start" }
  | { readonly kind: "removeRow" | "removeColumn"; readonly id: PositionId };

const hasId = (list: readonly PositionId[] | undefined, id: PositionId): boolean => (list ?? []).some((p) => pidEquals(p, id));
// The dead-set carries NO order meaning, so keep it in canonical (sorted) order — otherwise two
// agents removing DIFFERENT ids produce arrays in rebase-order-dependent order, and project()
// (which forwards props verbatim) would diverge cross-agent even though the live view converges.
const addDead = (list: readonly PositionId[] | undefined, id: PositionId): readonly PositionId[] =>
  hasId(list, id) ? (list ?? []) : [...(list ?? []), id].slice().sort(pidCompare);

// deterministic ordered insert: place `id` after `after`, skipping subsequent ids that sort greater
const insertOrdered = (list: readonly PositionId[], id: PositionId, after: PositionId | "start"): PositionId[] => {
  const out = list.slice();
  let i = after === "start" ? 0 : out.findIndex((p) => pidEquals(p, after)) + 1;
  if (after !== "start" && i === 0) i = out.length; // after not found -> append
  while (i < out.length && pidCompare(out[i]!, id) > 0) i++;
  out.splice(i, 0, id);
  return out;
};

// The convergent apply reducer, registered as the model facet's `applyChange`. Insert =
// deterministic ordered splice; remove = TOMBSTONE (retain the id, mark it dead), which is
// idempotent + order-independent, so concurrent structural edits converge.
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
// Structural op builders. Each names the `props` field it writes: disjoint fields commute
// (row vs column edits never contend); same-field edits converge by the reducer above.
export const addRow = (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): IslandChange => change(islandId, { kind: "addRow", id, after }, path); // touches rowIds
export const addColumn = (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): IslandChange => change(islandId, { kind: "addColumn", id, after }, path); // touches colIds
export const removeRow = (islandId: PositionId, id: PositionId, path?: Path): IslandChange => change(islandId, { kind: "removeRow", id }, path); // touches deletedRows
export const removeColumn = (islandId: PositionId, id: PositionId, path?: Path): IslandChange => change(islandId, { kind: "removeColumn", id }, path); // touches deletedCols

// TRANSITIONAL (this task): an inline empty-doc literal, matching what segment.ts/
// projector.ts/repairs.ts used pre-extraction — core's own `emptyDoc` isn't part of the
// public seam. Moves to a shared helper once cellKey/liveRowIds/liveColIds land here (Task 3).
const emptyCellDoc = (): Doc => ({ store: arrayStore([]), markOps: [] });

// PROJECTION facet: build the table's `grid` — one row of projected cell trees per live
// row × live col (tombstoned rows/cols excluded). `projectSlot` is the layer's own
// `project`/`projectPure`, handed in by the caller so this module never imports a
// projection internal. `slots` stays empty on the returned node (mirrors the pre-registry
// table branch, which never populated the generic `slots` map for a grid island).
const projectTable = (island: IslandRun, projectSlot: (d: Doc) => ProjTree): IslandNode => {
  const rowIds = liveRowIds(island), colIds = liveColIds(island);
  const grid = rowIds.map((rowId) => colIds.map((colId) => projectSlot(island.slots[cellKey(rowId, colId)] ?? emptyCellDoc())));
  return { kind: "island", id: island.id, islandType: island.islandType, props: island.props, slots: {}, grid };
};

// PROJECTION facet: live slot docs for corrections recursion — live row × live col
// intersections only (a tombstoned row/col's cells are unreachable, so no repair should
// recurse into them).
const liveTableSlots = (island: IslandRun): { slotId: string; slotDoc: Doc }[] => {
  const rows = liveRowIds(island), cols = liveColIds(island);
  const out: { slotId: string; slotDoc: Doc }[] = [];
  for (const rowId of rows) for (const colId of cols) {
    const slotId = cellKey(rowId, colId);
    const slotDoc = island.slots[slotId];
    if (slotDoc) out.push({ slotId, slotDoc });
  }
  return out;
};

// The single explicit call (Pin 2) that wires table's facets into the registries.
// Idempotent — `defineIsland*` is a map set. `mount` calls it; test setup calls it via
// `@zettel/test-islands`'s registerBuiltinIslandsForTest.
export const registerTableIsland = (): void => {
  defineIslandModel("table", {
    applyChange: (island, c) => applyTableChange(island as IslandRun, c as TableChange),
    fieldTouches: { addRow: ["rowIds"], addColumn: ["colIds"], removeRow: ["deletedRows"], removeColumn: ["deletedCols"] },
  });
  defineIslandProjection("table", {
    project: (island, projectSlot) => projectTable(island, projectSlot),
    liveSlots: (island) => liveTableSlots(island),
    // No structural corrections yet — a table has no invalid-nesting shape of its own to
    // repair. The merged-cells cases live here when spans land; correction policy is
    // versioned FORMAT SEMANTICS — permanent once shipped, versioned with the type.
    corrections: (): Repair[] => [],
  });
  // view facet appended in Task 3.
};
