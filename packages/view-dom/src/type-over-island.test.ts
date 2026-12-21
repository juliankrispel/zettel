// @vitest-environment jsdom
// Typing over a selected island replaces the island and nothing else (Julian 2026-12-19, 'Selection
// wins'). Found in Chromium on the kitchen sink: with the figure selected, typing X gave
// "{table} | XThe end.", since Chromium widens the target range of an edit over a selection
// around an island out to the end of the line before and the start of the line after, and the
// editor took that range as given. jsdom has no getTargetRanges, so each case hands the event the
// range Chromium reports, and checks the result equals the one the selection's own range gives.
import { test, expect } from "vitest";
import { doc, marker, text, pid, type Doc, type Run } from "@zettel/model";
import { tableIsland, figureIsland, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";
import { probe } from "./testing.js";

const r = pid("r", 0), c = pid("c", 0);
const table = (): Run => tableIsland(pid("t", 0), [r], [c], { [cellKey(r, c)]: doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "cell")) });
const figure = (): Run => figureIsland(pid("f", 0), doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG")), doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP")));
const end = (): Run[] => [marker(pid("pe", 0), "paragraph"), text(pid("e", 0), "The end.")];
// "Before" 0..6 | figure line 7, figure 8 | The end. line 9.
const textThenFigure = (): Doc => doc(marker(pid("p0", 0), "paragraph"), text(pid("a", 0), "Before"), marker(pid("pf", 0), "paragraph"), figure(), ...end());
// table line 0, table 1 | figure line 2, figure 3 | The end. line 4.
const tableThenFigure = (): Doc => doc(marker(pid("p0", 0), "paragraph"), table(), marker(pid("pf", 0), "paragraph"), figure(), ...end());
// "Before" 0..6 | figure line 7, figure 8 | table line 9, table 10 | The end. line 11.
const twoIslands = (): Doc => doc(marker(pid("p0", 0), "paragraph"), text(pid("a", 0), "Before"), marker(pid("pf", 0), "paragraph"), figure(), marker(pid("pt", 0), "paragraph"), table(), ...end());

const lines = (root: HTMLElement): string => [...root.children].map((el) => {
  const c = el.cloneNode(true) as HTMLElement;
  for (const i of c.querySelectorAll("[data-z-island]")) i.replaceWith(`{${i.closest("figure") ? "F" : "T"}}`);
  return c.textContent;
}).join(" | ");

type Range = { startContainer: Node; startOffset: number; endContainer: Node; endOffset: number; collapsed: boolean };
// Selects [lo, hi), then sends `inputType` with the target range `widen` makes from the selection's
// own (the selection's when absent; none when it gives null), at `fireAt` (the editor when absent);
// the lines after, the caret, and whether undo and redo land.
const edit = (start: Doc, lo: number, hi: number, inputType: string, data: string | null, widen?: (root: HTMLElement, own: Range) => Range | null, fireAt?: (root: HTMLElement) => Element) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, start, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const before = lines(root);
  probe(h).debugWriteSelection({ lo, hi });
  const s = window.getSelection()!.getRangeAt(0);
  const own: Range = { startContainer: s.startContainer, startOffset: s.startOffset, endContainer: s.endContainer, endOffset: s.endOffset, collapsed: false };
  const range = widen ? widen(root, own) : own;
  const e = new InputEvent("beforeinput", { inputType, data, cancelable: true, bubbles: true });
  Object.defineProperty(e, "getTargetRanges", { value: () => range === null ? [] : [range] });
  if (inputType === "insertFromPaste") Object.defineProperty(e, "dataTransfer", { value: { getData: (t: string) => t === "text/plain" ? "P" : "" } });
  (fireAt?.(root) ?? root).dispatchEvent(e);
  const after = lines(root);
  const caret = h.selectionOffsets();
  h.undo();
  const undone = lines(root) === before;
  h.redo();
  const redone = lines(root) === after;
  h.destroy();
  root.remove();
  return { after, caret, undone, redone };
};
// Chromium's range: from the end of the line before the selection to the start of the line after it.
const chromium = (root: HTMLElement, own: Range): Range => {
  const line = (n: Node) => [...root.children].find((p) => p.contains(n))!;
  const first = line(own.startContainer).previousElementSibling!, last = line(own.endContainer).nextElementSibling!;
  return { startContainer: first, startOffset: first.childNodes.length, endContainer: last, endOffset: 0, collapsed: false };
};

