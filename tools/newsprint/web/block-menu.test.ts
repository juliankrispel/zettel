// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { createEditor, walkBlocks, type Editor } from "@zettel/editor";
import { cellKey, tableIsland } from "@zettel/island-table";
import { createAllocator, doc, marker, pid, text } from "@zettel/model";
import { attachBlockMenu } from "./block-menu.tsx";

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

const select = (element: Element, offset = 0): Range => {
  const node = element.firstChild ?? element;
  const range = document.createRange();
  range.setStart(node, node.nodeType === Node.TEXT_NODE ? offset : 0);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return range;
};

const slash = (target: Element): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};
const insertQuestion = () => ({ question: pid("question", 0), questionKey: "0.cXVlc3Rpb24", optionsList: pid("options", 0), options: [pid("option", 0), pid("option", 1)] });

test("slash at a block start opens the shared Preact menu without inserting a slash", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const alloc = createAllocator("me", 20);
  editor = createEditor({ agent: "me", alloc, doc: doc(marker(pid("base", 0), "paragraph")) }).mount(host);
  const calls: string[] = [];
  detach = attachBlockMenu({
    host,
    editor: () => editor,
    alloc,
    commands: {
      insertQuestion,
      insertTable: (rows, columns, after) => {
        calls.push(`${rows}x${columns}:${after}`);
        return { block: "inserted", island: pid("new-table", 0), rows: [pid("new-row", 0)], columns: [pid("new-column", 0)] };
      },
    },
    schedule: (run) => run(),
  });
  const paragraph = host.querySelector("p")!;
  select(paragraph);
  const event = slash(paragraph);

  expect(event.defaultPrevented).toBe(true);
  expect(document.querySelector<HTMLInputElement>('[aria-label="Search blocks"]')).toBe(document.activeElement);
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  expect(host.textContent).toBe("");

  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((item) => item.textContent === "Table")!.click();
  expect(calls).toEqual([`3x3:${walkBlocks(editor.doc)[0]!.key}`]);
});

test("Question in the shared menu delegates creation after the active block", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const alloc = createAllocator("me", 20);
  editor = createEditor({ agent: "me", alloc, doc: doc(marker(pid("base", 0), "paragraph")) }).mount(host);
  const calls: (string | undefined)[] = [];
  detach = attachBlockMenu({
    host,
    editor: () => editor,
    alloc,
    commands: {
      insertQuestion: (after) => { calls.push(after); return insertQuestion(); },
      insertTable: () => ({ block: "x", island: pid("t", 9), rows: [pid("r", 9)], columns: [pid("c", 9)] }),
    },
    schedule: (run) => run(),
  });
  const paragraph = host.querySelector("p")!;
  select(paragraph);
  slash(paragraph);
  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((item) => item.textContent === "Question")!.click();

  expect(calls).toEqual([paragraph.id]);
  expect(document.querySelector('[aria-label="Search blocks"]')).toBeNull();
});

test("the plus affordance follows the collapsed typing caret, never pointer hover", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const alloc = createAllocator("me", 20);
  editor = createEditor({
    agent: "me",
    alloc,
    doc: doc(
      marker(pid("base", 0), "paragraph"), text(pid("base", 1), "First"),
      marker(pid("base", 6), "paragraph"), text(pid("base", 7), "Second"),
    ),
  }).mount(host);
  detach = attachBlockMenu({
    host,
    editor: () => editor,
    alloc,
    commands: { insertQuestion, insertTable: () => ({ block: "x", island: pid("t", 9), rows: [pid("r", 9)], columns: [pid("c", 9)] }) },
    schedule: (run) => run(),
  });

  expect(document.querySelector(".block-menu-plus")).toBeNull();
  const [first, second] = host.querySelectorAll("p");
  first!.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 120, clientY: 80 }));
  expect(document.querySelector(".block-menu-plus")).toBeNull();

  const caret = select(second!, 3);
  Object.defineProperty(caret, "getBoundingClientRect", {
    value: () => ({ left: 240, right: 240, top: 100, bottom: 120, width: 0, height: 20, x: 240, y: 100, toJSON: () => ({}) }),
  });
  document.dispatchEvent(new Event("selectionchange"));
  const plus = document.querySelector<HTMLButtonElement>('[aria-label="Open block menu"]');
  expect(plus).not.toBeNull();
  const shell = plus!.closest<HTMLElement>(".block-menu-shell")!;
  expect(shell.style.left).toBe("202px");
  expect(shell.style.top).toBe("96px");
  first!.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 500, clientY: 400 }));
  expect(shell.style.left).toBe("202px");
  plus!.click();
  expect(document.querySelector('[aria-label="Search blocks"]')).not.toBeNull();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(window.getSelection()?.anchorNode).toBe(second!.firstChild);
  expect(window.getSelection()?.anchorOffset).toBe(3);
});

