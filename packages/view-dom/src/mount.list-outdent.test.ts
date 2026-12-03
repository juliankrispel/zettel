// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { mount, project } from "@zettel/test-islands/bound";
import type { MountHandle } from "./mount.js";
import { toggleList } from "./default-keys.js";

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

// Slice: Shift+Tab (outdentListItem) on a SUB-LIST item whose sub-list still has
// TRAILING same-sublist siblings. The item leaves its sub-list to become a
// sibling of its old list's own parent (LP) -- but any siblings that came
// AFTER it in that sub-list must follow it as ITS OWN children (mirroring
// the top-level behavior), otherwise they strand under the
// grandparent and render ABOVE the outdented item (BUG B).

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
const fireEnter = (): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));
};
const fireInsertText = (data: string): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};
const fireTab = (shiftKey = false): void => {
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true, bubbles: true }));
};

// Builds a / (b, c both nested under a) via real gestures: toggleList "a";
// Enter + type "b" (b becomes a's sibling); Tab b under a (b's true and
// immediately-preceding sibling is "a" -- unaffected by BUG A); Enter + type
// "c" (c becomes b's sibling in a's new sub-list).
const buildAWithNestedBAndC = async (): Promise<void> => {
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
  fireTab(); // nest "b" under "a"
  await Promise.resolve();
  items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length); // "b" (now nested)
  fireEnter();
  fireInsertText("c"); // item3 "c", sibling of "b" in a's sub-list
};

test("BUG B pre-state: a / (b, c both nested under a)", async () => {
  await buildAWithNestedBAndC();
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n        list-item "c"'
  );
});

test("BUG B: Shift+Tab on a sub-list item carries its trailing siblings as children", async () => {
  await buildAWithNestedBAndC();
  // pre-state, proven above -- re-assert here so this test stands alone.
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n        list-item "c"'
  );

  const items = root.querySelectorAll("li");
  const bLi = [...items].find((li) => li.textContent === "b")!;
  selectIn(bLi, 1); // caret in "b"
  fireTab(true); // Shift+Tab: outdent "b"

  // "b" outdented to "a"'s level; "c" (b's trailing same-sublist sibling)
  // follows "b" as ITS OWN child -- not stranded under "a".
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n    list-item "b"\n      list\n        list-item "c"'
  );
  expect(materialize(handle!.getDoc())).toMatch(/^\s*a\s+b\s+c\s*$/);
});

test("Outdent the FIRST child of two: trailing follows, old sub-list removed (childless)", async () => {
  // a / (b, c nested under a); outdent "b" (the FIRST child) -- identical to
  // the main BUG B repro above, just phrased explicitly as the FIRST-child case.
  await buildAWithNestedBAndC();
  const items = root.querySelectorAll("li");
  const bLi = [...items].find((li) => li.textContent === "b")!;
  selectIn(bLi, 1);
  fireTab(true); // Shift+Tab on "b" (first child)

  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n    list-item "b"\n      list\n        list-item "c"'
  );
  expect(materialize(handle!.getDoc())).toMatch(/^\s*a\s+b\s+c\s*$/);
});

test("Outdent a MIDDLE child of three: earlier sibling stays put, trailing follows, sub-list kept", async () => {
  // Build x / (b, c, d nested under x): x's sub-list has THREE items. Outdent
  // "c" (the middle one) -- "b" stays behind (a pre-item, so x's sub-list is
  // NOT childless and is kept); "d" (trailing) follows "c" as its own child.
  handle = mount(root, oneBlockDoc("x"));
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle.run(toggleList); // "x" -> list, item1
  let li = root.querySelector("li")!;
  selectIn(li, li.textContent!.length);
  fireEnter();
  fireInsertText("b"); // item2 "b", sibling of "x"
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length);
  fireTab(); // nest "b" under "x"
  await Promise.resolve();
  items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length); // "b" (nested)
  fireEnter();
  fireInsertText("c"); // item3 "c", sibling of "b" in x's sub-list
  items = root.querySelectorAll("li");
  selectIn(items[2]!, items[2]!.textContent!.length); // "c"
  fireEnter();
  fireInsertText("d"); // item4 "d", sibling of "b"/"c" in x's sub-list

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "x"\n      list\n        list-item "b"\n        list-item "c"\n        list-item "d"'
  );

  items = root.querySelectorAll("li");
  const cLi = [...items].find((el) => el.textContent === "c")!;
  selectIn(cLi, 1);
  fireTab(true); // Shift+Tab on "c" (middle child)

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "x"\n      list\n        list-item "b"\n    list-item "c"\n      list\n        list-item "d"'
  );
  expect(materialize(handle.getDoc())).toMatch(/^\s*x\s+b\s+c\s+d\s*$/);
});

test("Outdent the LAST child: no trailing siblings, existing childless-removal path unaffected", async () => {
  // a / (b, c nested under a); outdent "c" (the LAST child) -- no trailing
  // siblings to relocate, but "b" is a pre-item so a's sub-list is kept.
  await buildAWithNestedBAndC();
  const items = root.querySelectorAll("li");
  const cLi = [...items].find((li) => li.textContent === "c")!;
  selectIn(cLi, 1);
  fireTab(true); // Shift+Tab on "c" (last child)

  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n    list-item "c"'
  );
  expect(materialize(handle!.getDoc())).toMatch(/^\s*a\s+b\s+c\s*$/);
});