test("typing over a selected figure after a table's line replaces the figure only", () => {
  const got = edit(tableThenFigure(), 3, 4, "insertText", "X", chromium);
  expect(got).toEqual(edit(tableThenFigure(), 3, 4, "insertText", "X"));
  expect(got.after).toBe("{T} | X | The end.");
});

test("typing over a selected figure after a line of text replaces the figure only", () => {
  const got = edit(textThenFigure(), 8, 9, "insertText", "X", chromium);
  expect(got).toEqual(edit(textThenFigure(), 8, 9, "insertText", "X"));
  expect(got.after).toBe("Before | X | The end.");
});

// The Backspace and Delete keys on a selected island are taken at keydown (commitAtomicDelete) and
// never reach beforeinput; these two cases cover a delete that arrives as beforeinput alone.
test("Backspace on a selected figure deletes the figure only", () => {
  const got = edit(textThenFigure(), 8, 9, "deleteContentBackward", null, chromium);
  expect(got).toEqual(edit(textThenFigure(), 8, 9, "deleteContentBackward", null));
  expect(got.after).toBe("Before |  | The end.");
});

test("pasting over a selected figure replaces the figure only", () => {
  const got = edit(textThenFigure(), 8, 9, "insertFromPaste", null, chromium);
  expect(got).toEqual(edit(textThenFigure(), 8, 9, "insertFromPaste", null));
  expect(got.after).toBe("Before | P | The end.");
});

test("typing over two islands selected together keeps the lines either side", () => {
  const got = edit(twoIslands(), 8, 11, "insertText", "X", chromium);
  expect(got).toEqual(edit(twoIslands(), 8, 11, "insertText", "X"));
  expect(got.after).toBe("Before | X | The end.");
});

test("a target range wider than the selection by text, not line breaks, is used as given", () => {
  // "Before": the selection is "for"; the range takes the "e" after it too, as a smart delete may.
  const got = edit(textThenFigure(), 3, 6, "deleteContentBackward", null, (_root, own) => ({ ...own, endOffset: own.endOffset + 1 }));
  expect(got.after).toBe("Be | {F} | The end.");
  // The "e" before it, the other side.
  expect(edit(textThenFigure(), 3, 6, "deleteContentBackward", null, (_root, own) => ({ ...own, startOffset: own.startOffset - 1 })).after).toBe("Be | {F} | The end.");
});

test("Backspace at the start of a line still joins it: a caret is not a selection to narrow to", () => {
  // Two lines of text, the caret at the start of the second; the range Chromium gives runs from the
  // end of the first. The live selection is the caret, inside that range, with a line break beside.
  const lines2 = (): Doc => doc(marker(pid("p0", 0), "paragraph"), text(pid("a", 0), "Before"), ...end());
  const got = edit(lines2(), 7, 7, "deleteContentBackward", null, (root) => ({ startContainer: root.children[0]!.firstChild!, startOffset: 6, endContainer: root.children[1]!, endOffset: 0, collapsed: false }));
  expect(got).toMatchObject({ after: "BeforeThe end.", undone: true, redone: true });
});

test("Delete on a selected figure deletes the figure only", () => {
  const got = edit(textThenFigure(), 8, 9, "deleteContentForward", null, chromium);
  expect(got).toEqual(edit(textThenFigure(), 8, 9, "deleteContentForward", null));
  expect(got.after).toBe("Before |  | The end.");
});

// A click on a figure's media selects the figure, and Chromium then reports the keystroke's range
// as a point at the end of the line before (measured 2026-12-20: "Outer text"@10 with the figure
// selected), so the letter went there and the figure stayed; Firefox reports the selection and
// replaces it (Julian 2026-12-20, 'Replace the figure'). Only a line break lies between the point
// and the selection, so the selection is the span, as it is for Chromium's widened range.
const pointBefore = (root: HTMLElement, own: Range): Range => {
  const prev = [...root.children].find((p) => p.contains(own.startContainer))!.previousElementSibling!;
  const at = prev.lastChild!.nodeType === Node.TEXT_NODE ? prev.lastChild! : prev;
  const offset = at === prev ? prev.childNodes.length : at.textContent!.length;
  return { startContainer: at, startOffset: offset, endContainer: at, endOffset: offset, collapsed: true };
};

