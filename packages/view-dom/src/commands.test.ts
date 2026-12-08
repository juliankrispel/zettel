// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  addMark, applyOp, attributesAt, createSchema, defineBlock, defineMark, doc, docAtPath, indent, marker, materialize, offsetOf, pid, spliceAt, text, turnInto,
  type Doc, type Skip,
} from "@zettel/model";
import { project, type ChildNode } from "@zettel/projection";
import { builtinIslandsForTest, cellKey, figureIsland, kitDefinitions, tableIsland, testSchema } from "@zettel/test-islands";
import { bindings, blocks as defaultBlocks, kit, marks as defaultMarks, promptLink } from "@zettel/kit";
import { declaredViews, type MountHandle } from "./mount.js";
import { carriedMarks, mount } from "@zettel/test-islands/bound";
import { view } from "./islands/island-view.js";
import { deleteText, insertBlock, insertText, islandAt, join, keymap, markAt, markText, moveBlock, removeBlock, retype, selectedBlocks, setBlockAttr, setMark, stay, toggleMark, type BlockHandle, type Command, type EditorState, type Keymap } from "./commands.js";
import { offsetAt } from "./index.js";

// The kit's keys without its Markdown typing.
const defaultKeys: readonly Keymap[] = [keymap(bindings)];
const highlight = view(defineMark("highlight", { expands: true }), () => document.createElement("mark"));
const schema = createSchema({ name: "keys", version: 1, textBlock: "paragraph", use: [kitDefinitions, highlight.definition] });
const views = [...kit.views, highlight];
const hostKeys: readonly Keymap[] = [keymap({ "Mod-Shift-h": [toggleMark(highlight.definition)] }), ...defaultKeys];

const oneBlock = (s: string): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), s));

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const start = (d: Doc, opts: Parameters<typeof mount>[2] = { keys: hostKeys }): MountHandle => {
  handle?.destroy();
  handle = mount(root, d, { schema, views, ...opts });
  return handle;
};
const h = (): MountHandle => {
  if (handle === undefined) throw new Error("nothing mounted");
  return handle;
};
const tick = (): Promise<void> => Promise.resolve();

// A character offset into `host`'s text, as a DOM point.
const pointIn = (host: Element, at: number): [Node, number] => {
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let left = at;
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
    const len = (n as Text).data.length;
    if (left <= len) return [n, left];
    left -= len;
  }
  throw new Error(`no text at ${at}`);
};
const select = (anchor: number, focus = anchor, host: Element = root): void => {
  const [an, ao] = pointIn(host, anchor);
  const [fn, fo] = pointIn(host, focus);
  window.getSelection()!.setBaseAndExtent(an, ao, fn, fo);
};
const press = (key: string, shiftKey = false, on: Element = root): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key, ctrlKey: true, shiftKey, cancelable: true, bubbles: true });
  on.dispatchEvent(e);
  return e;
};
const input = (inputType: string, data?: string, on: Element = root): InputEvent => {
  const e = new InputEvent("beforeinput", { inputType, ...(data === undefined ? {} : { data }), cancelable: true, bubbles: true });
  on.dispatchEvent(e);
  return e;
};
const marksAt = (offset: number, d: Doc = h().getDoc()) => attributesAt(d, offset);

test("a host key toggles a host mark over a range, on then off, each one undo step, the range still selected", async () => {
  start(oneBlock("hello"));
  select(1, 4);
  expect(press("H", true).defaultPrevented).toBe(true);
  expect([marksAt(1)["highlight"], marksAt(2)["highlight"], marksAt(4)["highlight"], marksAt(5)["highlight"]]).toEqual([undefined, true, true, undefined]);
  expect(root.querySelector("mark")?.textContent).toBe("ell");
  expect(h().selectionOffsets()).toEqual({ from: 2, to: 5 });

  await tick();
  press("H", true);
  expect(marksAt(2)["highlight"]).toBeUndefined();
  expect(h().selectionOffsets()).toEqual({ from: 2, to: 5 });

  h().undo();
  expect(marksAt(2)["highlight"]).toBe(true);
  h().undo();
  expect(marksAt(2)["highlight"]).toBeUndefined();
  expect(root.querySelector("mark")).toBeNull();
});

test("a host mark toggled at a collapsed caret marks the next typed text, and one undo removes text and mark", async () => {
  start(oneBlock("hello"));
  select(5);
  const before = h().getDoc();
  expect(press("H", true).defaultPrevented).toBe(true);
  expect(h().getDoc()).toBe(before);

  await tick();
  input("insertText", "x");
  expect(materialize(h().getDoc())).toBe(" hellox");
  expect(marksAt(6)["highlight"]).toBe(true);
  expect(root.querySelector("mark")?.textContent).toBe("x");

  h().undo();
  expect(materialize(h().getDoc())).toBe(" hello");
  expect(root.querySelector("mark")).toBeNull();
});

// Only a paragraph: no mark at all.
const bare = createSchema({ name: "bare", version: 1, textBlock: "paragraph", use: [defineBlock("paragraph")] });
// Mounted under `s`, with the default views it declares and no keys.
const startIn = (d: Doc, s: typeof bare): MountHandle => start(d, { schema: s, views: declaredViews(s, kit.views), keys: [] });

test("toggleMark and setMark refuse a mark the schema does not declare over a range", () => {
  startIn(oneBlock("hello"), bare);
  select(1, 4);
  const range = h().state()!;
  expect([toggleMark(defaultMarks.italic)(range), setMark(defaultMarks.link, "https://x")(range), setMark(defaultMarks.link, null)(range)]).toEqual([null, null, null]);
});

test("toggleMark refuses a mark the schema does not declare at a caret: nothing is armed", () => {
  startIn(oneBlock("hello"), bare);
  select(2);
  expect(h().run(toggleMark(defaultMarks.italic))).toBe(false);
  expect(h().state()!.nextMarks).toBeUndefined();
});

