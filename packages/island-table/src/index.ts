/// <reference lib="dom" />
// The table island — the readable REFERENCE module for the defineIsland* seam. Read
// top-to-bottom it is the whole extension: props shape, structural ops (each commenting
// the `props` field it touches, so a reader sees *why* concurrent edits converge), the
// convergent apply reducer, the projection facet (the `grid`), and — since Task 3 — the
// VIEW (`tableView`): the `<table>` DOM shell, each cell declared with `ctx.slot`. The registration
// call at the bottom wires the model and projection facets; the view is passed in `views`.
//
// Pin 1: imports ONLY the public `@zettel/model` / `@zettel/projection` package seams and
// the `@zettel/view-dom/island-view` cross-package subpath view seam — never a
// core-internal path and never a relative `../` escape. Carries the `dom` lib reference
// (like island-view.ts) so the DOM-typed view still type-checks when this module
// is pulled into a DOM-less upstream program (model/projection/fuzz) via `@zettel/test-islands`.
import { pidEquals, pidCompare, stampCompare, withClock, defineIslandModel, arrayStore } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, Path, IslandChange, Allocator, Stamp } from "@zettel/model";
import { defineIslandProjection } from "@zettel/projection";
import type { IslandNode, ProjTree, Repair } from "@zettel/projection";
import type { IslandRenderCtx, IslandView } from "@zettel/view-dom/island-view";

export interface TableProps {
  // rowIds/colIds are the FULL ordered id-lists (including tombstoned ids, retained for
  // convergent ordering); liveness (rowLiveness/colLiveness, below) marks which
  // are dead.
  readonly rowIds: readonly PositionId[];
  readonly colIds: readonly PositionId[];
  // LEGACY load-compat ONLY: pre-register docs stored a monotonic tombstone list here.
  // Never written by current code — removeRow/removeColumn write rowLiveness/colLiveness instead
  // — but still READ as a dead-at-−∞ fallback (see `isDead`) so an old-shape doc loads, projects
  // identically, and round-trips.
  readonly deletedRows?: readonly PositionId[];
  readonly deletedCols?: readonly PositionId[];
  // Per-id LWW liveness registers, keyed by `pidKey`. Mirror the atom `livenessId`
  // model: every remove/revive WRITE goes here, and the entry whose livenessId stamp wins
  // `stampCompare` (clock first, the writer's name only on a tie) is the one that's live — so a
  // later revive (higher clock) un-does an earlier remove regardless of delivery order, the
  // axis-level analogue of atom undo. Object key ORDER carries
  // no meaning (canonicalJson sorts keys on serialize, and equality checks compare structurally),
  // so no explicit sort-on-write is needed here.
  readonly rowLiveness?: Readonly<Record<string, LivenessEntry>>;
  readonly colLiveness?: Readonly<Record<string, LivenessEntry>>;
}

