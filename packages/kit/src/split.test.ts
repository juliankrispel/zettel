// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
// The kit's Enter (and Shift-Tab, Backspace) in lists, quotes and details. Core's `split`, the
// keymap dispatch and `keys: []` are in packages/view-dom/src/split.test.ts.
import { applyOp, attributesAt, createSchema, defineBlock, doc, island, marker, pid, readingOf, setIslandAttr, text, type Doc, type Run, type Schema } from "@zettel/model";
import { project } from "@zettel/projection";
import { builtinIslandsForTest, kitDefinitions, testSchema } from "@zettel/test-islands";
import type { MountHandle } from "@zettel/view-dom";
import { probe } from "@zettel/view-dom/testing";
import { mount } from "@zettel/test-islands/bound";
import { bindings, kit, leaveContainer, splitListItem } from "./index.js";
import { keymap } from "@zettel/editor";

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
const select = (lo: number, hi = lo): void => probe(h()).debugWriteSelection({ lo, hi });
const input = (inputType: string, data: string | null = null, on: Element = root): InputEvent => {
  const e = new InputEvent("beforeinput", { inputType, data, cancelable: true, bubbles: true });
  on.dispatchEvent(e);
  return e;
};
const enter = (on: Element = root): InputEvent => input("insertParagraph", null, on);
const type = (s: string): InputEvent => input("insertText", s);
// The drawn structure: each block as `type "text"`, children indented under it.
const shape = (d: Doc = h().getDoc(), schema: Schema = testSchema): string => {
  const out: string[] = [];
  const walk = (nodes: readonly { blockType?: string; kind: string; inline?: readonly { kind: string; text?: string }[]; children: readonly unknown[] }[], depth: number): void => {
    for (const n of nodes) {
      const own = (n.inline ?? []).map((i) => (i.kind === "text" ? i.text : `[${i.kind}]`)).join("");
      out.push(`${"  ".repeat(depth)}${n.blockType ?? n.kind}${own === "" ? "" : ` "${own}"`}`);
      walk(n.children as typeof nodes, depth + 1);
    }
  };
  walk(project(d, undefined, { schema }).children, 0);
  return out.join("\n");
};
// The type and stored parent of the block the caret is in.
const newBlock = (): { type: string; parent: string } | null => {
  const d = h().getDoc();
  const id = d.store.blockAt(h().selectionOffsets()!.from);
  const info = id === null ? null : readingOf(d).blockInfo(id);
  return info === null ? null : { type: info.type, parent: info.parent === "root" ? "root" : `${info.parent.peer}:${info.parent.counter}` };
};

// list [ "abc", "de" ]: "abc" is 2..4, "de" starts at 6.
const L = pid("l", 0), A = pid("a", 0), B = pid("b", 0);
const twoItems = (): Doc => doc(
  marker(L, "list"),
  marker(A, "list-item", {}, L), text(pid("a", 1), "abc"),
  marker(B, "list-item", {}, L), text(pid("b", 1), "de"),
);

test("Enter over a range inside a list item", () => {
  start(twoItems());
  select(3, 4);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets(), newBlock()]).toEqual(['list\n  list-item "a"\n  list-item "c"\n  list-item "de"', { from: 4, to: 4 }, { type: "list-item", parent: "l:0" }]);
  h().undo();
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "abc"\n  list-item "de"', { from: 3, to: 4 }]);
});

test("Enter over a range from one list item into the next", () => {
  start(twoItems());
  select(3, 7);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets(), newBlock()]).toEqual(['list\n  list-item "a"\n  list-item "e"', { from: 4, to: 4 }, { type: "list-item", parent: "l:0" }]);
});

test("Enter over a range starting in an empty list item", () => {
  const C = pid("c", 0);
  start(doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(pid("a", 1), "a"),
    marker(B, "list-item", {}, L),
    marker(C, "list-item", {}, L), text(pid("c", 1), "cd"),
  ));
  select(4, 6);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets(), newBlock()]).toEqual(['list\n  list-item "a"\n  list-item "cd"\nparagraph', { from: 4, to: 4 }, { type: "paragraph", parent: "root" }]);
});