test("toggleMark and setMark refuse a value of another type than the schema declares; clearing a declared mark is allowed", () => {
  // `bold` with a string value, `link` with a number.
  const retyped = createSchema({ name: "retyped", version: 1, textBlock: "paragraph", use: [defineBlock("paragraph"), defineMark("bold", { expands: true, value: "string" }), defineMark("link", { expands: false, value: "number" })] });
  startIn(oneBlock("hello"), retyped);
  select(1, 4);
  const s = h().state()!;
  expect([toggleMark(defaultMarks.bold)(s), toggleMark(defaultMarks.link, "https://x")(s), setMark(defaultMarks.link, "https://x")(s)]).toEqual([null, null, null]);
  expect(setMark(defaultMarks.link, null)(s)?.ops).toHaveLength(1);
});

test("a host's own definition of a default mark name with the same value type is toggled by defaultMarks", () => {
  const own = createSchema({ name: "own", version: 1, textBlock: "paragraph", use: [defineBlock("paragraph"), defineMark("bold", { expands: false })] });
  startIn(oneBlock("hello"), own);
  select(1, 4);
  expect(h().run(toggleMark(defaultMarks.bold))).toBe(true);
  expect([marksAt(2)["bold"], marksAt(4)["bold"]]).toEqual([true, true]);
});

test("markAt reads nothing for a mark the schema does not declare, even where the document carries it", () => {
  const d = oneBlock("hello");
  startIn(applyOp(d, addMark(d, 1, 6, "italic", pid("m", 0), true, undefined, schema)), bare);
  select(1, 4);
  expect(markAt(h().state()!, defaultMarks.italic)).toBe(false);
  select(2);
  expect(markAt(h().state()!, defaultMarks.italic)).toBe(false);
});

test("un-toggling a mark at a caret inside marked text un-marks the typed character", async () => {
  start(oneBlock("hello"));
  select(0, 5);
  press("b");
  await tick();
  select(2);
  press("b");
  expect(carriedMarks(h().state())).toEqual({});

  await tick();
  input("insertText", "x");
  expect(materialize(h().getDoc())).toBe(" hexllo");
  expect(marksAt(3)["bold"]).toBeUndefined();
});

test("a keydown and its formatBold beforeinput apply the mark once", () => {
  start(oneBlock("hello"));
  select(0, 5);
  expect(press("b").defaultPrevented).toBe(true);
  expect(input("formatBold").defaultPrevented).toBe(true);
  expect(marksAt(1)["bold"]).toBe(true);

  h().undo();
  expect(marksAt(1)["bold"]).toBeUndefined();
  const after = h().getDoc();
  h().undo();
  expect(h().getDoc()).toBe(after);
});

test("a keydown and its beforeinput apply a host-bound mark once", () => {
  const mark = toggleMark(highlight.definition);
  start(oneBlock("hello"), { keys: [keymap({ "Mod-Shift-h": [mark], "input:formatBold": [mark] }), ...defaultKeys] });
  select(0, 5);
  expect(press("H", true).defaultPrevented).toBe(true);
  expect(input("formatBold").defaultPrevented).toBe(true);
  expect(marksAt(1)["highlight"]).toBe(true);
  expect(marksAt(1)["bold"]).toBeUndefined();

  h().undo();
  expect(marksAt(1)["highlight"]).toBeUndefined();
});

test("Mod-b with the selection in a table cell bolds in that cell", () => {
  const ISLAND = pid("t", 0), ROW = pid("r", 0), COL = pid("c", 0);
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "AB"));
  handle = mount(root, doc(marker(pid("p", 0), "paragraph"), tableIsland(ISLAND, [ROW], [COL], { [cellKey(ROW, COL)]: cell })), {
    views: [...kit.views, ...builtinIslandsForTest], schema: testSchema,
  });
  const td = root.querySelector<HTMLElement>(`[data-z-slot="t:0|${cellKey(ROW, COL)}"]`)!;
  select(0, 2, td);
  expect(press("b", false, td).defaultPrevented).toBe(true);
  const slot = docAtPath(h().getDoc(), [{ islandId: ISLAND, slotId: cellKey(ROW, COL) }]);
  expect([marksAt(1, slot)["bold"], marksAt(2, slot)["bold"]]).toEqual([true, true]);
});

test("Mod-b with the selection in a figure caption bolds in that caption", () => {
  const FIG = pid("f", 0);
  const media = doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG"));
  const caption = doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP"));
  handle = mount(root, doc(marker(pid("p", 0), "paragraph"), figureIsland(FIG, media, caption)), {
    views: [...kit.views, ...builtinIslandsForTest], schema: testSchema,
  });
  const cap = root.querySelector<HTMLElement>(`figcaption[data-z-slot="f:0|caption"]`)!;
  select(0, 3, cap);
  expect(press("b", false, cap).defaultPrevented).toBe(true);
  const slot = docAtPath(h().getDoc(), [{ islandId: FIG, slotId: "caption" }]);
  expect([marksAt(1, slot)["bold"], marksAt(3, slot)["bold"]]).toEqual([true, true]);
});

test("keys: [] leaves Mod-b alone and refuses formatBold", () => {
  start(oneBlock("hello"), { keys: [] });
  select(0, 5);
  const before = h().getDoc();
  expect(press("b").defaultPrevented).toBe(false);
  expect(input("formatBold").defaultPrevented).toBe(true);
  expect(h().getDoc()).toBe(before);
  expect(marksAt(1)["bold"]).toBeUndefined();
});

test("a host keymap listed first wins the key; listed after defaultKeys it loses", () => {
  const mine = keymap({ "Mod-b": [toggleMark(highlight.definition)] });
  start(oneBlock("hello"), { keys: [mine, ...defaultKeys] });
  select(0, 5);
  press("b");
  expect([marksAt(1)["highlight"], marksAt(1)["bold"]]).toEqual([true, undefined]);

  start(oneBlock("hello"), { keys: [...defaultKeys, mine] });
  select(0, 5);
  press("b");
  expect([marksAt(1)["highlight"], marksAt(1)["bold"]]).toEqual([undefined, true]);
});

test("a command returning {} claims the key: prevented, no commit, no undo entry", async () => {
  start(oneBlock("hello"), { keys: [keymap({ "Mod-b": [() => ({})] }), ...defaultKeys] });
  select(5);
  input("insertText", "x");
  await tick();
  select(0, 6);
  let commits = 0;
  h().onCommit(() => { commits++; });
  const before = h().getDoc();
  expect(press("b").defaultPrevented).toBe(true);
  expect(commits).toBe(0);
  expect(h().getDoc()).toBe(before);
  h().undo();
  expect(materialize(h().getDoc())).toBe(" hello");
  expect(marksAt(1)["bold"]).toBeUndefined();
});

