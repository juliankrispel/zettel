// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { createEditor, type Editor } from "@zettel/editor";
import { applyTableChange, cellKey, tableIsland } from "@zettel/island-table";
import { doc, marker, pid, text, type PositionId } from "@zettel/model";
import { attachTableTools, tableContextAt, type TableToolsCommands } from "./table-tools.tsx";

const T = pid("table", 0);
const R0 = pid("row", 0), R1 = pid("row", 1);
const C0 = pid("column", 0), C1 = pid("column", 1);

let editor: Editor | null = null;
let detach: (() => void) | null = null;

afterEach(() => {
  detach?.();
  detach = null;
  editor?.destroy();
  editor = null;
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
});

const fixture = () => {
  const cell = (agent: string, value: string) => doc(marker(pid(agent, 0), "paragraph"), text(pid(agent, 1), value));
  const seed = doc(
    marker(pid("base", 0), "paragraph"),
    text(pid("base", 1), "Before the table"),
    marker(pid("base", 20), "paragraph"),
    tableIsland(T, [R0, R1], [C0, C1], {
      [cellKey(R0, C0)]: cell("a", "A"),
      [cellKey(R0, C1)]: cell("b", "B"),
      [cellKey(R1, C0)]: cell("c", "C"),
      [cellKey(R1, C1)]: cell("d", "D"),
    }),
    marker(pid("base", 30), "paragraph"),
    text(pid("base", 31), "After the table"),
  );
  const host = document.createElement("div");
  document.body.append(host);
  editor = createEditor({ agent: "me", doc: seed }).mount(host);
  return { host, seed };
};

const selectInside = (element: HTMLElement): void => {
  const textNode = element.querySelector("p")?.firstChild ?? element.firstChild ?? element;
  const range = document.createRange();
  range.setStart(textNode, textNode.nodeType === Node.TEXT_NODE ? 0 : 0);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
};

const placeCaret = (element: HTMLElement, offset: number): void => {
  const textNode = element.querySelector("p")?.firstChild;
  if (!(textNode instanceof Text)) throw new Error("cell fixture has no text node");
  element.focus();
  const range = document.createRange();
  range.setStart(textNode, offset);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
};

const commands = (calls: string[]): TableToolsCommands => ({
  addTableRow: (_table, after) => { calls.push(`add-row:${after === "start" ? "start" : after.counter}`); return pid("new-row", 0); },
  addTableColumn: (_table, after) => { calls.push(`add-column:${after === "start" ? "start" : after.counter}`); return pid("new-column", 0); },
  removeTableRow: (_table, row) => { calls.push(`remove-row:${row.counter}`); },
  removeTableColumn: (_table, column) => { calls.push(`remove-column:${column.counter}`); },
  mergeTableCells: (_table, rows, columns) => { calls.push(`merge:${rows.length}x${columns.length}`); return pid("merge", 0); },
  splitTableMerge: (_table, merge) => { calls.push(`split:${merge.counter}`); },
  deleteTable: () => { calls.push("delete-table"); },
  insertParagraphAfterTable: () => { calls.push("paragraph-after-table"); return pid("after", 0); },
});

test("a rendered cell resolves to the table's stable island, row, and column ids", () => {
  const { host, seed } = fixture();
  const second = host.querySelectorAll<HTMLTableCellElement>("td")[1]!;

  const context = tableContextAt(seed, second);

  expect(context).not.toBeNull();
  expect(context!.island).toEqual(T);
  expect(context!.row).toEqual(R0);
  expect(context!.column).toEqual(C1);
  expect(context!.rows).toEqual([R0, R1]);
  expect(context!.columns).toEqual([C0, C1]);
});

test("a caret in a cell shows contextual axis controls", () => {
  const { host } = fixture();
  const calls: string[] = [];
  detach = attachTableTools({
    host,
    editor: () => editor,
    commands: commands(calls),
    schedule: () => {},
  });
  const cell = host.querySelector<HTMLTableCellElement>("td")!;

  selectInside(cell);
  const labels = [...document.querySelectorAll<HTMLButtonElement>(".table-tools.is-open button")]
    .map((button) => button.getAttribute("aria-label"));
  expect(labels).toEqual([
    "Add row below",
    "Add column right",
    "Delete row",
    "Delete column",
    "Select table",
    "Delete table",
  ]);
  document.querySelector<HTMLButtonElement>('[aria-label="Add row below"]')!.click();
  expect(calls).toEqual(["add-row:0"]);
});

