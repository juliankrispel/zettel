/// <reference lib="dom" />
// The table island. Its rows and columns are two slots, `rows` and `columns`, holding one block
// marker per row or column in order; a cell is the slot keyed `row|column`. Adding or removing a
// row is an ordinary splice into `rows`, so core orders concurrent inserts, decides remove against
// revive, and inverts it for undo. The package registers nothing: core projects every stored slot.
//
// Imports only the public `@zettel/model` seam and the `@zettel/view-dom/island-view` subpath, and
// carries the `dom` lib reference so the view type-checks in DOM-less programs that import it.
import { arrayStore, createDoc, defineIsland, marker } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, Path, Splice } from "@zettel/model";
import { view } from "@zettel/view-dom/island-view";

const pk = (p: PositionId): string => `${p.peer}:${p.counter}`;
/** The name of the slot holding the cell at row `rowId` and column `colId`. */
export const cellKey =(rowId: PositionId, colId: PositionId): SlotId => `${pk(rowId)}|${pk(colId)}`;

// Row and column markers are the table's own type, which no schema declares: nothing reads their
// type, and the slot is never drawn.
const AXIS = "table-axis";
const axis = (ids: readonly PositionId[]): Doc => createDoc(arrayStore(ids.map((id) => marker(id, AXIS))));

/** A table island run at `id` with `rows` and `columns`, in order, and the cell documents in
 *  `cells` (by `cellKey`); a cell left out is empty. A host inserts it with a splice. */
export const tableIsland = (
  id: PositionId,
  rows: readonly PositionId[],
  columns: readonly PositionId[],
  cells: Readonly<Record<SlotId, Doc>> = {},
): IslandRun => ({
  kind: "island",
  id,
  islandType: "table",
  props: {},
  slots: { rows: axis(rows), columns: axis(columns), ...cells },
});

const into = (islandId: PositionId, slotId: SlotId, path?: Path): Path => [...(path ?? []), { islandId, slotId }];

const add = (slotId: SlotId) => (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): Splice => ({
  op: "splice",
  deleteIds: [],
  insert: { after: after === "start" ? "doc-start" : after, content: [marker(id, AXIS)] },
  path: into(islandId, slotId, path),
});

const remove = (slotId: SlotId) => (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path): Splice => ({
  op: "splice",
  deleteIds: [id],
  livenessId,
  path: into(islandId, slotId, path),
});

/** The op that adds row `id` to the table `islandId` after row `after` (`"start"`: first); `path`
 *  names the slot holding the table when it is not in the outer document. */
export const addRow = add("rows");
/** The op that adds column `id` to the table `islandId` after column `after`, as `addRow`. */
export const addColumn = add("columns");
/** The op that removes row `id` from the table `islandId`, named `livenessId` (a fresh id); its
 *  cells stay stored. `path` as `addRow`'s. */
export const removeRow = remove("rows");
/** The op that removes column `id` from the table `islandId`, as `removeRow`. */
export const removeColumn = remove("columns");

export {
  tableContext, createTableRuns, addRowAfter, addRowBefore, deleteCurrentRow,
  addColumnAfter, addColumnBefore, deleteCurrentColumn, toggleHeaderRow,
  focusTableCell, tabToCell, attachTableNavigation,
  type TableEditor, type TableContext,
} from "./commands.js";

/** The table a host lists in `views` and its schema declares. Its view draws one `tr` per live
 *  row and one `td` (or `th` on row 0 when `headerRow` is true) per live row × live column, each
 *  cell its own region. It claims a pasted `<table>` with a cell: spans become a plain grid, a
 *  spanning cell's content at its top-left. */
export const table = view(defineIsland("table", { attrs: { headerRow: "boolean" } }), (node, ctx) => {
  const el = document.createElement("table");
  const rows = ctx.blocks("rows"), cols = ctx.blocks("columns");
  const hasHeader = node.attrs.headerRow === true;
  rows.forEach((row, rowIndex) => {
    const tr = document.createElement("tr");
    const cellTag = hasHeader && rowIndex === 0 ? "th" : "td";
    for (const col of cols) tr.appendChild(ctx.slot(cellKey(row, col), document.createElement(cellTag)));
    el.appendChild(tr);
  });
  return el;
}, {
  fromHtml: (el) => {
    if (el.tagName !== "TABLE") return null;
    const rows = [...el.querySelectorAll(":scope > * > tr, :scope > tr")];
    const placed: { el: Element; row: number; col: number }[] = [];
    const occupied = new Set<string>();
    let width = 0;
    rows.forEach((row, r) => {
      let c = 0;
      for (const cell of row.querySelectorAll<HTMLTableCellElement>(":scope > th, :scope > td")) {
        while (occupied.has(`${r}:${c}`)) c++;
        const rowSpan = cell.rowSpan || 1, colSpan = cell.colSpan || 1;
        placed.push({ el: cell, row: r, col: c });
        for (let rr = r; rr < Math.min(r + rowSpan, rows.length); rr++) for (let cc = c; cc < c + colSpan; cc++) occupied.add(`${rr}:${cc}`);
        c += colSpan;
        width = Math.max(width, c);
      }
    });
    if (width === 0) return null;
    return (ctx) => {
      const rowIds = rows.map(() => ctx.alloc.alloc(1)[0]!);
      const colIds = Array.from({ length: width }, () => ctx.alloc.alloc(1)[0]!);
      const cells = Object.fromEntries(placed.map((cell) => [cellKey(rowIds[cell.row]!, colIds[cell.col]!), ctx.slot(cell.el.childNodes)]));
      return tableIsland(ctx.alloc.alloc(1)[0]!, rowIds, colIds, cells);
    };
  },
});