test("a command that throws is skipped and the next one runs", () => {
  const skips: Skip[] = [];
  const boom: Command = () => { throw new Error("boom"); };
  start(oneBlock("hello"), { keys: [keymap({ "Mod-b": [boom, toggleMark(highlight.definition)] })], onSkip: (s) => skips.push(s) });
  select(0, 5);
  expect(press("b").defaultPrevented).toBe(true);
  expect(marksAt(1)["highlight"]).toBe(true);
  expect(skips.map((s) => s.code)).toEqual(["hook-threw"]);
  expect(skips[0]?.detail).toContain("boom");
});

test("undo after a command on a backward range restores a backward range", () => {
  start(oneBlock("hello"));
  select(4, 1);
  press("H", true);
  expect(marksAt(2)["highlight"]).toBe(true);
  expect(h().selectionOffsets()).toEqual({ from: 2, to: 5, backward: true });
  h().undo();
  expect(marksAt(2)["highlight"]).toBeUndefined();
  expect(h().selectionOffsets()).toEqual({ from: 2, to: 5, backward: true });
});

test("handle.run returns whether the command had an edit", () => {
  start(oneBlock("hello"));
  select(0, 5);
  expect(h().run(() => null)).toBe(false);
  expect(h().run(toggleMark(highlight.definition))).toBe(true);
  expect(marksAt(1)["highlight"]).toBe(true);
});

test("setMark sets and removes a valued mark over a range and returns null at a cursor", () => {
  start(oneBlock("hello"));
  select(0, 5);
  expect(h().run(setMark(defaultMarks.link, "https://x"))).toBe(true);
  expect(marksAt(1)["link"]).toBe("https://x");
  expect(h().run(setMark(defaultMarks.link, null))).toBe(true);
  expect(marksAt(1)["link"]).toBeUndefined();

  select(2);
  let seen: EditorState | undefined;
  h().run((s) => { seen = s; return null; });
  expect(seen === undefined ? "no state" : setMark(defaultMarks.link, "https://y")(seen)).toBeNull();
});

test("keymap throws on a key string it cannot parse", () => {
  for (const bad of ["", "Shift-Mod-b", "Mod-", "Ctrl-b", "input:"]) {
    expect(() => keymap({ [bad]: [] }), bad).toThrow(`"${bad}"`);
  }
  const c: Command = () => null;
  expect(keymap({ "Mod-Shift-H": [c], "Mod--": [c] }).bindings).toEqual({ "Mod-Shift-h": [c], "Mod--": [c] });
});

test("a command sees a cursor as kind \"cursor\" with the block's type, text and offset, and a range's start/end in document order with anchor/focus as selected", () => {
  start(doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"), marker(pid("b", 0), "heading"), text(pid("b", 1), "world")));
  let seen: EditorState | undefined;
  const look: Command = (s) => { seen = s; return null; };

  select(7);
  h().run(look);
  expect(seen?.selection).toMatchObject({ kind: "cursor", offset: 2, block: { id: pid("b", 0), type: "heading", text: "world", length: 5, isEmpty: false } });

  select(8, 2);
  h().run(look);
  const s = seen?.selection;
  if (s?.kind !== "range") throw new Error(`expected a range, saw ${s?.kind}`);
  expect([s.start.block.type, s.start.offset, s.end.block.type, s.end.offset]).toEqual(["paragraph", 2, "heading", 3]);
  expect(s.anchor).toBe(s.end);
  expect(s.focus).toBe(s.start);
});

test("an unclaimed formatBold over a selected island is prevented and changes nothing", () => {
  const skips: Skip[] = [];
  const ISLAND = pid("t", 0), ROW = pid("r", 0), COL = pid("c", 0);
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "AB"));
  handle = mount(root, doc(marker(pid("p", 0), "paragraph"), tableIsland(ISLAND, [ROW], [COL], { [cellKey(ROW, COL)]: cell })), {
    views: [...kit.views, ...builtinIslandsForTest], schema: testSchema, onSkip: (s) => skips.push(s),
  });
  const range = document.createRange();
  range.selectNode(root.querySelector("table[data-z-island]")!);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  const before = h().getDoc(), bailed = h().bailed();
  expect(press("b").defaultPrevented).toBe(false);
  expect(input("formatBold").defaultPrevented).toBe(true);
  expect(h().getDoc()).toBe(before);
  expect(h().bailed()).toBe(bailed + 1);
  expect(skips.map((s) => s.code)).toEqual(["unsupported-input"]);
});

const withMark = (d: Doc, lo: number, hi: number, name: string, n: number): Doc => applyOp(d, addMark(d, lo, hi, name, pid("k", n), true, undefined, schema));
// Arms bold at the model offset `at` and types one character there.
const boldThenType = async (d: Doc, at: number): Promise<void> => {
  start(d);
  h().debugWriteSelection({ lo: at, hi: at });
  press("b");
  await tick();
  input("insertText", "x");
};

test("a toggle at a caret beside a proposal does not arm the proposal's mark", async () => {
  const proposal = withMark(oneBlock("abcdef"), 3, 5, "suggest-insert", 0);
  const two = withMark(withMark(oneBlock("abcdef"), 3, 5, "suggest-insert", 0), 5, 7, "suggest-insert", 1);
  for (const [d, at] of [[proposal, 3], [proposal, 5], [two, 5]] as const) {
    await boldThenType(d, at);
    expect(materialize(h().getDoc()), `${at}`).toBe(` ${"abcdef".slice(0, at - 1)}x${"abcdef".slice(at - 1)}`);
    expect([marksAt(at)["bold"], marksAt(at)["suggest-insert"]], `${at}`).toEqual([true, undefined]);
  }
});

test("a toggle inside a proposal, then typing, writes bold and no proposal mark of the typist's own", async () => {
  start(withMark(oneBlock("abcdef"), 3, 6, "suggest-insert", 0));
  const written: string[] = [];
  h().onCommit((txn) => { for (const op of txn.ops) if (op.op === "mark") written.push(op.markOp.type); });
  h().debugWriteSelection({ lo: 4, hi: 4 });
  press("b");
  await tick();
  input("insertText", "x");
  expect(materialize(h().getDoc())).toBe(" abcxdef");
  expect(written).toEqual(["bold"]);
});