test("Select table establishes focus-only application selection without a DOM text range", () => {
  const { host } = fixture();
  detach = attachTableTools({ host, editor: () => editor, commands: commands([]), schedule: (run) => run() });
  const table = host.querySelector<HTMLTableElement>("table")!;
  selectInside(table.querySelector<HTMLTableCellElement>("td")!);

  document.querySelector<HTMLButtonElement>('[aria-label="Select table"]')!.click();

  expect(window.getSelection()!.rangeCount).toBe(0);
  expect(document.activeElement).toBe(table);
  expect(table.classList.contains("is-table-selected")).toBe(true);
});

test("Shift+Down clamps an existing prose selection immediately after the table", () => {
  const { host } = fixture();
  detach = attachTableTools({ host, editor: () => editor, commands: commands([]), schedule: (run) => run() });
  const before = host.querySelector<HTMLElement>('[data-z="base:0"]')!;
  const after = host.querySelector<HTMLElement>('[data-z="base:30"]')!;
  const table = host.querySelector<HTMLTableElement>("table")!;
  const textNode = before.firstChild;
  if (!(textNode instanceof Text)) throw new Error("preceding paragraph has no text");
  host.focus();
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.setBaseAndExtent(
    textNode,
    0,
    table.parentNode!,
    [...table.parentNode!.childNodes].indexOf(table),
  );

  const event = new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true, cancelable: true });
  host.dispatchEvent(event);

  expect(event.defaultPrevented).toBe(true);
  expect(selection.getRangeAt(0).intersectsNode(table)).toBe(true);
  expect(selection.getRangeAt(0).intersectsNode(after)).toBe(false);
  expect(selection.focusNode).toBe(table.parentNode);
  expect(selection.focusOffset).toBe([...table.parentNode!.childNodes].indexOf(table) + 1);
});

test("clicking the outer outline or nearby gutter selects the table without selecting text", () => {
  const { host } = fixture();
  detach = attachTableTools({ host, editor: () => editor, commands: commands([]), schedule: (run) => run() });
  const table = host.querySelector<HTMLTableElement>("table")!;
  table.getBoundingClientRect = () => ({
    x: 100, y: 100, left: 100, top: 100, right: 300, bottom: 220,
    width: 200, height: 120, toJSON: () => ({}),
  });

  host.dispatchEvent(new MouseEvent("pointerdown", {
    bubbles: true, cancelable: true, button: 0, clientX: 96, clientY: 160,
  }));

  expect(table.classList.contains("is-table-selected")).toBe(true);
  expect(document.activeElement).toBe(table);
  expect(window.getSelection()!.rangeCount).toBe(0);
});

test("Enter on a selected table inserts a paragraph immediately after it", () => {
  const { host } = fixture();
  const calls: string[] = [];
  detach = attachTableTools({ host, editor: () => editor, commands: commands(calls), schedule: (run) => run() });
  const table = host.querySelector<HTMLTableElement>("table")!;
  selectInside(table.querySelector<HTMLTableCellElement>("td")!);
  document.querySelector<HTMLButtonElement>('[aria-label="Select table"]')!.click();

  table.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  expect(calls).toEqual(["paragraph-after-table"]);
});

test("Delete table restores an editable caret before the next animation frame", () => {
  const { host } = fixture();
  const calls: string[] = [];
  const queued: Array<() => void> = [];
  detach = attachTableTools({ host, editor: () => editor, commands: commands(calls), schedule: (run) => { queued.push(run); } });
  const cell = host.querySelector<HTMLTableCellElement>("td")!;
  cell.focus();
  selectInside(cell);

  document.querySelector<HTMLButtonElement>('[aria-label="Delete table"]')!.click();

  expect(calls).toEqual(["delete-table"]);
  expect(document.activeElement).toBe(host);
  expect(window.getSelection()?.getRangeAt(0).collapsed).toBe(true);
  expect(queued).toHaveLength(1);
});