test("typing over a figure selected by a click, with Chromium's point at the end of the line before, replaces the figure", () => {
  const got = edit(textThenFigure(), 8, 9, "insertText", "X", pointBefore);
  expect(got).toEqual(edit(textThenFigure(), 8, 9, "insertText", "X"));
  expect(got.after).toBe("Before | X | The end.");
});

test("the same after a table's line replaces the figure", () => {
  const got = edit(tableThenFigure(), 3, 4, "insertText", "X", pointBefore);
  expect(got).toEqual(edit(tableThenFigure(), 3, 4, "insertText", "X"));
  expect(got.after).toBe("{T} | X | The end.");
});

test("a point at a text selection's start types over the selection", () => {
  // "Before": the selection is "for"; the point is just before it.
  const got = edit(textThenFigure(), 3, 6, "insertText", "X", (_root, own) => ({ ...own, endContainer: own.startContainer, endOffset: own.startOffset, collapsed: true }));
  expect(got.after).toBe("BeXe | {F} | The end.");
});

test("a point with text between it and the selection is used as given", () => {
  // "Before": the selection is "for"; the point is after the "B".
  const got = edit(textThenFigure(), 3, 6, "insertText", "X", (_root, own) => ({ startContainer: own.startContainer, startOffset: 1, endContainer: own.startContainer, endOffset: 1, collapsed: true }));
  expect(got.after).toBe("BXefore | {F} | The end.");
});

// Firefox and WebKit let a mouse drag carry a selection from text into a table's cell (measured
// 2026-12-20: "Outer"@1 to "A0"@2), and an edit over it took everything from the text to the
// document's end, the table with it. Typing stops at the table (Julian 2026-12-20): the text the
// selection holds is replaced, the table and its line are kept. Each case sets the live selection
// and the target range to that shape.
// "Before" 1..6 | table line 7, table 8 | "The end." 10..17.
const textThenTable = (): Doc => doc(marker(pid("p0", 0), "paragraph"), text(pid("a", 0), "Before"), marker(pid("pt", 0), "paragraph"), table(), ...end());
const cellText = (root: HTMLElement): Node => root.querySelector("[data-z-slot] p")!.firstChild!;
const textOf = (root: HTMLElement, line: number): Node => root.children[line]!.firstChild!;
const across = (a: (root: HTMLElement) => [Node, number], b: (root: HTMLElement) => [Node, number]) => (root: HTMLElement): Range => {
  const [startContainer, startOffset] = a(root), [endContainer, endOffset] = b(root);
  window.getSelection()!.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
  return { startContainer, startOffset, endContainer, endOffset, collapsed: false };
};
const intoCell = across((root) => [textOf(root, 0), 1], (root) => [cellText(root), 2]);
const outOfCell = across((root) => [cellText(root), 2], (root) => [textOf(root, 2), 3]);

test("typing over a selection from text into a cell replaces the text and stops at the table", () => {
  expect(edit(textThenTable(), 2, 7, "insertText", "X", intoCell)).toMatchObject({ after: "BX | {T} | The end.", caret: { from: 3, to: 3 }, undone: true, redone: true });
});

test("Backspace over a selection from text into a cell deletes the text and stops at the table", () => {
  expect(edit(textThenTable(), 2, 7, "deleteContentBackward", null, intoCell)).toMatchObject({ after: "B | {T} | The end.", caret: { from: 2, to: 2 }, undone: true, redone: true });
});

test("typing over a selection from a cell into the text after the table starts after the table", () => {
  expect(edit(textThenTable(), 10, 13, "insertText", "X", outOfCell)).toMatchObject({ after: "Before | {T} | X end.", caret: { from: 11, to: 11 }, undone: true, redone: true });
});