test("a toggle at the end of a block does not arm the next block's in-reply-to", async () => {
  const reply = (d: Doc, at: number, n: number): Doc => withMark(d, at, at + 1, "in-reply-to", n);
  const next = reply(doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab"), marker(pid("b", 0), "paragraph"), text(pid("b", 1), "cd")), 3, 0);
  await boldThenType(next, 3);
  expect(materialize(h().getDoc())).toBe(" abx cd");
  expect([marksAt(3)["bold"], marksAt(3)["in-reply-to"]]).toEqual([true, undefined]);

  const empty = reply(reply(doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab"), marker(pid("b", 0), "paragraph"), marker(pid("c", 0), "paragraph"), text(pid("c", 1), "cd")), 3, 0), 4, 1);
  await boldThenType(empty, 4);
  expect(materialize(h().getDoc())).toBe(" ab x cd");
  expect([marksAt(4)["bold"], marksAt(4)["in-reply-to"]]).toEqual([true, undefined]);
});

test("a toggle inside bold text keeps bold armed", async () => {
  start(withMark(oneBlock("hello"), 1, 6, "bold", 0));
  select(2);
  press("i");
  expect(carriedMarks(h().state())).toEqual({ bold: true, italic: true });
  await tick();
  input("insertText", "x");
  expect(materialize(h().getDoc())).toBe(" hexllo");
  expect([marksAt(3)["bold"], marksAt(3)["italic"]]).toEqual([true, true]);
});

test("an edit whose ops shrink the document leaves a valid caret and one undo step", () => {
  start(oneBlock("hello"));
  select(0, 5);
  const cut: Command = (s) => {
    if (s.selection.kind !== "range") return null;
    const lo = offsetAt(s.doc, s.selection.start);
    return { ops: [spliceAt(s.doc, lo, offsetAt(s.doc, s.selection.end) - lo, undefined, undefined, undefined, s.id())] };
  };
  expect(h().run(cut)).toBe(true);
  expect(materialize(h().getDoc())).toBe(" ");
  expect(h().selectionOffsets()).toEqual({ from: 1, to: 1 });
  h().undo();
  expect(materialize(h().getDoc())).toBe(" hello");
  expect(h().selectionOffsets()).toEqual({ from: 1, to: 6 });
});

test("the second signal of a gesture runs no command", () => {
  let calls = 0;
  const count: Command = () => { calls++; return {}; };
  start(oneBlock("hello"), { keys: [keymap({ "Mod-b": [count], "input:formatBold": [count] })] });
  select(0, 5);
  expect([press("b").defaultPrevented, input("formatBold").defaultPrevented, calls]).toEqual([true, true, 1]);

  let runs = 0;
  const once: Command = () => (runs++ === 0 ? {} : null);
  start(oneBlock("hello"), { keys: [keymap({ "Mod-b": [once], "input:formatBold": [once] })] });
  select(0, 5);
  expect([press("b").defaultPrevented, input("formatBold").defaultPrevented, runs]).toEqual([true, true, 1]);
});

test("a bound key pressed during a composition runs no command", () => {
  let calls = 0;
  start(oneBlock("hello"), { keys: [keymap({ "Mod-b": [() => { calls++; return {}; }] })] });
  select(0, 5);
  const e = new KeyboardEvent("keydown", { key: "b", ctrlKey: true, isComposing: true, cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  expect([e.defaultPrevented, calls]).toEqual([false, 0]);

  root.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  expect([press("b").defaultPrevented, calls]).toEqual([false, 0]);
});

test("mount refuses a key this slice cannot dispatch", () => {
  const c: Command = () => null;
  const refused = ["Mod-z", "Mod-Shift-z", "Mod-Alt-z", "Mod-Alt-Shift-z", "input:insertText", "input:historyUndo"];
  for (const key of refused) {
    expect(() => start(oneBlock("hello"), { keys: [keymap({ [key]: [c] })] }), key).toThrow(`mount: the key "${key}" cannot be bound yet`);
  }
  let calls = 0;
  start(oneBlock("hello"), { keys: [keymap({ "Mod-k": [() => { calls++; return {}; }], "Alt-Backspace": [c], "Enter": [c], "ArrowLeft": [c], "Mod-ArrowDown": [c], "input:formatBold": [c] })] });
  select(0, 5);
  expect([press("k").defaultPrevented, calls]).toEqual([true, 1]);
});

test("nextMarks naming a valued or undeclared mark is ignored", async () => {
  start(oneBlock("hello"), { keys: [keymap({ "Mod-b": [() => ({ nextMarks: new Set(["link", "nope", "bold"]) })] })] });
  select(5);
  press("b");
  await tick();
  input("insertText", "x");
  expect(materialize(h().getDoc())).toBe(" hellox");
  expect([marksAt(6)["bold"], marksAt(6)["link"], marksAt(6)["nope"]]).toEqual([true, undefined, undefined]);
});

test("an edit with only a selection moves the caret", () => {
  start(oneBlock("hello"));
  select(4);
  let commits = 0;
  h().onCommit(() => { commits++; });
  const before = h().getDoc();
  expect(h().run((s) => (s.selection.kind === "cursor" ? { selection: { anchor: { block: s.selection.block.id, offset: 1 } } } : null))).toBe(true);
  expect(h().selectionOffsets()).toEqual({ from: 2, to: 2 });
  h().undo();
  expect([commits, h().getDoc()]).toEqual([0, before]);
});

test("Mod-k on a schema without link does not prompt", () => {
  let prompts = 0;
  const bare = createSchema({ name: "bare", version: 1, textBlock: "paragraph", use: [defineBlock("paragraph")] });
  start(oneBlock("hello"), { schema: bare, views: [], keys: [keymap({ "Mod-k": [promptLink(() => { prompts++; return "https://x"; })] }), ...defaultKeys] });
  select(0, 5);
  const before = h().getDoc();
  expect(press("k").defaultPrevented).toBe(true);
  expect(prompts).toBe(0);
  expect(h().getDoc()).toBe(before);
});

// The state a command is handed at the selection `lo`..`hi`.
const stateAt = (lo: number, hi = lo, backward = false): EditorState => {
  let state: EditorState | undefined;
  h().debugWriteSelection(backward ? { lo, hi, backward } : { lo, hi });
  h().run((s) => { state = s; return null; });
  if (state === undefined) throw new Error("no state");
  return state;
};
const LIST = pid("l", 0), ITEM_A = pid("a", 0), ITEM_B = pid("b", 0), PARA = pid("p", 0);
// paragraph "pp", list [ "aa", "bb" ]: pp 1..3, aa 5..7, bb 8..10.
const paragraphThenList = (): Doc => doc(
  marker(PARA, "paragraph"), text(pid("p", 1), "pp"),
  marker(LIST, "list"), marker(ITEM_A, "list-item", {}, LIST), text(pid("a", 1), "aa"), marker(ITEM_B, "list-item", {}, LIST), text(pid("b", 1), "bb"),
);
const types = (blocks: readonly BlockHandle[]): string[] => blocks.map((b) => b.type);

test("after: the handles read the applied ops, and the selection stays by block id and offset", () => {
  const d = paragraphThenList();
  start(d);
  const state = stateAt(6, 9, true);
  const next = state.after([turnInto(state.doc, ITEM_B, "paragraph", state.id()), indent(state.doc, ITEM_B, "root", state.id())]);
  const b = next.block(ITEM_B)!;
  expect([b.type, b.parent, types(next.block(LIST)!.children), state.block(ITEM_B)!.type, h().getDoc()]).toEqual(["paragraph", undefined, ["list-item"], "list-item", d]);
  expect(next.selection.kind === "range" && [next.selection.anchor.block.id, next.selection.anchor.offset, next.selection.focus.block.id, next.selection.focus.offset, next.selection.anchor.block.type])
    .toEqual([ITEM_B, 1, ITEM_A, 1, "paragraph"]);
  // And again, from that state.
  const third = next.after([turnInto(next.doc, ITEM_A, "paragraph", next.id()), indent(next.doc, ITEM_A, "root", next.id())]);
  expect(types([third.block(ITEM_A)!, third.block(ITEM_B)!])).toEqual(["paragraph", "paragraph"]);
});

test("id(count) is the first of count consecutive ids, and the next id follows them", () => {
  start(oneBlock("hello"));
  const state = stateAt(1);
  const first = state.id(3), next = state.id();
  expect([next.peer, next.counter - first.counter]).toEqual([first.peer, 3]);
  // Text inserted with that id takes all three and applies.
  const d = applyOp(state.doc, spliceAt(state.doc, 1, 0, [text(first, "abc")]));
  expect(materialize(d)).toBe(" abchello");
});

test("after throws when a block of the selection is no longer drawn", () => {
  start(paragraphThenList());
  const state = stateAt(9);
  expect(() => state.after([spliceAt(state.doc, offsetOf(state.doc, ITEM_B)!, 1, [], undefined, undefined, state.id())])).toThrow("after: the selection's block b:0 is no longer drawn");
});

test("after draws what the surface draws: a block it hides has no handle", () => {
  const H = pid("h", 0);
  start(doc(marker(PARA, "paragraph"), text(pid("p", 1), "pp"), marker(H, "heading-3"), text(pid("h", 1), "h")), { schema: testSchema, views: [...kit.views, ...builtinIslandsForTest], showBlock: (t) => t !== "heading-3" });
  const state = stateAt(2);
  const next = state.after([turnInto(state.doc, PARA, "heading", state.id())]);
  expect([next.block(PARA)?.type, next.block(H)]).toEqual(["heading", undefined]);
});

test("selectedBlocks: a cursor, and a range inside one block", () => {
  start(paragraphThenList());
  expect([selectedBlocks(stateAt(6)).map((b) => b.id), selectedBlocks(stateAt(5, 7)).map((b) => b.id)]).toEqual([[ITEM_A], [ITEM_A]]);
});

test("selectedBlocks: a range from a paragraph into a list holds the list too, in document order", () => {
  start(paragraphThenList());
  expect([types(selectedBlocks(stateAt(2, 9))), types(selectedBlocks(stateAt(6, 9, true)))]).toEqual([["paragraph", "list", "list-item", "list-item"], ["list-item", "list-item"]]);
});

test("selectedBlocks: a selected island is its block", () => {
  const FIG = pid("f", 0);
  handle = mount(root, doc(marker(PARA, "paragraph"), figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph")), doc(marker(pid("cm", 0), "paragraph")))), {
    views: [...kit.views, ...builtinIslandsForTest], schema: testSchema,
  });
  const state = stateAt(1, 2);
  expect([state.selection.kind, selectedBlocks(state).map((b) => b.id)]).toEqual(["island", [PARA]]);
});

// ── `text:` keys: asked when text is about to be typed ──

test("keymap spells a text: key exactly, and needs at least one character", () => {
  const c: Command = () => null;
  expect(Object.keys(keymap({ "text: ": [c], "text:X": [c], "text:-": [c], "text:a-b": [c], "text:ab": [c] }).bindings)).toEqual(["text: ", "text:X", "text:-", "text:a-b", "text:ab"]);
  expect(() => keymap({ "text:": [c] })).toThrow('"text:"');
});

// Types "!" at a cursor instead, the caret after it.
const bang: Command = (s) => s.selection.kind !== "cursor" ? null : {
  ops: [spliceAt(s.doc, offsetAt(s.doc, s.selection), 0, [text(s.id(), "!")])],
  selection: { anchor: { block: s.selection.block.id, offset: s.selection.offset + 1 } },
};

test("a claimed text: key is prevented, not typed, applied as one undo step", () => {
  start(oneBlock("ab"), { keys: [keymap({ "text: ": [bang] }), ...defaultKeys] });
  select(2);
  expect(input("insertText", " ").defaultPrevented).toBe(true);
  expect([materialize(h().getDoc()), h().selectionOffsets()]).toEqual([" ab!", { from: 4, to: 4 }]);
  h().undo();
  expect([materialize(h().getDoc()), h().selectionOffsets()]).toEqual([" ab", { from: 3, to: 3 }]);
});

test("a text: key is asked only for its own text, and an unclaimed one is typed", () => {
  let asked = 0;
  start(oneBlock("ab"), { keys: [keymap({ "text:x": [() => { asked++; return null; }] })] });
  select(2);
  input("insertText", "y");
  expect(asked).toBe(0);
  input("insertText", "x");
  expect([asked, materialize(h().getDoc())]).toEqual([1, " abyx"]);
});

test("a text: key typed during a composition runs no command", () => {
  let asked = 0;
  start(oneBlock("ab"), { keys: [keymap({ "text: ": [() => { asked++; return {}; }] })] });
  select(2);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: " ", isComposing: true, cancelable: true, bubbles: true }));
  root.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  input("insertText", " ");
  expect(asked).toBe(0);
});

test("a text: key claimed with {} is prevented, typed nothing, and counts as a bail", () => {
  const d = oneBlock("ab");
  start(d, { keys: [keymap({ "text: ": [stay] })] });
  select(2);
  expect([input("insertText", " ").defaultPrevented, h().getDoc(), h().bailed()]).toEqual([true, d, 1]);
});

test("a text: command that throws is skipped and reported, and the text is typed", () => {
  const skips: Skip[] = [];
  start(oneBlock("ab"), { keys: [keymap({ "text: ": [() => { throw new Error("boom"); }] })], onSkip: (s) => skips.push(s) });
  select(2);
  input("insertText", " ");
  expect([materialize(h().getDoc()), skips.map((s) => s.code), skips[0]?.detail]).toEqual([" ab ", ["hook-threw"], 'a command for "text: " threw and was skipped: boom']);
});

test("a text: key typed in a table cell is applied in that cell", () => {
  const ISLAND = pid("t", 0), ROW = pid("r", 0), COL = pid("c", 0);
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "AB"));
  handle = mount(root, doc(marker(pid("p", 0), "paragraph"), tableIsland(ISLAND, [ROW], [COL], { [cellKey(ROW, COL)]: cell })), {
    views: [...kit.views, ...builtinIslandsForTest], schema: testSchema, keys: [keymap({ "text: ": [bang] })],
  });
  const td = root.querySelector<HTMLElement>(`[data-z-slot="t:0|${cellKey(ROW, COL)}"]`)!;
  select(2, 2, td);
  expect(input("insertText", " ", td).defaultPrevented).toBe(true);
  expect(materialize(docAtPath(h().getDoc(), [{ islandId: ISLAND, slotId: cellKey(ROW, COL) }]))).toBe(" AB!");
});