test("a one by one table keeps delete-row and delete-column absent as actions", () => {
  const seed = doc(
    marker(pid("base", 0), "paragraph"),
    tableIsland(T, [R0], [C0]),
  );
  const host = document.createElement("div");
  document.body.append(host);
  editor = createEditor({ agent: "me", doc: seed }).mount(host);
  detach = attachTableTools({ host, editor: () => editor, commands: commands([]), schedule: () => {} });
  const cell = host.querySelector<HTMLTableCellElement>("td")!;

  cell.focus();
  document.dispatchEvent(new Event("selectionchange"));

  expect(document.querySelector<HTMLButtonElement>('[aria-label="Delete row"]')!.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Delete column"]')!.disabled).toBe(true);
});

test("Shift-click selects a rectangle and exposes one merge command", () => {
  const { host } = fixture();
  const calls: string[] = [];
  detach = attachTableTools({ host, editor: () => editor, commands: commands(calls), schedule: (run) => run() });
  const cells = host.querySelectorAll<HTMLTableCellElement>("td");
  selectInside(cells[0]!);
  cells[3]!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, shiftKey: true }));

  expect(host.querySelectorAll("td.is-cell-selected")).toHaveLength(4);
  const merge = document.querySelector<HTMLButtonElement>('[aria-label="Merge selected cells"]')!;
  expect(merge.disabled).toBe(false);
  merge.click();
  expect(calls).toEqual(["merge:2x2"]);
});

test("an effective merged anchor exposes split rather than merge", () => {
  const cell = (agent: string, value: string) => doc(marker(pid(agent, 0), "paragraph"), text(pid(agent, 1), value));
  const table = applyTableChange(
    tableIsland(T, [R0], [C0, C1], {
      [cellKey(R0, C0)]: cell("a", "A"),
      [cellKey(R0, C1)]: cell("b", "B"),
    }),
    { kind: "mergeCells", id: pid("merge", 4), anchorRow: R0, anchorCol: C0, rows: [R0], cols: [C0, C1] },
  );
  const host = document.createElement("div");
  document.body.append(host);
  editor = createEditor({ agent: "me", doc: doc(marker(pid("base", 0), "paragraph"), table) }).mount(host);
  const calls: string[] = [];
  detach = attachTableTools({ host, editor: () => editor, commands: commands(calls), schedule: (run) => run() });

  selectInside(host.querySelector<HTMLTableCellElement>("td")!);
  document.querySelector<HTMLButtonElement>('[aria-label="Split merged cell"]')!.click();
  expect(calls).toEqual(["split:4"]);
});