test("Enter in a todo item with a sub-list", () => {
  const L2 = pid("l", 10), C = pid("c", 0);
  const d = doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(pid("a", 1), "ab"),
    marker(L2, "list", {}, A),
    marker(C, "list-item", {}, L2), text(pid("c", 1), "c"),
  );
  start(applyOp(d, setIslandAttr(A, "checked", true, pid("m", 0))));
  select(3);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets(), newBlock()]).toEqual(['list\n  list-item "a"\n  list-item "b"\n    list\n      list-item "c"', { from: 4, to: 4 }, { type: "list-item", parent: "l:0" }]);
  expect([attributesAt(h().getDoc(), 1)["checked"], attributesAt(h().getDoc(), 3)["checked"]]).toEqual([true, false]);
});

test("Enter in a list item drawn in a made-up list", () => {
  start(doc(marker(A, "list-item", {}, pid("z", 9)), text(pid("a", 1), "ab")));
  select(2);
  expect(enter().defaultPrevented).toBe(true);
  // A list item can hold a paragraph, and no list holds this one.
  expect([shape(), newBlock()]).toEqual(['list\n  list-item "a"\n    paragraph "b"', { type: "paragraph", parent: "a:0" }]);
});

const D = pid("d", 0);

test("a quote inside a details, with a keymap that builds no structure: the plain split", () => {
  start(doc(
    marker(D, "details"), text(pid("d", 1), "Why"),
    marker(pid("q", 0), "blockquote", {}, D), text(pid("q", 1), "quoted"),
  ), { keys: [keymap({ ...bindings, Enter: [splitListItem, leaveContainer] })] });
  select(11);
  enter();
  const made = newBlock();
  type("more");
  expect([shape(), made]).toEqual(['details "Why"\n  blockquote "quoted"\nparagraph "more"', { type: "paragraph", parent: "root" }]);
});

const figure = (): Run => island(pid("f", 0), "figure", { src: "a.png", alt: "x" }, {});

test("Enter over a selected island in a list item", () => {
  start(doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(pid("a", 1), "ab"), figure(),
  ));
  select(4, 5);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), newBlock()]).toEqual(['list\n  list-item "ab"\n  list-item', { type: "list-item", parent: "l:0" }]);
});

for (const [where, d, at, before, after] of [
  ["list item", doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(pid("a", 1), "ab"), figure(), text(pid("a", 10), "cd"),
    marker(B, "list-item", {}, L), text(pid("b", 1), "ef"),
  ), 4, 'list\n  list-item "ab[island]cd"\n  list-item "ef"', 'list\n  list-item "ab"\n  list-item "cd"\n  list-item "ef"'],
  ["quoted paragraph", doc(
    marker(pid("q", 0), "blockquote"),
    marker(pid("q", 1), "paragraph", {}, pid("q", 0)), text(pid("q", 2), "ab"), figure(), text(pid("q", 10), "cd"),
  ), 4, 'blockquote\n  paragraph "ab[island]cd"', 'blockquote\n  paragraph "ab"\n  paragraph "cd"'],
  ["details child", doc(
    marker(D, "details"), text(pid("d", 1), "W"),
    marker(pid("p", 0), "paragraph", {}, D), text(pid("p", 1), "ab"), figure(), text(pid("p", 10), "cd"),
  ), 5, 'details "W"\n  paragraph "ab[island]cd"', 'details "W"\n  paragraph "ab"\n  paragraph "cd"'],
] as const) {
  test(`Enter over a selected island mid-item makes the next item of that ${where}`, () => {
    start(d);
    expect(shape()).toBe(before);
    select(at, at + 1);
    expect(enter().defaultPrevented).toBe(true);
    expect([shape(), h().selectionOffsets()]).toEqual([after, { from: at + 1, to: at + 1 }]);
    h().undo();
    expect([shape(), h().selectionOffsets()]).toEqual([before, { from: at, to: at + 1 }]);
  });
}

// blockquote > paragraph "quoted", then an empty quoted paragraph: "quoted" is 2..7, the empty one's caret 9.
const Q = pid("q", 0);
const quoted = (): Doc => doc(
  marker(Q, "blockquote"),
  marker(pid("q", 1), "paragraph", {}, Q), text(pid("q", 2), "quoted"),
  marker(pid("q", 20), "paragraph", {}, Q),
);