test("typing over a selection from one cell into another changes nothing", () => {
  const c1 = pid("c", 1);
  const twoCells = tableIsland(pid("t", 0), [r], [c, c1], {
    [cellKey(r, c)]: doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "left")),
    [cellKey(r, c1)]: doc(marker(pid("m", 1), "paragraph"), text(pid("x", 1), "right")),
  });
  const cells = (root: HTMLElement): Node[] => [...root.querySelectorAll("[data-z-slot] p")].map((p) => p.firstChild!);
  const start = doc(marker(pid("p0", 0), "paragraph"), text(pid("a", 0), "Before"), marker(pid("pt", 0), "paragraph"), twoCells, ...end());
  expect(edit(start, 2, 7, "insertText", "X", across((root) => [cells(root)[0]!, 2], (root) => [cells(root)[1]!, 2])).after).toBe("Before | {T} | The end.");
});

// The point stopped at the island steps over the island's own line break only, never past the
// other point: a selection from an empty line into a cell types into that line, one across an
// empty line takes the empty line, and one from a table's cell into the next table's is refused.
const slotText = (root: HTMLElement, k: number): Node => [...root.querySelectorAll("[data-z-slot] p")].at(k)!.firstChild!;
const emptyLine = (root: HTMLElement): Node => root.children[1]!;

test("typing over a selection from an empty line into a cell types into the empty line", () => {
  const start = doc(marker(pid("p0", 0), "paragraph"), text(pid("a", 0), "Before"), marker(pid("pe0", 0), "paragraph"), marker(pid("pt", 0), "paragraph"), table(), ...end());
  expect(edit(start, 8, 8, "insertText", "X", across((root) => [emptyLine(root), 0], (root) => [slotText(root, 0), 2]))).toMatchObject({ after: "Before | X | {T} | The end.", caret: { from: 9, to: 9 } });
});

test("typing over a selection from text across an empty line into a cell takes the empty line", () => {
  const start = doc(marker(pid("p0", 0), "paragraph"), text(pid("a", 0), "Before"), marker(pid("pe0", 0), "paragraph"), marker(pid("pt", 0), "paragraph"), table(), ...end());
  expect(edit(start, 2, 8, "insertText", "X", across((root) => [textOf(root, 0), 1], (root) => [slotText(root, 0), 2]))).toMatchObject({ after: "BX | {T} | The end.", caret: { from: 3, to: 3 } });
});

test("typing over a selection from one table's cell into the next table's changes nothing", () => {
  const second = tableIsland(pid("t", 1), [pid("r", 1)], [pid("c", 1)], { [cellKey(pid("r", 1), pid("c", 1))]: doc(marker(pid("m", 1), "paragraph"), text(pid("x", 1), "two")) });
  const start = doc(marker(pid("p0", 0), "paragraph"), table(), marker(pid("p1", 0), "paragraph"), second, ...end());
  expect(edit(start, 5, 5, "insertText", "X", across((root) => [slotText(root, 0), 2], (root) => [slotText(root, 1), 2])).after).toBe("{T} | {T} | The end.");
});

const intoCaption = across((root) => [textOf(root, 0), 1], (root) => [slotText(root, -1), 2]);
test("typing over a selection from text into a figure's caption stops at the figure", () => {
  expect(edit(textThenFigure(), 2, 7, "insertText", "X", intoCaption)).toMatchObject({ after: "BX | {F} | The end.", caret: { from: 3, to: 3 }, undone: true, redone: true });
});

// The same drag as each engine sends it (measured in the kitchen sink, Julian 2026-12-21, 'Pin
// text-into-slot ranges'): Firefox gives no target range, so the live selection is read; WebKit
// fires at the caption the drag ended in, which leaves the edit to the editor's own binding.
test("Backspace over a selection from text into a caption, with no target range as Firefox sends it, stops at the figure", () => {
  expect(edit(textThenFigure(), 2, 7, "deleteContentBackward", null, (root) => { intoCaption(root); return null; })).toMatchObject({ after: "B | {F} | The end.", undone: true, redone: true });
});

test("typing over a selection from text into a caption, fired at the caption as WebKit does, stops at the figure", () => {
  expect(edit(textThenFigure(), 2, 7, "insertText", "X", intoCaption, (root) => slotText(root, -1).parentElement!.closest('[contenteditable="true"]')!)).toMatchObject({ after: "BX | {F} | The end.", undone: true, redone: true });
});