test("a text: key is not asked over a range covering a block the surface hides: the text is typed as before", () => {
  let asked = 0;
  const d = doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "ab"),
    marker(pid("h", 0), "heading-3"), text(pid("h", 1), "h"),
    marker(pid("q", 0), "paragraph"), text(pid("q", 1), "cd"),
  );
  const run = (keys: readonly Keymap[]): string => {
    start(d, { schema: testSchema, views: [...kit.views, ...builtinIslandsForTest], showBlock: (t) => t !== "heading-3", keys });
    h().debugWriteSelection({ lo: 2, hi: 7 });
    input("insertText", "x");
    return materialize(h().getDoc());
  };
  const typed = run([]);
  expect(typed).toContain("x");
  expect([run([keymap({ "text:x": [() => { asked++; return {}; }] })]), asked]).toEqual([typed, 0]);
});

test("the character typed straight after a claimed text: key is typed, at the caret the claim left", () => {
  start(oneBlock("ab"), { keys: [keymap({ "text: ": [bang] })] });
  select(2);
  input("insertText", " ");
  expect(input("insertText", "x").defaultPrevented).toBe(true);
  expect([materialize(h().getDoc()), h().selectionOffsets()]).toEqual([" ab!x", { from: 5, to: 5 }]);
});

test("stay claims a key and changes nothing", () => {
  const d = oneBlock("hello");
  start(d, { keys: [keymap({ "Mod-j": [stay] })] });
  select(1);
  expect([press("j").defaultPrevented, h().getDoc(), h().bailed()]).toEqual([true, d, 1]);
});

