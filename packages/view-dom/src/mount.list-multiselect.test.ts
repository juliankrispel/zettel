// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { project } from "@zettel/projection";
import { mount, type MountHandle } from "./mount.js";

// Multi-item list indent/outdent: Tab/Shift+Tab on a selection spanning
// several list-items now batches indentOne/outdentOne (mount.ts) over every
// SELECTED ROOT item -- siblings both nest/lift together as ONE undo unit,
// in document order (indent) / reverse (outdent), and a descendant swept
// into the selection alongside its own ancestor follows automatically
// (dropped from the root set, per selectedRootItems' reduction) rather than
// being moved a second time.

// Id-agnostic structural dump of the projected forest (copied from the
// sibling list test files -- none of them export it).
const forestShape = (d: ReturnType<MountHandle["getDoc"]>): string => {
  const walk = (n: any, depth: number): string => {
    const own = (n.inline ?? []).map((c: any) => c.text).join("");
    const head = "  ".repeat(depth) + (n.blockType ?? n.kind) + (own ? ` "${own}"` : "");
    return [head, ...(n.children ?? []).map((c: any) => walk(c, depth + 1))].join("\n");
  };
  return walk(project(d) as any, 0);
};

const oneBlockDoc = (str: string) => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), str));

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const domPointAt = (el: Element, charOffset: number): { node: Node; offset: number } => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = charOffset;
  let node = walker.nextNode();
  let last: Text | null = null;
  while (node) {
    const t = node as unknown as Text;
    const len = t.data.length;
    if (remaining <= len) return { node: t, offset: remaining };
    remaining -= len;
    last = t;
    node = walker.nextNode();
  }
  if (last) return { node: last, offset: last.data.length };
  throw new Error("expected an element with a text child");
};
const selectIn = (el: Element, charOffset: number): void => {
  const { node, offset } = domPointAt(el, charOffset);
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};
// A REAL (non-collapsed) selection spanning two elements' text -- the
// multi-item gesture this file is testing.
const selectRange = (startEl: Element, startCharOffset: number, endEl: Element, endCharOffset: number): void => {
  const a = domPointAt(startEl, startCharOffset);
  const b = domPointAt(endEl, endCharOffset);
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};
const fireEnter = (): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));
};
const fireInsertText = (data: string): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};
const fireTab = (shiftKey = false): void => {
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true, bubbles: true }));
};

// A 3-item flat list ["a","b","c"], all mark-parented via toggleList+Enter.
const buildThreeItemList = (): void => {
  handle = mount(root, oneBlockDoc("a"));
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle.toggleList(); // "a" -> list, item1
  let li = root.querySelector("li")!;
  selectIn(li, li.textContent!.length);
  fireEnter();
  fireInsertText("b"); // item2 "b", sibling of "a"
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length);
  fireEnter();
  fireInsertText("c"); // item3 "c", sibling of "a"/"b"
};

// a / (b, c both nested under a) -- copied from mount.list-outdent.test.ts's
// buildAWithNestedBAndC (not exported).
const buildAWithNestedBAndC = (): void => {
  handle = mount(root, oneBlockDoc("a"));
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle.toggleList(); // "a" -> list, item1
  let li = root.querySelector("li")!;
  selectIn(li, li.textContent!.length);
  fireEnter();
  fireInsertText("b"); // item2 "b", sibling of "a"
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length);
  fireTab(); // nest "b" under "a"
  items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length); // "b" (now nested)
  fireEnter();
  fireInsertText("c"); // item3 "c", sibling of "b" in a's sub-list
};

// w, x flat siblings; y nested under x (x's own sub-list child).
const buildWThenXWithNestedY = (): void => {
  handle = mount(root, oneBlockDoc("w"));
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle.toggleList(); // "w" -> list, item1
  let li = root.querySelector("li")!;
  selectIn(li, li.textContent!.length);
  fireEnter();
  fireInsertText("x"); // item2 "x", sibling of "w"
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length); // "x"
  fireEnter();
  fireInsertText("y"); // item3 "y", sibling of "w"/"x"
  items = root.querySelectorAll("li");
  selectIn(items[2]!, 1); // caret in "y"
  fireTab(); // nest "y" under "x" (its true & immediately-preceding sibling)
};

