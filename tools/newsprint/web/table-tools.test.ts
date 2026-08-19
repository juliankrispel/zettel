// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { createEditor, walkBlocks, type Editor } from "@zettel/editor";
import { cellKey, tableIsland } from "@zettel/island-table";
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

const commands = (calls: string[]): TableToolsCommands => ({
  insertTable: (rows, columns, after) => {
    calls.push(`insert:${rows}x${columns}:${after ?? "end"}`);
    return { block: "new-block", island: T, rows: [R0, R1], columns: [C0, C1] };
  },
  addTableRow: (_table, after) => { calls.push(`add-row:${after === "start" ? "start" : after.counter}`); return pid("new-row", 0); },
  addTableColumn: (_table, after) => { calls.push(`add-column:${after === "start" ? "start" : after.counter}`); return pid("new-column", 0); },
  removeTableRow: (_table, row) => { calls.push(`remove-row:${row.counter}`); },
  removeTableColumn: (_table, column) => { calls.push(`remove-column:${column.counter}`); },
  deleteTable: () => { calls.push("delete-table"); },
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

test("a caret in prose offers a visible 3 by 3 insertion command at that block", () => {
  const { host } = fixture();
  const calls: string[] = [];
  detach = attachTableTools({
    host,
    editor: () => editor,
    commands: commands(calls),
    schedule: (run) => run(),
  });
  const paragraph = host.querySelector<HTMLElement>("p")!;
  const block = walkBlocks(editor!.doc)[0]!;

  selectInside(paragraph);
  const button = document.querySelector<HTMLButtonElement>(".table-insert-shell.is-open button")!;
  expect(button.getAttribute("aria-label")).toMatch(/Insert 3 by 3 table/i);
  button.click();

  expect(calls).toEqual([`insert:3x3:${block.key}`]);
});

test("nested prose inserts after its outer document block rather than inside the container", () => {
  const { host } = fixture();
  const calls: string[] = [];
  const list = document.createElement("ul");
  list.dataset.z = "list:0";
  list.id = "outer-list-handle";
  const item = document.createElement("li");
  item.dataset.z = "item:0";
  item.id = "inner-item-handle";
  item.textContent = "Nested item";
  list.append(item);
  host.append(list);
  detach = attachTableTools({
    host,
    editor: () => editor,
    commands: commands(calls),
    schedule: (run) => run(),
  });

  selectInside(item);
  document.querySelector<HTMLButtonElement>(".table-insert-shell.is-open button")!.click();

  expect(calls).toEqual(["insert:3x3:outer-list-handle"]);
});

test("a caret in a cell replaces the insertion command with contextual axis controls", () => {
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
    "Delete table",
  ]);
  expect(document.querySelector(".table-insert-shell.is-open")).toBeNull();

  document.querySelector<HTMLButtonElement>('[aria-label="Add row below"]')!.click();
  expect(calls).toEqual(["add-row:0"]);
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
