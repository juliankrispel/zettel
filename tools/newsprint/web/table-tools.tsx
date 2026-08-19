/** @jsxImportSource preact */
import type { Editor } from "@zettel/editor";
import {
  cellKey,
  liveColIds,
  liveRowIds,
  resolveMerges,
  type EffectiveMerge,
  type TableProps,
} from "@zettel/island-table";
import { pidEquals, type Doc, type IslandRun, type PositionId } from "@zettel/model";
import {
  Columns3,
  Rows3,
  Table2,
  TableCellsMerge,
  TableCellsSplit,
  Trash2,
} from "lucide-preact";
import { render, type ComponentChildren } from "preact";
import { Button } from "./ui.tsx";
import type { Writer } from "./writes.ts";
import type { TableStructureCommands } from "./table-commands.ts";

export interface TableToolsCommands extends TableStructureCommands, Pick<Writer, "deleteTable"> {}

export interface TableToolsOpts {
  readonly host: HTMLElement;
  editor(): Editor | null;
  readonly commands: TableToolsCommands;
  onError?(error: unknown): void;
  /** Test seam; production defaults to requestAnimationFrame. */
  schedule?(run: () => void): void;
}

interface TableContext {
  readonly table: HTMLTableElement;
  readonly cell: HTMLTableCellElement;
  readonly island: PositionId;
  readonly row: PositionId;
  readonly column: PositionId;
  readonly rows: readonly PositionId[];
  readonly columns: readonly PositionId[];
  readonly merges: readonly EffectiveMerge[];
  readonly merge: EffectiveMerge | null;
}

interface CellSelection {
  readonly island: PositionId;
  readonly anchorRow: PositionId;
  readonly anchorColumn: PositionId;
  readonly focusRow: PositionId;
  readonly focusColumn: PositionId;
}

const keyOf = (id: PositionId): string => `${id.agent}:${id.counter}`;
const same = (a: PositionId, b: PositionId): boolean => pidEquals(a, b);

const tableRun = (doc: Doc, key: string): IslandRun | null => {
  const colon = key.lastIndexOf(":");
  const counter = colon < 0 ? Number.NaN : Number(key.slice(colon + 1));
  if (colon < 1 || !Number.isSafeInteger(counter) || counter < 0) return null;
  const id: PositionId = { agent: key.slice(0, colon), counter };
  if (doc.store.isDeleted(id)) return null;
  // One direct id-indexed yield, not a whole-record scan on every focus/selection change.
  const run = doc.store.runsFrom(id)[Symbol.iterator]().next().value;
  return run !== undefined && run.kind === "island" && run.islandType === "table" && pidEquals(run.id, id)
    ? run
    : null;
};

const elementFrom = (target: EventTarget | Node | null): Element | null =>
  target instanceof Element ? target : target instanceof Node ? target.parentElement : null;

/** Resolve a rendered (ordinary or merged-anchor) cell to stable table ids and merge state. */
export const tableContextAt = (doc: Doc, target: EventTarget | Node | null): TableContext | null => {
  const cell = elementFrom(target)?.closest<HTMLTableCellElement>("td[data-z-table-cell]") ?? null;
  const table = cell?.closest<HTMLTableElement>("table[data-z-island]") ?? null;
  if (cell === null || table === null) return null;
  const tableKey = table.getAttribute("data-z-island");
  const slot = cell.getAttribute("data-z-table-cell");
  if (tableKey === null || slot === null || !slot.startsWith(`${tableKey}|`)) return null;
  const run = tableRun(doc, tableKey);
  if (run === null) return null;
  const slotId = slot.slice(tableKey.length + 1);
  const rows = liveRowIds(run);
  const columns = liveColIds(run);
  const resolved = resolveMerges(run.props as unknown as TableProps);
  for (const row of rows) for (const column of columns) {
    if (cellKey(row, column) !== slotId) continue;
    const merge = resolved.merges.find((candidate) => same(candidate.anchorRow, row) && same(candidate.anchorCol, column)) ?? null;
    return { table, cell, island: run.id, row, column, rows, columns, merges: resolved.merges, merge };
  }
  return null;
};

