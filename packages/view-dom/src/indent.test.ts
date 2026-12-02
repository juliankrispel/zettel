// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { doc, marker, pid, text, type Doc, type Schema } from "@zettel/model";
import { project } from "@zettel/projection";
import { builtinIslandsForTest, figureIsland, testSchema } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";
import { defaultViews } from "./default-views.js";
import { keymap, type Command, type EditorState } from "./commands.js";
import { indentListItem, outdentListItem } from "./default-keys.js";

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
const key = (k: string, init: KeyboardEventInit = {}): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: k, cancelable: true, bubbles: true, ...init });
  root.dispatchEvent(e);
  return e;
};
const tab = (): KeyboardEvent => key("Tab");
const shiftTab = (): KeyboardEvent => key("Tab", { shiftKey: true });
const enter = (): InputEvent => {
  const e = new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  return e;
};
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
// Errors a listener throws while `run` dispatches, which jsdom reports on the window.
const errorsDuring = (run: () => void): string[] => {
  const seen: string[] = [];
  const onError = (e: ErrorEvent): void => { seen.push(e.message); e.preventDefault(); };
  window.addEventListener("error", onError);
  try { run(); } finally { window.removeEventListener("error", onError); }
  return seen;
};

const L = pid("l", 0), L2 = pid("l", 10), A = pid("a", 0), B = pid("b", 0), C = pid("c", 0), D = pid("d", 0), P = pid("p", 0);
const item = (id: typeof A, s: string, parent = L) => [marker(id, "list-item", {}, parent), ...(s === "" ? [] : [text(pid(id.peer, 1), s)])];

// list [ "aa", "bb", "cc", "dd" ]: aa 2..4, bb 5..7, cc 8..10, dd 11..13.
const fourItems = (kind = "list"): Doc => doc(marker(L, kind), ...item(A, "aa"), ...item(B, "bb"), ...item(C, "cc"), ...item(D, "dd"));
// list [ "aa" [ "bb", "cc", "dd" ] ]: aa 2..4, bb 6..8, cc 9..11, dd 12..14.
const nested = (kind = "list"): Doc => doc(
  marker(L, kind), ...item(A, "aa"),
  marker(L2, kind, {}, A), ...item(B, "bb", L2), ...item(C, "cc", L2), ...item(D, "dd", L2),
);

test("Tab in a paragraph is prevented and changes nothing", () => {
  const d = doc(marker(P, "paragraph"), text(pid("p", 1), "ab"));
  start(d);
  select(1);
  expect([tab().defaultPrevented, h().getDoc(), h().selectionOffsets(), h().bailed()]).toEqual([true, d, { from: 1, to: 1 }, 1]);
});

test("Shift-Tab in a paragraph is prevented and changes nothing", () => {
  const d = doc(marker(P, "paragraph"), text(pid("p", 1), "ab"));
  start(d);
  select(1);
  expect([shiftTab().defaultPrevented, h().getDoc(), h().bailed()]).toEqual([true, d, 1]);
});

test("Tab on a first list item is prevented and changes nothing", () => {
  const d = fourItems();
  start(d);
  select(3);
  expect([tab().defaultPrevented, h().getDoc(), h().bailed()]).toEqual([true, d, 1]);
});

test("Tab while composing asks no command and is not prevented", () => {
  const d = fourItems();
  start(d);
  select(6);
  expect([key("Tab", { isComposing: true }).defaultPrevented, h().getDoc(), h().bailed()]).toEqual([false, d, 0]);
});

test("Backspace at the start of a list's first item outdents it", () => {
  start(doc(marker(P, "paragraph"), text(pid("p", 1), "x"), marker(L, "list"), ...item(A, "aa"), ...item(B, "bb")));
  select(4);
  expect(key("Backspace").defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['paragraph "x"\nparagraph "aa"\nlist\n  list-item "bb"', { from: 3, to: 3 }]);
  h().undo();
  expect([shape(), h().selectionOffsets()]).toEqual(['paragraph "x"\nlist\n  list-item "aa"\n  list-item "bb"', { from: 4, to: 4 }]);
});

