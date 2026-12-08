// @vitest-environment jsdom
// The kit's Backspace and Delete: joining list items, after a details, and pulling the next item up.
// Core's `join`, block handles, the keymap dispatch and `keys: []` are in
// packages/view-dom/src/join.test.ts.
import { afterEach, beforeEach, expect, test } from "vitest";
import { doc, docAtPath, marker, pid, text, type Doc, type Schema } from "@zettel/model";
import { project } from "@zettel/projection";
import { builtinIslandsForTest, cellKey, tableIsland, testSchema } from "@zettel/test-islands";
import type { MountHandle } from "@zettel/view-dom";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "./index.js";

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.body.appendChild(document.createElement("div")); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); window.getSelection()?.removeAllRanges(); });

const h = (): MountHandle => {
  if (handle === undefined) throw new Error("nothing mounted");
  return handle;
};
const start = (d: Doc, opts: Parameters<typeof mount>[2] = {}): MountHandle => {
  handle?.destroy();
  handle = mount(root, d, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema, ...opts });
  return handle;
};
const caretAt = (lo: number): void => h().debugWriteSelection({ lo, hi: lo });
const key = (k: string, on: Element = root, shiftKey = false): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: k, shiftKey, cancelable: true, bubbles: true });
  on.dispatchEvent(e);
  return e;
};
// The drawn structure: each block as `type "text"`, children indented under it.
const shape = (d: Doc = h().getDoc(), schema: Schema = testSchema): string => {
  const out: string[] = [];
  const walk = (nodes: readonly { blockType: string; inline?: readonly { kind: string; text?: string }[]; children: readonly unknown[] }[], depth: number): void => {
    for (const n of nodes) {
      const own = (n.inline ?? []).map((i) => (i.kind === "text" ? i.text : `[${i.kind}]`)).join("");
      out.push(`${"  ".repeat(depth)}${n.blockType}${own === "" ? "" : ` "${own}"`}`);
      walk(n.children as typeof nodes, depth + 1);
    }
  };
  walk(project(d, undefined, { schema }).children, 0);
  return out.join("\n");
};

test("Backspace in an empty block after a details that ends in a table", () => {
  const ROW = pid("r", 0), COL = pid("c", 0);
  const details = pid("d", 0);
  start(doc(
    marker(details, "details"), text(pid("d", 1), "Why"),
    marker(pid("p", 0), "paragraph", {}, details), text(pid("p", 1), "One"),
    tableIsland(pid("t", 0), [ROW], [COL], { [cellKey(ROW, COL)]: doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "cell")) }),
    marker(pid("e", 0), "paragraph"),
  ));
  const before = shape();
  expect(before).toBe('details "Why"\n  paragraph "One[island]"\nparagraph');
  caretAt(10);
  expect(key("Backspace").defaultPrevented).toBe(true);
  expect(shape()).toBe('details "Why"\n  paragraph "One[island]"');
  expect(h().selectionOffsets()).toEqual({ from: 8, to: 9 });
  h().undo();
  expect([shape(), h().selectionOffsets()]).toEqual([before, { from: 10, to: 10 }]);
  h().redo();
  expect(h().selectionOffsets()).toEqual({ from: 8, to: 9 });
});

// Errors a listener throws while `run` dispatches, which jsdom reports on the window.
const errorsDuring = (run: () => void): string[] => {
  const seen: string[] = [];
  const onError = (e: ErrorEvent): void => { seen.push(e.message); e.preventDefault(); };
  window.addEventListener("error", onError);
  try { run(); } finally { window.removeEventListener("error", onError); }
  return seen;
};

test("Backspace at a list item after a hidden block changes nothing and throws nothing", () => {
  const d = doc(
    marker(pid("t", 0), "paragraph"), text(pid("t", 1), "Top"),
    marker(pid("h", 0), "heading-3"), text(pid("h", 1), "H"),
    marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "a"),
  );
  start(d, { showBlock: (type) => type !== "heading-3" });
  caretAt(7);
  let prevented: boolean | undefined;
  expect(errorsDuring(() => { prevented = key("Backspace").defaultPrevented; })).toEqual([]);
  expect([prevented, h().getDoc(), h().selectionOffsets(), h().bailed()]).toEqual([true, d, { from: 7, to: 7 }, 1]);
});