interface IconButtonProps {
  readonly label: string;
  readonly disabled?: boolean;
  readonly danger?: boolean;
  readonly children: ComponentChildren;
  onClick(): void;
}

const IconButton = ({ label, disabled, danger, children, onClick }: IconButtonProps) => (
  <Button
    className={`table-tools-button${danger ? " is-danger" : ""}`}
    aria-label={label}
    tooltip={label}
    disabled={disabled}
    onMouseDown={(event) => event.preventDefault()}
    onClick={onClick}
  >{children}</Button>
);

const iconProps = { size: 16, strokeWidth: 1.9, "aria-hidden": "true" } as const;

const TableToolbar = ({ context, selectedCount, canMerge, onSelectTable, onMerge, onSplit, onAddRow, onAddColumn, onRemoveRow, onRemoveColumn, onDelete }: {
  readonly context: TableContext;
  readonly selectedCount: number;
  readonly canMerge: boolean;
  onSelectTable(): void;
  onMerge(): void;
  onSplit(): void;
  onAddRow(): void;
  onAddColumn(): void;
  onRemoveRow(): void;
  onRemoveColumn(): void;
  onDelete(): void;
}) => (
  <div className="table-tools-inner">
    <span className="table-tools-size" aria-label={`${context.rows.length} rows and ${context.columns.length} columns`}>
      {selectedCount > 1 ? `${selectedCount} cells` : `${context.rows.length} × ${context.columns.length}`}
    </span>
    {selectedCount > 1 ? (
      <IconButton label="Merge selected cells" disabled={!canMerge} onClick={onMerge}><TableCellsMerge {...iconProps} /></IconButton>
    ) : context.merge !== null ? (
      <IconButton label="Split merged cell" onClick={onSplit}><TableCellsSplit {...iconProps} /></IconButton>
    ) : null}
    <span className="table-tools-separator" aria-hidden="true" />
    <IconButton label="Add row below" onClick={onAddRow}><Rows3 {...iconProps} /><span aria-hidden="true">+</span></IconButton>
    <IconButton label="Add column right" onClick={onAddColumn}><Columns3 {...iconProps} /><span aria-hidden="true">+</span></IconButton>
    <IconButton label="Delete row" disabled={context.rows.length === 1} onClick={onRemoveRow}><Rows3 {...iconProps} /><span aria-hidden="true">−</span></IconButton>
    <IconButton label="Delete column" disabled={context.columns.length === 1} onClick={onRemoveColumn}><Columns3 {...iconProps} /><span aria-hidden="true">−</span></IconButton>
    <span className="table-tools-separator" aria-hidden="true" />
    <IconButton label="Select table" onClick={onSelectTable}><Table2 {...iconProps} /></IconButton>
    <IconButton label="Delete table" danger onClick={onDelete}><Trash2 {...iconProps} /></IconButton>
  </div>
);

const cellWith = (host: HTMLElement, island: PositionId, row: PositionId, column: PositionId): HTMLTableCellElement | null => {
  const key = `${keyOf(island)}|${cellKey(row, column)}`;
  return [...host.querySelectorAll<HTMLTableCellElement>("td[data-z-table-cell]")]
    .find((cell) => cell.getAttribute("data-z-table-cell") === key) ?? null;
};

const tableWith = (host: HTMLElement, island: PositionId): HTMLTableElement | null =>
  [...host.querySelectorAll<HTMLTableElement>("table[data-z-island]")]
    .find((table) => table.getAttribute("data-z-island") === keyOf(island)) ?? null;

const rangeIds = (live: readonly PositionId[], a: PositionId, b: PositionId): readonly PositionId[] => {
  const ai = live.findIndex((id) => same(id, a));
  const bi = live.findIndex((id) => same(id, b));
  if (ai < 0 || bi < 0) return [];
  return live.slice(Math.min(ai, bi), Math.max(ai, bi) + 1);
};

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

type CellMode = "editing" | "selecting";