test("Enter at a cursor in an empty list item outdents it", () => {
  start(doc(marker(L, "list"), ...item(A, "aa"), ...item(B, ""), ...item(C, "cc")));
  select(5);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "aa"\nparagraph\nlist\n  list-item "cc"', { from: 5, to: 5 }]);
  h().undo();
  expect(shape()).toBe('list\n  list-item "aa"\n  list-item\n  list-item "cc"');
});

test("Enter at a cursor in an empty nested list item outdents it one level", () => {
  start(doc(marker(L, "list"), ...item(A, "aa"), marker(L2, "list", {}, A), ...item(B, "", L2), ...item(C, "cc", L2)));
  select(6);
  expect(enter().defaultPrevented).toBe(true);
  expect(shape()).toBe('list\n  list-item "aa"\n  list-item\n    list\n      list-item "cc"');
});

test("Enter at a cursor in an empty list item on a surface hiding a block outdents it", () => {
  start(doc(marker(pid("h", 0), "heading-3"), text(pid("h", 1), "h"), marker(L, "list"), ...item(A, "aa"), ...item(B, ""), ...item(C, "cc")), { showBlock: (t) => t !== "heading-3" });
  select(7);
  expect(enter().defaultPrevented).toBe(true);
  expect(shape()).toBe('heading-3 "h"\nlist\n  list-item "aa"\nparagraph\nlist\n  list-item "cc"');
});

test("Enter at a cursor on a surface hiding a block asks the keymap", () => {
  const asked: number[] = [];
  const keys = [keymap({ Enter: [() => { asked.push(1); return null; }] })];
  // Nothing hidden: "aa" 2..4. A heading-3 hidden before the list: "aa" 4..6.
  start(doc(marker(L, "list"), ...item(A, "aa")), { showBlock: (t) => t !== "heading-3", keys });
  select(3);
  enter();
  const shown = asked.length;
  start(doc(marker(pid("h", 0), "heading-3"), text(pid("h", 1), "h"), marker(L, "list"), ...item(A, "aa")), { showBlock: (t) => t !== "heading-3", keys });
  select(6);
  enter();
  const atCursor = asked.length - shown;
  // A range inside the item is asked.
  select(5, 6);
  enter();
  expect([shown, atCursor, asked.length - shown - atCursor]).toEqual([1, 1, 1]);
});

test("Enter at a cursor in an empty list item in a made-up list", () => {
  const Z = pid("z", 9);
  const d = doc(...item(A, "aa", Z), ...item(B, "", Z), ...item(C, "cc", Z));
  start(d);
  // aa 1..3, the empty item 4, cc 5..7.
  select(4);
  let prevented: boolean | undefined;
  expect(errorsDuring(() => { prevented = enter().defaultPrevented; })).toEqual([]);
  expect([prevented, h().getDoc() === d, shape(), h().bailed()]).toEqual([true, false, 'list\n  list-item "aa"\nparagraph\nlist\n  list-item "cc"', 0]);
  // Exactly: no run is added or removed, and the item alone becomes a top-level paragraph, so
  // "cc" stays in the made-up list (at cbd82bf it moved into a new list of its own).
  const after = h().getDoc();
  expect([...after.store.runs()]).toEqual([...d.store.runs()]);
  expect(after.markOps.map((m) => [m.action, m.type, m.value, m.start.ref, m.end.ref])).toEqual([["add", "blockType", "paragraph", B, B], ["add", "parent", "root", B, B]]);
});

test("Enter at a cursor in an empty list item stored with no parent", () => {
  start(doc(...item(A, "aa", pid("z", 9)), marker(B, "list-item"), ...item(C, "cc", pid("z", 9))));
  select(4);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "aa"\nparagraph\nlist\n  list-item "cc"', { from: 4, to: 4 }]);
});

// A heading-3 the surface hides, then `rest`: "h" is 1..2, so `rest` starts at 2.
const hiding = (...rest: Parameters<typeof doc>): Doc => doc(marker(pid("h", 0), "heading-3"), text(pid("h", 1), "h"), ...rest);
const hide = { showBlock: (t: string) => t !== "heading-3" };

test("Enter at a cursor in a list item on a surface hiding a block makes another item", () => {
  // aa 4..6.
  start(hiding(marker(L, "list"), ...item(A, "aa")), hide);
  select(5);
  expect(enter().defaultPrevented).toBe(true);
  expect(shape()).toBe('heading-3 "h"\nlist\n  list-item "a"\n  list-item "a"');
});

