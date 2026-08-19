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

const select = (element: Element, offset = 0): void => {
  const node = element.firstChild ?? element;
  const range = document.createRange();
  range.setStart(node, node.nodeType === Node.TEXT_NODE ? offset : 0);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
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

test("the plus affordance stays put while the pointer moves toward it", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const alloc = createAllocator("me", 20);
  editor = createEditor({ agent: "me", alloc, doc: doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "Hello")) }).mount(host);
  detach = attachBlockMenu({
    host,
    editor: () => editor,
    alloc,
    commands: { insertQuestion, insertTable: () => ({ block: "x", island: pid("t", 9), rows: [pid("r", 9)], columns: [pid("c", 9)] }) },
  });

  expect(document.querySelector(".block-menu-plus")).toBeNull();
  host.querySelector("p")!.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 120, clientY: 80 }));
  const plus = document.querySelector<HTMLButtonElement>('[aria-label="Open block menu"]')!;
  expect(plus).not.toBeNull();
  const shell = plus.closest<HTMLElement>(".block-menu-shell")!;
  expect(shell.style.left).toBe("130px");

  // This is the user's actual path: moving right/down toward the newly visible control still
  // dispatches pointermove on the editor until the pointer reaches the button. The target must
  // not maintain the same offset by following each of those intermediate events.
  host.querySelector("p")!.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 126, clientY: 85 }));
  expect(shell.style.left).toBe("130px");
  expect(shell.style.top).toBe("88px");
  plus.click();
  expect(document.querySelector('[aria-label="Search blocks"]')).not.toBeNull();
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