for (const [where, lo, hi, after, caret] of [
  // At the start, an empty paragraph goes first too, so the Enter makes a line.
  ["at the start of", 1, 1, 'blockquote\n  paragraph\n  paragraph "quoted"', 3],
  ["over a range in", 2, 4, 'blockquote "q"\n  paragraph "oted"', 3],
  ["over a selected island in", 3, 4, 'blockquote "qu"\n  paragraph "oted"', 4],
] as const) {
  test(`Enter ${where} a quote's own text keeps what is before the caret as its own and puts the rest in a paragraph inside`, () => {
    start(doc(marker(Q, "blockquote"), text(pid("q", 1), "qu"), figure(), text(pid("q", 10), "oted")));
    select(lo, hi);
    expect(enter().defaultPrevented).toBe(true);
    expect([shape().replace("[island]", ""), h().selectionOffsets()]).toEqual([after, { from: caret, to: caret }]);
    h().undo();
    h().redo();
    expect([shape().replace("[island]", ""), h().selectionOffsets()]).toEqual([after, { from: caret, to: caret }]);
  });
}

test("a keymap without splitInContainer leaves a quote flat on Enter, and leaveContainer still leaves it", () => {
  const flat = [keymap({ Enter: [splitListItem, leaveContainer] })];
  start(doc(marker(Q, "blockquote"), text(pid("q", 1), "quoted")), { keys: flat });
  select(7);
  enter();
  type("more");
  expect(shape()).toBe('blockquote "quoted"\nparagraph "more"');

  start(quoted(), { keys: flat });
  select(8);
  enter();
  type("more");
  expect(shape()).toBe('blockquote\n  paragraph "quoted"\n  paragraph\nparagraph "more"');

  start(quoted(), { keys: flat });
  select(9);
  enter();
  type("out");
  expect([shape(), newBlock()]).toEqual(['blockquote\n  paragraph "quoted"\nparagraph "out"', { type: "paragraph", parent: "root" }]);
});