// One per-id LWW liveness register entry — mirrors the atom `livenessId` model at the
// row/column axis. `deleted` is the register's current verdict; `livenessId` is the stamp
// that WON it (highest by `stampCompare`: the clock first, then the writer's name, then its
// counter), so a stale writer's entry never clobbers a fresher one regardless of delivery order.
export interface LivenessEntry {
  readonly deleted: boolean;
  readonly livenessId: Stamp;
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
  // The liveness-write change: one kind per axis (row/col), each a register
  // write — `deleted:true` for remove, `deleted:false` for revive — carrying the `livenessId`
  // that decides the LWW race (see `writeLiveness`). Replaces the old `removeRow`/`removeColumn`
  // tombstone-only kinds; `removeRow`/`reviveRow` etc. below are the public sugar
  // that construct these.
  | { readonly kind: "setRowLiveness" | "setColLiveness"; readonly id: PositionId; readonly deleted: boolean; readonly livenessId: PositionId };

const hasId = (list: readonly PositionId[] | undefined, id: PositionId): boolean => (list ?? []).some((p) => pidEquals(p, id));

// `pidKey` is the register's map key (same `peer:counter` shape as `pk`, kept as a separate
// name since it's the register-specific seam other facets — e.g. Task 2's invertChange — will
// use to look up an id's current liveness entry).
export const pidKey = (id: PositionId): string => `${id.peer}:${id.counter}`;

// LWW register write: keep the entry whose livenessId stamp wins `stampCompare` (clock,
// then name); a writer whose stamp does NOT strictly win the existing entry is stale and loses — so applying the same
// write twice, or applying two writers' ops in either delivery order, converges on the same
// entry.
const writeLiveness = (
  reg: Readonly<Record<string, LivenessEntry>> | undefined,
  id: PositionId,
  deleted: boolean,
  livenessId: PositionId,
  clock: number,
): Readonly<Record<string, LivenessEntry>> => {
  const k = pidKey(id);
  const cur = (reg ?? {})[k];
  const stamp = withClock(livenessId, clock);
  if (cur && stampCompare(stamp, cur.livenessId) <= 0) return reg ?? {}; // stale writer loses (clock, then name)
  return { ...(reg ?? {}), [k]: { deleted, livenessId: stamp } };
};

// Dead iff the register has an entry for `id` (its `deleted` verdict wins outright); else fall
// back to the legacy tombstone list (dead-at-−∞ — any REAL register entry, remove or revive,
// overrides it). This is the one seam every deadness read in this module goes through, so the
// register/legacy split is invisible past this function.
const isDead = (
  id: PositionId,
  reg: Readonly<Record<string, LivenessEntry>> | undefined,
  legacy: readonly PositionId[] | undefined,
): boolean => {
  const e = (reg ?? {})[pidKey(id)];
  if (e) return e.deleted;
  return hasId(legacy, id);
};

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
// deterministic ordered splice; remove/revive = LWW REGISTER WRITE — retain the id in
// rowIds/colIds (so a concurrent insert-after-it still finds it), write
// `{deleted, livenessId}` into the axis's liveness register. Idempotent (same write twice is a
// no-op past the first) + order-independent (LWW by stampCompare) -> convergent regardless of
// delivery order, including remove/revive races on the SAME id.
export const applyTableChange = (island: IslandRun, c: TableChange, clock: number): IslandRun => {
  const p = island.props as unknown as TableProps;
  if (c.kind === "addRow") return { ...island, props: { ...p, rowIds: insertOrdered(p.rowIds, c.id, c.after) } };
  if (c.kind === "addColumn") return { ...island, props: { ...p, colIds: insertOrdered(p.colIds, c.id, c.after) } };
  if (c.kind === "setRowLiveness") return { ...island, props: { ...p, rowLiveness: writeLiveness(p.rowLiveness, c.id, c.deleted, c.livenessId, clock) } };
  if (c.kind === "setColLiveness") return { ...island, props: { ...p, colLiveness: writeLiveness(p.colLiveness, c.id, c.deleted, c.livenessId, clock) } };
  return island; // a kind this version does not know (an older peer's mergeCells): unchanged
};

const change = (islandId: PositionId, c: TableChange, path?: Path): IslandChange =>
  path && path.length ? { op: "island", islandId, change: c, path } : { op: "island", islandId, change: c };
// Structural op builders. Each names the `props` field it writes: disjoint fields commute (row
// vs column edits never contend); same-field edits converge by the reducer above. remove/revive
// (pin 1) construct a liveness-write change and REQUIRE a `livenessId` — id-less remove
// is a construction error, mirroring the atom `livenessId` model.
export const addRow = (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): IslandChange => change(islandId, { kind: "addRow", id, after }, path); // touches rowIds
export const addColumn = (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): IslandChange => change(islandId, { kind: "addColumn", id, after }, path); // touches colIds
export const removeRow = (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path): IslandChange => change(islandId, { kind: "setRowLiveness", id, deleted: true, livenessId }, path); // touches rowLiveness
export const reviveRow = (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path): IslandChange => change(islandId, { kind: "setRowLiveness", id, deleted: false, livenessId }, path); // touches rowLiveness
export const removeColumn = (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path): IslandChange => change(islandId, { kind: "setColLiveness", id, deleted: true, livenessId }, path); // touches colLiveness
export const reviveColumn = (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path): IslandChange => change(islandId, { kind: "setColLiveness", id, deleted: false, livenessId }, path); // touches colLiveness

// --- The table's slot/liveness helpers (moved here from core `model/islands.ts` in Task 3,
// so MODEL names no table concept). `pk` is the `peer:counter` id format; `cellKey`
// composes a slot id from a (rowId, colId) pair; liveRowIds/liveColIds filter the full
// id-lists by the dead-set. Consumed by the projection code and the table view below and re-exported
// (via @zettel/test-islands) to the upstream tests/fuzz that author table fixtures.
const emptyCellDoc = (): Doc => ({ store: arrayStore([]), markOps: [] });
const pk = (p: PositionId): string => `${p.peer}:${p.counter}`;
export const cellKey = (rowId: PositionId, colId: PositionId): SlotId => `${pk(rowId)}|${pk(colId)}`;

// Filters `all` down to the ids the register (falling back to the legacy list) says are live —
// see `isDead`.
const liveIds = (
  all: readonly PositionId[],
  reg: Readonly<Record<string, LivenessEntry>> | undefined,
  legacy: readonly PositionId[] | undefined,
): PositionId[] => all.filter((p) => !isDead(p, reg, legacy));

// The visible (live) row/column ids — full list minus dead ones (register, falling back to the
// legacy tombstone list).
export const liveRowIds = (island: IslandRun): PositionId[] => { const p = island.props as unknown as TableProps; return liveIds(p.rowIds, p.rowLiveness, p.deletedRows); };
export const liveColIds = (island: IslandRun): PositionId[] => { const p = island.props as unknown as TableProps; return liveIds(p.colIds, p.colLiveness, p.deletedCols); };

// Per-id deadness readers — the seam other facets (e.g. Task 2's invertChange, which
// needs "what was this id's liveness before this change") read a single id's verdict through,
// without re-deriving the whole live list.
export const isRowDead = (island: IslandRun, id: PositionId): boolean => { const p = island.props as unknown as TableProps; return isDead(id, p.rowLiveness, p.deletedRows); };
export const isColDead = (island: IslandRun, id: PositionId): boolean => { const p = island.props as unknown as TableProps; return isDead(id, p.colLiveness, p.deletedCols); };

// The invert facet (island-registry.ts's `IslandModelFacet.invertChange`),
// registered below. BASE-DIFF style, like the core splice/mark inverses: it restores
// `island`'s (the PRE-op state) own value rather than telescoping a fixed "undo the
// action" rule, so undoing a REDUNDANT write (e.g. removing an already-dead row) is a
// no-visible-change restore, not a fresh delete-of-the-already-dead.
//
// - `addRow`/`addColumn` are pure ADDITIONS to a grow-only set (ids
//   are never retracted, per the prop-taxonomy rule) — undo can't un-add, so it HIDES
//   the added id instead, via a liveness-register write (`deleted: true`).
// - `setRowLiveness`/`setColLiveness` (remove/revive) are register
//   writes — undo restores the id's EFFECTIVE liveness verdict `island` (the pre-op
//   state) already carries, read through `isRowDead`/`isColDead` — the
//   same reader every other facet uses, so "before" here means exactly what those
//   readers mean everywhere else (register entry, falling back to the legacy list).
// Every write's inverse carries a FRESH `livenessId` from `alloc` — never the original
// op's id. The undo that carries it is stamped with a fresh, higher clock, so it wins
// `stampCompare` on the clock; the fresh counter (`alloc` is seeded past the acting peer's
// high-water by the caller, e.g. History) settles a same-peer tie at equal clocks. A kind this
// version does not know (an older peer's mergeCells) returns null, the facet's "cannot invert".
export const invertTableChange = (island: IslandRun, c: TableChange, alloc: Allocator): TableChange | null => {
  const freshId = (): PositionId => alloc.alloc(1)[0]!;
  if (c.kind === "addRow") return { kind: "setRowLiveness", id: c.id, deleted: true, livenessId: freshId() };
  if (c.kind === "addColumn") return { kind: "setColLiveness", id: c.id, deleted: true, livenessId: freshId() };
  if (c.kind === "setRowLiveness") return { kind: "setRowLiveness", id: c.id, deleted: isRowDead(island, c.id), livenessId: freshId() };
  if (c.kind === "setColLiveness") return { kind: "setColLiveness", id: c.id, deleted: isColDead(island, c.id), livenessId: freshId() };
  return null;
};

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
const projectTable = (island: IslandRun, projectSlot: (d: Doc) => ProjTree): Omit<IslandNode, "attrs"> => {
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

// The table VIEW (passed in `views`, not registered) — render: build a fresh `<table>` shell for a "table" IslandNode: one `<tr>`
// per grid row and one `<td data-z-table-cell>` per live row × live column. Each cell is
// itself the editing region (`ctx.slot`). Each cell interior is rendered via `ctx.renderBlock`
// like top-level content and gets its OWN throwaway OffsetMap
// (`ctx.newOffsetMap()`) that render.ts never merges into the root's map — the root records
// the whole table as ONE opaque inline position, so its caret/offset space never sees a
// cell-interior node.
const renderTable = (node: IslandNode, ctx: IslandRenderCtx): HTMLElement => {
  const props = node.props;
  const grid = node.grid ?? [];
  const table = document.createElement("table");
  const islandZid = ctx.zid(node.id);
  const rowIds = liveIds(
    (props["rowIds"] as PositionId[] | undefined) ?? [],
    props["rowLiveness"] as Readonly<Record<string, LivenessEntry>> | undefined,
    props["deletedRows"] as PositionId[] | undefined,
  );
  const colIds = liveIds(
    (props["colIds"] as PositionId[] | undefined) ?? [],
    props["colLiveness"] as Readonly<Record<string, LivenessEntry>> | undefined,
    props["deletedCols"] as PositionId[] | undefined,
  );
  for (let r = 0; r < grid.length; r++) {
    const tr = document.createElement("tr");
    const row = grid[r]!;
    for (let c = 0; c < row.length; c++) {
      const rowId = rowIds[r], colId = colIds[c];
      const slotId = rowId && colId ? cellKey(rowId, colId) : `${r}:${c}`; // defensive: grid/id-list length mismatch shouldn't happen
      const td = document.createElement("td");
      td.setAttribute("data-z-table-cell", `${islandZid}|${slotId}`);
      ctx.slot(slotId, td);
      const cellMap = ctx.newOffsetMap(); // throwaway -- root map never merges this
      for (const child of row[c]!.children) td.appendChild(ctx.renderBlock(child, cellMap));
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  return table;
};

// The table's view, handed to `mount`/`render`/`createEditor` as `views.table`.
export const tableView: IslandView = {
  render: (node, ctx) => renderTable(node, ctx),
};

// The single explicit call (Pin 2) that wires table's model and projection code into the
// registries -- and nothing else. Idempotent — `defineIsland*` is a map set. Drawing a table also
// needs `tableView` passed in `views` to `mount`/`render` (or `createEditor`, which passes the
// built-in views itself); without it the table is drawn as the `￼` placeholder, with no error. A
// bare `mount` registers nothing. Test setup calls it via `@zettel/test-islands`'s
// registerBuiltinIslandsForTest.
export const registerTableIsland = (): void => {
  defineIslandModel("table", {
    applyChange: (island, c, clock) => applyTableChange(island as IslandRun, c as TableChange, clock),
    invertChange: (island, c, alloc) => invertTableChange(island as IslandRun, c as TableChange, alloc),
  });
  defineIslandProjection("table", {
    project: (island, projectSlot) => projectTable(island, projectSlot),
    liveSlots: (island) => liveTableSlots(island),
    // No structural corrections yet — a table has no invalid-nesting shape of its own to
    // repair. Correction policy is
    // versioned FORMAT SEMANTICS — permanent once shipped, versioned with the type.
    corrections: (): Repair[] => [],
  });
};
