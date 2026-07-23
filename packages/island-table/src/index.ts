/// <reference lib="dom" />
// The table island — the readable REFERENCE module for the defineIsland* seam. Read
// top-to-bottom it is the whole extension: props shape, structural ops (each commenting
// the `props` field it touches, so a reader sees *why* concurrent edits converge), the
// convergent apply reducer, the projection facet (the `grid`), and — since Task 3 — the
// VIEW facet: the `<table>` DOM shell + facet-owned cell-host discovery. The registration
// call at the bottom wires all three facets.
//
// Pin 1: imports ONLY the public `@zettel/model` / `@zettel/projection` package seams and
// the `@zettel/view-dom/island-registry` cross-package subpath view seam — never a
// core-internal path and never a relative `../` escape. Carries the `dom` lib reference
// (like island-registry.ts) so the DOM-typed view facet still type-checks when this module
// is pulled into a DOM-less upstream program (model/projection/fuzz) via `@zettel/test-islands`.
import { pidEquals, pidCompare, defineIslandModel, arrayStore } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, Path, IslandChange } from "@zettel/model";
import { defineIslandProjection } from "@zettel/projection";
import type { IslandNode, ProjTree, Repair } from "@zettel/projection";
import { defineIslandView } from "@zettel/view-dom/island-registry";
import type { IslandRenderCtx } from "@zettel/view-dom/island-registry";

export interface TableProps {
  // rowIds/colIds are the FULL ordered id-lists (including tombstoned ids, retained for
  // convergent ordering — see ADR 006); deletedRows/deletedCols mark which are dead.
  readonly rowIds: readonly PositionId[];
  readonly colIds: readonly PositionId[];
  readonly deletedRows?: readonly PositionId[];
  readonly deletedCols?: readonly PositionId[];
  // merges/deletedMerges: a merged-cell span (anchor cell + the row/col ids it spans).
  // APPENDED (no order significance — overlap resolution happens on READ, Task 2);
  // unmerge TOMBSTONES via deletedMerges (never pruned), mirroring the rows/cols pattern.
  readonly merges?: readonly Merge[];
  readonly deletedMerges?: readonly PositionId[];
}

// A merged-cell span: `id` names the merge itself (so it can be tombstoned independently of
// its cells); `anchorRow`/`anchorCol` identify the top-left cell that renders the merged
// content; `rows`/`cols` are the full set of row/col ids the span covers.
export interface Merge {
  readonly id: PositionId;
  readonly anchorRow: PositionId;
  readonly anchorCol: PositionId;
  readonly rows: readonly PositionId[];
  readonly cols: readonly PositionId[];
}

// A fresh empty table island. Cells are keyed by cellKey(rowId, colId).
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
  | { readonly kind: "removeRow" | "removeColumn"; readonly id: PositionId }
  | { readonly kind: "mergeCells"; readonly id: PositionId; readonly anchorRow: PositionId; readonly anchorCol: PositionId; readonly rows: readonly PositionId[]; readonly cols: readonly PositionId[] }
  | { readonly kind: "unmergeCells"; readonly id: PositionId };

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
  if (c.kind === "removeColumn") return { ...island, props: { ...p, deletedCols: addDead(p.deletedCols, c.id) } };
  // mergeCells = APPEND: merges have no order significance, and overlaps between concurrent
  // merges resolve on READ (Task 2) rather than at write time -- so two concurrent merges
  // (different ids) both survive in props.merges, order-agnostic.
  if (c.kind === "mergeCells") {
    const merge: Merge = { id: c.id, anchorRow: c.anchorRow, anchorCol: c.anchorCol, rows: c.rows, cols: c.cols };
    return { ...island, props: { ...p, merges: [...(p.merges ?? []), merge] } };
  }
  // unmergeCells = TOMBSTONE (never prune): reuses the existing addDead, so the merge stays in
  // `merges` and an unmerge restores hidden content for free (undo-friendly, like row/col removal).
  return { ...island, props: { ...p, deletedMerges: addDead(p.deletedMerges, c.id) } };
};

const change = (islandId: PositionId, c: TableChange, path?: Path): IslandChange =>
  path && path.length ? { op: "island", islandId, change: c, path } : { op: "island", islandId, change: c };
