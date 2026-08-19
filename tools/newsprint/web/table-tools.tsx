/** @jsxImportSource preact */
import type { Editor } from "@zettel/editor";
import {
  cellKey,
  liveColIds,
  liveRowIds,
} from "@zettel/island-table";
import { pidEquals, type Doc, type IslandRun, type PositionId } from "@zettel/model";
import {
  Columns3,
  Rows3,
  Table2,
  Trash2,
} from "lucide-preact";
import { render, type ComponentChildren } from "preact";
import { Button } from "./ui.tsx";
import type { InsertedTable, Writer } from "./writes.ts";

export interface TableToolsCommands extends Pick<Writer,
  | "insertTable"
  | "addTableRow"
  | "addTableColumn"
  | "removeTableRow"
  | "removeTableColumn"
  | "deleteTable"
> {}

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
}

const keyOf = (id: PositionId): string => `${id.agent}:${id.counter}`;

const tableRun = (doc: Doc, key: string): IslandRun | null => {
  for (const run of doc.store.runs()) {
    if (run.kind === "island" && run.islandType === "table" && !doc.store.isDeleted(run.id) && keyOf(run.id) === key) {
      return run;
    }
  }
  return null;
};

const elementFrom = (target: EventTarget | Node | null): Element | null =>
  target instanceof Element ? target : target instanceof Node ? target.parentElement : null;

