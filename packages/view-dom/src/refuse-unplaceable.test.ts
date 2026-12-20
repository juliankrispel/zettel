// @vitest-environment jsdom
// An edit whose range the surface cannot place in the document is refused: cancelled and reported,
// like an inputType it does not model (Julian 2026-12-20, "Refuse unplaceable edits"). Before, the
// handler returned without cancelling, so the browser made the edit itself and the page and the
// document diverged. Found in WebKit and Firefox on the grouped page: their target ranges name a
// group element by child index ("(<div data-z-group>, 95)"), which maps to no block. Such a range
// is now set aside for the live selection, as when the browser gives none (Julian 2026-12-20,
// "Trust the live selection"); the edit is refused only when that cannot be placed either.
import { test, expect, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, type Run, type Skip } from "@zettel/model";
import { tableIsland, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { kit } from "@zettel/kit";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { probe } from "./testing.js";

let root: HTMLElement | undefined;
let handle: MountHandle | undefined;
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root?.remove();
});

const paragraphs = (n: number): Run[] => Array.from({ length: n }, (_, i) => [marker(pid("a", i * 10), "paragraph"), text(pid("a", i * 10 + 1), `p${i}`)]).flat();

// Types "x" with the caret at the end of "p3" and the browser's target range at (node, offset);
// with no node, the browser gives no target range. With no node, or `bare`, there is no live selection.
const typeAt = (node?: (root: HTMLElement) => Node, offset = 0, bare = false, inputType = "insertText") => {
  root = document.createElement("div");
  document.body.appendChild(root);
  const skips: Skip[] = [];
  handle = mount(root, doc(...paragraphs(5)), { groups: { size: 2 }, onSkip: (s) => skips.push(s) });
  probe(handle).debugWriteSelection({ lo: 12, hi: 12 });
  const at = node?.(root);
  if (at === undefined || bare) window.getSelection()!.removeAllRanges();
  const ranges = at === undefined ? [] : [{ startContainer: at, startOffset: offset, endContainer: at, endOffset: offset, collapsed: true }];
  const e = new InputEvent("beforeinput", { inputType, data: inputType === "insertText" ? "x" : null, cancelable: true, bubbles: true });
  Object.defineProperty(e, "getTargetRanges", { value: () => ranges });
  root.dispatchEvent(e);
  const blocks = [...root.querySelectorAll("[data-z]")].map((el) => el.textContent);
  return { cancelled: e.defaultPrevented, blocks, skips: skips.map((s) => s.code) };
};

// (group 1, child 1) read by index would be p3's start; the live selection is p3's end.
test("a target range on a group element gives way to the live selection", () => {
  expect(typeAt((r) => r.querySelectorAll("[data-z-group]")[1]!, 1)).toEqual({
    cancelled: true, blocks: ["p0", "p1", "p2", "p3x", "p4"], skips: [],
  });
});

test("a target range on a node outside every block gives way to the live selection", () => {
  expect(typeAt((r) => r, 0)).toEqual({ cancelled: true, blocks: ["p0", "p1", "p2", "p3x", "p4"], skips: [] });
});

// The selection is collapsed, so the span is the one character before it, as with no range at all.
test("a Backspace whose target range is on a group element deletes the character before the live caret", () => {
  expect(typeAt((r) => r.querySelectorAll("[data-z-group]")[1]!, 1, false, "deleteContentBackward")).toEqual({
    cancelled: true, blocks: ["p0", "p1", "p2", "p", "p4"], skips: [],
  });
});

test("a target range on a group element, with no live selection, is refused", () => {
  expect(typeAt((r) => r.querySelectorAll("[data-z-group]")[1]!, 1, true)).toEqual({
    cancelled: true, blocks: ["p0", "p1", "p2", "p3", "p4"], skips: ["unsupported-input"],
  });
});

test("an edit with no target range and no live selection is refused", () => {
  expect(typeAt()).toEqual({ cancelled: true, blocks: ["p0", "p1", "p2", "p3", "p4"], skips: ["unsupported-input"] });
});

// Holds on main.
test("a target range in a block's text still types there", () => {
  expect(typeAt((r) => r.querySelector('[data-z="a:30"]')!.firstChild!, 2)).toEqual({
    cancelled: true, blocks: ["p0", "p1", "p2", "p3x", "p4"], skips: [],
  });
});

// What the refusal must not reach. A table island: "top", then a 1x1 table whose cell holds "A".
const ISLAND = pid("t", 0), ROW0 = pid("r", 0), COL0 = pid("c", 0);
const atTable = (setup: (root: HTMLElement) => { target: HTMLElement; sel?: readonly [Node, number] }) => {
  root = document.createElement("div");
  document.body.appendChild(root);
  const skips: Skip[] = [];
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "A"));
  const start = doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "top"), marker(pid("p", 2), "paragraph"), tableIsland(ISLAND, [ROW0], [COL0], { [cellKey(ROW0, COL0)]: cell }));
  handle = mount(root, start, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema, onSkip: (s) => skips.push(s) });
  const { target, sel } = setup(root);
  const s = window.getSelection()!;
  s.removeAllRanges();
  if (sel) s.collapse(sel[0], sel[1]);
  const e = new InputEvent("beforeinput", { inputType: "insertText", data: "x", cancelable: true, bubbles: true });
  Object.defineProperty(e, "getTargetRanges", { value: () => [] });
  target.dispatchEvent(e);
  return { cancelled: e.defaultPrevented, skips: skips.map((k) => k.code), changed: materialize(handle.getDoc()) !== materialize(start) };
};
const td = (r: HTMLElement): HTMLElement => r.querySelector<HTMLElement>("[data-z-slot]")!;
const islandInput = (r: HTMLElement): HTMLInputElement => {
  const input = document.createElement("input");
  td(r).closest('[contenteditable="false"]')!.appendChild(input);
  return input;
};

// Both the cell's binding and the root's hear the event; it is one gesture, reported once.
test("an unplaceable edit in a table cell is refused once, not by each binding it bubbles through", () => {
  expect(atTable((r) => ({ target: td(r) }))).toEqual({ cancelled: true, skips: ["unsupported-input"], changed: false });
});

// An island's own form control edits itself, never the document: neither refused nor modelled.
test("typing in an island's own input, with no live selection, is left to the input", () => {
  expect(atTable((r) => ({ target: islandInput(r) }))).toEqual({ cancelled: false, skips: [], changed: false });
});

test("typing in an island's own input, with the selection in the island, is left to the input", () => {
  expect(atTable((r) => {
    const input = islandInput(r);
    return { target: input, sel: [input.parentElement!, 0] };
  })).toEqual({ cancelled: false, skips: [], changed: false });
});