test("Backspace after a details, with a hidden block between, leaves the block it cannot see alone", () => {
  const details = pid("d", 0);
  const after = doc(
    marker(details, "details"), text(pid("d", 1), "Why"),
    marker(pid("p", 0), "paragraph", {}, details), text(pid("p", 1), "One"),
    marker(pid("h", 0), "heading-3"), text(pid("h", 1), "H"),
    marker(pid("e", 0), "paragraph"), text(pid("e", 1), "After"),
  );
  start(after, { showBlock: (type) => type !== "heading-3" });
  caretAt(11);
  expect(key("Backspace").defaultPrevented).toBe(false);
  expect(h().getDoc()).toBe(after);
});

// list [ "a", "b" ]: "b" starts at 4.
const twoItems = (p = "i"): Doc => doc(
  marker(pid(p, 0), "list"),
  marker(pid(p, 10), "list-item", {}, pid(p, 0)), text(pid(p, 11), "a"),
  marker(pid(p, 20), "list-item", {}, pid(p, 0)), text(pid(p, 21), "b"),
);
const beforeInput = (inputType: string) => (): InputEvent => {
  const e = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  return e;
};
const deleteForward = beforeInput("deleteContentForward");

test("Shift-Backspace at a list item's start joins as Backspace does", () => {
  start(twoItems());
  caretAt(4);
  expect(key("Backspace", root, true).defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "ab"', { from: 3, to: 3 }]);
});

test("default keys and Delete at the end of a paragraph before a two-item list", () => {
  const d = doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
    marker(pid("i", 0), "list"),
    marker(pid("i", 10), "list-item", {}, pid("i", 0)), text(pid("i", 11), "a"),
    marker(pid("i", 20), "list-item", {}, pid("i", 0)), text(pid("i", 21), "b"),
  );
  start(d);
  caretAt(2);
  // No default command claims it, so the plain delete is asked, and core refuses it as with
  // `keys: []`: deleting the list's marker alone would orphan its items.
  expect([key("Delete").defaultPrevented, deleteForward().defaultPrevented]).toEqual([false, true]);
  expect([h().getDoc(), h().selectionOffsets(), h().bailed()]).toEqual([d, { from: 2, to: 2 }, 1]);
});

test("Backspace in a list inside a table cell joins in that cell", () => {
  const T = pid("t", 0), ROW = pid("r", 0), COL = pid("c", 0);
  start(doc(marker(pid("p", 0), "paragraph"), tableIsland(T, [ROW], [COL], { [cellKey(ROW, COL)]: twoItems("s") })));
  const td = root.querySelector(`[data-z-slot="t:0|${cellKey(ROW, COL)}"]`)!;
  const b = [...td.querySelectorAll("li")][1]!.firstChild!;
  window.getSelection()!.setBaseAndExtent(b, 0, b, 0);
  const cell = (): string => shape(docAtPath(h().getDoc(), [{ islandId: T, slotId: cellKey(ROW, COL) }]));
  const path = [{ islandId: T, slotId: cellKey(ROW, COL) }];
  expect(key("Backspace", td).defaultPrevented).toBe(true);
  expect([cell(), h().activeSelection()]).toEqual(['list\n  list-item "ab"', { from: 3, to: 3, path }]);
  h().undo();
  expect([cell(), h().activeSelection()]).toEqual(['list\n  list-item "a"\n  list-item "b"', { from: 4, to: 4, path }]);
});

test("a list item stored before its list's marker: Backspace is claimed by exactly one rule", () => {
  const L = pid("l", 0);
  const d = doc(
    marker(pid("a", 0), "list-item", {}, L), text(pid("a", 1), "a"),
    marker(L, "list"),
    marker(pid("b", 0), "list-item", {}, L), text(pid("b", 1), "b"),
  );
  start(d);
  expect(shape()).toBe('list\n  list-item "a"\n  list-item "b"');
  caretAt(4);
  expect(key("Backspace").defaultPrevented).toBe(true);
  // "b" is drawn second but the block before it is its list: core outdents it, and no command joins it.
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "a"\nparagraph "b"', { from: 4, to: 4 }]);

  start(d);
  caretAt(1);
  expect(key("Backspace").defaultPrevented).toBe(true);
  expect([h().getDoc(), h().bailed()]).toEqual([d, 1]);

  // Drawn in a shadow list, an item has no parent a command can name, so it is never "first":
  // it joins the paragraph before it.
  start(doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
    marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "a"),
  ));
  caretAt(3);
  expect(key("Backspace").defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['paragraph "pa"', { from: 2, to: 2 }]);
});