test("the same Enter with no keymap, the path every caret on such a surface took before, splits to a paragraph", () => {
  start(hiding(marker(L, "list"), ...item(A, "aa")), { ...hide, keys: [] });
  select(5);
  expect(enter().defaultPrevented).toBe(true);
  expect(shape()).toBe('heading-3 "h"\nlist\n  list-item "a"\nparagraph "a"');
});

test("Enter at a cursor in a quoted paragraph on a surface hiding a block makes another line of the quote", () => {
  const Q = pid("q", 0);
  // qq 4..6.
  start(hiding(marker(Q, "blockquote"), marker(P, "paragraph", {}, Q), text(pid("p", 1), "qq")), hide);
  select(5);
  expect(enter().defaultPrevented).toBe(true);
  expect(shape()).toBe('heading-3 "h"\nblockquote\n  paragraph "q"\n  paragraph "q"');
});

test("Enter at a cursor in a details on a surface hiding a block makes another paragraph in it", () => {
  const S = pid("s", 0);
  // "sum" 3..6, dd 7..9.
  start(hiding(marker(S, "details"), text(pid("s", 1), "sum"), marker(P, "paragraph", {}, S), text(pid("p", 1), "dd")), hide);
  select(8);
  expect(enter().defaultPrevented).toBe(true);
  expect(shape()).toBe('heading-3 "h"\ndetails "sum"\n  paragraph "d"\n  paragraph "d"');
});

test("Tab over a range from a paragraph into a list moves only the list items", () => {
  start(doc(marker(P, "paragraph"), text(pid("p", 1), "pp"), marker(L, "list"), ...item(A, "aa"), ...item(B, "bb")));
  // pp 1..3, aa 5..7, bb 8..10.
  select(2, 9);
  expect(tab().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['paragraph "pp"\nlist\n  list-item "aa"\n    list\n      list-item "bb"', { from: 2, to: 10 }]);
});

