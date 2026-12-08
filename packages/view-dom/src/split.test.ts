// @vitest-environment jsdom
// Core's side of Enter: the `split` command, what mount asks the keymaps, the plain split with
// `keys: []`, a code block's lines, and undo. The kit's Enter in lists, quotes and details is in
// packages/kit/src/split.test.ts.
import { afterEach, beforeEach, expect, test } from "vitest";
import { attributesAt, createSchema, defineBlock, docAtPath, doc, island, marker, pid, readingOf, text, type Doc, type Run, type Schema } from "@zettel/model";
import { project } from "@zettel/projection";
import { builtinIslandsForTest, cellKey, kitDefinitions, tableIsland, testSchema } from "@zettel/test-islands";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { bindings, blocks as defaultBlocks, kit, splitListItem } from "@zettel/kit";
import { keymap, split, type Command, type Edit, type EditorSelection, type EditorState, type Keymap } from "./commands.js";

// The kit's keys without its Markdown typing.
const defaultKeys: readonly Keymap[] = [keymap(bindings)];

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
const select = (lo: number, hi = lo): void => h().debugWriteSelection({ lo, hi });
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
const L = pid("l", 0), A = pid("a", 0);
const twoItems = (): Doc => doc(
  marker(L, "list"),
  marker(A, "list-item", {}, L), text(pid("a", 1), "abc"),
  marker(pid("b", 0), "list-item", {}, L), text(pid("b", 1), "de"),
);

test("Mod-b at a caret, then Enter, then typing", async () => {
  start(twoItems());
  select(5);
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, cancelable: true, bubbles: true }));
  await Promise.resolve();
  enter();
  type("x");
  expect(shape()).toBe('list\n  list-item "abc"\n  list-item "x"\n  list-item "de"');
  expect(attributesAt(h().getDoc(), 6)["bold"]).toBe(undefined);
});

for (const [where, d, at, split, typed] of [
  ["a list item", twoItems(), 3, 'list\n  list-item "a"\n  list-item "bc"\n  list-item "de"', 'list\n  list-item "a"\n  list-item "xybc"\n  list-item "de"'],
  ["a paragraph", doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "abc")), 2, 'paragraph "a"\nparagraph "bc"', 'paragraph "a"\nparagraph "xybc"'],
] as const) {
  test(`Enter, type, one undo removes only the typing (${where})`, () => {
    start(d);
    const before = shape();
    select(at);
    enter();
    type("x");
    type("y");
    expect(shape()).toBe(typed);
    h().undo();
    expect([shape(), h().selectionOffsets()]).toEqual([split, { from: at + 1, to: at + 1 }]);
    h().undo();
    expect([shape(), h().selectionOffsets()]).toEqual([before, { from: at, to: at }]);
    h().redo();
    h().redo();
    expect([shape(), h().selectionOffsets()]).toEqual([typed, { from: at + 3, to: at + 3 }]);
  });
}

// details "Why" holding a code block: "Why" is 1..3, the code's text starts at 5.
const D = pid("d", 0), C = pid("k", 0);
const codeInDetails = (code: string): Doc => doc(
  marker(D, "details"), text(pid("d", 1), "Why"),
  marker(C, "code", {}, D), text(pid("k", 1), code),
);

test("Enter mid-line in a code block inside a details adds a line", () => {
  start(codeInDetails("ab"));
  select(6);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['details "Why"\n  code "a\nb"', { from: 7, to: 7 }]);
});

test("Enter on the empty last line of a code block inside a details leaves a paragraph inside the details", () => {
  start(codeInDetails("a\n"));
  select(7);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets(), newBlock()]).toEqual(['details "Why"\n  code "a"\n  paragraph', { from: 7, to: 7 }, { type: "paragraph", parent: "d:0" }]);
  h().undo();
  expect([shape(), h().selectionOffsets()]).toEqual(['details "Why"\n  code "a\n"', { from: 7, to: 7 }]);
});

// Records each time it is asked, and claims nothing.
const counting = (): { calls: number; command: Command } => {
  const c = { calls: 0, command: (() => { c.calls++; return null; }) as Command };
  return c;
};

test("split makes the schema's text block at the top level and puts the caret at its start", () => {
  start(twoItems(), { keys: [keymap({ Enter: [(s) => split(s)] })] });
  select(3);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets(), newBlock()]).toEqual(['list\n  list-item "a"\n  list-item "de"\nparagraph "bc"', { from: 4, to: 4 }, { type: "paragraph", parent: "root" }]);
});

test("split deletes a range first", () => {
  start(doc(marker(L, "list"), marker(A, "list-item", {}, L), text(pid("a", 1), "abcd")), { keys: [keymap({ Enter: [(s) => split(s)] })] });
  select(3, 5);
  enter();
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "a"\nparagraph "d"', { from: 4, to: 4 }]);
  h().undo();
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "abcd"', { from: 3, to: 5 }]);
});

