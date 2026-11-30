/// <reference lib="dom" />
// The table island. Its rows and columns are two slots, `rows` and `columns`, holding one block
// marker per row or column in order; a cell is the slot keyed `row|column`. Adding or removing a
// row is an ordinary splice into `rows`, so core orders concurrent inserts, decides remove against
// revive, and inverts it for undo. The package registers nothing: core projects every stored slot.
//
// Imports only the public `@zettel/model` seam and the `@zettel/view-dom/island-view` subpath, and
// carries the `dom` lib reference so the view type-checks in DOM-less programs that import it.
import { arrayStore, marker } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, Path, Splice } from "@zettel/model";
import type { IslandView } from "@zettel/view-dom/island-view";

const pk = (p: PositionId): string => `${p.peer}:${p.counter}`;
export const cellKey = (rowId: PositionId, colId: PositionId): SlotId => `${pk(rowId)}|${pk(colId)}`;

// Row and column markers are paragraphs: nothing reads their type, and the slot is never drawn.
const axis = (ids: readonly PositionId[]): Doc => ({ store: arrayStore(ids.map((id) => marker(id, "paragraph"))), markOps: [] });

export const tableIsland = (
  id: PositionId,
  rowIds: readonly PositionId[],
  colIds: readonly PositionId[],
  cells: Readonly<Record<SlotId, Doc>> = {},
): IslandRun => ({
  kind: "island",
  id,
  islandType: "table",
  props: {},
  slots: { rows: axis(rowIds), columns: axis(colIds), ...cells },
});

const into = (islandId: PositionId, slotId: SlotId, path?: Path): Path => [...(path ?? []), { islandId, slotId }];

const add = (slotId: SlotId) => (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): Splice => ({
  op: "splice",
  deleteIds: [],
  insert: { after: after === "start" ? "doc-start" : after, content: [marker(id, "paragraph")] },
  path: into(islandId, slotId, path),
});

const remove = (slotId: SlotId) => (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path): Splice => ({
  op: "splice",
  deleteIds: [id],
  livenessId,
  path: into(islandId, slotId, path),
});

export const addRow = add("rows");
export const addColumn = add("columns");
export const removeRow = remove("rows");
export const removeColumn = remove("columns");

// One `tr` per live row and one `td` per live row × live column, each cell its own region.
export const tableView: IslandView = {
  render: (node, ctx) => {
    const table = document.createElement("table");
    const islandZid = ctx.zid(node.id);
    const rows = ctx.blocks("rows"), cols = ctx.blocks("columns");
    for (const row of rows) {
      const tr = document.createElement("tr");
      for (const col of cols) {
        const td = document.createElement("td");
        td.setAttribute("data-z-table-cell", `${islandZid}|${cellKey(row, col)}`);
        ctx.slot(cellKey(row, col), td);
        tr.appendChild(td);
      }
      table.appendChild(tr);
    }
    return table;
  },
};
