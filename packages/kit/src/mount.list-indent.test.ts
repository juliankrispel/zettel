// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { mount, project } from "@zettel/test-islands/bound";
import type { MountHandle } from "@zettel/view-dom";
import { probe } from "@zettel/view-dom/testing";
import { toggleList } from "./index.js";

// Id-agnostic structural dump of the projected forest: blockType + own text,
// nested (copied from mount.backspace.test.ts -- that file doesn't export it).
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
// Caret directly on an element at a child-offset (for an EMPTY <li>, which has
// no text node to walk into).
const placeCaretIn = (el: Element, domOffset: number): void => {
  const range = document.createRange();
  range.setStart(el, domOffset);
  range.collapse(true);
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

// A 2-item flat list ["one","two"] (both mark-parented via toggleList+Enter).
const buildTwoItemList = (): void => {
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle!.run(toggleList); // "one" -> list, item1 mark-parented
  const li = root.querySelector("li")!;
  selectIn(li, li.textContent!.length);
  fireEnter(); // item2 empty
  fireInsertText("two");
};

// Builds a / (b nested under a) / c via real gestures: toggleList "a"; Enter +
// type "b" (b becomes a's sibling); Enter + type "c" (c becomes a/b's
// sibling); Tab (no shift) on "b" -- at THIS point b's immediately-preceding
// block genuinely IS "a" (nothing nests yet), so this indent is unaffected by
// the bug and cleanly nests b under a. Leaves: a > (b), c as a's top-level
// sibling -- exactly the BUG A precondition (c's immediately-preceding block
// in document order is "b", a grandchild of a's sub-list, NOT c's real
// sibling "a").
const buildAWithNestedBAndSiblingC = (): void => {
  handle = mount(root, oneBlockDoc("a"));
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle.run(toggleList); // "a" -> list, item1
  let li = root.querySelector("li")!;
  selectIn(li, li.textContent!.length);
  fireEnter();
  fireInsertText("b"); // item2 "b", sibling of "a"
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length);
  fireEnter();
  fireInsertText("c"); // item3 "c", sibling of "a"/"b"

  items = root.querySelectorAll("li");
  expect(items).toHaveLength(3);
  selectIn(items[1]!, 1); // caret in "b"
  fireTab(); // nests "b" under "a" (its true previous sibling, at this point also the immediately-preceding block)
};

test("BUG A pre-state: a > (b), c as a's top-level sibling", () => {
  buildAWithNestedBAndSiblingC();
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n    list-item "c"'
  );
});

test("BUG A: Tab on an item whose previous sibling owns a sub-list nests it under that sibling", () => {
  buildAWithNestedBAndSiblingC();
  // pre-state, proven above -- re-assert here so this test stands alone.
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n    list-item "c"'
  );
  const bailedBefore = probe(handle!).bailed();

  const items = root.querySelectorAll("li");
  const cLi = [...items].find((li) => li.textContent === "c")!;
  selectIn(cLi, 1); // caret in "c"
  fireTab(); // Tab on "c" -- its previous SIBLING is "a", but the immediately-preceding BLOCK is "b"

  expect(probe(handle!).bailed()).toBe(bailedBefore); // did NOT bail
  // After the fix, "c" joins "a"'s sub-list as "b"'s sibling.
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n        list-item "c"'
  );
  // materialize skips no runs and renders each live marker as a single space,
  // so text order (not adjacency) is the invariant to check here: "a", "b",
  // "c" stay in document order, separated only by marker-spaces.
  expect(materialize(handle!.getDoc())).toMatch(/^\s*a\s+b\s+c\s*$/);
});

test("Indent an item whose previous sibling owns NO sub-list still works (plain sibling join, no regression)", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList(); // ["one", "two"], flat siblings
  const items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length); // caret in "two"
  fireTab(); // "two"'s previous sibling "one" owns no sub-list yet -- new sub-list case

  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n      list\n        list-item "two"'
  );
  expect(materialize(handle!.getDoc())).toMatch(/^\s*one\s+two\s*$/);
});

test("Indent an item that itself owns a sub-list: its subtree follows it under the new parent", () => {
  // Build ["a","b","c"] flat, Tab "c" under "b" (c owns no sub-list yet, becomes b's child).
  // Then Tab "b" (which now owns a sub-list containing "c") under "a".
  handle = mount(root, oneBlockDoc("a"));
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle.run(toggleList);
  let li = root.querySelector("li")!;
  selectIn(li, li.textContent!.length);
  fireEnter();
  fireInsertText("b");
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length);
  fireEnter();
  fireInsertText("c");

  items = root.querySelectorAll("li");
  selectIn(items[2]!, 1); // caret in "c"
  fireTab(); // "c" nests under "b" (its immediately-preceding + true sibling at this point)

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n    list-item "b"\n      list\n        list-item "c"'
  );

  items = root.querySelectorAll("li");
  const bLi = [...items].find((el) => el.firstChild && el.firstChild.textContent === "b")!;
  selectIn(bLi, 1); // caret in "b", which now owns a sub-list (child "c")
  fireTab(); // "b" (with its subtree) nests under "a"

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n          list\n            list-item "c"'
  );
  expect(materialize(handle.getDoc())).toMatch(/^\s*a\s+b\s+c\s*$/);
});