test("Tab over a range from a list into a paragraph moves only the list items", () => {
  start(doc(marker(L, "list"), ...item(A, "aa"), ...item(B, "bb"), marker(P, "paragraph"), text(pid("p", 1), "pp")));
  // aa 2..4, bb 5..7, pp 8..10.
  select(6, 9, true);
  expect(tab().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "aa"\n    list\n      list-item "bb"\nparagraph "pp"', { from: 7, to: 10, backward: true }]);
});

test("Shift-Tab over a range from a paragraph into a list moves only the list items", () => {
  start(doc(marker(P, "paragraph"), text(pid("p", 1), "pp"), marker(L, "list"), ...item(A, "aa"), ...item(B, "bb")));
  select(2, 9);
  expect(shiftTab().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['paragraph "pp"\nparagraph "aa"\nparagraph "bb"', { from: 2, to: 8 }]);
});

test("Tab on a first list item with a later item selected moves only the later one", () => {
  start(fourItems());
  select(3, 6);
  expect(tab().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "aa"\n    list\n      list-item "bb"\n  list-item "cc"\n  list-item "dd"', { from: 3, to: 7 }]);
});

test("Shift-Tab on the first nested item: its later siblings become its children, the emptied list goes", () => {
  start(nested());
  select(7);
  expect(shiftTab().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "aa"\n  list-item "bb"\n    list\n      list-item "cc"\n      list-item "dd"', { from: 6, to: 6 }]);
});

test("Shift-Tab on a middle nested item: the later sibling becomes its child", () => {
  start(nested());
  select(10);
  expect(shiftTab().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "aa"\n    list\n      list-item "bb"\n  list-item "cc"\n    list\n      list-item "dd"', { from: 10, to: 10 }]);
});

test("Tab in a numbered list makes a numbered sub-list", () => {
  start(fourItems("ordered-list"));
  select(6);
  tab();
  select(10);
  tab();
  expect(shape()).toBe('ordered-list\n  list-item "aa"\n    ordered-list\n      list-item "bb"\n      list-item "cc"\n  list-item "dd"');
});

test("Shift-Tab in a numbered list keeps the continuation numbered", () => {
  start(fourItems("ordered-list"));
  select(6);
  shiftTab();
  expect(shape()).toBe('ordered-list\n  list-item "aa"\nparagraph "bb"\nordered-list\n  list-item "cc"\n  list-item "dd"');
});

test("Shift-Tab in a numbered sub-list keeps its continuation numbered", () => {
  start(nested("ordered-list"));
  select(10);
  shiftTab();
  expect(shape()).toBe('ordered-list\n  list-item "aa"\n    ordered-list\n      list-item "bb"\n  list-item "cc"\n    ordered-list\n      list-item "dd"');
});

test("Tab on a list item in a made-up list changes nothing", () => {
  const Z = pid("z", 9);
  const d = doc(...item(A, "aa", Z), ...item(B, "bb", Z));
  start(d);
  // aa 1..3, bb 4..6.
  select(5);
  let prevented: boolean | undefined;
  expect(errorsDuring(() => { prevented = tab().defaultPrevented; })).toEqual([]);
  expect([prevented, h().getDoc(), h().bailed()]).toEqual([true, d, 1]);
});

test("Shift-Tab on a list item in a made-up list makes it a paragraph where it stands", () => {
  const Z = pid("z", 9);
  start(doc(...item(A, "aa", Z), ...item(B, "bb", Z)));
  select(2);
  let prevented: boolean | undefined;
  expect(errorsDuring(() => { prevented = shiftTab().defaultPrevented; })).toEqual([]);
  expect([prevented, shape(), h().selectionOffsets(), h().bailed()]).toEqual([true, 'paragraph "aa"\nlist\n  list-item "bb"', { from: 2, to: 2 }, 0]);
});

test("Backspace at the start of a made-up list's first item", () => {
  const Z = pid("z", 9);
  start(doc(marker(P, "paragraph"), text(pid("p", 1), "x"), ...item(A, "aa", Z), ...item(B, "bb", Z)));
  // x 1..2, aa 3..5, bb 6..8.
  select(3);
  let prevented: boolean | undefined;
  expect(errorsDuring(() => { prevented = key("Backspace").defaultPrevented; })).toEqual([]);
  // joinListItem takes it: the item's text joins the paragraph before it.
  expect([prevented, shape(), h().selectionOffsets(), h().bailed()]).toEqual([true, 'paragraph "xaa"\nlist\n  list-item "bb"', { from: 2, to: 2 }, 0]);
});

test("Tab over a range across a list the surface hides moves only the drawn items", () => {
  const O = pid("o", 0), L3 = pid("l", 20), E = pid("e", 0), F = pid("f", 0);
  start(doc(
    marker(L, "list"), ...item(A, "aa"), ...item(B, "bb"),
    marker(O, "ordered-list"), ...item(C, "cc", O), ...item(D, "dd", O),
    marker(L3, "list"), ...item(E, "ee", L3), ...item(F, "ff", L3),
  ), { showBlock: (t) => t !== "ordered-list" });
  // aa 2..4, bb 5..7, cc 9..11, dd 12..14, ee 16..18, ff 19..21.
  select(6, 20);
  expect(errorsDuring(() => tab())).toEqual([]);
  // At cbd82bf, by its code (selectedRootItems took every list-item marker in the range, drawn or
  // not), "dd" went under "cc" too.
  expect([shape(), h().selectionOffsets()]).toEqual([
    'list\n  list-item "aa"\n    list\n      list-item "bb"\nordered-list\n  list-item "cc"\n  list-item "dd"\nlist\n  list-item "ee"\n    list\n      list-item "ff"',
    { from: 7, to: 22 },
  ]);
});

test("Shift-Tab on an item of a list in a blockquote: what it does today", () => {
  const Q = pid("q", 0);
  start(doc(marker(Q, "blockquote"), marker(L, "list", {}, Q), ...item(A, "aa"), ...item(B, "bb")));
  // aa 3..5, bb 6..8.
  select(7);
  expect(errorsDuring(() => shiftTab())).toEqual([]);
  // A known limit, carried over from the old code: the item leaves the quote for the root as a
  // list item with no list, rather than becoming a paragraph in the quote.
  expect([shape(), h().selectionOffsets()]).toEqual(['blockquote\n  list\n    list-item "aa"\nlist\n  list-item "bb"', { from: 7, to: 7 }]);
});

test("Tab and Shift-Tab beside a hidden block", () => {
  start(doc(marker(pid("h", 0), "heading-3"), text(pid("h", 1), "h"), marker(L, "list"), ...item(A, "aa"), ...item(B, "bb"), marker(pid("h", 2), "heading-3"), text(pid("h", 3), "j")), { showBlock: (t) => t !== "heading-3" });
  // h 1..2, aa 4..6, bb 7..9.
  select(8);
  expect(errorsDuring(() => tab())).toEqual([]);
  expect(shape()).toBe('heading-3 "h"\nlist\n  list-item "aa"\n    list\n      list-item "bb"\nheading-3 "j"');
  expect(errorsDuring(() => shiftTab())).toEqual([]);
  expect(shape()).toBe('heading-3 "h"\nlist\n  list-item "aa"\n  list-item "bb"\nheading-3 "j"');
});

// The number of `after` calls `command` makes for each press of `k`, Shift held or not.
const afterCalls = (command: Command, k: string, shiftKey: boolean, at: [number, number], d: Doc): number => {
  let calls = 0;
  const counted = (s: EditorState): EditorState => ({ ...s, after: (ops) => { calls++; return counted(s.after(ops)); } });
  start(d, { keys: [keymap({ [shiftKey ? `Shift-${k}` : k]: [(s) => command(counted(s))] })] });
  select(...at);
  key(k, { shiftKey });
  return calls;
};

test("a Tab or Shift-Tab over k items builds on at most k - 1 later documents", () => {
  expect([
    afterCalls(indentListItem, "Tab", false, [6, 6], fourItems()),
    afterCalls(indentListItem, "Tab", false, [3, 12], fourItems()),
    afterCalls(indentListItem, "Tab", false, [6, 12], fourItems()),
    afterCalls(outdentListItem, "Tab", true, [7, 7], nested()),
    afterCalls(outdentListItem, "Tab", true, [7, 13], nested()),
  ]).toEqual([0, 2, 2, 0, 2]);
});

test("a selected island in a list item stays selected after Tab and after Shift-Tab", () => {
  const FIG = pid("f", 0);
  // list [ "aa", "b" then a figure ]: "b" is 5, the figure 6.
  start(doc(marker(L, "list"), ...item(A, "aa"), ...item(B, "b"), figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph")), doc(marker(pid("cm", 0), "paragraph")))));
  select(6, 7);
  tab();
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "aa"\n    list\n      list-item "b[island]"', { from: 7, to: 8 }]);
  shiftTab();
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "aa"\n  list-item "b[island]"', { from: 6, to: 7 }]);
});

test("two Tabs in one tick are two presses", () => {
  start(fourItems());
  select(9);
  tab();
  tab();
  // The second finds "cc" first in its new list, and is asked: it moves nothing and bails.
  expect([shape(), h().bailed()]).toEqual(['list\n  list-item "aa"\n  list-item "bb"\n    list\n      list-item "cc"\n  list-item "dd"', 1]);
});

test("the selection after a one-item Tab and Shift-Tab", () => {
  start(fourItems());
  select(6, 7, true);
  tab();
  expect(h().selectionOffsets()).toEqual({ from: 7, to: 8, backward: true });
  shiftTab();
  expect(h().selectionOffsets()).toEqual({ from: 6, to: 7, backward: true });
  expect(shape()).toBe(shape(fourItems()));
});

test("the selection after a three-item Tab, undone in one step", () => {
  start(fourItems());
  select(6, 12);
  tab();
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "aa"\n    list\n      list-item "bb"\n      list-item "cc"\n      list-item "dd"', { from: 7, to: 13 }]);
  h().undo();
  expect([shape(), h().selectionOffsets()]).toEqual([shape(fourItems()), { from: 6, to: 12 }]);
});

test("the selection after a three-item Shift-Tab, undone in one step", () => {
  start(nested());
  select(7, 13, true);
  shiftTab();
  expect([shape(), h().selectionOffsets()]).toEqual([shape(fourItems()), { from: 6, to: 12, backward: true }]);
  h().undo();
  expect([shape(), h().selectionOffsets()]).toEqual([shape(nested()), { from: 7, to: 13, backward: true }]);
});
