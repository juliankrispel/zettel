// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { applyOp, createSchema, defaultDefinitions, defineBlock, doc, docAtPath, inlineObject, marker, offsetOf, pid, spliceAt, text, type Doc, type PositionId, type Schema } from "@zettel/model";
import { project } from "@zettel/projection";
import { builtinIslandsForTest, cellKey, tableIsland, testSchema } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";
import { defaultViews } from "./default-views.js";
import { atBlockEnd, atBlockStart, blockAfter, blockBefore, join, keymap, type BlockHandle, type Command, type Edit, type EditorState } from "./commands.js";
import { defaultKeys } from "./default-keys.js";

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

test("join onto a hidden block returns null", () => {
  const Q = pid("q", 0);
  const d = doc(
    marker(pid("t", 0), "paragraph"), text(pid("t", 1), "Top"),
    marker(pid("h", 0), "details"), text(pid("h", 1), "H"),
    marker(Q, "blockquote"), text(pid("q", 1), "q"),
    marker(pid("k", 0), "paragraph", {}, Q), text(pid("k", 1), "kid"),
  );
  let edit: Edit | null | undefined;
  start(d, { showBlock: (type) => type !== "details", keys: [keymap({ "Mod-j": [(s) => (edit = s.selection.kind === "cursor" ? join(s, s.selection.block) : null)] })] });
  caretAt(7);
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true, cancelable: true, bubbles: true }));
  expect([edit, h().getDoc()]).toEqual([null, d]);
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
  expect(ids(s.block(L)!.children)).toEqual(["a:0", "b:0"]);
  expect(ids(s.block(A)!.children)).toEqual(["l:10"]);
  expect(s.block(L)!.children[0]!.children[0]!.children[0]).toBe(c);
  expect([s.block(pid("a", 1)), s.block(pid("nope", 0))]).toEqual([undefined, undefined]);

  // Stored under a paragraph, which cannot hold a heading: drawn where the reading puts it.
  start(doc(
    marker(pid("x", 0), "paragraph"), text(pid("x", 1), "x"),
    marker(pid("h", 0), "heading", {}, pid("x", 0)), text(pid("h", 1), "h"),
  ));
  const repaired = stateAt(4);
  expect([shape(), ids([cursorBlock(repaired).parent]), ids(repaired.block(pid("x", 0))!.children)]).toEqual(['paragraph "x"\nheading "h"', [undefined], []]);

  // Stored under a list that does not exist: drawn in a shadow list, which no command can name.
  start(doc(
    marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "a"),
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
  ));
  const shadowed = stateAt(1);
  expect(project(h().getDoc(), undefined, { schema: testSchema }).children.map((n) => n.kind)).toEqual(["shadow", "block"]);
  expect(ids([cursorBlock(shadowed).parent])).toEqual([undefined]);

  // A block the surface does not draw: no handle.
  let hidden: BlockHandle | undefined | null = null;
  start(doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"), marker(pid("h", 0), "heading-3"), text(pid("h", 1), "h")), { showBlock: (type) => type !== "heading-3", keys: [keymap({ "Mod-j": [(s) => { hidden = s.block(pid("h", 0)); return null; }] })] });
  caretAt(1);
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true, cancelable: true, bubbles: true }));
  expect(hidden).toBe(undefined);
});

test("blockBefore and blockAfter return a container when it is the neighbour", () => {
  start(doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
    marker(pid("l", 0), "list"),
    marker(pid("a", 0), "list-item", {}, pid("l", 0)), text(pid("a", 1), "a"),
  ));
  const s = stateAt(4);
  const p = s.block(pid("p", 0)), l = s.block(pid("l", 0));
  const a = cursorBlock(s);
  expect(ids([blockBefore(s, a), blockAfter(s, p!), blockBefore(s, l!), blockAfter(s, l!), blockAfter(s, a), blockBefore(s, p!)]))
    .toEqual(["l:0", "l:0", "p:0", "a:0", undefined, undefined]);
});

// What the editor read before blockBefore/blockAfter existed: the live marker nearest before a
// block's own marker, and the live marker at the position just after its text.
const liveMarkers = (d: Doc): PositionId[] => [...d.store.runs()].flatMap((r) => (r.kind === "marker" && !r.deleted ? [r.id] : []));
const storedNeighbours = (d: Doc, id: PositionId, length: number): (string | undefined)[] => {
  const markers = liveMarkers(d).map((m) => ({ id: m, off: offsetOf(d, m)! }));
  const here = offsetOf(d, id)!;
  const before = markers.filter((m) => m.off < here).sort((x, y) => y.off - x.off)[0];
  const after = markers.filter((m) => m.off >= here + 1 + length).sort((x, y) => x.off - y.off)[0];
  return [before && `${before.id.peer}:${before.id.counter}`, after?.off === here + 1 + length ? `${after.id.peer}:${after.id.counter}` : undefined];
};

