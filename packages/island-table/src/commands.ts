/// <reference lib="dom" />
import {
  createDoc, docAtPath, findIslandAt, liveBlockIds, marker, pid, setIslandAttr, sumTree,
  type Allocator, type Doc, type Op, type Path, type PositionId, type Run, type SlotId,
} from "@zettel/model";
import { addColumn, addRow, cellKey, removeColumn, removeRow, tableIsland } from "./index.js";

/** Minimal editor surface required by table commands (satisfied structurally by `@zettel/editor`'s `Editor`). */
export interface TableEditor {
  readonly peer: string;
  readonly doc: Doc;
  activeSelection(): { readonly path: Path } | null;
  dispatchRoot(op: Op | readonly Op[]): void;
}

/** Resolved grid position of the active selection inside a table island. */
export interface TableContext {
  readonly islandId: PositionId;
  readonly outerPath: Path;
  readonly rows: readonly PositionId[];
  readonly cols: readonly PositionId[];
  readonly rowIndex: number;
  readonly colIndex: number;
  readonly rowId: PositionId;
  readonly colId: PositionId;
  readonly headerRow: boolean;
}

let cmdSeq = 0;
const freshId = (peer: string, doc: Doc): PositionId => {
  // Mint above the doc's existing counters for this peer so dispatched ids never collide.
  let max = cmdSeq;
  for (const r of doc.store.runs()) {
    if (r.kind === "text") {
      if (r.startId.peer === peer) max = Math.max(max, r.startId.counter + r.text.length);
    } else if (r.id.peer === peer) {
      max = Math.max(max, r.id.counter + 1);
    }
  }
  cmdSeq = max + 1;
  return pid(peer, cmdSeq);
};

const pidKey = (p: PositionId): string => `${p.peer}:${p.counter}`;

/** Returns the active table's geometry when the editor selection sits inside a table cell, or `null`. */
export const tableContext = (editor: TableEditor): TableContext | null => {
  const active = editor.activeSelection();
  if (active === null || active.path.length === 0) return null;
  const last = active.path[active.path.length - 1]!;
  const outerPath = active.path.slice(0, -1);
  const found = findIslandAt(editor.doc, outerPath, last.islandId);
  if (found === undefined || found.island.islandType !== "table") return null;

  const rowsDoc = found.island.slots["rows"];
  const colsDoc = found.island.slots["columns"];
  if (rowsDoc === undefined || colsDoc === undefined) return null;
  const rows = liveBlockIds(rowsDoc);
  const cols = liveBlockIds(colsDoc);

  const sep = last.slotId.indexOf("|");
  if (sep <= 0) return null;
  const rk = last.slotId.slice(0, sep);
  const ck = last.slotId.slice(sep + 1);
  const rowIndex = rows.findIndex((r) => pidKey(r) === rk);
  const colIndex = cols.findIndex((c) => pidKey(c) === ck);
  if (rowIndex === -1 || colIndex === -1) return null;

  const outerDoc = outerPath.length === 0 ? editor.doc : docAtPath(editor.doc, outerPath);
  const off = outerDoc.store.offsetOf(last.islandId);
  const headerRow = off !== null && outerDoc.marks.slice(outerDoc.store, off, off + 1).attrsAt(off)["headerRow"] === true;

  return Object.freeze({
    islandId: last.islandId,
    outerPath,
    rows,
    cols,
    rowIndex,
    colIndex,
    rowId: rows[rowIndex]!,
    colId: cols[colIndex]!,
    headerRow,
  });
};

/** Builds `[marker, tableIsland]` runs for a fresh `rowCount × colCount` table with one empty
 *  `textBlock` paragraph in every cell (ready for `landPaste`). */
export const createTableRuns = (
  alloc: Allocator,
  rowCount: number,
  colCount: number,
  textBlock = "paragraph",
): Run[] => {
  const rows = Math.max(1, rowCount);
  const cols = Math.max(1, colCount);
  const blockMarker = alloc.alloc(1)[0]!;
  const id = alloc.alloc(1)[0]!;
  const rowIds = alloc.alloc(rows);
  const colIds = alloc.alloc(cols);
  const cells: Record<SlotId, Doc> = {};
  for (const r of rowIds) {
    for (const c of colIds) {
      cells[cellKey(r, c)] = createDoc(sumTree([marker(alloc.alloc(1)[0]!, textBlock)]));
    }
  }
  return [marker(blockMarker, textBlock), tableIsland(id, rowIds, colIds, cells)];
};

/** Adds a row immediately after the active cell's row; returns the new row's id or `null`. */
export const addRowAfter = (editor: TableEditor): PositionId | null => {
  const ctx = tableContext(editor);
  if (ctx === null) return null;
  const id = freshId(editor.peer, editor.doc);
  editor.dispatchRoot(addRow(ctx.islandId, id, ctx.rowId, ctx.outerPath));
  return id;
};