// Enter through the default keys, in and around containers: the drawn shape, the caret, and the
// type and stored parent of the block the caret lands in.
const P = (c: string, n = 0) => pid(c, n);
for (const [where, d, lo, hi, after] of [
  ["on the empty last paragraph of a details", doc(
    marker(D, "details"), text(P("d", 1), "Why"),
    marker(P("p"), "paragraph", {}, D),
    marker(P("z"), "paragraph"), text(P("z", 1), "z"),
  ), 5, 5, ['details "Why"\nparagraph\nparagraph "z"', 5, "root"]],
  ["on an empty middle paragraph of a quote", doc(
    marker(Q, "blockquote"),
    marker(P("a"), "paragraph", {}, Q), text(P("a", 1), "a"),
    marker(P("e"), "paragraph", {}, Q),
    marker(P("b"), "paragraph", {}, Q), text(P("b", 1), "b"),
  ), 4, 4, ['blockquote\n  paragraph "a"\n  paragraph\n  paragraph\n  paragraph "b"', 5, "q:0"]],
  ["in an empty quote with nothing inside, inside a details", doc(
    marker(D, "details"), text(P("d", 1), "W"),
    marker(Q, "blockquote", {}, D),
    marker(P("x"), "paragraph", {}, D), text(P("x", 1), "x"),
  ), 3, 3, ['details "W"\n  paragraph\n  paragraph "x"', 3, "d:0"]],
  ["mid-text in a details summary", doc(
    marker(D, "details"), text(P("d", 1), "Why"),
    marker(P("x"), "paragraph", {}, D), text(P("x", 1), "x"),
  ), 2, 2, ['details "W"\n  paragraph "hy"\n  paragraph "x"', 3, "d:0"]],
  ["at the end of a details summary", doc(
    marker(D, "details"), text(P("d", 1), "Why"),
    marker(P("x"), "paragraph", {}, D), text(P("x", 1), "x"),
  ), 4, 4, ['details "Why"\n  paragraph\n  paragraph "x"', 5, "d:0"]],
  ["on an empty last heading of a quote", doc(
    marker(Q, "blockquote"),
    marker(P("a"), "paragraph", {}, Q), text(P("a", 1), "a"),
    marker(P("h"), "heading", {}, Q),
    marker(P("z"), "paragraph"), text(P("z", 1), "z"),
  ), 4, 4, ['blockquote\n  paragraph "a"\nparagraph\nparagraph "z"', 4, "root"]],
  ["mid-text in a paragraph inside a list item", doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(P("a", 1), "a"),
    marker(P("p"), "paragraph", {}, A), text(P("p", 1), "bc"),
    marker(B, "list-item", {}, L), text(P("b", 1), "d"),
  ), 5, 5, ['list\n  list-item "a"\n    paragraph "b"\n    paragraph "c"\n  list-item "d"', 6, "a:0"]],
  // Its item is not the list's last, so it does not leave: another paragraph follows it.
  ["on an empty last paragraph inside a list item", doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(P("a", 1), "a"),
    marker(P("p"), "paragraph", {}, A),
    marker(B, "list-item", {}, L), text(P("b", 1), "d"),
  ), 4, 4, ['list\n  list-item "a"\n    paragraph\n    paragraph\n  list-item "d"', 5, "a:0"]],
  ["mid-text in a list item with no parent", doc(
    marker(A, "list-item"), text(P("a", 1), "ab"),
  ), 2, 2, ['list\n  list-item "a"\n    paragraph "b"', 3, "a:0"]],
  ["on the empty last line of a quote inside a details", doc(
    marker(D, "details"), text(P("d", 1), "W"),
    marker(Q, "blockquote", {}, D),
    marker(P("a"), "paragraph", {}, Q), text(P("a", 1), "a"),
    marker(P("e"), "paragraph", {}, Q),
    marker(P("x"), "paragraph", {}, D), text(P("x", 1), "x"),
  ), 6, 6, ['details "W"\n  blockquote\n    paragraph "a"\n  paragraph\n  paragraph "x"', 6, "d:0"]],
  ["over a range in a quoted paragraph", doc(
    marker(Q, "blockquote"),
    marker(P("a"), "paragraph", {}, Q), text(P("a", 1), "abcd"),
  ), 3, 5, ['blockquote\n  paragraph "a"\n  paragraph "d"', 4, "q:0"]],
  ["on an empty last top-level paragraph", doc(
    marker(P("a"), "paragraph"), text(P("a", 1), "a"),
    marker(P("e"), "paragraph"),
  ), 3, 3, ['paragraph "a"\nparagraph\nparagraph', 4, "root"]],
] as const) {
  test(`pin: Enter ${where}`, () => {
    start(d);
    select(lo, hi);
    expect(enter().defaultPrevented).toBe(true);
    const [drawn, caret, parent] = after;
    expect([shape(), h().selectionOffsets(), newBlock()]).toEqual([drawn, { from: caret, to: caret }, { type: "paragraph", parent }]);
  });
}

// Shift-Tab, Backspace at the start and Enter in an empty item, on the first of two items of a
// list inside a quote: [shape, caret, block at the caret].
const listInQuote = (first: string): Doc => doc(
  marker(Q, "blockquote"),
  marker(L, "list", {}, Q),
  marker(A, "list-item", {}, L), text(P("a", 1), first),
  marker(B, "list-item", {}, L), text(P("b", 1), "b"),
);
const key = (k: string, shiftKey = false): void => { root.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey, cancelable: true, bubbles: true })); };
for (const [gesture, first, act, after] of [
  ["Shift-Tab", "a", () => key("Tab", true), 'blockquote\n  paragraph "a"\n  list\n    list-item "b"'],
  ["Backspace at the start", "a", () => key("Backspace"), 'blockquote\n  paragraph "a"\n  list\n    list-item "b"'],
  ["Enter in the empty item", "", () => enter(), 'blockquote\n  paragraph\n  list\n    list-item "b"'],
] as const) {
  test(`pin: ${gesture} on the first item of a list inside a quote`, () => {
    start(listInQuote(first));
    select(3);
    act();
    expect([shape(), h().selectionOffsets(), newBlock()]).toEqual([after, { from: 2, to: 2 }, { type: "paragraph", parent: "q:0" }]);
  });
}

