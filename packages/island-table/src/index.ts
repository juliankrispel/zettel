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
import { pidEquals, pidCompare, stampCompare, withClock, defineIslandModel, arrayStore } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, Path, IslandChange, Allocator, Stamp } from "@zettel/model";
import { defineIslandProjection } from "@zettel/projection";
import type { IslandNode, ProjTree, Repair } from "@zettel/projection";
import { defineIslandView } from "@zettel/view-dom/island-registry";
import type { IslandRenderCtx } from "@zettel/view-dom/island-registry";

export interface TableProps {
  // rowIds/colIds are the FULL ordered id-lists (including tombstoned ids, retained for
  // convergent ordering — see ADR 006); liveness (rowLiveness/colLiveness, below) marks which
  // are dead.
  readonly rowIds: readonly PositionId[];
  readonly colIds: readonly PositionId[];
  // LEGACY load-compat ONLY (ADR 016): pre-register docs stored a monotonic tombstone list here.
  // Never written by current code — removeRow/removeColumn write rowLiveness/colLiveness instead
  // — but still READ as a dead-at-−∞ fallback (see `isDead`) so an old-shape doc loads, projects
  // identically, and round-trips.
  readonly deletedRows?: readonly PositionId[];
  readonly deletedCols?: readonly PositionId[];
  // Per-id LWW liveness registers (ADR 016), keyed by `pidKey`. Mirror the atom `livenessId`
  // model: every remove/revive WRITE goes here, and the entry whose livenessId stamp wins
  // `stampCompare` (clock first, the writer's name only on a tie) is the one that's live — so a
  // later revive (higher clock) un-does an earlier remove regardless of delivery order, the
  // axis-level analogue of atom undo. Object key ORDER carries
  // no meaning (canonicalJson sorts keys on serialize, and equality checks compare structurally),
  // so — unlike the merges/deletedMerges arrays below — no explicit sort-on-write is needed here.
  readonly rowLiveness?: Readonly<Record<string, LivenessEntry>>;
  readonly colLiveness?: Readonly<Record<string, LivenessEntry>>;
  // merges: a merged-cell span (anchor cell + the row/col ids it spans). Overlap resolution
  // happens on READ (Task 2), but the stored array is kept SORTED BY ID (like the pre-register
  // dead-set used to be) so concurrent disjoint merges converge to a byte-identical props array
  // across rebase orders — else project(), which forwards props verbatim, would diverge even
  // though the live view converges. unmerge TOMBSTONES via mergeLiveness (never pruned, same
  // register pattern as rows/cols); deletedMerges (below) is the legacy load-compat fallback.
  readonly merges?: readonly Merge[];
  // LEGACY load-compat ONLY (ADR 016) — see deletedRows/deletedCols above; mergeLiveness is the
  // live write target.
  readonly deletedMerges?: readonly PositionId[];
  readonly mergeLiveness?: Readonly<Record<string, LivenessEntry>>;
}