/** Adds a row immediately before the active cell's row; returns the new row's id or `null`. */
export const addRowBefore = (editor: TableEditor): PositionId | null => {
  const ctx = tableContext(editor);
  if (ctx === null) return null;
  const id = freshId(editor.peer, editor.doc);
  const after = ctx.rowIndex === 0 ? "start" : ctx.rows[ctx.rowIndex - 1]!;
  editor.dispatchRoot(addRow(ctx.islandId, id, after, ctx.outerPath));
  return id;
};

/** Deletes the active cell's row (refuses to delete the last remaining row). */
export const deleteCurrentRow = (editor: TableEditor): boolean => {
  const ctx = tableContext(editor);
  if (ctx === null || ctx.rows.length <= 1) return false;
  editor.dispatchRoot(removeRow(ctx.islandId, ctx.rowId, freshId(editor.peer, editor.doc), ctx.outerPath));
  return true;
};

/** Adds a column immediately after the active cell's column; returns the new column's id or `null`. */
export const addColumnAfter = (editor: TableEditor): PositionId | null => {
  const ctx = tableContext(editor);
  if (ctx === null) return null;
  const id = freshId(editor.peer, editor.doc);
  editor.dispatchRoot(addColumn(ctx.islandId, id, ctx.colId, ctx.outerPath));
  return id;
};

/** Adds a column immediately before the active cell's column; returns the new column's id or `null`. */
export const addColumnBefore = (editor: TableEditor): PositionId | null => {
  const ctx = tableContext(editor);
  if (ctx === null) return null;
  const id = freshId(editor.peer, editor.doc);
  const after = ctx.colIndex === 0 ? "start" : ctx.cols[ctx.colIndex - 1]!;
  editor.dispatchRoot(addColumn(ctx.islandId, id, after, ctx.outerPath));
  return id;
};

/** Deletes the active cell's column (refuses to delete the last remaining column). */
export const deleteCurrentColumn = (editor: TableEditor): boolean => {
  const ctx = tableContext(editor);
  if (ctx === null || ctx.cols.length <= 1) return false;
  editor.dispatchRoot(removeColumn(ctx.islandId, ctx.colId, freshId(editor.peer, editor.doc), ctx.outerPath));
  return true;
};

/** Toggles whether row 0 of the active table renders as `<th>` header cells. */
export const toggleHeaderRow = (editor: TableEditor): boolean => {
  const ctx = tableContext(editor);
  if (ctx === null) return false;
  const path = ctx.outerPath.length === 0 ? undefined : ctx.outerPath;
  editor.dispatchRoot(setIslandAttr(ctx.islandId, "headerRow", !ctx.headerRow, freshId(editor.peer, editor.doc), path));
  return true;
};

/** Focuses a cell's rendered host inside `rootEl` and collapses the caret to its start. */
export const focusTableCell = (
  rootEl: HTMLElement,
  islandId: PositionId,
  rowId: PositionId,
  colId: PositionId,
): boolean => {
  const slotAttr = `${pidKey(islandId)}|${cellKey(rowId, colId)}`;
  const cellEl = [...rootEl.querySelectorAll<HTMLElement>("[data-z-slot]")]
    .find((el) => el.getAttribute("data-z-slot") === slotAttr);
  if (cellEl === undefined) return false;
  cellEl.focus({ preventScroll: true });
  const sel = window.getSelection();
  if (sel !== null) {
    const walker = document.createTreeWalker(cellEl, NodeFilter.SHOW_TEXT);
    const firstText = walker.nextNode();
    const range = document.createRange();
    if (firstText !== null) range.setStart(firstText, 0);
    else range.setStart(cellEl.firstElementChild ?? cellEl, 0);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  return true;
};

/** Moves the caret to the next (`dir = 1`) or previous (`dir = -1`) cell in the active table.
 *  Pressing Tab in the last cell appends a new row below and moves into its first cell. */
export const tabToCell = (editor: TableEditor, rootEl: HTMLElement, dir: 1 | -1): boolean => {
  const ctx = tableContext(editor);
  if (ctx === null) return false;
  const totalCols = ctx.cols.length;
  const flat = ctx.rowIndex * totalCols + ctx.colIndex + dir;
  if (flat < 0) return false;
  if (flat >= ctx.rows.length * totalCols) {
    const newRow = addRowAfter(editor);
    if (newRow === null) return false;
    return focusTableCell(rootEl, ctx.islandId, newRow, ctx.cols[0]!);
  }
  const nextRow = ctx.rows[Math.floor(flat / totalCols)]!;
  const nextCol = ctx.cols[flat % totalCols]!;
  return focusTableCell(rootEl, ctx.islandId, nextRow, nextCol);
};

/** Binds `Tab` and `Shift-Tab` cell navigation inside `rootEl`; returns a teardown function. */
export const attachTableNavigation = (editor: TableEditor, rootEl: HTMLElement): (() => void) => {
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    if (tableContext(editor) === null) return;
    e.preventDefault();
    tabToCell(editor, rootEl, e.shiftKey ? -1 : 1);
  };
  rootEl.addEventListener("keydown", onKeyDown, true);
  return () => rootEl.removeEventListener("keydown", onKeyDown, true);
};