test("inside a cell the menu offers every prose block but never a nested table", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const alloc = createAllocator("me", 100);
  const island = pid("table", 0), row = pid("row", 0), column = pid("column", 0);
  const cell = doc(marker(pid("cell", 0), "paragraph"), text(pid("cell", 1), "Cell"));
  const seed = doc(marker(pid("outer", 0), "paragraph"), tableIsland(island, [row], [column], { [cellKey(row, column)]: cell }));
  editor = createEditor({ agent: "me", alloc, doc: seed }).mount(host);
  detach = attachBlockMenu({
    host,
    editor: () => editor,
    alloc,
    commands: { insertQuestion, insertTable: () => { throw new Error("nested table command must be absent"); } },
    schedule: (run) => run(),
  });
  const paragraph = host.querySelector("td p")!;
  select(paragraph, 0);
  slash(paragraph);

  const labels = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.textContent);
  expect(labels).toEqual([
    "Paragraph", "Heading 1", "Heading 2", "Heading 3", "Bulleted list",
    "Numbered list", "Todo list", "Blockquote", "Code block", "Question",
  ]);
  document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[2]!.click();
  expect(host.querySelector("td h2")?.textContent).toBe("Cell");
  expect(host.querySelector("table")?.closest("p")).not.toBeNull();
});

test("slash opens after an implicit empty cell is materialised by its first pointer gesture", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const alloc = createAllocator("me", 100);
  const island = pid("table", 0), row = pid("row", 0), column = pid("column", 0);
  editor = createEditor({
    agent: "me",
    alloc,
    doc: doc(marker(pid("outer", 0), "paragraph"), tableIsland(island, [row], [column])),
  }).mount(host);
  detach = attachBlockMenu({
    host,
    editor: () => editor,
    alloc,
    commands: { insertQuestion, insertTable: () => { throw new Error("nested table command must be absent"); } },
    schedule: (run) => run(),
  });
  const cell = host.querySelector<HTMLTableCellElement>("td")!;
  cell.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));

  const event = slash(host.querySelector("td p")!);
  expect(event.defaultPrevented).toBe(true);
  expect(document.querySelector('[aria-label="Search blocks"]')).not.toBeNull();
});

test("the Numbered list command builds ordered structure inside a cell", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const alloc = createAllocator("me", 100);
  const island = pid("table", 0), row = pid("row", 0), column = pid("column", 0);
  const cell = doc(marker(pid("cell", 0), "paragraph"), text(pid("cell", 1), "Item"));
  editor = createEditor({
    agent: "me",
    alloc,
    doc: doc(marker(pid("outer", 0), "paragraph"), tableIsland(island, [row], [column], { [cellKey(row, column)]: cell })),
  }).mount(host);
  detach = attachBlockMenu({
    host,
    editor: () => editor,
    alloc,
    commands: { insertQuestion, insertTable: () => { throw new Error("nested table command must be absent"); } },
    schedule: (run) => run(),
  });
  const paragraph = host.querySelector("td p")!;
  select(paragraph, 0);
  slash(paragraph);
  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((item) => item.textContent === "Numbered list")!.click();

  expect(host.querySelector("td ol > li")?.textContent).toBe("Item");
  expect(host.querySelector("td table")).toBeNull();
});