test("multi-indent: selecting sibling items indents them together as one undo unit", () => {
  buildThreeItemList(); // ["a","b","c"] flat
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n    list-item "b"\n    list-item "c"'
  );
  const before = materialize(handle!.getDoc());

  const items = root.querySelectorAll("li");
  selectRange(items[1]!, 0, items[2]!, items[2]!.textContent!.length); // span "b".."c"
  fireTab();

  // "b" and "c" both nest under "a", ORDER PRESERVED (b before c).
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n        list-item "c"'
  );
  expect(materialize(handle!.getDoc())).toMatch(/^\s*a\s+b\s+c\s*$/);

  // ONE undo restores the flat 3-item list bit-identical.
  handle!.undo();
  expect(materialize(handle!.getDoc())).toBe(before);
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n    list-item "b"\n    list-item "c"'
  );

  // ONE redo reapplies the whole batch.
  handle!.redo();
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n        list-item "c"'
  );
});

test("multi-outdent: Shift+Tab on a multi-item selection outdents them together", () => {
  buildAWithNestedBAndC(); // a / (b, c nested under a)
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n        list-item "c"'
  );
  const before = materialize(handle!.getDoc());

  const items = root.querySelectorAll("li");
  const bLi = [...items].find((li) => li.textContent === "b")!;
  const cLi = [...items].find((li) => li.textContent === "c")!;
  selectRange(bLi, 0, cLi, cLi.textContent!.length); // span "b".."c"
  fireTab(true); // Shift+Tab

  // Both "b" and "c" lift out to "a"'s level -- a, b, c all flat, order preserved.
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n    list-item "b"\n    list-item "c"'
  );
  expect(materialize(handle!.getDoc())).toMatch(/^\s*a\s+b\s+c\s*$/);

  // ONE undo restores the nested shape bit-identical; ONE redo reapplies.
  handle!.undo();
  expect(materialize(handle!.getDoc())).toBe(before);
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n        list-item "c"'
  );
  handle!.redo();
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n    list-item "b"\n    list-item "c"'
  );
});

test("descendants follow: a selection covering an item AND its child indents the item once (child keeps relative nesting)", () => {
  buildWThenXWithNestedY(); // w, x flat; y nested under x
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "w"\n    list-item "x"\n      list\n        list-item "y"'
  );
  const bailedBefore = handle!.bailed();

  const items = root.querySelectorAll("li");
  const xLi = [...items].find((li) => li.firstChild && li.firstChild.textContent === "x")!;
  const yLi = [...items].find((li) => li.textContent === "y")!;
  selectRange(xLi, 0, yLi, yLi.textContent!.length); // span "x".."y" (x AND its child y)
  fireTab();

  expect(handle!.bailed()).toBe(bailedBefore); // did NOT bail
  // "x" indents exactly ONE level (under "w"); "y" keeps its relative nesting
  // under "x" -- it did NOT move a second time.
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "w"\n      list\n        list-item "x"\n          list\n            list-item "y"'
  );
  expect(materialize(handle!.getDoc())).toMatch(/^\s*w\s+x\s+y\s*$/);
});

test("repeated Tab keeps indenting the same selected blocks (selection restoration + skip-and-proceed)", () => {
  buildThreeItemList(); // ["a","b","c"] flat
  let items = root.querySelectorAll("li");
  selectRange(items[1]!, 0, items[2]!, items[2]!.textContent!.length); // span "b".."c"
  fireTab(); // first Tab: b, c both nest under a

  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n        list-item "c"'
  );

  // Selection was restored to span "b".."c" post-batch -- fire Tab again
  // WITHOUT re-selecting. "b" is now first in its (new) sub-list under "a"
  // -> can't indent further (skipped); "c" still can (nests under "b") --
  // exactly the batch's skip-and-proceed edge, driven by the restored
  // selection alone.
  const bailedBefore = handle!.bailed();
  fireTab();

  expect(handle!.bailed()).toBe(bailedBefore); // "c" moved -> not a full bail
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n          list\n            list-item "c"'
  );
  expect(materialize(handle!.getDoc())).toMatch(/^\s*a\s+b\s+c\s*$/);
});