test("pin: Enter in an empty middle list item, with a keymap without leaveEmptyListItem", () => {
  start(doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(P("a", 1), "a"),
    marker(B, "list-item", {}, L),
    marker(P("c"), "list-item", {}, L), text(P("c", 1), "c"),
  ), { keys: [keymap({ Enter: [splitListItem, leaveContainer] })] });
  select(4);
  enter();
  // leaveContainer takes the item (a list item can hold a paragraph) and does not split the list:
  // the paragraph is stored between the items and drawn after the list.
  expect([shape(), h().selectionOffsets(), newBlock()]).toEqual(['list\n  list-item "a"\n  list-item "c"\nparagraph', { from: 4, to: 4 }, { type: "paragraph", parent: "root" }]);
});

test("pin: Shift-Tab on an item with a sub-list, in a list inside a quote", () => {
  const L2 = pid("l", 10);
  start(doc(
    marker(Q, "blockquote"),
    marker(L, "list", {}, Q),
    marker(A, "list-item", {}, L), text(P("a", 1), "a"),
    marker(L2, "list", {}, A),
    marker(P("c"), "list-item", {}, L2), text(P("c", 1), "c"),
    marker(B, "list-item", {}, L), text(P("b", 1), "b"),
  ));
  select(4);
  key("Tab", true);
  expect([shape(), h().selectionOffsets(), newBlock()]).toEqual(['blockquote\n  paragraph "a"\n  list\n    list-item "c"\n  list\n    list-item "b"', { from: 3, to: 3 }, { type: "paragraph", parent: "q:0" }]);
});

test("Shift-Tab on an item with a child the quote cannot hold changes nothing", () => {
  const d = doc(
    marker(Q, "blockquote"),
    marker(L, "list", {}, Q),
    marker(A, "list-item", {}, L), text(P("a", 1), "a"),
    marker(P("k"), "code", {}, A), text(P("k", 1), "code"),
    marker(B, "list-item", {}, L), text(P("b", 1), "b"),
  );
  start(d);
  const before = shape();
  select(4);
  key("Tab", true);
  expect([shape(), h().selectionOffsets()]).toEqual([before, { from: 4, to: 4 }]);
});

for (const [where, d, lo, hi, after] of [
  ["from the empty last line of a quote", doc(
    marker(Q, "blockquote"),
    marker(P("a"), "paragraph", {}, Q), text(P("a", 1), "a"),
    marker(P("e"), "paragraph", {}, Q),
    marker(P("x"), "paragraph"), text(P("x", 1), "xyz"),
  ), 4, 7, 'blockquote\n  paragraph "a"\n  paragraph\n  paragraph "z"'],
  ["from the empty last paragraph of a details", doc(
    marker(D, "details"), text(P("d", 1), "W"),
    marker(P("e"), "paragraph", {}, D),
    marker(P("x"), "paragraph"), text(P("x", 1), "xyz"),
  ), 3, 6, 'details "W"\n  paragraph\n  paragraph "z"'],
] as const) {
  test(`Enter over a range ${where} into the next block deletes the range`, () => {
    start(d);
    select(lo, hi);
    enter();
    expect([shape(), h().selectionOffsets()]).toEqual([after, { from: lo + 1, to: lo + 1 }]);
  });
}

test("Enter on an empty last paragraph of a list item that is not the last item stays where the caret is", () => {
  start(doc(
    marker(Q, "blockquote"),
    marker(L, "list", {}, Q),
    marker(A, "list-item", {}, L), text(P("a", 1), "a"),
    marker(P("p"), "paragraph", {}, A),
    marker(B, "list-item", {}, L), text(P("b", 1), "b"),
  ));
  select(5);
  enter();
  expect([shape(), h().selectionOffsets(), newBlock()]).toEqual(['blockquote\n  list\n    list-item "a"\n      paragraph\n      paragraph\n    list-item "b"', { from: 6, to: 6 }, { type: "paragraph", parent: "a:0" }]);
});