export const attachTableTools = (opts: TableToolsOpts): (() => void) => {
  const { host } = opts;
  const doc = host.ownerDocument;
  const shell = doc.createElement("div");
  shell.className = "table-tools";
  shell.style.position = "fixed";
  shell.setAttribute("role", "toolbar");
  shell.setAttribute("aria-label", "Table tools");
  doc.body.append(shell);
  const schedule = opts.schedule ?? ((run: () => void) => requestAnimationFrame(run));
  let context: TableContext | null = null;
  let selected: CellSelection | null = null;
  let cellMode: CellMode = "editing";
  let preservingFocus = false;
  let preservingTableSelection = false;
  let draggingCells = false;
  let focusRequest = 0;
  let selectedTable: PositionId | null = null;
  let editingArrowGuard: { cell: HTMLTableCellElement; range: Range; focused: HTMLElement } | null = null;

  const fail = (error: unknown): void => {
    if (opts.onError !== undefined) opts.onError(error);
    else throw error;
  };
  const run = (command: () => void): void => {
    try { command(); }
    catch (error) { fail(error); }
  };
  const selectedAxes = (next: TableContext): { rows: readonly PositionId[]; columns: readonly PositionId[] } => {
    if (selected === null || !same(selected.island, next.island)) return { rows: [next.row], columns: [next.column] };
    const rows = rangeIds(next.rows, selected.anchorRow, selected.focusRow);
    const columns = rangeIds(next.columns, selected.anchorColumn, selected.focusColumn);
    return rows.length > 0 && columns.length > 0 ? { rows, columns } : { rows: [next.row], columns: [next.column] };
  };
  const clearTableSelection = (): void => {
    for (const table of host.querySelectorAll<HTMLTableElement>("table.is-table-selected")) {
      table.classList.remove("is-table-selected");
      table.removeAttribute("tabindex");
    }
  };
  const writeTableSelection = (table: HTMLTableElement): void => {
    preservingTableSelection = true;
    clearTableSelection();
    table.classList.add("is-table-selected");
    table.tabIndex = -1;
    table.focus({ preventScroll: true });
    const range = doc.createRange();
    range.selectNode(table);
    const selection = doc.defaultView?.getSelection() ?? null;
    selection?.removeAllRanges();
    selection?.addRange(range);
    queueMicrotask(() => { preservingTableSelection = false; });
  };
  const intersectsMerge = (next: TableContext, rows: readonly PositionId[], columns: readonly PositionId[]): boolean => {
    const r0 = next.rows.findIndex((id) => same(id, rows[0]!));
    const r1 = r0 + rows.length - 1;
    const c0 = next.columns.findIndex((id) => same(id, columns[0]!));
    const c1 = c0 + columns.length - 1;
    return next.merges.some((merge) => {
      const mr = next.rows.findIndex((id) => same(id, merge.anchorRow));
      const mc = next.columns.findIndex((id) => same(id, merge.anchorCol));
      return r0 <= mr + merge.rowSpan - 1 && mr <= r1 && c0 <= mc + merge.colSpan - 1 && mc <= c1;
    });
  };
  const paintCells = (next: TableContext): void => {
    selectedTable = null;
    clearTableSelection();
    for (const cell of host.querySelectorAll("td.is-cell-selected, td.is-cell-active")) {
      cell.classList.remove("is-cell-selected", "is-cell-active");
    }
    const axes = selectedAxes(next);
    if (cellMode === "selecting") {
      for (const row of axes.rows) for (const column of axes.columns) cellWith(host, next.island, row, column)?.classList.add("is-cell-selected");
    }
    cellWith(host, next.island, selected?.focusRow ?? next.row, selected?.focusColumn ?? next.column)?.classList.add("is-cell-active");
  };
  const position = (cell: HTMLTableCellElement): void => {
    const anchor = cell.getBoundingClientRect();
    const box = shell.getBoundingClientRect();
    const width = box.width || 390;
    const height = box.height || 38;
    const left = clamp(anchor.left, 8, (window.innerWidth || 1024) - width - 8);
    const above = anchor.top - height - 7;
    shell.style.left = `${left}px`;
    shell.style.top = `${above >= 8 ? above : clamp(anchor.bottom + 7, 8, (window.innerHeight || 768) - height - 8)}px`;
  };
  const hide = (): void => {
    context = null;
    selected = null;
    cellMode = "editing";
    selectedTable = null;
    shell.classList.remove("is-open");
    render(null, shell);
    clearTableSelection();
    for (const cell of host.querySelectorAll("td.is-cell-selected, td.is-cell-active")) cell.classList.remove("is-cell-selected", "is-cell-active");
  };
  const show = (target: EventTarget | Node | null, reset = false): void => {
    const editor = opts.editor();
    if (editor === null) return;
    const next = tableContextAt(editor.doc, target);
    if (next === null) return;
    context = next;
    if (reset || selected === null || !same(selected.island, next.island)) {
      selected = { island: next.island, anchorRow: next.row, anchorColumn: next.column, focusRow: next.row, focusColumn: next.column };
    }
    const axes = selectedAxes(next);
    const count = axes.rows.length * axes.columns.length;
    const canMerge = count > 1 && !intersectsMerge(next, axes.rows, axes.columns);
    render(<TableToolbar
      context={next}
      selectedCount={count}
      canMerge={canMerge}
      onSelectTable={() => {
        focusRequest++;
        selected = null;
        cellMode = "editing";
        selectedTable = next.island;
        for (const cell of host.querySelectorAll("td.is-cell-selected, td.is-cell-active")) cell.classList.remove("is-cell-selected", "is-cell-active");
        writeTableSelection(next.table);
      }}
      onMerge={() => run(() => {
        if (!canMerge) return;
        opts.commands.mergeTableCells(next.island, axes.rows, axes.columns);
        selected = { island: next.island, anchorRow: axes.rows[0]!, anchorColumn: axes.columns[0]!, focusRow: axes.rows[0]!, focusColumn: axes.columns[0]! };
        focusCell(next.island, axes.rows[0]!, axes.columns[0]!);
      })}
      onSplit={() => run(() => {
        if (next.merge === null) return;
        opts.commands.splitTableMerge(next.island, next.merge.id);
        focusCell(next.island, next.merge.anchorRow, next.merge.anchorCol);
      })}
      onAddRow={() => run(() => {
        const row = opts.commands.addTableRow(next.island, next.row);
        focusCell(next.island, row, next.column);
      })}
      onAddColumn={() => run(() => {
        const column = opts.commands.addTableColumn(next.island, next.column);
        focusCell(next.island, next.row, column);
      })}
      onRemoveRow={() => run(() => {
        const at = next.rows.findIndex((id) => same(id, next.row));
        const destination = next.rows[at + 1] ?? next.rows[at - 1];
        if (destination === undefined) return;
        opts.commands.removeTableRow(next.island, next.row);
        focusCell(next.island, destination, next.column);
      })}
      onRemoveColumn={() => run(() => {
        const at = next.columns.findIndex((id) => same(id, next.column));
        const destination = next.columns[at + 1] ?? next.columns[at - 1];
        if (destination === undefined) return;
        opts.commands.removeTableColumn(next.island, next.column);
        focusCell(next.island, next.row, destination);
      })}
      onDelete={() => run(() => {
        const owner = next.table.closest<HTMLElement>("[data-z]");
        const restoreCaret = (): void => {
          host.focus({ preventScroll: true });
          if (owner === null || !host.contains(owner)) return;
          const range = doc.createRange();
          range.selectNodeContents(owner);
          range.collapse(false);
          const selection = doc.defaultView?.getSelection() ?? null;
          selection?.removeAllRanges();
          selection?.addRange(range);
        };
        opts.commands.deleteTable(next.island);
        hide();
        // `postAndApply` refreshes synchronously today, so restore before the click returns and
        // immediate typing cannot lose its first key. Keep one scheduled retry as a resilience
        // seam for a renderer that lands the surviving owner on the next frame.
        restoreCaret();
        schedule(restoreCaret);
      })}
    />, shell);
    shell.classList.add("is-open");
    paintCells(next);
    position(next.cell);
  };
  const writeCaret = (cell: HTMLTableCellElement, atEnd = false): void => {
    const mergedHosts = [...cell.querySelectorAll<HTMLElement>(":scope > [data-z-slot]")];
    const editable = (atEnd ? mergedHosts[mergedHosts.length - 1] : mergedHosts[0]) ?? cell;
    editable.focus({ preventScroll: true });
    const range = doc.createRange();
    range.selectNodeContents(editable);
    range.collapse(!atEnd);
    const selection = doc.defaultView?.getSelection() ?? null;
    selection?.removeAllRanges();
    selection?.addRange(range);
  };
  const focusCell = (island: PositionId, row: PositionId, column: PositionId, atEnd = false): void => {
    const request = ++focusRequest;
    schedule(() => {
      if (request !== focusRequest) return;
      const cell = cellWith(host, island, row, column);
      if (cell === null) { hide(); return; }
      preservingFocus = true;
      cellMode = "editing";
      writeCaret(cell, atEnd);
      queueMicrotask(() => { preservingFocus = false; });
      selected = { island, anchorRow: row, anchorColumn: column, focusRow: row, focusColumn: column };
      show(cell);
    });
  };
  const extendTo = (next: TableContext): void => {
    cellMode = "selecting";
    if (selected === null || !same(selected.island, next.island)) {
      selected = { island: next.island, anchorRow: context?.row ?? next.row, anchorColumn: context?.column ?? next.column, focusRow: next.row, focusColumn: next.column };
    } else selected = { ...selected, focusRow: next.row, focusColumn: next.column };
    preservingFocus = true;
    writeCaret(next.cell);
    queueMicrotask(() => { preservingFocus = false; });
    show(next.cell);
  };
  const moveFocus = (from: TableContext, row: PositionId, column: PositionId, extend: boolean, atEnd = false): void => {
    let cell = cellWith(host, from.island, row, column);
    if (cell === null) {
      const ri = from.rows.findIndex((id) => same(id, row));
      const ci = from.columns.findIndex((id) => same(id, column));
      const merge = from.merges.find((candidate) => {
        const mr = from.rows.findIndex((id) => same(id, candidate.anchorRow));
        const mc = from.columns.findIndex((id) => same(id, candidate.anchorCol));
        return ri >= mr && ri < mr + candidate.rowSpan && ci >= mc && ci < mc + candidate.colSpan;
      });
      if (merge !== undefined) cell = cellWith(host, from.island, merge.anchorRow, merge.anchorCol);
    }
    const next = cell === null || opts.editor() === null ? null : tableContextAt(opts.editor()!.doc, cell);
    if (next === null) return;
    if (extend) { extendTo(next); return; }
    selected = { island: next.island, anchorRow: next.row, anchorColumn: next.column, focusRow: next.row, focusColumn: next.column };
    preservingFocus = true;
    writeCaret(next.cell, atEnd);
    queueMicrotask(() => { preservingFocus = false; });
    show(next.cell);
  };
  const onFocusIn = (event: FocusEvent): void => {
    if (preservingTableSelection) return;
    if (!(event.target instanceof Node)) return;
    const editor = opts.editor();
    const next = editor === null ? null : tableContextAt(editor.doc, event.target);
    if (next !== null) {
      if (!preservingFocus) cellMode = "editing";
      show(next.cell, !preservingFocus);
      return;
    }
    if (!shell.contains(event.target)) hide();
  };
  const onSelectionChange = (): void => {
    const node = doc.defaultView?.getSelection()?.anchorNode ?? null;
    const editor = opts.editor();
    const next = editor === null ? null : tableContextAt(editor.doc, node);
    if (next !== null) {
      selectedTable = null;
      if (!preservingFocus && cellMode === "editing") {
        selected = { island: next.island, anchorRow: next.row, anchorColumn: next.column, focusRow: next.row, focusColumn: next.column };
      }
      show(next.cell, selected === null);
    }
  };
  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    focusRequest++;
    draggingCells = false;
    const editor = opts.editor();
    const next = editor === null ? null : tableContextAt(editor.doc, event.target);
    if (next === null) return;
    selectedTable = null;
    draggingCells = true;
    if (!event.shiftKey) {
      cellMode = "editing";
      selected = { island: next.island, anchorRow: next.row, anchorColumn: next.column, focusRow: next.row, focusColumn: next.column };
      show(next.cell);
      return;
    }
    event.preventDefault();
    extendTo(next);
  };
  const onPointerMove = (event: PointerEvent): void => {
    if (!draggingCells) return;
    if ((event.buttons & 1) === 0) { draggingCells = false; return; }
    const editor = opts.editor();
    const next = editor === null ? null : tableContextAt(editor.doc, event.target);
    if (next === null || selected === null || !same(selected.island, next.island)) return;
    if (same(selected.focusRow, next.row) && same(selected.focusColumn, next.column)) return;
    event.preventDefault();
    extendTo(next);
  };
  const stopDragging = (): void => { draggingCells = false; };
  const rememberEditingSelection = (cell: HTMLTableCellElement): void => {
    if (editingArrowGuard !== null) return;
    const selection = doc.defaultView?.getSelection() ?? null;
    if (selection === null || selection.rangeCount !== 1) return;
    editingArrowGuard = {
      cell,
      range: selection.getRangeAt(0).cloneRange(),
      focused: doc.activeElement instanceof HTMLElement ? doc.activeElement : cell,
    };
  };
  const restoreEscapedEditingSelection = (): void => {
    const guard = editingArrowGuard;
    editingArrowGuard = null;
    if (guard === null || !guard.cell.isConnected) return;
    const selection = doc.defaultView?.getSelection() ?? null;
    if (selection === null || selection.rangeCount !== 1) return;
    const anchorStayed = selection.anchorNode !== null && guard.cell.contains(selection.anchorNode);
    const focusStayed = selection.focusNode !== null && guard.cell.contains(selection.focusNode);
    if (anchorStayed && focusStayed) return;

    // Chromium's native arrow handling can jump between adjacent contenteditables. Editing
    // mode owns one cell, so keep useful native movement within it and reject only that leak.
    preservingFocus = true;
    (guard.cell.contains(guard.focused) ? guard.focused : guard.cell).focus({ preventScroll: true });
    selection.removeAllRanges();
    selection.addRange(guard.range);
    const editor = opts.editor();
    const restored = editor === null ? null : tableContextAt(editor.doc, guard.cell);
    if (restored !== null) {
      selected = { island: restored.island, anchorRow: restored.row, anchorColumn: restored.column, focusRow: restored.row, focusColumn: restored.column };
      show(guard.cell);
    }
    queueMicrotask(() => { preservingFocus = false; });
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && event.target instanceof Node && shell.contains(event.target)) {
      const cell = context?.cell ?? null;
      hide();
      if (cell !== null) writeCaret(cell);
      return;
    }
    const editor = opts.editor();
    const from = editor === null ? null : tableContextAt(editor.doc, event.target);
    if (from === null) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      focusCell(from.island, from.row, from.column);
      return;
    }
    if (event.key === "Escape" && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      event.stopPropagation();
      cellMode = "selecting";
      selected = { island: from.island, anchorRow: from.row, anchorColumn: from.column, focusRow: from.row, focusColumn: from.column };
      show(from.cell);
      return;
    }
    if (cellMode === "selecting" && event.key === "Enter" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      event.stopPropagation();
      cellMode = "editing";
      selected = { island: from.island, anchorRow: from.row, anchorColumn: from.column, focusRow: from.row, focusColumn: from.column };
      show(from.cell);
      return;
    }
    if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      event.stopPropagation();
      const cells = [...from.table.querySelectorAll<HTMLTableCellElement>("td[data-z-table-cell]")];
      const at = cells.indexOf(from.cell);
      const next = cells[at + (event.shiftKey ? -1 : 1)];
      if (next === undefined) {
        if (event.shiftKey) {
          selected = { island: from.island, anchorRow: from.row, anchorColumn: from.column, focusRow: from.row, focusColumn: from.column };
          writeCaret(from.cell);
          show(from.cell);
          return;
        }
        try {
          const row = opts.commands.addTableRow(from.island, from.rows[from.rows.length - 1]!);
          focusCell(from.island, row, from.columns[0]!);
        } catch (error) { fail(error); }
        return;
      }
      const target = tableContextAt(editor!.doc, next);
      if (target === null) return;
      selected = { island: target.island, anchorRow: target.row, anchorColumn: target.column, focusRow: target.row, focusColumn: target.column };
      preservingFocus = true;
      writeCaret(next, event.shiftKey);
      queueMicrotask(() => { preservingFocus = false; });
      show(next);
      return;
    }
    const plainArrow = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
      && (event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "ArrowLeft" || event.key === "ArrowRight")
      ? event.key
      : null;
    const editingArrow = !event.altKey && !event.ctrlKey && !event.metaKey
      && (event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "ArrowLeft" || event.key === "ArrowRight");
    if (cellMode === "editing" && editingArrow) {
      rememberEditingSelection(from.cell);
      return;
    }
    if (cellMode === "selecting" && plainArrow !== null) {
      const ri = from.rows.findIndex((id) => same(id, from.row));
      const ci = from.columns.findIndex((id) => same(id, from.column));
      let row = ri, column = ci;
      if (plainArrow === "ArrowUp") row--;
      else if (plainArrow === "ArrowDown") row += from.merge?.rowSpan ?? 1;
      else if (plainArrow === "ArrowLeft") column--;
      else column += from.merge?.colSpan ?? 1;
      event.preventDefault();
      event.stopPropagation();
      if (row >= 0 && column >= 0 && row < from.rows.length && column < from.columns.length) {
        moveFocus(from, from.rows[row]!, from.columns[column]!, false, plainArrow === "ArrowLeft" || plainArrow === "ArrowUp");
      }
      return;
    }
    if (cellMode !== "selecting" || !event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const ri = from.rows.findIndex((id) => same(id, selected?.focusRow ?? from.row));
    const ci = from.columns.findIndex((id) => same(id, selected?.focusColumn ?? from.column));
    let row = ri, column = ci;
    if (event.key === "ArrowUp") row--;
    else if (event.key === "ArrowDown") row++;
    else if (event.key === "ArrowLeft") column--;
    else if (event.key === "ArrowRight") column++;
    else return;
    event.preventDefault();
    event.stopPropagation();
    if (row < 0 || column < 0 || row >= from.rows.length || column >= from.columns.length) return;
    moveFocus(from, from.rows[row]!, from.columns[column]!, true);
  };
  const onKeyUp = (event: KeyboardEvent): void => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "ArrowLeft" || event.key === "ArrowRight") {
      restoreEscapedEditingSelection();
    }
  };
  const reposition = (): void => { if (context !== null) position(context.cell); };
  let mutationQueued = false;
  const observer = new MutationObserver(() => {
    if (mutationQueued) return;
    mutationQueued = true;
    queueMicrotask(() => {
      mutationQueued = false;
      if (selectedTable !== null) {
        const table = tableWith(host, selectedTable);
        if (table === null) hide();
        else writeTableSelection(table);
        return;
      }
      if (context === null) return;
      const remembered = cellWith(host, context.island, context.row, context.column);
      if (remembered === null) hide();
      else show(remembered);
    });
  });
  observer.observe(host, { childList: true, subtree: true });
  doc.addEventListener("focusin", onFocusIn);
  doc.addEventListener("selectionchange", onSelectionChange);
  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("pointermove", onPointerMove, true);
  doc.addEventListener("pointerup", stopDragging, true);
  doc.addEventListener("pointercancel", stopDragging, true);
  doc.addEventListener("keydown", onKeyDown, true);
  doc.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("resize", reposition);
  window.addEventListener("scroll", reposition, true);

  return () => {
    observer.disconnect();
    doc.removeEventListener("focusin", onFocusIn);
    doc.removeEventListener("selectionchange", onSelectionChange);
    doc.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("pointermove", onPointerMove, true);
    doc.removeEventListener("pointerup", stopDragging, true);
    doc.removeEventListener("pointercancel", stopDragging, true);
    doc.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("resize", reposition);
    window.removeEventListener("scroll", reposition, true);
    render(null, shell);
    shell.remove();
  };
};
