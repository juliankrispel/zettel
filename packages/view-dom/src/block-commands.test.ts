// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { addMark, applyOp, attributesAt, doc, docAtPath, marker, pid, text, type Doc } from "@zettel/model";
import { project } from "@zettel/projection";
import { builtinIslandsForTest, cellKey, figureIsland, tableIsland, testSchema } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";
import { defaultViews } from "./default-views.js";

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
  handle = mount(root, d, { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema, ...opts });
  return handle;
};
const select = (lo: number, hi = lo, backward = false): void => h().debugWriteSelection(backward ? { lo, hi, backward } : { lo, hi });
const cmdK = (): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: "k", metaKey: true, cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  return e;
};
// The drawn structure: each block as `type "text"`, `✓`/`☐` for a checked attribute, children
// indented under it.
const shape = (d: Doc = h().getDoc()): string => {
  const out: string[] = [];
  const walk = (nodes: readonly { blockType?: string; kind: string; attrs?: Record<string, unknown>; inline?: readonly { kind: string; text?: string }[]; children: readonly unknown[] }[], depth: number): void => {
    for (const n of nodes) {
      const own = (n.inline ?? []).map((i) => (i.kind === "text" ? i.text : `[${i.kind}]`)).join("");
      const checked = n.attrs?.["checked"];
      const box = checked === true ? " ✓" : checked === false ? " ☐" : "";
      out.push(`${"  ".repeat(depth)}${n.blockType ?? n.kind}${box}${own === "" ? "" : ` "${own}"`}`);
      walk(n.children as typeof nodes, depth + 1);
    }
  };
  walk(project(d, undefined, { schema: testSchema }).children as never, 0);
  return out.join("\n");
};

const P = pid("p", 0), L = pid("l", 0), L2 = pid("l", 10), L3 = pid("l", 20), A = pid("a", 0), B = pid("b", 0), C = pid("c", 0), D = pid("d", 0), X = pid("x", 0), H = pid("h", 0), Q = pid("q", 0);
const para = (id: typeof A, s: string, type = "paragraph", parent?: typeof A) => [marker(id, type, {}, parent), text(pid(id.peer, 1), s)];
const item = (id: typeof A, s: string, parent = L, attrs = {}) => [marker(id, "list-item", attrs, parent), text(pid(id.peer, 1), s)];

// paragraph "pp", list [ "aa", "bb" ], heading "hh": pp 1..3, aa 5..7, bb 8..10, hh 11..13.
const mixed = (): Doc => doc(...para(P, "pp"), marker(L, "list"), ...item(A, "aa"), ...item(B, "bb"), ...para(H, "hh", "heading"));

// ── Review focus: a selection from a paragraph through two list items into a heading ──

test("toggleList over a paragraph, two list items and a heading", () => {
  start(mixed());
  select(2, 12);
  h().toggleList();
  // Only the block at the selection's start becomes an item; the list after it folds in.
  expect([shape(), h().selectionOffsets(), h().bailed()]).toEqual(['list\n  list-item "pp"\n  list-item "aa"\n  list-item "bb"\nheading "hh"', { from: 3, to: 13 }, 0]);
  h().undo();
  expect([shape(), h().selectionOffsets()]).toEqual([shape(mixed()), { from: 2, to: 12 }]);
});

test("setBlockType(heading) over a paragraph, two list items and a heading", () => {
  start(mixed());
  select(2, 12);
  h().setBlockType("heading");
  expect([shape(), h().selectionOffsets(), h().bailed()]).toEqual(['heading "pp"\nheading "aa"\nheading "bb"\nheading "hh"', { from: 1, to: 12 }, 0]);
  h().undo();
  expect([shape(), h().selectionOffsets()]).toEqual([shape(mixed()), { from: 2, to: 12 }]);
});