test("Enter in an empty top-level list item makes the schema's text block", () => {
  const lines = createSchema({ name: "lines", version: 1, textBlock: "line", root: ["line", "list"], use: [kitDefinitions, defineBlock("line")] });
  start(doc(marker(L, "list"), marker(A, "list-item", {}, L)), { schema: lines, views: kit.views });
  select(2);
  enter();
  expect(newBlock()).toEqual({ type: "line", parent: "root" });
});

// A block declared multiline takes Enter as a line: no list or container command splits it, so a
// code block inside a list item or a details gets a newline (a quote cannot hold one). Only leaveMultiline, on its empty
// last line, leaves it.
for (const [where, d, at, before, after] of [
  ["a list item", doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(P("a", 1), "a"),
    marker(P("k"), "code", {}, A), text(P("k", 1), "xy"),
  ), 5, 'list\n  list-item "a"\n    code "xy"', 'list\n  list-item "a"\n    code "x\ny"'],
  ["a details", doc(
    marker(D, "details"), text(P("d", 1), "W"),
    marker(P("k"), "code", {}, D), text(P("k", 1), "xy"),
  ), 4, 'details "W"\n  code "xy"', 'details "W"\n  code "x\ny"'],
] as const) {
  test(`Enter mid-line in a code block inside ${where} adds a newline`, () => {
    start(d);
    expect(shape()).toBe(before);
    select(at);
    expect(enter().defaultPrevented).toBe(true);
    expect([shape(), h().selectionOffsets()]).toEqual([after, { from: at + 1, to: at + 1 }]);
  });
}

test("Enter in an empty code block inside a list item adds a newline", () => {
  start(doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(P("a", 1), "a"),
    marker(P("k"), "code", {}, A),
  ));
  select(4);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "a"\n    code "\n"', { from: 5, to: 5 }]);
});

test("Enter in a details summary opens the details", async () => {
  start(doc(marker(D, "details"), text(P("d", 1), "Why"), marker(P("x"), "paragraph", {}, D), text(P("x", 1), "x")));
  select(4);
  enter();
  await new Promise((r) => setTimeout(r, 0));
  expect(root.querySelector("[data-z-details]")!.hasAttribute("data-open")).toBe(true);
});

// Enter at the start of a heading's text keeps the heading: an empty text block goes before it and
// the caret stays at the heading's start (Julian 2026-12-21, 'Enter at a heading's start'). The
// plain split left an empty heading above and made the heading's text a paragraph.
for (const [where, d, at, after] of [
  ["a heading", doc(
    marker(pid("g", 0), "heading"), text(pid("g", 1), "Marks"),
    marker(pid("z", 0), "paragraph"), text(pid("z", 1), "after"),
  ), 1, 'paragraph\nheading "XMarks"\nparagraph "after"'],
  ["a level-2 heading", doc(marker(pid("g", 0), "heading-2"), text(pid("g", 1), "Marks")), 1, 'paragraph\nheading-2 "XMarks"'],
  ["a level-3 heading", doc(marker(pid("g", 0), "heading-3"), text(pid("g", 1), "Marks")), 1, 'paragraph\nheading-3 "XMarks"'],
  ["a heading in a quote", doc(
    marker(Q, "blockquote"),
    marker(pid("g", 0), "heading", {}, Q), text(pid("g", 1), "Marks"),
  ), 2, 'blockquote\n  paragraph\n  heading "XMarks"'],
  // An empty heading is left to the plain split: the caret goes on to a text block after it.
  ["an empty heading", doc(
    marker(pid("g", 0), "heading"),
    marker(pid("z", 0), "paragraph"), text(pid("z", 1), "after"),
  ), 1, 'heading\nparagraph "X"\nparagraph "after"'],
] as const) {
  test(`Enter at the start of ${where}, then typing`, () => {
    start(d);
    select(at);
    enter();
    type("X");
    expect(shape()).toBe(after);
  });
}