// ── insertText ──

// insertText at the cursor's block, `offset` into it.
const insertAt = (offset: number, s: string): Command => (state) =>
  state.selection.kind === "cursor" ? insertText(state, state.selection.block, offset, s) : null;

test("insertText inserts at an offset of the block's own text, the caret after it, as one undo step", () => {
  start(oneBlock("hello"));
  select(5);
  expect(h().run(insertAt(2, "XY"))).toBe(true);
  expect([materialize(h().getDoc()), h().selectionOffsets()]).toEqual([" heXYllo", { from: 5, to: 5 }]);
  h().undo();
  expect(materialize(h().getDoc())).toBe(" hello");
});

test("insertText's text takes the marks typed text takes there: at the start, inside and at the end of a bold link", () => {
  const d0 = oneBlock("hello");
  const d1 = applyOp(d0, addMark(d0, 1, 6, "bold", pid("k", 1), true, undefined, schema));
  const d = applyOp(d1, addMark(d1, 1, 6, "link", pid("k", 2), "https://x", undefined, schema));
  for (const at of [0, 2, 5]) {
    start(d);
    select(at);
    h().run(insertAt(at, "x"));
    const inserted = marksAt(1 + at);
    start(d);
    select(at);
    input("insertText", "x");
    expect([at, inserted]).toEqual([at, marksAt(1 + at)]);
  }
  // At the end: bold grows over typed text, a link does not.
  expect([marksAt(6)["bold"], marksAt(6)["link"]]).toEqual([true, undefined]);
});

test("insertText is null for empty text and for an offset outside the block", () => {
  start(oneBlock("hello"));
  const state = stateAt(1);
  const block = state.block(pid("a", 0))!;
  expect([insertText(state, block, 2, ""), insertText(state, block, -1, "x"), insertText(state, block, 6, "x"), insertText(state, block, Number.NaN, "x")]).toEqual([null, null, null, null]);
  expect(insertText(state, block, 5, "x")).not.toBeNull();
});

test("insertText is null for an offset that is not a whole position, in a block that holds no text or that the schema does not know, and for a line break outside a multiline block", () => {
  start(doc(...paragraphThenList().store.runs(), marker(pid("c", 0), "code"), text(pid("c", 1), "cc")));
  const state = stateAt(1);
  const para = state.block(PARA)!, list = state.block(LIST)!, code = state.block(pid("c", 0))!;
  expect([
    insertText(state, para, 1.5, "x"), insertText(state, list, 0, "x"), insertText(state, { ...para, type: "ghost" }, 1, "x"),
    insertText(state, para, 1, "a\nb"), insertText(state, code, 1, "a\nb") === null,
  ]).toEqual([null, null, null, null, false]);
});