test("blockBefore and blockAfter are the document's neighbours", () => {
  const ROW = pid("r", 0), COL = pid("c", 0);
  const three = doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "ab"),
    marker(pid("q", 0), "paragraph"), text(pid("q", 1), "x"),
    marker(pid("s", 0), "paragraph"), text(pid("s", 1), "cd"),
  );
  const fixtures: readonly Doc[] = [
    applyOp(three, spliceAt(three, 3, 2, [], undefined, undefined, pid("t", 0))),
    doc(
      marker(pid("p", 0), "paragraph"), text(pid("p", 1), "a"),
      tableIsland(pid("t", 0), [ROW], [COL], { [cellKey(ROW, COL)]: doc(marker(pid("m", 0), "paragraph")) }),
      marker(pid("s", 0), "paragraph"), text(pid("s", 1), "b"),
    ),
    doc(
      marker(pid("l", 0), "list"),
      marker(pid("a", 0), "list-item", {}, pid("l", 0)), text(pid("a", 1), "a"),
      marker(pid("l", 10), "list", {}, pid("a", 0)),
      marker(pid("c", 0), "list-item", {}, pid("l", 10)), text(pid("c", 1), "c"),
      marker(pid("b", 0), "list-item", {}, pid("l", 0)), text(pid("b", 1), "b"),
    ),
  ];
  for (const d of fixtures) {
    start(d);
    const s = stateAt(2);
    const live = liveMarkers(d);
    expect(live.length).toBeGreaterThan(1);
    for (const id of live) {
      const b = s.block(id)!;
      expect(ids([blockBefore(s, b), blockAfter(s, b)]), `${id.peer}:${id.counter}`).toEqual(storedNeighbours(d, b.id, b.length));
    }
  }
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
    const caret = window.getSelection()!;
    expect(caret.anchorNode!.textContent!.slice(0, caret.anchorOffset), named.peer).toBe("abc");
    h().undo();
    expect([shape(), h().selectionOffsets()], named.peer).toEqual(['paragraph "ab"\nparagraph "cd"', { from: 4, to: 4 }]);
  }
});

test("an edit's selection past its block's end lands at that block's end", () => {
  const P = pid("p", 0), Q = pid("q", 0);
  const d = doc(marker(P, "paragraph"), text(pid("p", 1), "ab"), marker(Q, "paragraph"), text(pid("q", 1), "cd"));
  start(d, { keys: [keymap({ "Mod-j": [() => ({ selection: { anchor: { block: P, offset: 99 } } })] })] });
  caretAt(4);
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true, cancelable: true, bubbles: true }));
  expect(h().selectionOffsets()).toEqual({ from: 3, to: 3 });

  start(d, { keys: [keymap({ "Mod-j": [(s) => ({ ops: [spliceAt(s.doc, 5, 1, [], undefined, undefined, s.id())], selection: { anchor: { block: Q, offset: 99 } } })] })] });
  caretAt(4);
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true, cancelable: true, bubbles: true }));
  expect([shape(), h().selectionOffsets()]).toEqual(['paragraph "ab"\nparagraph "c"', { from: 5, to: 5 }]);
  h().undo();
  h().redo();
  expect(h().selectionOffsets()).toEqual({ from: 5, to: 5 });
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
const deleteBackward = beforeInput("deleteContentBackward");
const deleteForward = beforeInput("deleteContentForward");

test("a host binds Backspace to join for its own block", () => {
  const callout = defineBlock("callout", { contains: ["paragraph"] });
  const schema = createSchema({ name: "host", version: 1, textBlock: "paragraph", use: [defaultDefinitions, callout] });
  const joinCallout: Command = (s) => (s.selection.kind === "cursor" && atBlockStart(s.selection) && s.selection.block.type === "callout" ? join(s, s.selection.block) : null);
  const B = pid("b", 0);
  start(doc(
    marker(pid("a", 0), "callout"), text(pid("a", 1), "a"),
    marker(B, "callout"), text(pid("b", 1), "b"),
    marker(pid("k", 0), "paragraph", {}, B), text(pid("k", 1), "kid"),
  ), { schema, views: defaultViews, keys: [keymap({ Backspace: [joinCallout] }), ...defaultKeys] });
  const drawn = (): string => shape(h().getDoc(), schema);
  const before = drawn();
  caretAt(3);
  expect(key("Backspace").defaultPrevented).toBe(true);
  expect([drawn(), h().selectionOffsets()]).toEqual(['callout "ab"\n  paragraph "kid"', { from: 2, to: 2 }]);
  h().undo();
  expect([drawn(), h().selectionOffsets()]).toEqual([before, { from: 3, to: 3 }]);
  h().undo();
  expect(drawn()).toBe(before);
});

test("a host keymap listed first takes Backspace in a list item", () => {
  let calls = 0;
  const mine = keymap({ Backspace: [() => { calls++; return {}; }] });
  start(twoItems(), { keys: [mine, ...defaultKeys] });
  caretAt(4);
  expect([key("Backspace").defaultPrevented, calls, shape()]).toEqual([true, 1, 'list\n  list-item "a"\n  list-item "b"']);

  start(twoItems(), { keys: [...defaultKeys, mine] });
  caretAt(4);
  key("Backspace");
  expect([calls, shape()]).toEqual([1, 'list\n  list-item "ab"']);
});