// A host's block that holds headings but not the text block gets none before its heading: the Enter
// is left to the plain split, as before. (Without the check a paragraph is stored inside the banner,
// which the schema does not allow, and drawn after it.)
test("Enter at the start of a heading in a block that cannot hold the text block is left to the plain split", () => {
  const banners = createSchema({ name: "banners", version: 1, textBlock: "paragraph", root: ["paragraph", "banner"], use: [kitDefinitions, defineBlock("banner", { contains: ["heading"] })] });
  start(doc(marker(pid("n", 0), "banner"), marker(pid("g", 0), "heading", {}, pid("n", 0)), text(pid("g", 1), "Marks")), { schema: banners, views: kit.views });
  select(2);
  enter();
  expect(shape(undefined, banners)).toBe('banner\n  heading\nparagraph "Marks"');
});

// Backspace at the start of a block right after an empty text block deletes that block, so Enter then
// Backspace at a heading's start gives the heading back (Julian 2026-12-21, 'Fix Backspace first');
// joined, the heading became a paragraph.
for (const [where, d, at, after] of [
  ["a heading", doc(marker(pid("g", 0), "heading"), text(pid("g", 1), "Marks")), 1, 'heading "XMarks"'],
  ["a heading in a quote", doc(
    marker(Q, "blockquote"),
    marker(pid("g", 0), "heading", {}, Q), text(pid("g", 1), "Marks"),
  ), 2, 'blockquote\n  heading "XMarks"'],
] as const) {
  test(`Enter then Backspace at the start of ${where}, then typing, gives the heading back`, async () => {
    start(d);
    select(at);
    enter();
    // As a browser sends it: the keydown, and its beforeinput only when the keydown is not claimed.
    const key = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true, bubbles: true });
    root.dispatchEvent(key);
    if (!key.defaultPrevented) input("deleteContentBackward");
    // A claimed keydown's typing waits a microtask, as a real next key does (cf. the bold toggle in
    // view-dom's mount.fence-enter.test.ts): typed in the same turn, the X was dropped.
    await Promise.resolve();
    type("X");
    expect(shape()).toBe(after);
  });
}

// An empty text block in another parent is left to Backspace as it was: here the last line of a quote,
// before a heading at the top level.
test("Backspace at the start of a heading after an empty paragraph ending a quote is left as it was", async () => {
  start(doc(
    marker(Q, "blockquote"), marker(pid("q", 1), "paragraph", {}, Q),
    marker(pid("g", 0), "heading"), text(pid("g", 1), "Marks"),
  ));
  select(3);
  const key = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true, bubbles: true });
  root.dispatchEvent(key);
  if (!key.defaultPrevented) input("deleteContentBackward");
  await Promise.resolve();
  expect(shape()).toBe('blockquote\n  paragraph "Marks"');
});

// After a text block that holds text, Backspace joins as it did: the heading's text follows "abc".
test("Backspace at the start of a heading after a paragraph with text joins it onto that paragraph", async () => {
  start(doc(
    marker(pid("o", 0), "paragraph"), text(pid("o", 1), "One"),
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "abc"),
    marker(pid("g", 0), "heading"), text(pid("g", 1), "Marks"),
  ));
  select(9);
  const key = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true, bubbles: true });
  root.dispatchEvent(key);
  if (!key.defaultPrevented) input("deleteContentBackward");
  await Promise.resolve();
  expect(shape()).toBe('paragraph "One"\nparagraph "abcMarks"');
});

// After an empty heading, Backspace joins as it did: the paragraph's text becomes the heading's.
test("Backspace at the start of a paragraph after an empty heading joins it into the heading", async () => {
  start(doc(marker(pid("g", 0), "heading"), marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Marks")));
  select(2);
  const key = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true, bubbles: true });
  root.dispatchEvent(key);
  if (!key.defaultPrevented) input("deleteContentBackward");
  await Promise.resolve();
  expect(shape()).toBe('heading "Marks"');
});

// Inside the heading's text Backspace deletes a letter, an empty text block before it or not.
test("Backspace inside a heading's text after an empty paragraph deletes a letter", async () => {
  start(doc(marker(pid("p", 0), "paragraph"), marker(pid("g", 0), "heading"), text(pid("g", 1), "Marks")));
  select(4);
  const key = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true, bubbles: true });
  root.dispatchEvent(key);
  if (!key.defaultPrevented) input("deleteContentBackward");
  await Promise.resolve();
  expect(shape()).toBe('paragraph\nheading "Mrks"');
});