test("Tab and Shift+Tab move through visible cells in row-major order", () => {
  const { host } = fixture();
  detach = attachTableTools({ host, editor: () => editor, commands: commands([]), schedule: (run) => run() });
  const cells = host.querySelectorAll<HTMLTableCellElement>("td");
  selectInside(cells[0]!);
  cells[0]!.focus();

  const forward = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  cells[0]!.dispatchEvent(forward);
  expect(forward.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(cells[1]);

  const backward = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
  cells[1]!.dispatchEvent(backward);
  expect(backward.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(cells[0]);
});

test("Escape enters spatial cell selection and Enter returns every arrow to text editing", () => {
  const { host } = fixture();
  detach = attachTableTools({ host, editor: () => editor, commands: commands([]), schedule: (run) => run() });
  const cells = host.querySelectorAll<HTMLTableCellElement>("td");

  placeCaret(cells[0]!, 0);
  expect(host.querySelectorAll("td.is-cell-selected")).toHaveLength(0);
  const right = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
  cells[0]!.dispatchEvent(right);
  expect(right.defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(cells[0]);

  const select = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  cells[0]!.dispatchEvent(select);
  expect(select.defaultPrevented).toBe(true);
  expect(host.querySelectorAll("td.is-cell-selected")).toHaveLength(1);
  document.dispatchEvent(new Event("selectionchange"));
  expect(host.querySelectorAll("td.is-cell-selected")).toHaveLength(1);

  const navigate = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
  cells[0]!.dispatchEvent(navigate);
  expect(navigate.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(cells[1]);

  const edit = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  cells[1]!.dispatchEvent(edit);
  expect(edit.defaultPrevented).toBe(true);
  expect(host.querySelectorAll("td.is-cell-selected")).toHaveLength(0);

  placeCaret(cells[1]!, 1);
  const left = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
  cells[1]!.dispatchEvent(left);
  expect(left.defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(cells[1]);
});

test("editing arrows cancel known cell boundaries without a delayed focus rollback", () => {
  const { host } = fixture();
  detach = attachTableTools({ host, editor: () => editor, commands: commands([]), schedule: (run) => run() });
  const cells = host.querySelectorAll<HTMLTableCellElement>("td");

  placeCaret(cells[0]!, 0);
  const up = new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true });
  cells[0]!.dispatchEvent(up);
  expect(up.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(cells[0]);

  const right = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
  cells[0]!.dispatchEvent(right);
  expect(right.defaultPrevented).toBe(false);
  placeCaret(cells[2]!, 0);
  cells[2]!.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }));
  expect(document.activeElement).toBe(cells[2]);
});

test("selected-cell ArrowRight crosses a merged span to the next visible cell", () => {
  const C2 = pid("column", 2);
  const cell = (agent: string, value: string) => doc(marker(pid(agent, 0), "paragraph"), text(pid(agent, 1), value));
  const table = applyTableChange(
    tableIsland(T, [R0, R1], [C0, C1, C2], {
      [cellKey(R0, C0)]: cell("a", "A"),
      [cellKey(R0, C1)]: cell("b", "B"),
      [cellKey(R0, C2)]: cell("c", "C"),
      [cellKey(R1, C0)]: cell("d", "D"),
      [cellKey(R1, C1)]: cell("e", "E"),
      [cellKey(R1, C2)]: cell("f", "F"),
    }),
    { kind: "mergeCells", id: pid("merge", 5), anchorRow: R0, anchorCol: C0, rows: [R0], cols: [C0, C1] },
  );
  const host = document.createElement("div");
  document.body.append(host);
  editor = createEditor({ agent: "me", doc: doc(marker(pid("base", 0), "paragraph"), table) }).mount(host);
  detach = attachTableTools({ host, editor: () => editor, commands: commands([]), schedule: (run) => run() });
  const rendered = host.querySelectorAll<HTMLTableCellElement>("td");
  const sourceHosts = rendered[0]!.querySelectorAll<HTMLElement>(":scope > [data-z-slot]");
  placeCaret(sourceHosts[1]!, 1);
  sourceHosts[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

  const event = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
  sourceHosts[1]!.dispatchEvent(event);

  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(rendered[1]);
});

test("Tab from the final cell appends a row instead of placing a caret beside the table", () => {
  const { host } = fixture();
  const calls: string[] = [];
  detach = attachTableTools({ host, editor: () => editor, commands: commands(calls), schedule: (run) => run() });
  const cells = host.querySelectorAll<HTMLTableCellElement>("td");
  selectInside(cells[3]!);
  cells[3]!.focus();

  const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  cells[3]!.dispatchEvent(event);

  expect(event.defaultPrevented).toBe(true);
  expect(calls).toEqual(["add-row:1"]);
});

test("pointer dragging across cells extends one rectangular selection", () => {
  const { host } = fixture();
  detach = attachTableTools({ host, editor: () => editor, commands: commands([]), schedule: (run) => run() });
  const cells = host.querySelectorAll<HTMLTableCellElement>("td");

  cells[0]!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, buttons: 1 }));
  cells[3]!.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, cancelable: true, buttons: 1 }));
  document.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0 }));

  expect(host.querySelectorAll("td.is-cell-selected")).toHaveLength(4);
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Merge selected cells"]')?.disabled).toBe(false);
});

test("Shift+Arrow extends only in selected-cell mode", () => {
  const { host } = fixture();
  detach = attachTableTools({ host, editor: () => editor, commands: commands([]), schedule: (run) => run() });
  const cells = host.querySelectorAll<HTMLTableCellElement>("td");
  selectInside(cells[0]!);
  cells[0]!.focus();

  const editing = new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true, cancelable: true });
  cells[0]!.dispatchEvent(editing);
  expect(editing.defaultPrevented).toBe(false);
  expect(host.querySelectorAll("td.is-cell-selected")).toHaveLength(0);

  cells[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  const selecting = new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true, cancelable: true });
  cells[0]!.dispatchEvent(selecting);

  expect(selecting.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(cells[1]);
  expect(host.querySelectorAll("td.is-cell-selected")).toHaveLength(2);
  expect(document.querySelector('[aria-label="Merge selected cells"]')).not.toBeNull();
});
