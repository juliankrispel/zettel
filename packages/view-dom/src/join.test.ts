// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { doc, inlineObject, marker, pid, spliceAt, text, type Doc } from "@zettel/model";
import { project } from "@zettel/projection";
import { builtinIslandsForTest, cellKey, tableIsland, testSchema } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";
import { defaultViews } from "./default-views.js";
import { atBlockEnd, atBlockStart, blockAfter, blockBefore, join, keymap, type BlockHandle, type Edit, type EditorState } from "./commands.js";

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
const caretAt = (lo: number): void => h().debugWriteSelection({ lo, hi: lo });
const key = (k: string, on: Element = root, shiftKey = false): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: k, shiftKey, cancelable: true, bubbles: true });
  on.dispatchEvent(e);
  return e;
};
// The drawn structure: each block as `type "text"`, children indented under it.
const shape = (d: Doc = h().getDoc()): string => {
  const out: string[] = [];
  const walk = (nodes: readonly { blockType: string; inline?: readonly { kind: string; text?: string }[]; children: readonly unknown[] }[], depth: number): void => {
    for (const n of nodes) {
      const own = (n.inline ?? []).map((i) => (i.kind === "text" ? i.text : `[${i.kind}]`)).join("");
      out.push(`${"  ".repeat(depth)}${n.blockType}${own === "" ? "" : ` "${own}"`}`);
      walk(n.children as typeof nodes, depth + 1);
    }
  };
  walk(project(d, undefined, { schema: testSchema }).children, 0);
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

// The state a command sees at model offset `at`, read through a bound key.
const stateAt = (at: number): EditorState => {
  let seen: EditorState | undefined;
  start(h().getDoc(), { keys: [keymap({ "Mod-j": [(s) => { seen = s; return null; }] })] });
  caretAt(at);
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true, cancelable: true, bubbles: true }));
  if (seen === undefined) throw new Error("no command ran");
  return seen;
};
const cursorBlock = (s: EditorState): BlockHandle => {
  if (s.selection.kind !== "cursor") throw new Error(`expected a cursor, saw ${s.selection.kind}`);
  return s.selection.block;
};
const ids = (blocks: readonly (BlockHandle | undefined)[]): (string | undefined)[] => blocks.map((b) => (b === undefined ? undefined : `${b.id.peer}:${b.id.counter}`));

test("a block handle's parent and children are where the block is drawn", () => {
  const L = pid("l", 0), A = pid("a", 0), L2 = pid("l", 10), C = pid("c", 0);
  start(doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(pid("a", 1), "a"),
    marker(L2, "list", {}, A),
    marker(C, "list-item", {}, L2), text(pid("c", 1), "c"),
    marker(pid("b", 0), "list-item", {}, L), text(pid("b", 1), "b"),
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
  ));
  const s = stateAt(5);
  const c = cursorBlock(s);
  expect(ids([c, c.parent, c.parent?.parent, c.parent?.parent?.parent, c.parent?.parent?.parent?.parent])).toEqual(["c:0", "l:10", "a:0", "l:0", undefined]);
  expect(ids(s.blocks)).toEqual(["l:0", "p:0"]);
  expect(ids(s.blocks[0]!.children)).toEqual(["a:0", "b:0"]);
  expect(ids(s.blocks[0]!.children[0]!.children)).toEqual(["l:10"]);
  expect(s.blocks[0]!.children[0]!.children[0]!.children[0]).toBe(c);

  // Stored under a paragraph, which cannot hold a heading: drawn where the reading puts it.
  start(doc(
    marker(pid("x", 0), "paragraph"), text(pid("x", 1), "x"),
    marker(pid("h", 0), "heading", {}, pid("x", 0)), text(pid("h", 1), "h"),
  ));
  const repaired = stateAt(4);
  expect([shape(), ids([cursorBlock(repaired).parent]), ids(repaired.blocks)]).toEqual(['paragraph "x"\nheading "h"', [undefined], ["x:0", "h:0"]]);

  // Stored under a list that does not exist: drawn in a shadow list, which no command can name.
  start(doc(
    marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "a"),
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
  ));
  const shadowed = stateAt(1);
  expect(project(h().getDoc(), undefined, { schema: testSchema }).children.map((n) => n.kind)).toEqual(["shadow", "block"]);
  expect([ids([cursorBlock(shadowed).parent]), ids(shadowed.blocks)]).toEqual([[undefined], ["a:0", "p:0"]]);
});