test("setBlockType(list-item) over a paragraph, two list items and a heading", () => {
  start(mixed());
  select(2, 12);
  h().setBlockType("list-item");
  expect([shape(), h().selectionOffsets(), h().bailed()]).toEqual(['list\n  list-item "pp"\n  list-item "aa"\n  list-item "bb"\n  list-item "hh"', { from: 2, to: 13 }, 0]);
});

test("todoList over a paragraph, two list items and a heading", () => {
  start(mixed());
  select(2, 12);
  h().todoList();
  // "pp" starts a list of its own: the list after it holds bullets, not todos, until "aa" and
  // "bb" are checked; then "hh" joins it.
  expect([shape(), h().selectionOffsets(), h().bailed()]).toEqual(['list\n  list-item ☐ "pp"\nlist\n  list-item ☐ "aa"\n  list-item ☐ "bb"\n  list-item ☐ "hh"', { from: 2, to: 14 }, 0]);
  h().undo();
  expect([shape(), h().selectionOffsets()]).toEqual([shape(mixed()), { from: 2, to: 12 }]);
});

test("details over a paragraph, two list items and a heading", () => {
  start(mixed());
  select(2, 12);
  h().details();
  expect([shape(), h().selectionOffsets(), h().bailed()]).toEqual(['details "Details"\n  paragraph "pp"\n  list\n    list-item "aa"\n    list-item "bb"\n  heading "hh"', { from: 1, to: 8 }, 0]);
  h().undo();
  expect([shape(), h().selectionOffsets()]).toEqual([shape(mixed()), { from: 2, to: 12 }]);
});

// ── the selection after each method, for one block and for several ──

test("the selection after each method at a caret", () => {
  const after = (run: (h: MountHandle) => void, at: number): unknown => {
    start(mixed());
    select(at);
    run(h());
    return [shape(), h().selectionOffsets()];
  };
  expect([
    after((h) => h.toggleList(), 2),
    after((h) => h.toggleList(), 6),
    after((h) => h.setBlockType("heading"), 2),
    after((h) => h.setBlockType("heading"), 6),
    after((h) => h.setBlockType("list-item"), 12),
    after((h) => h.todoList(), 2),
    after((h) => h.todoList(), 12),
  ]).toEqual([
    ['list\n  list-item "pp"\n  list-item "aa"\n  list-item "bb"\nheading "hh"', { from: 3, to: 3 }],
    ['paragraph "pp"\nparagraph "aa"\nlist\n  list-item "bb"\nheading "hh"', { from: 5, to: 5 }],
    ['heading "pp"\nlist\n  list-item "aa"\n  list-item "bb"\nheading "hh"', { from: 2, to: 2 }],
    ['paragraph "pp"\nheading "aa"\nlist\n  list-item "bb"\nheading "hh"', { from: 5, to: 5 }],
    ['paragraph "pp"\nlist\n  list-item "aa"\n  list-item "bb"\n  list-item "hh"', { from: 12, to: 12 }],
    ['list\n  list-item ☐ "pp"\nlist\n  list-item "aa"\n  list-item "bb"\nheading "hh"', { from: 3, to: 3 }],
    ['paragraph "pp"\nlist\n  list-item "aa"\n  list-item "bb"\nlist\n  list-item ☐ "hh"', { from: 13, to: 13 }],
  ]);
});