// ── the block helpers: insertBlock, moveBlock, removeBlock, retype, setBlockAttr, markText, islandAt ──

// The document as read: each block as `type "text" {attrs}`, its children in brackets.
const tree = (d: Doc = h().getDoc()): string => {
  const line = (n: ChildNode): string => {
    const own = n.kind === "block" ? n.inline.map((i) => (i.kind === "text" ? i.text : `[${i.kind}]`)).join("") : "";
    const attrs = n.kind === "block" && n.attrs !== undefined ? ` ${JSON.stringify(n.attrs)}` : "";
    return `${n.blockType}${own === "" ? "" : ` "${own}"`}${attrs}${n.children.length === 0 ? "" : ` [${n.children.map(line).join(", ")}]`}`;
  };
  return project(d, undefined, { schema }).children.map(line).join(", ");
};
const ghost = defineBlock("ghost");
const ghostMark = defineMark("ghost", { expands: true });

test("insertBlock: before a block, under a parent, with attributes and text; the caret ends its text; one undo step", () => {
  start(paragraphThenList());
  const state = stateAt(1);
  const edit = insertBlock(state, state.block(ITEM_B)!, defaultBlocks["list-item"], { parent: state.block(LIST), attrs: { checked: true }, text: "xy" });
  expect(h().run(() => edit)).toBe(true);
  expect([tree(), h().selectionOffsets()]).toEqual(['paragraph "pp", list [list-item "aa", list-item "xy" {"checked":true}, list-item "bb"]', { from: 10, to: 10 }]);
  expect(edit?.id).toEqual(edit?.selection?.anchor.block);
  h().undo();
  expect(tree()).toBe(tree(paragraphThenList()));
});

test("insertBlock: at a point of a block's text, what follows the point moves into the new block", () => {
  start(paragraphThenList());
  const state = stateAt(1);
  h().run(() => insertBlock(state, { block: state.block(PARA)!, offset: 1 }, defaultBlocks.heading));
  expect(tree()).toBe('paragraph "p", heading "p", list [list-item "aa", list-item "bb"]');
});

test("insertBlock's id is taken by the other helpers in the same edit, before the document holds the block", () => {
  start(paragraphThenList());
  const state = stateAt(1);
  const para = state.block(PARA)!;
  const list = insertBlock(state, para, defaultBlocks.list)!;
  h().run(() => ({ ops: [...list.ops, ...retype(state, para, defaultBlocks["list-item"])!.ops!, ...moveBlock(state, para, list.id)!.ops!] }));
  expect(tree()).toBe('list [list-item "pp"], list [list-item "aa", list-item "bb"]');
});

test("insertBlock is null for a type the schema does not declare, text in a block that holds none, a line break outside a multiline block, and a point outside its block", () => {
  start(paragraphThenList());
  const state = stateAt(1);
  const para = state.block(PARA)!;
  expect([
    insertBlock(state, para, ghost), insertBlock(state, para, defaultBlocks.list, { text: "x" }), insertBlock(state, para, defaultBlocks.paragraph, { text: "a\nb" }),
    insertBlock(state, { block: para, offset: -1 }, defaultBlocks.paragraph), insertBlock(state, { block: para, offset: 3 }, defaultBlocks.paragraph),
    insertBlock(state, { block: para, offset: 0.5 }, defaultBlocks.paragraph),
  ]).toEqual([null, null, null, null, null, null]);
  expect([insertBlock(state, para, defaultBlocks.code, { text: "a\nb" }) === null, insertBlock(state, { block: para, offset: 2 }, defaultBlocks.paragraph) === null]).toEqual([false, false]);
});

test("moveBlock moves a block inside another, and to the top level; null into itself or a block inside it", () => {
  const Q = pid("q", 0);
  start(doc(marker(Q, "blockquote"), text(pid("q", 1), "qq"), ...paragraphThenList().store.runs()));
  const state = stateAt(1);
  h().run(() => moveBlock(state, state.block(PARA)!, state.block(Q)));
  expect(tree()).toBe('blockquote "qq" [paragraph "pp"], list [list-item "aa", list-item "bb"]');
  const moved = stateAt(1);
  h().run(() => moveBlock(moved, moved.block(PARA)!, undefined));
  expect(tree()).toBe('blockquote "qq", paragraph "pp", list [list-item "aa", list-item "bb"]');
  const s = stateAt(1);
  expect([moveBlock(s, s.block(LIST)!, s.block(ITEM_A)), moveBlock(s, s.block(LIST)!, LIST)]).toEqual([null, null]);
});

test("removeBlock deletes a block's marker: its text joins the block before; null for a first block that holds text", () => {
  start(paragraphThenList());
  const state = stateAt(1);
  h().run(() => removeBlock(state, state.block(ITEM_B)!));
  expect(tree()).toBe('paragraph "pp", list [list-item "aabb"]');
  const s = stateAt(1);
  expect(removeBlock(s, s.block(PARA)!)).toBeNull();
});

test("retype changes a block's type in place; null for a type the schema does not declare", () => {
  start(paragraphThenList());
  const state = stateAt(1);
  h().run(() => retype(state, state.block(PARA)!, defaultBlocks.heading));
  expect(tree()).toBe('heading "pp", list [list-item "aa", list-item "bb"]');
  expect(retype(stateAt(1), stateAt(1).block(PARA)!, ghost)).toBeNull();
});

test("setBlockAttr sets an attribute the definition declares; null when the schema's definition does not declare it", () => {
  start(paragraphThenList());
  const state = stateAt(1);
  h().run(() => setBlockAttr(state, state.block(ITEM_A)!, defaultBlocks["list-item"], "checked", true));
  expect(tree()).toBe('paragraph "pp", list [list-item "aa" {"checked":true}, list-item "bb"]');
  const tinted = defineBlock("list-item", { attrs: { tint: "string" } });
  expect(setBlockAttr(stateAt(1), stateAt(1).block(ITEM_A)!, tinted, "tint", "red")).toBeNull();
});