test("blockBefore and blockAfter return a container when it is the neighbour", () => {
  start(doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
    marker(pid("l", 0), "list"),
    marker(pid("a", 0), "list-item", {}, pid("l", 0)), text(pid("a", 1), "a"),
  ));
  const s = stateAt(4);
  const [p, l] = s.blocks;
  const a = cursorBlock(s);
  expect(ids([blockBefore(s, a), blockAfter(s, p!), blockBefore(s, l!), blockAfter(s, l!), blockAfter(s, a), blockBefore(s, p!)]))
    .toEqual(["l:0", "l:0", "p:0", "a:0", undefined, undefined]);
});

test("atBlockStart and atBlockEnd count positions, not characters", () => {
  start(doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "ab"), inlineObject(pid("m", 0), "mention", { seat: "x" })));
  const at = (o: number) => { const s = stateAt(o); return [atBlockStart(s.selection), atBlockEnd(s.selection)]; };
  expect([at(1), at(3), at(4)]).toEqual([[true, false], [false, false], [false, true]]);
  expect(cursorBlock(stateAt(4)).length).toBe(3);
});

// Binds `Mod-j` to join the cursor's block, and records what join returned.
const joinOnModJ = (d: Doc, at: number): { prevented: boolean; edit: Edit | null | undefined } => {
  let edit: Edit | null | undefined;
  start(d, { keys: [keymap({ "Mod-j": [(s) => (edit = s.selection.kind === "cursor" ? join(s, s.selection.block) : null)] })] });
  caretAt(at);
  const e = new KeyboardEvent("keydown", { key: "j", ctrlKey: true, cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  return { prevented: e.defaultPrevented, edit };
};

test("join carries a block's children onto the block before it and puts the caret at the join", () => {
  const L = pid("l", 0), B = pid("b", 0), L2 = pid("l", 10);
  const d = doc(
    marker(L, "list"),
    marker(pid("a", 0), "list-item", {}, L), text(pid("a", 1), "a"),
    marker(B, "list-item", {}, L), text(pid("b", 1), "b"),
    marker(L2, "list", {}, B),
    marker(pid("c", 0), "list-item", {}, L2), text(pid("c", 1), "c"),
  );
  start(d);
  const before = shape();
  expect(joinOnModJ(d, 4).prevented).toBe(true);
  expect(shape()).toBe('list\n  list-item "ab"\n    list\n      list-item "c"');
  expect(h().selectionOffsets()).toEqual({ from: 3, to: 3 });
  h().undo();
  expect([shape(), h().selectionOffsets()]).toEqual([before, { from: 4, to: 4 }]);
});

test("join returns null when the block before cannot hold the children", () => {
  const Q = pid("q", 0);
  const d = doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
    marker(Q, "blockquote"), text(pid("q", 1), "q"),
    marker(pid("x", 0), "paragraph", {}, Q), text(pid("x", 1), "x"),
  );
  const { prevented, edit } = joinOnModJ(d, 3);
  expect([prevented, edit, shape()]).toEqual([false, null, 'paragraph "p"\nblockquote "q"\n  paragraph "x"']);
});

test("join on a container's first child changes nothing (the block before holds no text)", () => {
  const d = doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
    marker(pid("l", 0), "list"),
    marker(pid("a", 0), "list-item", {}, pid("l", 0)), text(pid("a", 1), "a"),
  );
  const { prevented, edit } = joinOnModJ(d, 4);
  expect([prevented, edit, h().getDoc()]).toEqual([false, null, d]);
});

test("an edit's selection naming a block the document does not hold leaves a valid caret and one undo step", () => {
  const Q = pid("q", 0);
  const d = doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "ab"), marker(Q, "paragraph"), text(pid("q", 1), "cd"));
  for (const named of [Q, pid("nope", 0)]) {
    start(d, { keys: [keymap({ "Mod-j": [(s) => ({ ops: [spliceAt(s.doc, 3, 1, [], undefined, undefined, s.id())], selection: { anchor: { block: named, offset: 0 } } })] })] });
    caretAt(4);
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true, cancelable: true, bubbles: true }));
    expect([shape(), h().selectionOffsets()], named.peer).toEqual(['paragraph "abcd"', { from: 4, to: 4 }]);
    h().undo();
    expect([shape(), h().selectionOffsets()], named.peer).toEqual(['paragraph "ab"\nparagraph "cd"', { from: 4, to: 4 }]);
  }
});