test("the selection after each method over a range inside one block, backward", () => {
  const after = (run: (h: MountHandle) => void, lo: number, hi: number): unknown => {
    start(mixed());
    select(lo, hi, true);
    run(h());
    return [shape(), h().selectionOffsets()];
  };
  expect([
    after((h) => h.toggleList(), 1, 2),
    after((h) => h.toggleList(), 5, 6),
    after((h) => h.setBlockType("heading"), 1, 2),
    after((h) => h.setBlockType("heading"), 5, 6),
    after((h) => h.todoList(), 1, 2),
    after((h) => h.details(), 1, 2),
  ]).toEqual([
    // toggleList moves the range with its text.
    ['list\n  list-item "pp"\n  list-item "aa"\n  list-item "bb"\nheading "hh"', { from: 2, to: 3, backward: true }],
    ['paragraph "pp"\nparagraph "aa"\nlist\n  list-item "bb"\nheading "hh"', { from: 4, to: 5, backward: true }],
    // setBlockType and todoList grow it to the whole block.
    ['heading "pp"\nlist\n  list-item "aa"\n  list-item "bb"\nheading "hh"', { from: 1, to: 3, backward: true }],
    ['paragraph "pp"\nheading "aa"\nlist\n  list-item "bb"\nheading "hh"', { from: 4, to: 6, backward: true }],
    ['list\n  list-item ☐ "pp"\nlist\n  list-item "aa"\n  list-item "bb"\nheading "hh"', { from: 2, to: 4, backward: true }],
    // details selects the new summary.
    ['details "Details"\n  paragraph "pp"\nlist\n  list-item "aa"\n  list-item "bb"\nheading "hh"', { from: 1, to: 8 }],
  ]);
});

test("the selection after each method over several blocks, backward", () => {
  const after = (run: (h: MountHandle) => void): unknown => {
    start(mixed());
    select(2, 9, true);
    run(h());
    return [shape(), h().selectionOffsets()];
  };
  expect([
    after((h) => h.toggleList()),
    after((h) => h.setBlockType("heading")),
    after((h) => h.setBlockType("list-item")),
    after((h) => h.todoList()),
    after((h) => h.details()),
  ]).toEqual([
    // toggleList moves the range with the text at its start.
    ['list\n  list-item "pp"\n  list-item "aa"\n  list-item "bb"\nheading "hh"', { from: 3, to: 10, backward: true }],
    // setBlockType and todoList grow it from the first block's start to the last one's end.
    ['heading "pp"\nheading "aa"\nheading "bb"\nheading "hh"', { from: 1, to: 9, backward: true }],
    ['list\n  list-item "pp"\n  list-item "aa"\n  list-item "bb"\nheading "hh"', { from: 2, to: 10, backward: true }],
    ['list\n  list-item ☐ "pp"\nlist\n  list-item ☐ "aa"\n  list-item ☐ "bb"\nheading "hh"', { from: 2, to: 11, backward: true }],
    ['details "Details"\n  paragraph "pp"\n  list\n    list-item "aa"\n    list-item "bb"\nheading "hh"', { from: 1, to: 8 }],
  ]);
});

// ── toggleList on a nested item ──

test("toggleList on a nested list item with siblings after it and children under it", () => {
  // list [ "aa" [ "bb" [ "xx" ], "cc" ], "dd" ]: aa 2..4, bb 6..8, xx 10..12, cc 13..15, dd 16..18.
  start(doc(
    marker(L, "list"), ...item(A, "aa"),
    marker(L2, "list", {}, A), ...item(B, "bb", L2),
    marker(L3, "list", {}, B), ...item(X, "xx", L3),
    ...item(C, "cc", L2), ...item(D, "dd"),
  ));
  select(7);
  h().toggleList();
  // "bb" leaves every list for the top level, "cc" goes to a top-level list of its own, and the
  // emptied sub-list goes. "xx" stays its child, drawn after it in a list of its own, and "dd",
  // still in the outer list, is drawn before it.
  expect([shape(), h().selectionOffsets(), h().bailed()]).toEqual(['list\n  list-item "aa"\n  list-item "dd"\nparagraph "bb"\nlist\n  list-item "xx"\nlist\n  list-item "cc"', { from: 6, to: 6 }, 0]);
  h().undo();
  expect(h().selectionOffsets()).toEqual({ from: 7, to: 7 });
});

