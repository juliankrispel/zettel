import type { Editor } from "@zettel/editor";
import {
  addColumn,
  addRow,
  liveColIds,
  liveRowIds,
  mergeCells,
  removeColumn,
  removeRow,
  resolveMerges,
  unmergeCells,
  type TableProps,
} from "@zettel/island-table";
import { marker, offsetOf, pidEquals, spliceAt, type Allocator, type IslandRun, type PositionId } from "@zettel/model";

export interface TableStructureCommands {
  addTableRow(island: PositionId, after: PositionId | "start"): PositionId;
  addTableColumn(island: PositionId, after: PositionId | "start"): PositionId;
  removeTableRow(island: PositionId, row: PositionId): void;
  removeTableColumn(island: PositionId, column: PositionId): void;
  mergeTableCells(island: PositionId, rows: readonly PositionId[], columns: readonly PositionId[]): PositionId;
  splitTableMerge(island: PositionId, merge: PositionId): void;
  deleteTable(island: PositionId): void;
  insertParagraphAfterTable(island: PositionId): PositionId;
}

const tableRun = (editor: Editor, id: PositionId): IslandRun => {
  const doc = editor.doc;
  if (doc.store.isDeleted(id)) throw new Error("table: this table is no longer live");
  const found = doc.store.runsFrom(id)[Symbol.iterator]().next().value;
  if (found === undefined || found.kind !== "island" || found.islandType !== "table" || !pidEquals(found.id, id)) {
    throw new Error("table: the selected table is no longer available");
  }
  return found;
};

const selectedAxes = (
  live: readonly PositionId[],
  requested: readonly PositionId[],
  label: string,
): PositionId[] => {
  const unique = live.filter((id) => requested.some((candidate) => pidEquals(candidate, id)));
  if (unique.length !== requested.length || unique.length === 0) {
    throw new Error(`table: selected ${label} are no longer live`);
  }
  const first = live.findIndex((id) => pidEquals(id, unique[0]!));
  const last = live.findIndex((id) => pidEquals(id, unique[unique.length - 1]!));
  if (last - first + 1 !== unique.length) throw new Error(`table: selected ${label} must be contiguous`);
  return unique;
};

/**
 * Structural table gestures use the editor's root transaction/history seam. The allocator is
 * the same seat allocator mounted into the editor, so the op id and any later undo/redo ids share
 * one monotonic clock and the commit scheduler can persist every transition from `onCommit`.
 */
export const createTableStructureCommands = (opts: {
  editor(): Editor | null;
  readonly alloc: Allocator;
}): TableStructureCommands => {
  const need = (): Editor => {
    const editor = opts.editor();
    if (editor === null) throw new Error("table: the editor is not mounted");
    return editor;
  };
  return {
    addTableRow(island, after) {
      const editor = need();
      const table = tableRun(editor, island);
      if (after !== "start" && !liveRowIds(table).some((id) => pidEquals(id, after))) {
        throw new Error("table: the row insertion point is no longer live");
      }
      const added = opts.alloc.alloc(1)[0]!;
      editor.dispatchRoot(addRow(island, added, after));
      return added;
    },
    addTableColumn(island, after) {
      const editor = need();
      const table = tableRun(editor, island);
      if (after !== "start" && !liveColIds(table).some((id) => pidEquals(id, after))) {
        throw new Error("table: the column insertion point is no longer live");
      }
      const added = opts.alloc.alloc(1)[0]!;
      editor.dispatchRoot(addColumn(island, added, after));
      return added;
    },
    removeTableRow(island, row) {
      const editor = need();
      const rows = liveRowIds(tableRun(editor, island));
      if (!rows.some((id) => pidEquals(id, row))) throw new Error("table: this row is no longer live");
      if (rows.length === 1) throw new Error("table: a table must keep at least one row");
      editor.dispatchRoot(removeRow(island, row, opts.alloc.alloc(1)[0]!));
    },
    removeTableColumn(island, column) {
      const editor = need();
      const columns = liveColIds(tableRun(editor, island));
      if (!columns.some((id) => pidEquals(id, column))) throw new Error("table: this column is no longer live");
      if (columns.length === 1) throw new Error("table: a table must keep at least one column");
      editor.dispatchRoot(removeColumn(island, column, opts.alloc.alloc(1)[0]!));
    },
    mergeTableCells(island, requestedRows, requestedColumns) {
      const editor = need();
      const table = tableRun(editor, island);
      const rows = liveRowIds(table);
      const columns = liveColIds(table);
      const mergeRows = selectedAxes(rows, requestedRows, "rows");
      const mergeColumns = selectedAxes(columns, requestedColumns, "columns");
      if (mergeRows.length * mergeColumns.length < 2) throw new Error("table: select at least two cells to merge");
      const rowStart = rows.findIndex((id) => pidEquals(id, mergeRows[0]!));
      const rowEnd = rowStart + mergeRows.length - 1;
      const colStart = columns.findIndex((id) => pidEquals(id, mergeColumns[0]!));
      const colEnd = colStart + mergeColumns.length - 1;
      const overlaps = resolveMerges(table.props as unknown as TableProps).merges.some((existing) => {
        const r0 = rows.findIndex((id) => pidEquals(id, existing.anchorRow));
        const c0 = columns.findIndex((id) => pidEquals(id, existing.anchorCol));
        return rowStart <= r0 + existing.rowSpan - 1 && r0 <= rowEnd
          && colStart <= c0 + existing.colSpan - 1 && c0 <= colEnd;
      });
      if (overlaps) throw new Error("table: split the existing merged cell before merging this selection");
      const merged = opts.alloc.alloc(1)[0]!;
      editor.dispatchRoot(mergeCells(
        island,
        merged,
        mergeRows[0]!,
        mergeColumns[0]!,
        mergeRows,
        mergeColumns,
      ));
      return merged;
    },
    splitTableMerge(island, merge) {
      const editor = need();
      const table = tableRun(editor, island);
      const effective = resolveMerges(table.props as unknown as TableProps).merges;
      if (!effective.some((candidate) => pidEquals(candidate.id, merge))) {
        throw new Error("table: this merged cell is no longer available");
      }
      editor.dispatchRoot(unmergeCells(island, merge, opts.alloc.alloc(1)[0]!));
    },
    deleteTable(island) {
      const editor = need();
      tableRun(editor, island);
      const at = offsetOf(editor.doc, island);
      if (at === null) throw new Error("table: the selected table is no longer available");
      editor.dispatchRoot(
        spliceAt(editor.doc, at, 1, undefined, undefined, undefined, opts.alloc.alloc(1)[0]!),
        { select: { lo: at, hi: at } },
      );
    },
    insertParagraphAfterTable(island) {
      const editor = need();
      tableRun(editor, island);
      const at = offsetOf(editor.doc, island);
      if (at === null) throw new Error("table: the selected table is no longer available");
      const paragraph = opts.alloc.alloc(1)[0]!;
      editor.dispatchRoot(
        spliceAt(editor.doc, at + 1, 0, [marker(paragraph, "paragraph")]),
        { select: { lo: at + 2, hi: at + 2 } },
      );
      return paragraph;
    },
  };
};