test("Shift-Backspace at a list item's start joins as Backspace does", () => {
  start(twoItems());
  caretAt(4);
  expect(key("Backspace", root, true).defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "ab"', { from: 3, to: 3 }]);
});

test("a claimed Backspace prevents its deleteContentBackward", () => {
  start(twoItems());
  caretAt(4);
  key("Backspace");
  const after = h().getDoc();
  expect(deleteBackward().defaultPrevented).toBe(true);
  expect([h().getDoc(), shape(), h().selectionOffsets()]).toEqual([after, 'list\n  list-item "ab"', { from: 3, to: 3 }]);
});

test("keys: [] and Backspace at a list's first item: core refuses to join its text onto the list", () => {
  const d = twoItems();
  start(d, { keys: [] });
  caretAt(2);
  expect([key("Backspace").defaultPrevented, h().getDoc()]).toEqual([false, d]);
  expect([deleteBackward().defaultPrevented, h().getDoc(), h().selectionOffsets(), h().bailed()]).toEqual([true, d, { from: 2, to: 2 }, 1]);
});

test("keys: [] and Delete at the end of a paragraph before a list", () => {
  const d = doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
    marker(pid("i", 0), "list"),
    marker(pid("i", 10), "list-item", {}, pid("i", 0)), text(pid("i", 11), "a"),
  );
  start(d, { keys: [] });
  caretAt(2);
  expect([key("Delete").defaultPrevented, deleteForward().defaultPrevented]).toEqual([false, true]);
  // No text lands in a block that holds none: the plain delete removes the list's marker, and the
  // item, still naming it, is drawn in a list as before.
  const runs = [...h().getDoc().store.runs()];
  expect([runs.map((r) => r.kind === "marker" ? `${r.markerType}${r.deleted ? " deleted" : ""}` : r.kind), shape(), h().selectionOffsets(), h().bailed()])
    .toEqual([["paragraph", "text", "list deleted", "list-item", "text"], 'paragraph "p"\nlist\n  list-item "a"', { from: 2, to: 2 }, 0]);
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
  const keyPrevented = key("Delete").defaultPrevented;
  const inputPrevented = deleteForward().defaultPrevented;
  const runs = [...h().getDoc().store.runs()];
  // No default command claims it, so the plain delete runs as with `keys: []`: the list's marker
  // is deleted and both items, still naming it, are drawn in a list the reading makes up.
  const listId = (x: Doc): unknown => {
    const list = project(x, undefined, { schema: testSchema }).children[1]!;
    return "id" in list ? list.id : "no id";
  };
  expect([keyPrevented, inputPrevented, runs.map((r) => r.kind === "marker" ? `${r.markerType}${r.deleted ? " deleted" : ""}` : r.kind), shape(), listId(d), listId(h().getDoc()), h().selectionOffsets(), h().bailed()])
    .toEqual([false, true, ["paragraph", "text", "list deleted", "list-item", "text", "list-item", "text"], 'paragraph "p"\nlist\n  list-item "a"\n  list-item "b"', pid("i", 0), "no id", { from: 2, to: 2 }, 0]);
});

test("Backspace at a first list item while composing outdents nothing", () => {
  const d = twoItems();
  start(d);
  caretAt(2);
  const e = new KeyboardEvent("keydown", { key: "Backspace", isComposing: true, cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  expect([e.defaultPrevented, h().getDoc()]).toEqual([false, d]);
});

test("keys: [] and Backspace at the start of a later list item that has children", () => {
  const L = pid("l", 0), B = pid("b", 0), L2 = pid("l", 10);
  start(doc(
    marker(L, "list"),
    marker(pid("a", 0), "list-item", {}, L), text(pid("a", 1), "a"),
    marker(B, "list-item", {}, L), text(pid("b", 1), "b"),
    marker(L2, "list", {}, B),
    marker(pid("c", 0), "list-item", {}, L2), text(pid("c", 1), "c"),
  ), { keys: [] });
  caretAt(4);
  expect(key("Backspace").defaultPrevented).toBe(false);
  expect(deleteBackward().defaultPrevented).toBe(true);
  // The generic delete removes the item's marker and leaves its sub-list stored under it, so the
  // reading draws that sub-list at the top level.
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "ab"\nlist\n  list-item "c"', { from: 3, to: 3 }]);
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

test("keys: [] and Delete at the end of a list item before a nested list", () => {
  const L = pid("l", 0), A = pid("a", 0), L2 = pid("l", 10);
  start(doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(pid("a", 1), "a"),
    marker(L2, "list", {}, A),
    marker(pid("c", 0), "list-item", {}, L2), text(pid("c", 1), "c"),
  ), { keys: [] });
  caretAt(3);
  expect(key("Delete").defaultPrevented).toBe(false);
  expect(deleteForward().defaultPrevented).toBe(true);
  // The generic delete removes the nested list's marker; its item, stored under that list, is drawn
  // in a list at the top level, its text kept.
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "a"\nlist\n  list-item "c"', { from: 3, to: 3 }]);
  expect(liveMarkers(h().getDoc()).map((m) => `${m.peer}:${m.counter}`)).toEqual(["l:0", "a:0", "c:0"]);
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