test("toggleList on an item of a numbered list keeps the rest numbered", () => {
  start(doc(marker(L, "ordered-list"), ...item(A, "aa"), ...item(B, "bb"), ...item(C, "cc")));
  select(6);
  h().toggleList();
  expect([shape(), h().selectionOffsets()]).toEqual(['ordered-list\n  list-item "aa"\nparagraph "bb"\nordered-list\n  list-item "cc"', { from: 6, to: 6 }]);
});

test("toggleList on a paragraph between two bullet lists makes one list", () => {
  // list [ "aa" ], "pp", list [ "cc" ]: aa 2..4, pp 5..7, cc 9..11.
  start(doc(marker(L, "list"), ...item(A, "aa"), ...para(P, "pp"), marker(L2, "list"), ...item(C, "cc", L2)));
  select(6);
  h().toggleList();
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "aa"\n  list-item "pp"\n  list-item "cc"', { from: 6, to: 6 }]);
});

test("toggleList on a paragraph in a blockquote", () => {
  // blockquote [ "pp" ]: pp 2..4.
  start(doc(marker(Q, "blockquote"), ...para(P, "pp", "paragraph", Q)));
  select(3);
  h().toggleList();
  // The new list is a top-level one: the paragraph leaves the quote.
  expect([shape(), h().selectionOffsets()]).toEqual(['blockquote\nlist\n  list-item "pp"', { from: 4, to: 4 }]);
});

// ── toggleTodoList ──

// `d` with the block whose marker is at `at` checked or not.
const check = (d: Doc, at: number, value: boolean): Doc => applyOp(d, addMark(d, at, at + 1, "checked", pid("k", at), value));

test("todoList on a block between two todo lists makes one list", () => {
  // list [ ☐ "aa" ], "pp", list [ ✓ "cc" ]: aa 2..4, pp 5..7, cc 9..11.
  start(check(check(doc(marker(L, "list"), ...item(A, "aa"), ...para(P, "pp"), marker(L2, "list"), ...item(C, "cc", L2)), 1, false), 8, true));
  select(6);
  h().todoList();
  expect([shape(), h().selectionOffsets(), h().bailed()]).toEqual(['list\n  list-item ☐ "aa"\n  list-item ☐ "pp"\n  list-item ✓ "cc"', { from: 6, to: 6 }, 0]);
  h().undo();
  expect(h().selectionOffsets()).toEqual({ from: 6, to: 6 });
});

test("todoList on a checked item changes nothing and does not bail", () => {
  const d = check(doc(marker(L, "list"), ...item(A, "aa")), 1, true);
  start(d);
  select(3);
  h().todoList();
  expect([h().getDoc() === d, h().bailed()]).toEqual([true, 0]);
});

test("todoList on a bullet item adds an unchecked box where it stands", () => {
  start(doc(marker(L, "list"), ...item(A, "aa"), ...item(B, "bb")));
  select(6);
  h().todoList();
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "aa"\n  list-item ☐ "bb"', { from: 6, to: 6 }]);
});

test("todoList on a paragraph that holds a stale checked attribute keeps it", () => {
  start(check(doc(...para(P, "pp")), 0, true));
  select(2);
  h().todoList();
  expect([shape(), attributesAt(h().getDoc(), 1)["checked"]]).toEqual(['list\n  list-item ✓ "pp"', true]);
});

// ── setBlockType ──

test("setBlockType(heading) on a list's only item removes the emptied list", () => {
  // "pp", list [ "aa" ]: pp 1..3, aa 5..7.
  start(doc(...para(P, "pp"), marker(L, "list"), ...item(A, "aa")));
  select(6);
  h().setBlockType("heading");
  expect([shape(), h().selectionOffsets(), h().bailed()]).toEqual(['paragraph "pp"\nheading "aa"', { from: 5, to: 5 }, 0]);
  h().undo();
  expect(h().selectionOffsets()).toEqual({ from: 6, to: 6 });
});