// One per-id LWW liveness register entry (ADR 016) — mirrors the atom `livenessId` model at the
// row/column/merge axis. `deleted` is the register's current verdict; `livenessId` is the stamp
// that WON it (highest by `stampCompare`: the clock first, then the writer's name, then its
// counter), so a stale writer's entry never clobbers a fresher one regardless of delivery order.
export interface LivenessEntry {
  readonly deleted: boolean;
  readonly livenessId: Stamp;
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
  | { readonly kind: "mergeCells"; readonly id: PositionId; readonly anchorRow: PositionId; readonly anchorCol: PositionId; readonly rows: readonly PositionId[]; readonly cols: readonly PositionId[] }
  // The liveness-write change (ADR 016): one kind per axis (row/col/merge), each a register
  // write — `deleted:true` for remove, `deleted:false` for revive — carrying the `livenessId`
  // that decides the LWW race (see `writeLiveness`). Replaces the old `removeRow`/`removeColumn`/
  // `unmergeCells` tombstone-only kinds; `removeRow`/`reviveRow` etc. below are the public sugar
  // that construct these.
  | { readonly kind: "setRowLiveness" | "setColLiveness" | "setMergeLiveness"; readonly id: PositionId; readonly deleted: boolean; readonly livenessId: PositionId };

const hasId = (list: readonly PositionId[] | undefined, id: PositionId): boolean => (list ?? []).some((p) => pidEquals(p, id));

// `pidKey` is the register's map key (same `agent:counter` shape as `pk`, kept as a separate
// name since it's the register-specific seam other facets — e.g. Task 2's invertChange — will
// use to look up an id's current liveness entry).
export const pidKey = (id: PositionId): string => `${id.agent}:${id.counter}`;

// LWW register write (ADR 016): keep the entry whose livenessId stamp wins `stampCompare` (clock,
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
// deterministic ordered splice; remove/revive = LWW REGISTER WRITE (ADR 016) — retain the id in
// rowIds/colIds/merges (so a concurrent insert-after-it, or an unmerge, still finds it), write
// `{deleted, livenessId}` into the axis's liveness register. Idempotent (same write twice is a
// no-op past the first) + order-independent (LWW by stampCompare) -> convergent regardless of
// delivery order, including remove/revive races on the SAME id.
export const applyTableChange = (island: IslandRun, c: TableChange, clock: number): IslandRun => {
  const p = island.props as unknown as TableProps;
  if (c.kind === "addRow") return { ...island, props: { ...p, rowIds: insertOrdered(p.rowIds, c.id, c.after) } };
  if (c.kind === "addColumn") return { ...island, props: { ...p, colIds: insertOrdered(p.colIds, c.id, c.after) } };
  // mergeCells = APPEND, then SORT BY ID: overlaps between concurrent merges resolve on READ
  // (Task 2), so both survive -- but the STORED array still needs a canonical order. Sort merges
  // by id here: two agents merging DIFFERENT regions otherwise produce [A,B] vs [B,A] across
  // rebase orders, and project() (which forwards props verbatim) would diverge cross-agent even
  // though resolveMerges re-sorts survivors so the live view converges. resolveMerges is
  // order-indifferent, so the sort is invisible downstream.
  if (c.kind === "mergeCells") {
    const merge: Merge = { id: c.id, anchorRow: c.anchorRow, anchorCol: c.anchorCol, rows: c.rows, cols: c.cols };
    return { ...island, props: { ...p, merges: [...(p.merges ?? []), merge].slice().sort((a, b) => pidCompare(a.id, b.id)) } };
  }
  if (c.kind === "setRowLiveness") return { ...island, props: { ...p, rowLiveness: writeLiveness(p.rowLiveness, c.id, c.deleted, c.livenessId, clock) } };
  if (c.kind === "setColLiveness") return { ...island, props: { ...p, colLiveness: writeLiveness(p.colLiveness, c.id, c.deleted, c.livenessId, clock) } };
  if (c.kind === "setMergeLiveness") return { ...island, props: { ...p, mergeLiveness: writeLiveness(p.mergeLiveness, c.id, c.deleted, c.livenessId, clock) } };
  return island; // unreachable — TableChange's kinds are exhausted above
};

// Pin 1 support (ADR 017, `applyExternal`'s clock-advance — island-registry.ts's
// `IslandModelFacet.idsInChange`): every PositionId a `TableChange` payload carries.
// Liberal, not "minted-only" — `id`/`livenessId` are always freshly minted by the
// writer, but `after`/`anchorRow`/`anchorCol`/`rows`/`cols` are references to
// already-existing ids; enumerating them too is harmless (observe no-ops on a
// non-advancing id) and simpler than trying to split "minted" from "referenced".
export const idsInTableChange = (c: TableChange): PositionId[] => {
  const ids: PositionId[] = [c.id];
  // A `switch` on `c.kind` (not an if/else-if `||` chain) -- TS's discriminated-union
  // narrowing doesn't fully eliminate a member whose OWN `kind` field is itself a union of
  // several literals (e.g. `"addRow" | "addColumn"`) from a negated (`else`) branch built
  // out of separate equality checks, even chained across all its literals; `switch` narrows
  // it correctly.
  switch (c.kind) {
    case "addRow":
    case "addColumn":
      if (c.after !== "start") ids.push(c.after);
      break;
    case "mergeCells":
      ids.push(c.anchorRow, c.anchorCol, ...c.rows, ...c.cols);
      break;
    default: // setRowLiveness / setColLiveness / setMergeLiveness
      ids.push(c.livenessId);
  }
  return ids;
};

/** IDs allocated by this change itself, excluding references to existing table structure. */
export const mintedIdsInTableChange = (c: TableChange): PositionId[] => {
  switch (c.kind) {
    case "addRow":
    case "addColumn":
    case "mergeCells":
      return [c.id];
    default:
      return [c.livenessId];
  }
};

// Pin 1 support (mirrors `idsInTableChange` above, for `IslandModelFacet.idsInProps`):
// every PositionId a FULL `TableProps` object carries — read when an island run is
// INSERTED wholesale (e.g. a splice bringing in an already-populated `tableIsland(...)`),
// so the clock advances past every id the table starts out holding, not just its own
// top-level `id`. Liberal, same rationale as above: the legacy `deletedRows`/
// `deletedCols`/`deletedMerges` lists and the liveness registers' `livenessId`s are
// included too, even though a register write's LWW loser is already superseded.
export const idsInTableProps = (props: TableProps): PositionId[] => {
  const ids: PositionId[] = [...props.rowIds, ...props.colIds];
  if (props.deletedRows) ids.push(...props.deletedRows);
  if (props.deletedCols) ids.push(...props.deletedCols);
  if (props.rowLiveness) for (const e of Object.values(props.rowLiveness)) ids.push(e.livenessId);
  if (props.colLiveness) for (const e of Object.values(props.colLiveness)) ids.push(e.livenessId);
  if (props.merges) for (const m of props.merges) ids.push(m.id, m.anchorRow, m.anchorCol, ...m.rows, ...m.cols);
  if (props.deletedMerges) ids.push(...props.deletedMerges);
  if (props.mergeLiveness) for (const e of Object.values(props.mergeLiveness)) ids.push(e.livenessId);
  return ids;
};

const change = (islandId: PositionId, c: TableChange, path?: Path): IslandChange =>
  path && path.length ? { op: "island", islandId, change: c, path } : { op: "island", islandId, change: c };
// Structural op builders. Each names the `props` field it writes: disjoint fields commute (row
// vs column edits never contend); same-field edits converge by the reducer above. remove/revive
// (ADR 016 pin 1) construct a liveness-write change and REQUIRE a `livenessId` — id-less remove
// is a construction error, mirroring the atom `livenessId` model.
export const addRow = (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): IslandChange => change(islandId, { kind: "addRow", id, after }, path); // touches rowIds
export const addColumn = (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): IslandChange => change(islandId, { kind: "addColumn", id, after }, path); // touches colIds
export const mergeCells = (islandId: PositionId, id: PositionId, anchorRow: PositionId, anchorCol: PositionId, rows: readonly PositionId[], cols: readonly PositionId[], path?: Path): IslandChange => change(islandId, { kind: "mergeCells", id, anchorRow, anchorCol, rows, cols }, path); // touches merges
export const removeRow = (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path): IslandChange => change(islandId, { kind: "setRowLiveness", id, deleted: true, livenessId }, path); // touches rowLiveness
export const reviveRow = (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path): IslandChange => change(islandId, { kind: "setRowLiveness", id, deleted: false, livenessId }, path); // touches rowLiveness
export const removeColumn = (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path): IslandChange => change(islandId, { kind: "setColLiveness", id, deleted: true, livenessId }, path); // touches colLiveness
export const reviveColumn = (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path): IslandChange => change(islandId, { kind: "setColLiveness", id, deleted: false, livenessId }, path); // touches colLiveness
export const unmergeCells = (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path): IslandChange => change(islandId, { kind: "setMergeLiveness", id, deleted: true, livenessId }, path); // touches mergeLiveness
export const reviveMerge = (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path): IslandChange => change(islandId, { kind: "setMergeLiveness", id, deleted: false, livenessId }, path); // touches mergeLiveness

// --- The table's slot/liveness helpers (moved here from core `model/islands.ts` in Task 3,
// so MODEL names no table concept). `pk` is the `agent:counter` id format; `cellKey`
// composes a slot id from a (rowId, colId) pair; liveRowIds/liveColIds filter the full
// id-lists by the dead-set. Consumed by the projection + view facets below and re-exported
// (via @zettel/test-islands) to the upstream tests/fuzz that author table fixtures.
const emptyCellDoc = (): Doc => ({ store: arrayStore([]), markOps: [], unplaced: new Map() });
const pk = (p: PositionId): string => `${p.agent}:${p.counter}`;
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

// Per-id deadness readers (ADR 016) — the seam other facets (e.g. Task 2's invertChange, which
// needs "what was this id's liveness before this change") read a single id's verdict through,
// without re-deriving the whole live list.
export const isRowDead = (island: IslandRun, id: PositionId): boolean => { const p = island.props as unknown as TableProps; return isDead(id, p.rowLiveness, p.deletedRows); };
export const isColDead = (island: IslandRun, id: PositionId): boolean => { const p = island.props as unknown as TableProps; return isDead(id, p.colLiveness, p.deletedCols); };
export const isMergeDead = (island: IslandRun, id: PositionId): boolean => { const p = island.props as unknown as TableProps; return isDead(id, p.mergeLiveness, p.deletedMerges); };

// The invert facet (ADR 016 / island-registry.ts's `IslandModelFacet.invertChange`),
// registered below. BASE-DIFF style, like the core splice/mark inverses: it restores
// `island`'s (the PRE-op state) own value rather than telescoping a fixed "undo the
// action" rule, so undoing a REDUNDANT write (e.g. removing an already-dead row) is a
// no-visible-change restore, not a fresh delete-of-the-already-dead.
//
// - `addRow`/`addColumn`/`mergeCells` are pure ADDITIONS to a grow-only set (ids/merges
//   are never retracted, per the prop-taxonomy rule) — undo can't un-add, so it HIDES
//   the added id instead, via a liveness-register write (`deleted: true`).
// - `setRowLiveness`/`setColLiveness`/`setMergeLiveness` (remove/revive) are register
//   writes — undo restores the id's EFFECTIVE liveness verdict `island` (the pre-op
//   state) already carries, read through `isRowDead`/`isColDead`/`isMergeDead` — the
//   same reader every other facet uses, so "before" here means exactly what those
//   readers mean everywhere else (register entry, falling back to the legacy list).
// Every write's inverse carries a FRESH `livenessId` from `alloc` — never the original
// op's id. The undo that carries it is stamped with a fresh, higher clock, so it wins
// `stampCompare` on the clock; the fresh counter (`alloc` is seeded past the acting agent's
// high-water by the caller, e.g. History) settles a same-agent tie at equal clocks. All six `TableChange` kinds are handled: this never returns
// null (the table facet has no non-invertible change).
export const invertTableChange = (island: IslandRun, c: TableChange, alloc: Allocator): TableChange => {
  const freshId = (): PositionId => alloc.alloc(1)[0]!;
  if (c.kind === "addRow") return { kind: "setRowLiveness", id: c.id, deleted: true, livenessId: freshId() };
  if (c.kind === "addColumn") return { kind: "setColLiveness", id: c.id, deleted: true, livenessId: freshId() };
  if (c.kind === "mergeCells") return { kind: "setMergeLiveness", id: c.id, deleted: true, livenessId: freshId() };
  if (c.kind === "setRowLiveness") return { kind: "setRowLiveness", id: c.id, deleted: isRowDead(island, c.id), livenessId: freshId() };
  if (c.kind === "setColLiveness") return { kind: "setColLiveness", id: c.id, deleted: isColDead(island, c.id), livenessId: freshId() };
  return { kind: "setMergeLiveness", id: c.id, deleted: isMergeDead(island, c.id), livenessId: freshId() }; // setMergeLiveness — TableChange's kinds are exhausted above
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

// --- Read-time span resolution (Task 2). `resolveMerges` is the PURE, deterministic, PUBLIC
// resolver that turns a table's `merges` (+ its live row/col sets) into the effective span
// layout, resolving EVERY degeneracy a concurrent edit can produce and COUNTING each one in
// `notes`. It never mutates props; overlap/split/anchor policy is versioned FORMAT SEMANTICS.

// An effective (post-resolution) span: which cell renders it (`anchorRow`/`anchorCol`, possibly
// promoted from a dead original anchor) and how many live rows/cols it covers.
export interface EffectiveMerge {
  readonly id: PositionId;
  readonly anchorRow: PositionId;
  readonly anchorCol: PositionId;
  readonly rowSpan: number;
  readonly colSpan: number;
}

// Every degeneracy the resolver collapses is surfaced as a ResolveNote so callers (repairs,
// tests, telemetry) can SEE what convergence did rather than guessing from the diff.
export type ResolveNote =
  | { readonly kind: "dropped-empty"; readonly mergeId: PositionId }
  | { readonly kind: "dissolved-split"; readonly mergeId: PositionId }
  | { readonly kind: "dissolved-overlap"; readonly loserId: PositionId; readonly winnerId: PositionId }
  | { readonly kind: "anchor-promoted"; readonly mergeId: PositionId; readonly fromRow: PositionId; readonly fromCol: PositionId; readonly toRow: PositionId; readonly toCol: PositionId };

// inclusive index-range intersection (rectangles are [minRowIdx..maxRowIdx] × [minColIdx..maxColIdx])
const rangesOverlap = (a: readonly [number, number], b: readonly [number, number]): boolean => a[0] <= b[1] && b[0] <= a[1];
const rectsIntersect = (
  aRow: readonly [number, number], aCol: readonly [number, number],
  bRow: readonly [number, number], bCol: readonly [number, number],
): boolean => rangesOverlap(aRow, bRow) && rangesOverlap(aCol, bCol);

interface Survivor {
  readonly id: PositionId;
  readonly anchorRow: PositionId;
  readonly anchorCol: PositionId;
  readonly lr: readonly PositionId[]; // live covered rows, in live order
  readonly lc: readonly PositionId[]; // live covered cols, in live order
  readonly rowRange: readonly [number, number];
  readonly colRange: readonly [number, number];
}

export const resolveMerges = (
  props: TableProps,
): { readonly merges: readonly EffectiveMerge[]; readonly covered: ReadonlySet<SlotId>; readonly notes: readonly ResolveNote[] } => {
  const liveRows = liveIds(props.rowIds, props.rowLiveness, props.deletedRows);
  const liveCols = liveIds(props.colIds, props.colLiveness, props.deletedCols);
  const rowIndex = new Map<string, number>();
  liveRows.forEach((r, i) => rowIndex.set(pk(r), i));
  const colIndex = new Map<string, number>();
  liveCols.forEach((c, i) => colIndex.set(pk(c), i));

  const notes: ResolveNote[] = [];

  // Steps 1+2 — process merges in props.merges order (fixed => deterministic notes): filter
  // dead ids, drop empty, dissolve insertion-split (non-contiguous live rectangle).
  const survivors: Survivor[] = [];
  for (const merge of props.merges ?? []) {
    if (isDead(merge.id, props.mergeLiveness, props.deletedMerges)) continue;
    const lr = liveRows.filter((r) => hasId(merge.rows, r)); // live order
    const lc = liveCols.filter((c) => hasId(merge.cols, c));
    if (lr.length === 0 || lc.length === 0) { notes.push({ kind: "dropped-empty", mergeId: merge.id }); continue; }
    // lr/lc are in live order, so their index lists are strictly ascending; contiguous iff the
    // count fills the span [min..max]. Whole-row/col REMOVAL closes the live grid up (dead ids
    // filtered out), so it stays contiguous — only an INSERTION between covered rows leaves a gap.
    const rMin = rowIndex.get(pk(lr[0]!))!, rMax = rowIndex.get(pk(lr[lr.length - 1]!))!;
    const cMin = colIndex.get(pk(lc[0]!))!, cMax = colIndex.get(pk(lc[lc.length - 1]!))!;
    if (lr.length !== rMax - rMin + 1 || lc.length !== cMax - cMin + 1) { notes.push({ kind: "dissolved-split", mergeId: merge.id }); continue; }
    survivors.push({ id: merge.id, anchorRow: merge.anchorRow, anchorCol: merge.anchorCol, lr, lc, rowRange: [rMin, rMax], colRange: [cMin, cMax] });
  }

  // Step 3 — overlap: descending-id greedy (higher op id wins by `pidCompare`, ADR 012). This
  // is NOT a clocked register: a merge's id carries no clock, so overlap stays decided by
  // name then counter, deterministically on every replica. Accept a
  // survivor iff its rectangle is disjoint from every accepted one; else dissolve it against the
  // FIRST accepted rectangle it intersects.
  const ordered = survivors.slice().sort((a, b) => pidCompare(b.id, a.id));
  const accepted: Survivor[] = [];
  for (const s of ordered) {
    const winner = accepted.find((w) => rectsIntersect(w.rowRange, w.colRange, s.rowRange, s.colRange));
    if (winner) notes.push({ kind: "dissolved-overlap", loserId: s.id, winnerId: winner.id });
    else accepted.push(s);
  }

  // Step 4 — anchor: promote a dead anchor to the top-left live covered cell (lr[0], lc[0], both
  // in live order). Then emit EffectiveMerge + add covered cells (rectangle MINUS the anchor).
  const merges: EffectiveMerge[] = [];
  const covered = new Set<SlotId>();
  for (const s of accepted) {
    let anchorRow = s.anchorRow, anchorCol = s.anchorCol;
    if (!rowIndex.has(pk(anchorRow)) || !colIndex.has(pk(anchorCol))) {
      const toRow = s.lr[0]!, toCol = s.lc[0]!;
      notes.push({ kind: "anchor-promoted", mergeId: s.id, fromRow: anchorRow, fromCol: anchorCol, toRow, toCol });
      anchorRow = toRow; anchorCol = toCol;
    }
    merges.push({ id: s.id, anchorRow, anchorCol, rowSpan: s.lr.length, colSpan: s.lc.length });
    for (const r of s.lr) for (const c of s.lc) {
      if (pidEquals(r, anchorRow) && pidEquals(c, anchorCol)) continue;
      covered.add(cellKey(r, c));
    }
  }

  return { merges, covered, notes };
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
// per grid row and one visual `<td data-z-table-cell>` per visible cell. An ordinary cell is
// itself the `ce=true data-z-slot` editing host; a merged cell contains one such host per source
// document. Each slot interior is rendered via `ctx.renderBlock` like top-level content and gets
// its OWN throwaway OffsetMap
// (`ctx.newOffsetMap()`) that render.ts never merges into the root's map — the root records
// the whole table as ONE opaque inline position, so its caret/offset space never sees a
// cell-interior node. This is where `data-z-slot` is EMITTED: the attribute name is the
// GENERIC cross-island-type host marker (a nested foreign island's host — e.g. a figure's
// `<figcaption>` — carries the same attribute name with a different value format), lives in
// this facet, both written here and (below) read by `binding.enumerateHosts`.
//
// Span-aware: covered coordinates still omit their own `<td>`, but their slot documents are
// rendered as independent editable hosts inside the merged anchor cell. This makes merging
// visibly lossless for arbitrary rich cell documents while preserving each original slot
// verbatim for a later split. `data-z-table-cell` identifies the one visual grid cell;
// `data-z-slot` continues to identify each independently bound editable document.
const renderTable = (node: IslandNode, ctx: IslandRenderCtx): HTMLElement => {
  const props = node.props;
  const grid = node.grid ?? [];
  const table = document.createElement("table");
  const islandZid = ctx.zid(node.id);
  table.setAttribute("data-z-island", islandZid);
  table.setAttribute("contenteditable", "false");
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
  const { merges: effMerges, covered } = resolveMerges(props as unknown as TableProps);
  const anchors = new Map<SlotId, EffectiveMerge>();
  for (const m of effMerges) anchors.set(cellKey(m.anchorRow, m.anchorCol), m);
  for (let r = 0; r < grid.length; r++) {
    const tr = document.createElement("tr");
    const row = grid[r]!;
    for (let c = 0; c < row.length; c++) {
      const rowId = rowIds[r], colId = colIds[c];
      const slotId = rowId && colId ? cellKey(rowId, colId) : `${r}:${c}`; // defensive: grid/id-list length mismatch shouldn't happen
      if (covered.has(slotId)) continue; // its document is rendered inside the merged anchor's <td>
      const td = document.createElement("td");
      td.setAttribute("data-z-table-cell", `${islandZid}|${slotId}`);
      const anchor = anchors.get(slotId);
      if (anchor) {
        td.setAttribute("contenteditable", "false");
        td.className = "z-table-merged-cell";
        if (anchor.colSpan > 1) td.setAttribute("colspan", String(anchor.colSpan));
        if (anchor.rowSpan > 1) td.setAttribute("rowspan", String(anchor.rowSpan));
        for (let mr = r; mr < r + anchor.rowSpan; mr++) {
          for (let mc = c; mc < c + anchor.colSpan; mc++) {
            const mergedRow = rowIds[mr], mergedColumn = colIds[mc];
            if (mergedRow === undefined || mergedColumn === undefined) continue;
            const mergedSlotId = cellKey(mergedRow, mergedColumn);
            const slot = document.createElement("div");
            slot.className = "z-table-merged-slot";
            slot.setAttribute("contenteditable", "true");
            slot.setAttribute("data-z-slot", `${islandZid}|${mergedSlotId}`);
            const slotMap = ctx.newOffsetMap();
            for (const child of grid[mr]?.[mc]?.children ?? []) slot.appendChild(ctx.renderBlock(child, slotMap));
            td.appendChild(slot);
          }
        }
      } else {
        td.setAttribute("contenteditable", "true");
        td.setAttribute("data-z-slot", `${islandZid}|${slotId}`);
        const cellMap = ctx.newOffsetMap(); // throwaway -- root map never merges this
        for (const child of row[c]!.children) td.appendChild(ctx.renderBlock(child, cellMap));
      }
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  return table;
};

// VIEW facet — host discovery: the cells a table exposes as nested editing hosts. The
// facet OWNS the `data-z-slot` selector + the `<islandZid>|<rowZid>|<colZid>` parse: it
// reads each editing host's `data-z-slot`, strips the leading islandZid, and returns the slot
// `Path` [{islandId, slotId}] (slotId = `<rowZid>|<colZid>`, cellKey's format). Core mount
// consumes {host, slotPath} generically and never names `data-z-slot`.
//
// `data-z-slot` is GENERIC across island types (islands are recursive — a figure nested
// inside a table cell puts a `<figcaption data-z-slot="figureZid|caption">` INSIDE the
// table's element), so a plain `querySelectorAll("[data-z-slot]")` would cross-capture a
// nested foreign island's host. The filter below rejects any host whose value doesn't
// STRICT-PARSE to table's own 3-part `<islandZid>|<rowZid>|<colZid>` shape with a leading
// zid equal to THIS island's — a figure's 2-part `<figureZid>|caption` value never matches.
//
// A merged visual `<td>` may expose several descendant slot hosts. The same strict key parser
// binds each one to its original cell document; foreign nested-island hosts remain rejected.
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
// Idempotent — `defineIsland*` is a map set. `createEditor` (@zettel/editor) calls it unless
// told not to; a bare `mount` does not, so a host mounting directly registers it itself. Test
// setup calls it via `@zettel/test-islands`'s registerBuiltinIslandsForTest.
export const registerTableIsland = (): void => {
  defineIslandModel("table", {
    applyChange: (island, c, clock) => applyTableChange(island as IslandRun, c as TableChange, clock),
    fieldTouches: { addRow: ["rowIds"], addColumn: ["colIds"], mergeCells: ["merges"], setRowLiveness: ["rowLiveness"], setColLiveness: ["colLiveness"], setMergeLiveness: ["mergeLiveness"] },
    invertChange: (island, c, alloc) => invertTableChange(island as IslandRun, c as TableChange, alloc),
    idsInChange: (c) => idsInTableChange(c as TableChange),
    mintedIdsInChange: (c) => mintedIdsInTableChange(c as TableChange),
    idsInProps: (props) => idsInTableProps(props as unknown as TableProps),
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