// Structural op builders. Each names the `props` field it writes: disjoint fields commute
// (row vs column edits never contend); same-field edits converge by the reducer above.
export const addRow = (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): IslandChange => change(islandId, { kind: "addRow", id, after }, path); // touches rowIds
export const addColumn = (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): IslandChange => change(islandId, { kind: "addColumn", id, after }, path); // touches colIds
export const removeRow = (islandId: PositionId, id: PositionId, path?: Path): IslandChange => change(islandId, { kind: "removeRow", id }, path); // touches deletedRows
export const removeColumn = (islandId: PositionId, id: PositionId, path?: Path): IslandChange => change(islandId, { kind: "removeColumn", id }, path); // touches deletedCols
export const mergeCells = (islandId: PositionId, id: PositionId, anchorRow: PositionId, anchorCol: PositionId, rows: readonly PositionId[], cols: readonly PositionId[], path?: Path): IslandChange => change(islandId, { kind: "mergeCells", id, anchorRow, anchorCol, rows, cols }, path); // touches merges
export const unmergeCells = (islandId: PositionId, id: PositionId, path?: Path): IslandChange => change(islandId, { kind: "unmergeCells", id }, path); // touches deletedMerges

// --- The table's slot/liveness helpers (moved here from core `model/islands.ts` in Task 3,
// so MODEL names no table concept). `pk` is the `agent:counter` id format; `cellKey`
// composes a slot id from a (rowId, colId) pair; liveRowIds/liveColIds filter the full
// id-lists by the dead-set. Consumed by the projection + view facets below and re-exported
// (via @zettel/test-islands) to the upstream tests/fuzz that author table fixtures.
const emptyCellDoc = (): Doc => ({ store: arrayStore([]), markOps: [] });
const pk = (p: PositionId): string => `${p.agent}:${p.counter}`;
export const cellKey = (rowId: PositionId, colId: PositionId): SlotId => `${pk(rowId)}|${pk(colId)}`;

const liveIds = (all: readonly PositionId[], dead: readonly PositionId[] | undefined): PositionId[] => all.filter((p) => !hasId(dead, p));

// The visible (live) row/column ids — full list minus tombstones.
export const liveRowIds = (island: IslandRun): PositionId[] => { const p = island.props as unknown as TableProps; return liveIds(p.rowIds, p.deletedRows); };
export const liveColIds = (island: IslandRun): PositionId[] => { const p = island.props as unknown as TableProps; return liveIds(p.colIds, p.deletedCols); };

export const cellAt = (island: IslandRun, rowId: PositionId, colId: PositionId): Doc =>
  island.slots[cellKey(rowId, colId)] ?? emptyCellDoc();

// Reachable (live) cells = live rows × live cols; tombstoned rows/cols are excluded.
export const tableCells = (
  island: IslandRun,
): { rowId: PositionId; colId: PositionId; doc: Doc }[] => {
  const rows = liveRowIds(island), cols = liveColIds(island);
  const out: { rowId: PositionId; colId: PositionId; doc: Doc }[] = [];
  for (const rowId of rows) for (const colId of cols) out.push({ rowId, colId, doc: cellAt(island, rowId, colId) });
  return out;
};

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