test("setBlockType to the type a block has changes nothing and does not bail", () => {
  const d = mixed();
  start(d);
  select(12);
  h().setBlockType("heading");
  expect([h().getDoc() === d, h().bailed()]).toEqual([true, 0]);
});

test("setBlockType with a name the schema does not hold", () => {
  start(mixed());
  select(2);
  h().setBlockType("nope");
  // Today the name is written as the block's type.
  expect([shape(), h().bailed()]).toEqual(['nope "pp"\nlist\n  list-item "aa"\n  list-item "bb"\nheading "hh"', 0]);
});

test("setBlockType(heading) over a blockquote holding a paragraph", () => {
  // blockquote "qq" [ "pp" ]: qq 1..3, pp 4..6.
  start(doc(marker(Q, "blockquote"), text(pid("q", 1), "qq"), ...para(P, "pp", "paragraph", Q)));
  select(2, 5);
  h().setBlockType("heading");
  // The quote is taken, not the paragraph inside it: it becomes a heading, and the paragraph,
  // which a heading cannot hold, is drawn after it.
  expect([shape(), h().selectionOffsets()]).toEqual(['heading "qq"\nparagraph "pp"', { from: 1, to: 3 }]);
});

// ── details ──

test("details over blocks with different parents wraps their common ancestor's children", () => {
  // "pp", list [ "aa", "bb" ], heading "hh": select from pp into aa.
  start(mixed());
  select(2, 6);
  h().details();
  expect([shape(), h().selectionOffsets(), h().bailed()]).toEqual(['details "Details"\n  paragraph "pp"\n  list\n    list-item "aa"\n    list-item "bb"\nheading "hh"', { from: 1, to: 8 }, 0]);
});

test("details where the schema refuses it changes nothing and bails", () => {
  const d = mixed();
  start(d);
  select(6, 9);
  h().details();
  expect([h().getDoc() === d, h().bailed()]).toEqual([true, 1]);
});

test("details at a caret changes nothing and bails", () => {
  const d = mixed();
  start(d);
  select(2);
  h().details();
  expect([h().getDoc() === d, h().bailed()]).toEqual([true, 1]);
});

test("details over a selected island wraps its block", () => {
  const FIG = pid("f", 0);
  // "p" then a figure: p 1, the figure 2.
  start(doc(marker(P, "paragraph"), text(pid("p", 1), "p"), figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph")), doc(marker(pid("cm", 0), "paragraph")))));
  select(2, 3);
  h().details();
  expect([shape(), h().selectionOffsets(), h().bailed()]).toEqual(['details "Details"\n  paragraph "p[island]"', { from: 1, to: 8 }, 0]);
});

test("details commits with the origin dispatch", () => {
  start(mixed());
  select(2, 6);
  const origins: string[] = [];
  h().onCommit((_txn, { origin }) => { origins.push(origin); });
  h().details();
  expect(origins).toEqual(["dispatch"]);
});

// ── no resolvable selection ──

test("each method with no selection", () => {
  const counts: unknown[] = [];
  for (const run of [(h: MountHandle) => h.toggleList(), (h: MountHandle) => h.todoList(), (h: MountHandle) => h.details(), (h: MountHandle) => h.setBlockType("heading")]) {
    const d = mixed();
    start(d);
    window.getSelection()?.removeAllRanges();
    (document.activeElement as HTMLElement | null)?.blur();
    run(h());
    counts.push([h().getDoc() === d, h().bailed()]);
  }
  // toggleList returns uncounted; the other three count a bail.
  expect(counts).toEqual([[true, 0], [true, 1], [true, 1], [true, 1]]);
});

// ── a table cell ──

const ISLAND = pid("t", 0), ROW = pid("r", 0), COL = pid("c", 0);
const inCell = (run: (h: MountHandle) => void, anchor: number, focus = anchor): string => {
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("y", 0), "AB"), marker(pid("n", 0), "paragraph"), text(pid("z", 0), "CD"));
  start(doc(marker(pid("o", 0), "paragraph"), tableIsland(ISLAND, [ROW], [COL], { [cellKey(ROW, COL)]: cell })));
  const td = root.querySelector<HTMLElement>(`[data-z-slot="t:0|${cellKey(ROW, COL)}"]`)!;
  const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) texts.push(n as Text);
  const at = (k: number): [Node, number] => (k <= 2 ? [texts[0]!, k] : [texts[1]!, k - 2]);
  window.getSelection()!.setBaseAndExtent(...at(anchor), ...at(focus));
  run(h());
  const slot = docAtPath(h().getDoc(), [{ islandId: ISLAND, slotId: cellKey(ROW, COL) }]);
  return `${shape(slot)} | outer: ${shape().split("\n").length} | bailed ${h().bailed()}`;
};

