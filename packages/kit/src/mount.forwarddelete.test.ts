// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { mount, project } from "@zettel/test-islands/bound";
import type { MountHandle } from "@zettel/view-dom";
import { probe } from "@zettel/view-dom/testing";
import { toggleList } from "./index.js";

// Slice: forward Delete at a list-item's content END pulls the NEXT content
// block up into it (reparent its children onto the caret's item, delete its
// marker). The mirror of Backspace-merge. If the next marker is a `list`
// container, it's a controlled no-op (deferred). Gesture-built fixtures are
// mark-parented.

const oneBlockDoc = (str: string) => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), str));
const forestShape = (d: ReturnType<MountHandle["getDoc"]>): string => {
  const walk = (n: any, depth: number): string => {
    const own = (n.inline ?? []).map((c: any) => c.text).join("");
    const head = "  ".repeat(depth) + (n.blockType ?? n.kind) + (own ? ` "${own}"` : "");
    return [head, ...(n.children ?? []).map((c: any) => walk(c, depth + 1))].join("\n");
  };
  return walk(project(d) as any, 0);
};

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const domPointAt = (el: Element, charOffset: number): { node: Node; offset: number } => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = charOffset; let node = walker.nextNode(); let last: Text | null = null;
  while (node) {
    const t = node as unknown as Text; const len = t.data.length;
    if (remaining <= len) return { node: t, offset: remaining };
    remaining -= len; last = t; node = walker.nextNode();
  }
  if (last) return { node: last, offset: last.data.length };
  throw new Error("expected an element with a text child");
};
const selectIn = (el: Element, charOffset: number): void => {
  const { node, offset } = domPointAt(el, charOffset);
  const range = document.createRange(); range.setStart(node, offset); range.collapse(true);
  const sel = window.getSelection(); if (!sel) throw new Error("no Selection"); sel.removeAllRanges(); sel.addRange(range);
};
const fireEnter = (): void => { root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true })); };
const fireInsertText = (data: string): void => { root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true })); };
const fireTab = (shiftKey = false): void => { root.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true, bubbles: true })); };
const fireDelete = (mods: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {}): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: "Delete", cancelable: true, bubbles: true, ...mods });
  root.dispatchEvent(e); return e;
};

// [one, two] via gestures (mark-parented).
const buildTwoItemList = (): void => {
  const p = root.querySelector("p")!; selectIn(p, p.textContent!.length);
  handle!.run(toggleList);
  const li = root.querySelector("li")!; selectIn(li, li.textContent!.length);
  fireEnter(); fireInsertText("two");
};
// [one, two > (bee)]: build [one, two, bee] flat, Tab "bee" under "two".
const buildNextWithChild = (): void => {
  buildTwoItemList();
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length);
  fireEnter(); fireInsertText("bee");
  items = root.querySelectorAll("li");
  selectIn(items[2]!, 1); fireTab(); // "bee" under "two"
};

test("flat: Delete at END of a list-item pulls the next item up (delete its marker)", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList(); // [one, two]
  const items = root.querySelectorAll("li");
  selectIn(items[0]!, items[0]!.textContent!.length); // caret at END of "one"
  const e = fireDelete();
  expect(e.defaultPrevented).toBe(true);
  expect(forestShape(handle.getDoc())).toBe('root\n  list\n    list-item "onetwo"');
  // caret stays at the join (offset 3 in "onetwo")
  const sel = window.getSelection()!;
  const li = root.querySelector("li")!;
  expect(li.contains(sel.anchorNode)).toBe(true);
  expect(sel.anchorOffset).toBe(3);
});

test("next item has children: Delete reparents them onto the caret's item (mirror of reparent case A)", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildNextWithChild(); // [one, two > (bee)]
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n    list-item "two"\n      list\n        list-item "bee"'
  );
  const items = root.querySelectorAll("li");
  const oneLi = [...items].find((el) => el.firstChild && el.firstChild.textContent === "one")!;
  selectIn(oneLi, oneLi.firstChild!.textContent!.length); // caret at END of "one"
  const e = fireDelete();
  expect(e.defaultPrevented).toBe(true);
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "onetwo"\n      list\n        list-item "bee"'
  );
});

test("end of a nested item pulls the next TOP item into it", () => {
  handle = mount(root, oneBlockDoc("one"));
  // [one, child, two] flat, then Tab "child" under "one" -> [one > (child), two]
  buildTwoItemList(); // [one, two]
  let items = root.querySelectorAll("li");
  selectIn(items[0]!, items[0]!.textContent!.length);
  fireEnter(); fireInsertText("child"); // inserts "child" as 2nd item after "one": [one, child, two]
  items = root.querySelectorAll("li");
  selectIn([...items].find((el) => el.textContent === "child")!, 1);
  fireTab(); // "child" under "one" -> [one > (child), two]
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n      list\n        list-item "child"\n    list-item "two"'
  );
  const childLi = [...root.querySelectorAll("li")].find((el) => el.firstChild && el.firstChild.textContent === "child")!;
  selectIn(childLi, childLi.firstChild!.textContent!.length); // caret at END of "child"
  const e = fireDelete();
  expect(e.defaultPrevented).toBe(true);
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n      list\n        list-item "childtwo"'
  );
});

test("caret NOT at end is an ordinary forward delete (branch does not fire)", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList();
  const items = root.querySelectorAll("li");
  selectIn(items[0]!, 1); // caret AFTER "o" in "one" (mid-text)
  const e = fireDelete();
  expect(e.defaultPrevented).toBe(false); // structural branch did NOT fire
});

