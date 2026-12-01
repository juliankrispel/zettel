// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  attributesAt, createSchema, defaultDefinitions, defaultMarks, defineBlock, defineMark, doc, docAtPath, marker, materialize, pid, text,
  type Doc, type Skip,
} from "@zettel/model";
import { builtinIslandsForTest, cellKey, figureIsland, tableIsland, testSchema } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";
import { defaultViews } from "./default-views.js";
import { view } from "./islands/island-view.js";
import { keymap, setMark, toggleMark, type Command, type EditorState, type Keymap } from "./commands.js";
import { defaultKeys } from "./default-keys.js";

const highlight = view(defineMark("highlight", { expands: true }), () => document.createElement("mark"));
const schema = createSchema({ name: "keys", version: 1, textBlock: "paragraph", use: [defaultDefinitions, highlight.definition] });
const views = [...defaultViews, highlight];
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

test("un-toggling a mark at a caret inside marked text does not un-mark the typed character (today's limit)", async () => {
  start(oneBlock("hello"));
  select(0, 5);
  press("b");
  await tick();
  select(2);
  press("b");
  expect(h().activeMarks()).toEqual({});

  await tick();
  input("insertText", "x");
  expect(materialize(h().getDoc())).toBe(" hexllo");
  expect(marksAt(3)["bold"]).toBe(true);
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
    views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema,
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
    views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema,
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

test("a command returning {} claims the key: prevented, no commit, no undo entry", () => {
  start(oneBlock("hello"), { keys: [keymap({ "Mod-b": [() => ({})] }), ...defaultKeys] });
  select(0, 5);
  let commits = 0;
  h().onCommit(() => { commits++; });
  const before = h().getDoc();
  expect(press("b").defaultPrevented).toBe(true);
  h().undo();
  expect(commits).toBe(0);
  expect(h().getDoc()).toBe(before);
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

test("handle.toggleMark and handle.link change nothing and report nothing for a mark the schema does not declare", () => {
  const skips: Skip[] = [];
  const bare = createSchema({ name: "bare", version: 1, textBlock: "paragraph", use: [defineBlock("paragraph")] });
  start(oneBlock("hello"), { schema: bare, views: [], onSkip: (s) => skips.push(s) });
  select(0, 5);
  const before = h().getDoc();
  h().toggleMark("italic");
  h().link("https://x");
  expect(h().getDoc()).toBe(before);
  expect(skips).toEqual([]);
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