// VIEW facet — render: build a fresh `<table>` shell for a "table" IslandNode: one `<tr>`
// per grid row, one `ce=true` `<td>` per cell keyed `data-z-slot="<islandZid>|<slotId>"`
// (slotId is cellKey's `<rowZid>|<colZid>`), its interior rendered via `ctx.renderBlock`
// the same as top-level content. Each cell gets its OWN throwaway OffsetMap
// (`ctx.newOffsetMap()`) that render.ts never merges into the root's map — the root records
// the whole table as ONE opaque inline position, so its caret/offset space never sees a
// cell-interior node. This is where `data-z-slot` is EMITTED: the attribute name is the
// GENERIC cross-island-type host marker (a nested foreign island's host — e.g. a figure's
// `<figcaption>` — carries the same attribute name with a different value format), lives in
// this facet, both written here and (below) read by `binding.enumerateHosts`.
const renderTable = (node: IslandNode, ctx: IslandRenderCtx): HTMLElement => {
  const props = node.props;
  const grid = node.grid ?? [];
  const table = document.createElement("table");
  const islandZid = ctx.zid(node.id);
  table.setAttribute("data-z-island", islandZid);
  table.setAttribute("contenteditable", "false");
  const rowIds = liveIds((props["rowIds"] as PositionId[] | undefined) ?? [], props["deletedRows"] as PositionId[] | undefined);
  const colIds = liveIds((props["colIds"] as PositionId[] | undefined) ?? [], props["deletedCols"] as PositionId[] | undefined);
  for (let r = 0; r < grid.length; r++) {
    const tr = document.createElement("tr");
    const row = grid[r]!;
    for (let c = 0; c < row.length; c++) {
      const rowId = rowIds[r], colId = colIds[c];
      const slotId = rowId && colId ? cellKey(rowId, colId) : `${r}:${c}`; // defensive: grid/id-list length mismatch shouldn't happen
      const td = document.createElement("td");
      td.setAttribute("contenteditable", "true");
      td.setAttribute("data-z-slot", `${islandZid}|${slotId}`);
      const cellMap = ctx.newOffsetMap(); // throwaway -- root map never merges this
      for (const child of row[c]!.children) td.appendChild(ctx.renderBlock(child, cellMap));
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  return table;
};

// VIEW facet — host discovery: the cells a table exposes as nested editing hosts. The
// facet OWNS the `data-z-slot` selector + the `<islandZid>|<rowZid>|<colZid>` parse: it
// reads each `<td>`'s `data-z-slot`, strips the leading islandZid, and returns the slot
// `Path` [{islandId, slotId}] (slotId = `<rowZid>|<colZid>`, cellKey's format). Core mount
// consumes {host, slotPath} generically and never names `data-z-slot`.
//
// `data-z-slot` is GENERIC across island types (islands are recursive — a figure nested
// inside a table cell puts a `<figcaption data-z-slot="figureZid|caption">` INSIDE the
// table's element), so a plain `querySelectorAll("[data-z-slot]")` would cross-capture a
// nested foreign island's host. The filter below rejects any host whose value doesn't
// STRICT-PARSE to table's own 3-part `<islandZid>|<rowZid>|<colZid>` shape with a leading
// zid equal to THIS island's — a figure's 2-part `<figureZid>|caption` value never matches.
const enumerateTableHosts = (islandEl: HTMLElement, islandId: PositionId): { host: HTMLElement; slotPath: Path }[] => {
  const islandZid = `${islandId.agent}:${islandId.counter}`;
  const out: { host: HTMLElement; slotPath: Path }[] = [];
  for (const td of islandEl.querySelectorAll<HTMLElement>("[data-z-slot]")) {
    const key = td.getAttribute("data-z-slot");
    if (key === null) continue;
    const parts = key.split("|");
    // keep only hosts that strict-parse to table's own 3-part shape AND lead with THIS
    // island's zid -- rejects both a foreign island type's shape and another table's cells.
    if (parts.length !== 3 || parts[0] !== islandZid) continue;
    const slotId = `${parts[1]}|${parts[2]}` as SlotId;
    out.push({ host: td, slotPath: [{ islandId, slotId }] });
  }
  return out;
};

// The single explicit call (Pin 2) that wires table's facets into the registries.
// Idempotent — `defineIsland*` is a map set. `mount` calls it; test setup calls it via
// `@zettel/test-islands`'s registerBuiltinIslandsForTest.
export const registerTableIsland = (): void => {
  defineIslandModel("table", {
    applyChange: (island, c) => applyTableChange(island as IslandRun, c as TableChange),
    fieldTouches: { addRow: ["rowIds"], addColumn: ["colIds"], removeRow: ["deletedRows"], removeColumn: ["deletedCols"], mergeCells: ["merges"], unmergeCells: ["deletedMerges"] },
  });
  defineIslandProjection("table", {
    project: (island, projectSlot) => projectTable(island, projectSlot),
    liveSlots: (island) => liveTableSlots(island),
    // No structural corrections yet — a table has no invalid-nesting shape of its own to
    // repair. The merged-cells cases live here when spans land; correction policy is
    // versioned FORMAT SEMANTICS — permanent once shipped, versioned with the type.
    corrections: (): Repair[] => [],
  });
  defineIslandView("table", {
    render: (node, ctx) => renderTable(node, ctx),
    binding: { enumerateHosts: (islandEl, islandId) => enumerateTableHosts(islandEl, islandId) },
  });
};