test("split sets the new block's type, parent and attributes from a definition", () => {
  const callout = defineBlock("callout", { contains: ["paragraph", "callout"], attrs: { tone: ["info", "warn"] } });
  const schema = createSchema({ name: "host", version: 1, textBlock: "paragraph", use: [kitDefinitions, callout] });
  // @ts-expect-error a tone the definition does not declare
  const typed = (s: EditorState) => split(s, { block: callout, attrs: { tone: "loud" } });
  const splitCallout: Command = (s) => {
    const parent = s.selection.kind === "cursor" && s.selection.block.type === "callout" ? s.selection.block.parent : undefined;
    return parent === undefined ? null : split(s, { block: callout, attrs: { tone: "warn" }, parent });
  };
  const O = pid("o", 0), I = pid("i", 0);
  start(doc(
    marker(O, "callout"), text(pid("o", 1), "out"),
    marker(I, "callout", {}, O), text(pid("i", 1), "ab"),
  ), { schema, views: kit.views, keys: [keymap({ Enter: [splitCallout] }), ...defaultKeys] });
  const drawn = (): string => shape(h().getDoc(), schema);
  const before = drawn();
  select(6);
  expect(enter().defaultPrevented).toBe(true);
  const after = drawn();
  expect([after, h().selectionOffsets(), newBlock(), attributesAt(h().getDoc(), 6)["tone"], attributesAt(h().getDoc(), 4)["tone"]])
    .toEqual(['callout "out"\n  callout "a"\n  callout "b"', { from: 7, to: 7 }, { type: "callout", parent: "o:0" }, "warn", undefined]);
  h().undo();
  expect([drawn(), h().selectionOffsets()]).toEqual([before, { from: 6, to: 6 }]);
  h().redo();
  expect([drawn(), h().selectionOffsets()]).toEqual([after, { from: 7, to: 7 }]);
  expect(typeof typed).toBe("function");
});

test("split returns null when the parent cannot hold the new block", () => {
  const seen: (Edit | null)[] = [];
  start(twoItems(), { keys: [keymap({ Enter: [(s) => { const e = s.selection.kind === "cursor" && s.selection.block.parent !== undefined ? split(s, { block: defaultBlocks.paragraph, parent: s.selection.block.parent }) : null; seen.push(e); return e; }] })] });
  select(3);
  enter();
  // A list holds only list items, so core's plain split ran.
  expect([seen, shape()]).toEqual([[null], 'list\n  list-item "a"\n  list-item "de"\nparagraph "bc"']);
});

test("split returns null when the new block cannot hold the children", () => {
  const seen: (Edit | null)[] = [];
  const L2 = pid("l", 10);
  start(doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(pid("a", 1), "ab"),
    marker(L2, "list", {}, A),
    marker(pid("c", 0), "list-item", {}, L2), text(pid("c", 1), "c"),
  ), { keys: [keymap({ Enter: [(s) => { const e = split(s, { block: defaultBlocks.paragraph, takeChildren: true }); seen.push(e); return e; }] })] });
  select(3);
  enter();
  expect(seen).toEqual([null]);
});

test("a backward range reaches an Enter command as backward", () => {
  let seen: EditorSelection | undefined;
  start(twoItems(), { keys: [keymap({ Enter: [(s) => { seen = s.selection; return null; }] })] });
  h().debugWriteSelection({ lo: 2, hi: 4, backward: true });
  enter();
  expect(seen?.kind === "range" ? [seen.anchor.offset, seen.focus.offset] : seen).toEqual([2, 0]);
});

test("Enter, Backspace, then one undo restores the split", () => {
  start(twoItems());
  select(3);
  enter();
  const split = shape();
  input("deleteContentBackward");
  expect(shape()).toBe('list\n  list-item "abc"\n  list-item "de"');
  h().undo();
  // The fallback arm's Backspace spans the marker it deleted, and undo restores that span.
  expect([shape(), h().selectionOffsets()]).toEqual([split, { from: 3, to: 4 }]);
});

test("split with takeChildren moves the split block's children under the new block", () => {
  const takes: Command = (s) => (s.selection.kind === "cursor" ? split(s, { block: defaultBlocks.details, takeChildren: true }) : null);
  start(doc(
    marker(D, "details"), text(pid("d", 1), "ab"),
    marker(pid("p", 0), "paragraph", {}, D), text(pid("p", 1), "kid"),
  ), { keys: [keymap({ Enter: [takes] })] });
  select(2);
  enter();
  expect([shape(), h().selectionOffsets()]).toEqual(['details "a"\ndetails "b"\n  paragraph "kid"', { from: 3, to: 3 }]);
});

const figure = (): Run => island(pid("f", 0), "figure", { asset: `assets/${"a".repeat(64)}.png`, alt: "x" }, {});

test("split over a selected island deletes it and splits there", () => {
  start(doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "ab"), figure(), text(pid("p", 10), "cd")), {
    keys: [keymap({ Enter: [(s) => split(s)] })],
  });
  select(3, 4);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['paragraph "ab"\nparagraph "cd"', { from: 4, to: 4 }]);
});