test("markText marks a range of a block's own text, with a value for a mark that declares one; null for an empty range, one outside the block, or a mark the schema does not declare", () => {
  start(paragraphThenList());
  const state = stateAt(1);
  h().run(() => markText(state, state.block(ITEM_A)!, 0, 1, defaultMarks.bold));
  const linked = stateAt(1);
  h().run(() => markText(linked, linked.block(ITEM_A)!, 1, 2, defaultMarks.link, "https://x"));
  expect([marksAt(5), marksAt(6)]).toEqual([{ bold: true }, { link: "https://x" }]);
  const s = stateAt(1), a = s.block(ITEM_A)!;
  expect([markText(s, a, 1, 1, defaultMarks.bold), markText(s, a, -1, 1, defaultMarks.bold), markText(s, a, 1, 3, defaultMarks.bold), markText(s, a, 0, 1, ghostMark)]).toEqual([null, null, null, null]);
});

test("islandAt names the island at a position of a block's text, and a selected island carries its offset", () => {
  const FIG = pid("f", 0);
  handle = mount(root, doc(marker(PARA, "paragraph"), text(pid("p", 1), "a"), figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph")), doc(marker(pid("cm", 0), "paragraph")))), {
    views: [...kit.views, ...builtinIslandsForTest], schema: testSchema,
  });
  const state = stateAt(2, 3);
  const para = state.block(PARA)!;
  expect([islandAt(state, para, 1), islandAt(state, para, 0), islandAt(state, para, 2), islandAt(state, para, -1)]).toEqual([{ id: FIG, type: "figure" }, undefined, undefined, undefined]);
  expect(state.selection.kind === "island" && state.selection.offset).toBe(1);
});

test("Tab on a selected island in a list item nests the item and keeps the island selected", () => {
  const FIG = pid("f", 0);
  handle = mount(root, doc(
    marker(LIST, "list"), marker(ITEM_A, "list-item", {}, LIST), text(pid("a", 1), "aa"),
    marker(ITEM_B, "list-item", {}, LIST), figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph")), doc(marker(pid("cm", 0), "paragraph"))), text(pid("b", 1), "bb"),
  ), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema, keys: defaultKeys });
  const at = offsetOf(h().getDoc(), FIG)!;
  h().debugWriteSelection({ lo: at, hi: at + 1 });
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", cancelable: true, bubbles: true }));
  const moved = offsetOf(h().getDoc(), FIG)!;
  expect([moved > at, h().selectionOffsets()]).toEqual([true, { from: moved, to: moved + 1 }]);
});

test("every helper is null for a block the document has deleted, and for a parent it has deleted", () => {
  start(paragraphThenList());
  const before = stateAt(1);
  const stale = before.block(ITEM_B)!;
  h().run(() => removeBlock(before, stale));
  const s = stateAt(1), a = s.block(ITEM_A)!;
  const d = h().getDoc();
  expect([
    removeBlock(s, stale), markText(s, stale, 0, 1, defaultMarks.bold), moveBlock(s, stale, undefined), moveBlock(s, a, stale),
    insertBlock(s, stale, defaultBlocks.paragraph), insertBlock(s, { block: stale, offset: 0 }, defaultBlocks.paragraph),
    insertBlock(s, a, defaultBlocks.paragraph, { parent: stale }), retype(s, stale, defaultBlocks.heading),
    setBlockAttr(s, stale, defaultBlocks["list-item"], "checked", true), islandAt(s, stale, 0) ?? null,
    join(s, stale), deleteText(s, stale, 0, 1), insertText(s, stale, 0, "x"),
  ]).toEqual(Array(13).fill(null));
  expect(h().getDoc()).toBe(d);
});

test("removeBlock is null where its text would join a block that holds none: a list's first item", () => {
  start(paragraphThenList());
  const s = stateAt(1);
  expect(removeBlock(s, s.block(ITEM_A)!)).toBeNull();
});

test("moveBlock is null into a block inside it named by id, as by handle", () => {
  start(paragraphThenList());
  const s = stateAt(1);
  expect(moveBlock(s, s.block(LIST)!, ITEM_A)).toBeNull();
});

test("markText is null for an end that is not a whole position", () => {
  start(paragraphThenList());
  const s = stateAt(1), a = s.block(ITEM_A)!;
  expect([markText(s, a, 0, 1.5, defaultMarks.bold), markText(s, a, 0, Number.NaN, defaultMarks.bold), markText(s, a, 0.5, 1, defaultMarks.bold)]).toEqual([null, null, null]);
});

test("values the schema would refuse are null: an attribute of the wrong type or undeclared, a mark value of the wrong type", () => {
  start(paragraphThenList());
  const s = stateAt(1), a = s.block(ITEM_A)!;
  expect([
    setBlockAttr(s, a, defaultBlocks["list-item"], "checked", "yes" as unknown as boolean),
    insertBlock(s, a, defaultBlocks["ordered-list"], { attrs: { start: "one" as unknown as number } }),
    insertBlock(s, a, defaultBlocks["ordered-list"], { attrs: { bogus: 1 } as never }),
    markText(s, a, 0, 1, defaultMarks.link, 7 as unknown as string),
  ]).toEqual([null, null, null, null]);
  expect(insertBlock(s, a, defaultBlocks["ordered-list"], { attrs: { start: 3 } })).not.toBeNull();
  // @ts-expect-error a definition that declares no attribute takes none
  expect(insertBlock(s, a, defaultBlocks.paragraph, { attrs: { bogus: 1 } })).toBeNull();
});

test("after: a selected island's offset follows the island", () => {
  const FIG = pid("f", 0);
  handle = mount(root, doc(marker(PARA, "paragraph"), text(pid("p", 1), "a"), figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph")), doc(marker(pid("cm", 0), "paragraph")))), {
    views: [...kit.views, ...builtinIslandsForTest], schema: testSchema,
  });
  const state = stateAt(2, 3);
  const next = state.after(insertText(state, state.block(PARA)!, 0, "xy")!.ops!);
  expect(next.selection.kind === "island" && [next.selection.offset, islandAt(next, next.selection.block, next.selection.offset)?.id]).toEqual([3, FIG]);
});