test("each method with the selection in a table cell acts in that cell", () => {
  expect([
    inCell((h) => h.toggleList(), 1),
    inCell((h) => h.todoList(), 1, 3),
    inCell((h) => h.setBlockType("heading"), 1, 3),
    inCell((h) => h.details(), 1, 3),
  ]).toEqual([
    'list\n  list-item "AB"\nparagraph "CD" | outer: 1 | bailed 0',
    'list\n  list-item ☐ "AB"\n  list-item ☐ "CD" | outer: 1 | bailed 0',
    'heading "AB"\nheading "CD" | outer: 1 | bailed 0',
    'details "Details"\n  paragraph "AB"\n  paragraph "CD" | outer: 1 | bailed 0',
  ]);
});

// ── Cmd+K ──

const linkDoc = (): Doc => doc(marker(P, "paragraph"), text(pid("p", 1), "hello"));

test("Cmd+K at a caret is prevented, asks nothing, and counts a bail", () => {
  const asked: (string | undefined)[] = [];
  const d = linkDoc();
  start(d, { promptFor: (current) => { asked.push(current); return "https://x"; } });
  select(3);
  expect([cmdK().defaultPrevented, asked, h().getDoc() === d, h().bailed()]).toEqual([true, [], true, 1]);
});

test("a residual beforeinput after Cmd+K at a caret is swallowed", () => {
  start(linkDoc(), { promptFor: () => "https://x" });
  select(3);
  cmdK();
  const e = new InputEvent("beforeinput", { inputType: "deleteHardLineForward", cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  expect([e.defaultPrevented, shape()]).toEqual([true, 'paragraph "hello"']);
});

test("Cmd+K cancelled over a range", () => {
  const d = linkDoc();
  start(d, { promptFor: () => null });
  select(1, 6);
  expect([cmdK().defaultPrevented, h().getDoc() === d, h().selectionOffsets(), h().bailed()]).toEqual([true, true, { from: 1, to: 6 }, 0]);
});

test("Cmd+K with an empty answer removes the link, and the prompt shows the range's URL", () => {
  const asked: (string | undefined)[] = [];
  start(doc(marker(P, "paragraph"), text(pid("p", 1), "hello")), { promptFor: (current) => { asked.push(current); return ""; } });
  select(1, 6);
  h().link("https://x");
  cmdK();
  expect([asked, attributesAt(h().getDoc(), 1)["link"], h().selectionOffsets(), h().bailed()]).toEqual([["https://x"], undefined, { from: 1, to: 6 }, 0]);
});

test("Cmd+K over a selected island", () => {
  const FIG = pid("f", 0);
  let asked = 0;
  start(doc(marker(P, "paragraph"), text(pid("p", 1), "p"), figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph")), doc(marker(pid("cm", 0), "paragraph")))), { promptFor: () => { asked++; return "https://x"; } });
  select(2, 3);
  // The prompt is asked, and nothing is linked or counted.
  expect([cmdK().defaultPrevented, asked, attributesAt(h().getDoc(), 2)["link"], h().bailed()]).toEqual([true, 1, undefined, 0]);
});