// At a line's end the word delete joins as Delete does (Julian 2026-12-24, 'Join only,
// everywhere'); inside the line it is the browser's.
test("Ctrl+Delete (word forward) at an item's end pulls the next item up as Delete does; inside the item it falls through", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList();
  selectIn(root.querySelectorAll("li")[0]!, 1);
  expect(fireDelete({ ctrlKey: true }).defaultPrevented).toBe(false);
  const first = root.querySelectorAll("li")[0]!;
  selectIn(first, first.textContent!.length);
  expect(fireDelete({ ctrlKey: true }).defaultPrevented).toBe(true);
  expect([...root.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["onetwo"]);
});

test("doc end is a no-op (no next marker to pull)", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList();
  const items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length); // caret at END of the LAST item "two"
  const e = fireDelete();
  expect(e.defaultPrevented).toBe(false); // nothing to pull -> falls through
});

test("container-next is a CONTROLLED no-op (deferred): item owns a sub-list", () => {
  handle = mount(root, oneBlockDoc("one"));
  // [one > (child)] : "one" -> list, add "child" as a 2nd item, Tab it under "one".
  const p = root.querySelector("p")!; selectIn(p, p.textContent!.length);
  handle.run(toggleList);
  const li = root.querySelector("li")!; selectIn(li, li.textContent!.length);
  fireEnter(); fireInsertText("child");
  const items = root.querySelectorAll("li");
  selectIn(items[1]!, 1); fireTab(); // "child" under "one" -> [one > (child)]
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n      list\n        list-item "child"'
  );
  const before = materialize(handle.getDoc());
  const bailedBefore = probe(handle).bailed();
  const oneLi = [...root.querySelectorAll("li")].find((el) => el.firstChild && el.firstChild.textContent === "one")!;
  selectIn(oneLi, oneLi.firstChild!.textContent!.length); // caret at END of "one" (next marker = child's sub-list container)
  const e = fireDelete();
  expect(e.defaultPrevented).toBe(true); // controlled
  expect(materialize(handle.getDoc())).toBe(before); // no-op: did not strand the sub-list
  expect(probe(handle).bailed()).toBe(bailedBefore + 1);
});

test("blockquote-next is a CONTROLLED no-op (deferred): a container, not a leaf, per the schema's nesting rule", () => {
  // No gesture in this slice builds a blockquote, so this fixture is built
  // DIRECTLY with field-parented markers: a top-level list [one] followed by a
  // top-level blockquote wrapping a paragraph [two]. Ids are spaced 10 apart so
  // each text run's implicit per-character position ids never collide with a
  // later marker's own id (see the "OWNS a child PARAGRAPH" fixture above for
  // why). Delete at END of "one" (next marker = the blockquote's OWN marker,
  // a CONTAINER per the schema's nesting rule: a blockquote holds paragraphs, headings and lists, it
  // holds blocks not text) must defer, not reparent "two" onto "one" and
  // silently demolish the blockquote wrapper.
  handle = mount(
    root,
    doc(
      marker(pid("a", 0), "list"),
      marker(pid("a", 1), "list-item", {}, pid("a", 0)),
      text(pid("a", 2), "one"),
      marker(pid("a", 10), "blockquote"),
      marker(pid("a", 20), "paragraph", {}, pid("a", 10)),
      text(pid("a", 21), "two"),
    ),
  );

  const before = materialize(handle.getDoc());
  const bailedBefore = probe(handle).bailed();

  const oneLi = [...root.querySelectorAll("li")].find((el) => el.firstChild && el.firstChild.textContent === "one")!;
  selectIn(oneLi, oneLi.firstChild!.textContent!.length); // caret at END of "one" (next marker = the blockquote container)
  const e = fireDelete();

  expect(e.defaultPrevented).toBe(true); // controlled
  expect(materialize(handle.getDoc())).toBe(before); // no-op: did not demolish the blockquote wrapper
  expect(probe(handle).bailed()).toBe(bailedBefore + 1);
});

test("top-level paragraph-next STILL merges (guards against over-broadening the whitelist)", () => {
  // A top-level paragraph following the list is a LEAF (holds its own text),
  // so this must still merge -- confirms the leaf/container whitelist didn't
  // accidentally defer a valid merge.
  handle = mount(
    root,
    doc(
      marker(pid("a", 0), "list"),
      marker(pid("a", 1), "list-item", {}, pid("a", 0)),
      text(pid("a", 2), "one"),
      marker(pid("a", 10), "paragraph"),
      text(pid("a", 11), "two"),
    ),
  );

  const li = root.querySelector("li")!;
  selectIn(li, li.firstChild!.textContent!.length); // caret at END of "one"
  const e = fireDelete();

  expect(e.defaultPrevented).toBe(true);
  expect(forestShape(handle.getDoc())).toBe('root\n  list\n    list-item "onetwo"');
});

test("undo seam: forward-merge is one undo unit; undo restores the two items; redo re-applies", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList();
  const before = materialize(handle.getDoc());
  const items = root.querySelectorAll("li");
  selectIn(items[0]!, items[0]!.textContent!.length);
  fireDelete();
  const afterMerge = materialize(handle.getDoc());
  expect(afterMerge).not.toBe(before);
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(before);
  expect(root.querySelectorAll("li")).toHaveLength(2);
  handle.redo();
  expect(materialize(handle.getDoc())).toBe(afterMerge);
});