/** Resolve a rendered cell back to the table package's stable row/column ids. */
export const tableContextAt = (doc: Doc, target: EventTarget | Node | null): TableContext | null => {
  const cell = elementFrom(target)?.closest<HTMLTableCellElement>("td[data-z-slot]") ?? null;
  const table = cell?.closest<HTMLTableElement>("table[data-z-island]") ?? null;
  if (cell === null || table === null) return null;
  const tableKey = table.getAttribute("data-z-island");
  const slot = cell.getAttribute("data-z-slot");
  if (tableKey === null || slot === null || !slot.startsWith(`${tableKey}|`)) return null;
  const run = tableRun(doc, tableKey);
  if (run === null) return null;
  const slotId = slot.slice(tableKey.length + 1);
  const rows = liveRowIds(run);
  const columns = liveColIds(run);
  for (const row of rows) for (const column of columns) {
    if (cellKey(row, column) === slotId) {
      return { table, cell, island: run.id, row, column, rows, columns };
    }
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

const InsertTableButton = ({ onInsert }: { readonly onInsert: () => void }) => (
  <Button
    className="table-insert-button"
    aria-label="Insert 3 by 3 table after this block"
    tooltip="Insert 3 × 3 table after this block"
    onMouseDown={(event) => event.preventDefault()}
    onClick={onInsert}
  >
    <Table2 {...iconProps} />
    <span>Table</span>
  </Button>
);

const TableToolbar = ({ context, onAddRow, onAddColumn, onRemoveRow, onRemoveColumn, onDelete }: {
  readonly context: TableContext;
  onAddRow(): void;
  onAddColumn(): void;
  onRemoveRow(): void;
  onRemoveColumn(): void;
  onDelete(): void;
}) => (
  <div className="table-tools-inner">
    <span className="table-tools-size" aria-label={`${context.rows.length} rows and ${context.columns.length} columns`}>
      {context.rows.length} × {context.columns.length}
    </span>
    <IconButton label="Add row below" onClick={onAddRow}><Rows3 {...iconProps} /><span aria-hidden="true">+</span></IconButton>
    <IconButton label="Add column right" onClick={onAddColumn}><Columns3 {...iconProps} /><span aria-hidden="true">+</span></IconButton>
    <IconButton label="Delete row" disabled={context.rows.length === 1} onClick={onRemoveRow}><Rows3 {...iconProps} /><span aria-hidden="true">−</span></IconButton>
    <IconButton label="Delete column" disabled={context.columns.length === 1} onClick={onRemoveColumn}><Columns3 {...iconProps} /><span aria-hidden="true">−</span></IconButton>
    <span className="table-tools-separator" aria-hidden="true" />
    <IconButton label="Delete table" danger onClick={onDelete}><Trash2 {...iconProps} /></IconButton>
  </div>
);

const cellWith = (
  host: HTMLElement,
  island: PositionId,
  row: PositionId,
  column: PositionId,
): HTMLTableCellElement | null => {
  const key = `${keyOf(island)}|${cellKey(row, column)}`;
  return [...host.querySelectorAll<HTMLTableCellElement>("td[data-z-slot]")]
    .find((cell) => cell.getAttribute("data-z-slot") === key) ?? null;
};

const blockFrom = (host: HTMLElement, node: Node | null): HTMLElement | null => {
  const initial = elementFrom(node)?.closest<HTMLElement>("[data-z]") ?? null;
  if (initial === null || !host.contains(initial) || initial.closest("table[data-z-island]") !== null) return null;
  let block: HTMLElement = initial;
  // Nested prose (a list item inside a list, or a paragraph inside a quote) still inserts at
  // the document level. The outer rendered block owns the stable placement handle; using the
  // leaf handle would splice a table into the middle of its container's model interval.
  for (;;) {
    const parentBlock: HTMLElement | null = block.parentElement?.closest<HTMLElement>("[data-z]") ?? null;
    if (parentBlock === null || parentBlock === block || !host.contains(parentBlock)) break;
    if (parentBlock.closest("table[data-z-island]") !== null) return null;
    block = parentBlock;
  }
  return block;
};

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export const attachTableTools = (opts: TableToolsOpts): (() => void) => {
  const { host } = opts;
  const container = host.ownerDocument.body;
  const insertShell = host.ownerDocument.createElement("div");
  insertShell.className = "table-insert-shell";
  insertShell.style.position = "fixed";
  insertShell.setAttribute("role", "toolbar");
  insertShell.setAttribute("aria-label", "Block insertion tools");
  const toolsShell = host.ownerDocument.createElement("div");
  toolsShell.className = "table-tools";
  toolsShell.style.position = "fixed";
  toolsShell.setAttribute("role", "toolbar");
  toolsShell.setAttribute("aria-label", "Table tools");
  container.append(insertShell, toolsShell);

  let blockKey: string | null = null;
  let context: TableContext | null = null;
  let disposed = false;
  const schedule = opts.schedule ?? ((run: () => void) => requestAnimationFrame(run));

  const fail = (error: unknown): void => {
    if (opts.onError !== undefined) opts.onError(error);
    else throw error;
  };

  const run = (command: () => void): void => {
    try { command(); }
    catch (error) { fail(error); }
  };

  const positionInsert = (block: HTMLElement): void => {
    const anchor = block.getBoundingClientRect();
    const box = insertShell.getBoundingClientRect();
    const width = box.width || 76;
    const height = box.height || 32;
    const viewportWidth = window.innerWidth || 1024;
    const viewportHeight = window.innerHeight || 768;
    insertShell.style.left = `${clamp(anchor.right + 10, 8, viewportWidth - width - 8)}px`;
    insertShell.style.top = `${clamp(anchor.top + Math.max(0, (anchor.height - height) / 2), 8, viewportHeight - height - 8)}px`;
  };

  const positionTools = (table: HTMLTableElement): void => {
    const anchor = table.getBoundingClientRect();
    const box = toolsShell.getBoundingClientRect();
    const width = box.width || 330;
    const height = box.height || 38;
    const viewportWidth = window.innerWidth || 1024;
    const viewportHeight = window.innerHeight || 768;
    const left = clamp(anchor.left, 8, viewportWidth - width - 8);
    const above = anchor.top - height - 8;
    const top = above >= 8 ? above : clamp(anchor.bottom + 8, 8, viewportHeight - height - 8);
    toolsShell.style.left = `${left}px`;
    toolsShell.style.top = `${top}px`;
  };

  const hideInsert = (): void => {
    blockKey = null;
    insertShell.classList.remove("is-open");
    render(null, insertShell);
  };

  const hideTools = (): void => {
    context = null;
    toolsShell.classList.remove("is-open");
    render(null, toolsShell);
  };

  const focusCell = (island: PositionId, row: PositionId, column: PositionId): void => {
    schedule(() => {
      const cell = cellWith(host, island, row, column);
      if (cell === null) { hideTools(); return; }
      cell.focus({ preventScroll: true });
      showTools(cell);
    });
  };

  const showInsert = (block: HTMLElement): void => {
    // `data-z` is the view's compact `agent:counter` reconciliation key. Writer placement
    // accepts the canonical block handle, which render writes to `id` beside it.
    const key = block.id;
    if (key === "") return;
    hideTools();
    blockKey = key;
    render(<InsertTableButton onInsert={() => run(() => {
      const inserted: InsertedTable = opts.commands.insertTable(3, 3, blockKey ?? undefined);
      focusCell(inserted.island, inserted.rows[0]!, inserted.columns[0]!);
    })} />, insertShell);
    insertShell.classList.add("is-open");
    positionInsert(block);
  };

  const showTools = (target: EventTarget | Node | null): void => {
    const editor = opts.editor();
    if (editor === null) return;
    const next = tableContextAt(editor.doc, target);
    if (next === null) return;
    hideInsert();
    context = next;
    render(<TableToolbar
      context={next}
      onAddRow={() => run(() => {
        const row = opts.commands.addTableRow(next.island, next.row);
        focusCell(next.island, row, next.column);
      })}
      onAddColumn={() => run(() => {
        const column = opts.commands.addTableColumn(next.island, next.column);
        focusCell(next.island, next.row, column);
      })}
      onRemoveRow={() => run(() => {
        const at = next.rows.findIndex((id) => pidEquals(id, next.row));
        const destination = next.rows[at + 1] ?? next.rows[at - 1];
        if (destination === undefined) return;
        opts.commands.removeTableRow(next.island, next.row);
        focusCell(next.island, destination, next.column);
      })}
      onRemoveColumn={() => run(() => {
        const at = next.columns.findIndex((id) => pidEquals(id, next.column));
        const destination = next.columns[at + 1] ?? next.columns[at - 1];
        if (destination === undefined) return;
        opts.commands.removeTableColumn(next.island, next.column);
        focusCell(next.island, next.row, destination);
      })}
      onDelete={() => run(() => {
        const ownerKey = next.table.closest<HTMLElement>("[data-z]")?.id ?? null;
        opts.commands.deleteTable(next.island);
        hideTools();
        schedule(() => {
          host.focus({ preventScroll: true });
          const owner = ownerKey === null ? null : [...host.querySelectorAll<HTMLElement>("[data-z]")]
            .find((candidate) => candidate.id === ownerKey) ?? null;
          const selection = host.ownerDocument.defaultView?.getSelection() ?? null;
          if (owner === null || selection === null) return;
          const range = host.ownerDocument.createRange();
          range.selectNodeContents(owner);
          range.collapse(false);
          selection.removeAllRanges();
          selection.addRange(range);
        });
      })}
    />, toolsShell);
    toolsShell.classList.add("is-open");
    positionTools(next.table);
  };

  const refreshFromSelection = (): void => {
    if (disposed) return;
    const editor = opts.editor();
    if (editor === null) { hideInsert(); hideTools(); return; }
    const selection = host.ownerDocument.defaultView?.getSelection() ?? null;
    const node = selection?.anchorNode ?? host.ownerDocument.activeElement;
    const inCell = tableContextAt(editor.doc, node);
    if (inCell !== null) { showTools(inCell.cell); return; }
    const block = blockFrom(host, node);
    if (block !== null) { showInsert(block); return; }
    if (!insertShell.contains(host.ownerDocument.activeElement) && !toolsShell.contains(host.ownerDocument.activeElement)) {
      hideInsert();
      hideTools();
    }
  };

  const refreshRemembered = (): void => {
    if (context !== null) {
      const remembered = cellWith(host, context.island, context.row, context.column);
      if (remembered !== null) { showTools(remembered); return; }
      hideTools();
    }
    if (blockKey !== null) {
      const block = [...host.querySelectorAll<HTMLElement>("[data-z]")]
        .find((candidate) => candidate.id === blockKey) ?? null;
      if (block !== null) { positionInsert(block); return; }
      hideInsert();
    }
  };

  const onFocusIn = (event: FocusEvent): void => {
    if (event.target instanceof Node && host.contains(event.target)) refreshFromSelection();
    else if (!(event.target instanceof Node) || (!insertShell.contains(event.target) && !toolsShell.contains(event.target))) {
      hideInsert();
      hideTools();
    }
  };
  const onPointerUp = (event: PointerEvent): void => {
    if (event.target instanceof Node && host.contains(event.target)) queueMicrotask(refreshFromSelection);
  };
  const onSelectionChange = (): void => refreshFromSelection();
  const onReposition = (): void => refreshRemembered();
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    if (!(event.target instanceof Node)) return;
    if (insertShell.contains(event.target)) { hideInsert(); host.focus({ preventScroll: true }); }
    if (toolsShell.contains(event.target)) {
      const cell = context?.cell ?? null;
      hideTools();
      cell?.focus({ preventScroll: true });
    }
  };
  let mutationQueued = false;
  const observer = new MutationObserver(() => {
    if (mutationQueued) return;
    mutationQueued = true;
    queueMicrotask(() => { mutationQueued = false; refreshRemembered(); });
  });
  observer.observe(host, { childList: true, subtree: true });

  host.ownerDocument.addEventListener("focusin", onFocusIn);
  host.ownerDocument.addEventListener("selectionchange", onSelectionChange);
  host.ownerDocument.addEventListener("pointerup", onPointerUp);
  host.ownerDocument.addEventListener("keydown", onKeyDown);
  window.addEventListener("resize", onReposition);
  window.addEventListener("scroll", onReposition, true);

  return () => {
    disposed = true;
    observer.disconnect();
    host.ownerDocument.removeEventListener("focusin", onFocusIn);
    host.ownerDocument.removeEventListener("selectionchange", onSelectionChange);
    host.ownerDocument.removeEventListener("pointerup", onPointerUp);
    host.ownerDocument.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("resize", onReposition);
    window.removeEventListener("scroll", onReposition, true);
    render(null, insertShell);
    render(null, toolsShell);
    insertShell.remove();
    toolsShell.remove();
  };
};
