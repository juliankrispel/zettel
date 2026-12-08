// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { applyOp, attributesAt, createSchema, defineBlock, doc, docAtPath, island, marker, pid, readingOf, setIslandAttr, text, type Doc, type Run, type Schema } from "@zettel/model";
import { project } from "@zettel/projection";
import { builtinIslandsForTest, cellKey, kitDefinitions, tableIsland, testSchema } from "@zettel/test-islands";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { bindings, blocks as defaultBlocks, kit, leaveContainer, splitListItem } from "@zettel/kit";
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

test("Enter over a range from a list item across a hidden block", () => {
  // list [ "ab" ], a hidden heading-3 "h", list [ "cd" ]: "ab" is 2..3, the heading 4..5, "cd" 8..9.
  const L2 = pid("l", 10);
  start(doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(pid("a", 1), "ab"),
    marker(pid("h", 0), "heading-3"), text(pid("h", 1), "h"),
    marker(L2, "list"),
    marker(B, "list-item", {}, L2), text(pid("b", 1), "cd"),
  ), { showBlock: (t) => t !== "heading-3" });
  select(3, 9);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), newBlock()]).toEqual(['list\n  list-item "a"\nparagraph\nheading-3 "h"\nlist "d"', { type: "paragraph", parent: "root" }]);
});

test("Enter in a list item drawn in a made-up list", () => {
  start(doc(marker(A, "list-item", {}, pid("z", 9)), text(pid("a", 1), "ab")));
  select(2);
  expect(enter().defaultPrevented).toBe(true);
  // A list item can hold a paragraph, and no list holds this one.
  expect([shape(), newBlock()]).toEqual(['list\n  list-item "a"\n    paragraph "b"', { type: "paragraph", parent: "a:0" }]);
});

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

test("keys: [] and Enter in a details child", () => {
  start(doc(marker(D, "details"), text(pid("d", 1), "Why"), marker(pid("p", 0), "paragraph", {}, D), text(pid("p", 1), "ab")), { keys: [] });
  select(6);
  expect(enter().defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets(), newBlock()]).toEqual(['details "Why"\n  paragraph "a"\nparagraph "b"', { from: 7, to: 7 }, { type: "paragraph", parent: "root" }]);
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

test("Enter in a details summary opens the details", async () => {
  start(doc(marker(D, "details"), text(P("d", 1), "Why"), marker(P("x"), "paragraph", {}, D), text(P("x", 1), "x")));
  select(4);
  enter();
  await new Promise((r) => setTimeout(r, 0));
  expect(root.querySelector("details")!.open).toBe(true);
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