test("a host keymap listed first takes Enter in a list item", () => {
  let calls = 0;
  const mine = keymap({ Enter: [() => { calls++; return {}; }] });
  start(twoItems(), { keys: [mine, ...defaultKeys] });
  select(3);
  expect([enter().defaultPrevented, calls, shape(), h().bailed()]).toEqual([true, 1, 'list\n  list-item "abc"\n  list-item "de"', 1]);
});

test("a bound Enter does not run on keydown", () => {
  const c = counting();
  start(twoItems(), { keys: [keymap({ Enter: [c.command] })] });
  select(3);
  const plain = new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true });
  const composing = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, cancelable: true, bubbles: true });
  root.dispatchEvent(plain);
  root.dispatchEvent(composing);
  expect([c.calls, plain.defaultPrevented, composing.defaultPrevented]).toEqual([0, false, false]);
  enter();
  expect(c.calls).toBe(1);
});

test("Enter over a range that covers a hidden region does not ask the keymaps", () => {
  const c = counting();
  start(doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "ab"),
    marker(pid("h", 0), "heading-3"), text(pid("h", 1), "h"),
    marker(pid("q", 0), "paragraph"), text(pid("q", 1), "cd"),
  ), { showBlock: (t) => t !== "heading-3", keys: [keymap({ Enter: [c.command] })] });
  select(2, 7);
  expect(enter().defaultPrevented).toBe(true);
  expect([c.calls, shape()]).toEqual([0, 'paragraph "a"\nparagraph\nheading-3 "h"\nparagraph "d"']);
});

test("an insertLineBreak that follows a plain Enter keydown asks the Enter commands", () => {
  const c = counting();
  start(twoItems(), { keys: [keymap({ Enter: [c.command] })] });
  select(3);
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true }));
  const afterKeydown = c.calls;
  expect([afterKeydown, input("insertLineBreak").defaultPrevented, c.calls]).toEqual([0, true, 1]);
});

test("keys: [] and Enter in a list item", () => {
  start(twoItems(), { keys: [] });
  select(3);
  expect(enter().defaultPrevented).toBe(true);
  // The plain split's top-level paragraph is stored between the items and drawn after the list.
  expect([shape(), h().selectionOffsets(), newBlock()]).toEqual(['list\n  list-item "a"\n  list-item "de"\nparagraph "bc"', { from: 4, to: 4 }, { type: "paragraph", parent: "root" }]);
});

// blockquote > paragraph "quoted", then an empty quoted paragraph: "quoted" is 2..7, the empty one's caret 9.
const Q = pid("q", 0);
const quoted = (): Doc => doc(
  marker(Q, "blockquote"),
  marker(pid("q", 1), "paragraph", {}, Q), text(pid("q", 2), "quoted"),
  marker(pid("q", 20), "paragraph", {}, Q),
);

test("keys: [] and Enter in a quoted paragraph", () => {
  start(quoted(), { keys: [] });
  select(8);
  expect(enter().defaultPrevented).toBe(true);
  // The plain split's top-level paragraph is stored between the quoted ones and drawn after the quote.
  expect([shape(), h().selectionOffsets(), newBlock()]).toEqual(['blockquote\n  paragraph "quoted"\n  paragraph\nparagraph', { from: 9, to: 9 }, { type: "paragraph", parent: "root" }]);
});

test("keys: [] and Enter in a details child", () => {
  start(doc(marker(D, "details"), text(pid("d", 1), "Why"), marker(pid("p", 0), "paragraph", {}, D), text(pid("p", 1), "ab")), { keys: [] });
  select(6);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets(), newBlock()]).toEqual(['details "Why"\n  paragraph "a"\nparagraph "b"', { from: 7, to: 7 }, { type: "paragraph", parent: "root" }]);
});

test("Enter in a list inside a table cell splits in that cell", () => {
  const T = pid("t", 0), ROW = pid("r", 0), COL = pid("c", 0);
  const path = [{ islandId: T, slotId: cellKey(ROW, COL) }];
  let calls = 0;
  const spy: Command = (s) => { const edit = splitListItem(s); if (edit !== null) calls++; return edit; };
  start(doc(marker(pid("p", 0), "paragraph"), tableIsland(T, [ROW], [COL], { [cellKey(ROW, COL)]: twoItems() })), { keys: [keymap({ Enter: [spy] })] });
  const td = root.querySelector(`[data-z-slot="t:0|${cellKey(ROW, COL)}"]`)!;
  const abc = td.querySelector("li")!.firstChild!;
  window.getSelection()!.setBaseAndExtent(abc, 1, abc, 1);
  const cell = (): string => shape(docAtPath(h().getDoc(), path));
  expect(enter(td).defaultPrevented).toBe(true);
  expect([calls, cell(), h().activeSelection()]).toEqual([1, 'list\n  list-item "a"\n  list-item "bc"\n  list-item "de"', { from: 4, to: 4, path }]);
  h().undo();
  expect([cell(), h().activeSelection()]).toEqual(['list\n  list-item "abc"\n  list-item "de"', { from: 3, to: 3, path }]);
});