const deleteAtEnd = (d: Doc, at: number, shiftKey = false): KeyboardEvent => {
  start(d);
  caretAt(at);
  return key("Delete", root, shiftKey);
};

test("Delete at the end of a list item before a nested list changes nothing and is prevented", () => {
  const L = pid("l", 0), A = pid("a", 0), L2 = pid("l", 10);
  const d = doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(pid("a", 1), "a"),
    marker(L2, "list", {}, A),
    marker(pid("c", 0), "list-item", {}, L2), text(pid("c", 1), "c"),
  );
  for (const shift of [false, true]) {
    expect(deleteAtEnd(d, 3, shift).defaultPrevented).toBe(true);
    expect(deleteForward().defaultPrevented).toBe(true);
    expect([h().getDoc(), h().bailed()]).toEqual([d, 1]);
  }
});

for (const hidden of ["paragraph", "blockquote"]) {
  test(`Delete at the end of a list item before a hidden ${hidden}`, () => {
    const d = doc(
      marker(pid("l", 0), "list"),
      marker(pid("a", 0), "list-item", {}, pid("l", 0)), text(pid("a", 1), "a"),
      marker(pid("h", 0), hidden), text(pid("h", 1), "h"),
    );
    start(d, { showBlock: (type) => type !== hidden });
    caretAt(3);
    let prevented: (boolean | undefined)[] = [];
    const errors = errorsDuring(() => { prevented = [key("Delete").defaultPrevented, deleteForward().defaultPrevented]; });
    // No command claims it; the generic delete refuses it. Nothing changes.
    expect([errors, prevented, h().getDoc(), h().selectionOffsets()]).toEqual([[], [false, true], d, { from: 3, to: 3 }]);
  });
}

// list [ "a😀", "b" ]: the emoji is two positions, so "a😀" ends at 5 and "b" starts at 6.
const emojiItems = (): Doc => doc(
  marker(pid("l", 0), "list"),
  marker(pid("a", 0), "list-item", {}, pid("l", 0)), text(pid("a", 1), "a😀"),
  marker(pid("b", 0), "list-item", {}, pid("l", 0)), text(pid("b", 1), "b"),
);

test("Delete at the end of a list item that ends in an emoji pulls the next item up", () => {
  expect(deleteAtEnd(emojiItems(), 5).defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "a😀b"', { from: 5, to: 5 }]);
});

test("Backspace joins onto a block that ends in an emoji and the caret lands after it", () => {
  start(emojiItems());
  caretAt(6);
  expect(key("Backspace").defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "a😀b"', { from: 5, to: 5 }]);
  const caret = window.getSelection()!;
  expect(caret.anchorNode!.textContent!.slice(0, caret.anchorOffset)).toBe("a😀");
});

test("Delete at the end of a list item before a level-2 heading changes nothing (kept oversight)", () => {
  const d = doc(
    marker(pid("l", 0), "list"),
    marker(pid("a", 0), "list-item", {}, pid("l", 0)), text(pid("a", 1), "a"),
    marker(pid("h", 0), "heading-2"), text(pid("h", 1), "h"),
  );
  expect(deleteAtEnd(d, 3).defaultPrevented).toBe(true);
  expect([h().getDoc(), h().bailed()]).toEqual([d, 1]);
  const heading = doc(
    marker(pid("l", 0), "list"),
    marker(pid("a", 0), "list-item", {}, pid("l", 0)), text(pid("a", 1), "a"),
    marker(pid("h", 0), "heading"), text(pid("h", 1), "h"),
  );
  expect(deleteAtEnd(heading, 3, true).defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "ah"', { from: 3, to: 3 }]);
});
