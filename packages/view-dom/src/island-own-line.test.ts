// @vitest-environment jsdom
// An island owns its line (Julian 2026-12-19, 'Block joins, split inserts'): text never comes to
// share a block with an island. Typed or pasted text beside one starts a line of its own; a
// Backspace or Delete across an island line's edge moves the caret, or selects the island it moves
// into, and joins nothing; a range delete stops at an island's line. Found in the kitchen sink,
// where typing after a pasted table joined its paragraph, and a delete up to a table's line folded
// the table into the blockquote before it.
import { test, expect } from "vitest";
import { attributesAt, doc, marker, text, pid, type Doc, type PositionId, type Run } from "@zettel/model";
import { tableIsland, figureIsland, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { mount } from "@zettel/test-islands/bound";
import { kit, marks } from "@zettel/kit";
import { toggleMark } from "./commands.js";

const T = pid("t", 0);
const row = pid("r", 0), col = pid("c", 0);
const P0 = pid("p", 0), P1 = pid("p", 1), P2 = pid("p", 2);
const withTable = (): Doc => doc(
  marker(P0, "paragraph"), text(pid("a", 0), "Before"),
  marker(P1, "paragraph"), tableIsland(T, [row], [col], { [cellKey(row, col)]: doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "cell")) }),
  marker(P2, "paragraph"), text(pid("b", 0), "After"),
);
const withFigure = (): Doc => doc(
  marker(P0, "paragraph"), text(pid("a", 0), "Before"),
  marker(P1, "paragraph"), figureIsland(pid("f", 0), doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG")), doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP"))),
  marker(P2, "paragraph"), text(pid("b", 0), "After"),
);

// Each top-level line as its tag and text, an island as {I}.
const lines = (root: HTMLElement): string => [...root.children].map((el) => {
  const c = el.cloneNode(true) as HTMLElement;
  for (const i of c.querySelectorAll("[data-z-island]")) i.replaceWith("{I}");
  return `${el.tagName.toLowerCase()} ${c.textContent}`;
}).join(" | ");

type Point = { block: PositionId; offset: number };
type Sel = { anchor: Point; focus: Point };
const at = (block: PositionId, offset: number): Sel => ({ anchor: { block, offset }, focus: { block, offset } });
const span = (a: PositionId, ao: number, b: PositionId, bo: number): Sel => ({ anchor: { block: a, offset: ao }, focus: { block: b, offset: bo } });

// Runs `act` from `sel`; returns the lines after, where the selection is (its line's index among
// the top-level lines, and its offset, or "island"), and whether undo and redo each land where they should.
const edit = (start: Doc, sel: Sel, act: (root: HTMLElement, h: ReturnType<typeof mount>) => void) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, start, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const before = lines(root);
  h.select(sel);
  act(root, h);
  const after = lines(root);
  const s = h.state()?.selection;
  const lineOf = (id: PositionId): number => [...root.children].findIndex((el) => el.getAttribute("data-z") === `${id.peer}:${id.counter}`);
  const caret = s === undefined ? "none" : s.kind === "island" ? "island" : s.kind === "cursor" ? `line ${lineOf(s.block.id)} @${s.offset}` : "range";
  h.undo();
  const undone = lines(root) === before;
  h.redo();
  const redone = lines(root) === after;
  h.destroy();
  root.remove();
  return { after, caret, undone, redone };
};
const input = (inputType: string, data?: string) => (root: HTMLElement) => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType, data: data ?? null, cancelable: true, bubbles: true }));
};
const type = (s: string) => input("insertText", s);
const backspace = input("deleteContentBackward");
const del = input("deleteContentForward");

test("typing after the island starts a line of its own after it", () => {
  expect(edit(withTable(), at(P1, 1), type("X"))).toEqual({ after: "p Before | p {I} | p X | p After", caret: "line 2 @1", undone: true, redone: true });
});

test("typing before the island keeps the text in its block and moves the island to a line of its own", () => {
  expect(edit(withTable(), at(P1, 0), type("X"))).toEqual({ after: "p Before | p X | p {I} | p After", caret: "line 1 @1", undone: true, redone: true });
});

test("text put in through the handle after the island lands on a line of its own too", () => {
  expect(edit(withTable(), at(P1, 1), (_r, h) => h.insertText("Z"))).toEqual({ after: "p Before | p {I} | p Z | p After", caret: "line 2 @1", undone: true, redone: true });
});

test("a figure owns its line as a table does", () => {
  expect(edit(withFigure(), at(P1, 1), type("X")).after).toBe("p Before | p {I} | p X | p After");
});

test("Backspace at the start of the line after the island selects the island and joins nothing", () => {
  expect(edit(withTable(), at(P2, 0), backspace)).toMatchObject({ after: "p Before | p {I} | p After", caret: "island" });
});

// WebKit's target range for that Backspace starts inside the figure's caption, at its text's end,
// and ends at the start of the line after, where the caret is (measured in the kitchen sink,
// Julian 2026-12-21, 'WebKit figure Backspace'): WebKit kept the figure and typing went before "The end.".
const textOf = (root: HTMLElement, s: string): Text => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent === s) return walker.currentNode as Text;
  throw new Error(`no text ${s}`);
};
const backspaceFrom = (start: (root: HTMLElement) => [Node, number]) => (root: HTMLElement) => {
  const [node, offset] = start(root);
  const end = textOf(root, "After");
  const e = new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true });
  Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: node, startOffset: offset, endContainer: end, endOffset: 0, collapsed: false }] });
  root.dispatchEvent(e);
};

test.fails("Backspace at the start of the line after a figure, with WebKit's target range from the caption's end, selects the figure", () => {
  expect(edit(withFigure(), at(P2, 0), backspaceFrom((r) => [textOf(r, "CAP"), 3]))).toMatchObject({ after: "p Before | p {I} | p After", caret: "island" });
});

test("Delete at the end of the line before the island selects the island and joins nothing", () => {
  expect(edit(withTable(), at(P0, 6), del)).toMatchObject({ after: "p Before | p {I} | p After", caret: "island" });
});

test("Backspace before the island moves the caret to the end of the line before and joins nothing", () => {
  expect(edit(withTable(), at(P1, 0), backspace)).toMatchObject({ after: "p Before | p {I} | p After", caret: "line 0 @6" });
});

test("Delete after the island moves the caret to the start of the line after and joins nothing", () => {
  expect(edit(withTable(), at(P1, 1), del)).toMatchObject({ after: "p Before | p {I} | p After", caret: "line 2 @0" });
});

test("a range from the line before up to the island's line deletes only within the line before", () => {
  expect(edit(withTable(), span(P0, 3, P1, 0), backspace)).toEqual({ after: "p Bef | p {I} | p After", caret: "line 0 @3", undone: true, redone: true });
});

test("a range from after the island into the line after deletes only within the line after", () => {
  expect(edit(withTable(), span(P1, 1, P2, 2), backspace)).toEqual({ after: "p Before | p {I} | p ter", caret: "line 2 @0", undone: true, redone: true });
});

test("typing over a range that ends at the island's line keeps the island's line", () => {
  expect(edit(withTable(), span(P0, 3, P1, 0), type("Y"))).toEqual({ after: "p BefY | p {I} | p After", caret: "line 0 @4", undone: true, redone: true });
});

test("a range over the whole island still deletes it and joins its neighbours", () => {
  expect(edit(withTable(), span(P0, 3, P2, 2), backspace)).toEqual({ after: "p Befter", caret: "line 0 @3", undone: true, redone: true });
});

test("Enter on either side of the island adds an empty line there", () => {
  expect(edit(withTable(), at(P1, 1), input("insertParagraph")).after).toBe("p Before | p {I} | p  | p After");
  expect(edit(withTable(), at(P1, 0), input("insertParagraph")).after).toBe("p Before | p  | p {I} | p After");
});

test("a range from after the island across two lines below keeps only the island line's own end", () => {
  const more = (): Doc => doc(...withTable().store.runs(), marker(pid("p", 3), "paragraph"), text(pid("c", 0), "More"));
  expect(edit(more(), span(P1, 1, pid("p", 3), 2), backspace)).toEqual({ after: "p Before | p {I} | p re", caret: "line 2 @0", undone: true, redone: true });
});

// The table fixture's runs from `from` up to `to`: Before's marker and text, the island's marker
// and the island, After's marker and text.
const tableRuns = (from: number, to?: number): Run[] => [...withTable().store.runs()].slice(from, to);

// The rule is about what stands next to the island, not what shares its block.
const mixed = (): Doc => doc(
  marker(P0, "paragraph"), text(pid("a", 0), "Before"),
  marker(P1, "paragraph"), text(pid("y", 0), "ab"), tableIsland(T, [row], [col], { [cellKey(row, col)]: doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "cell")) }), text(pid("z", 0), "cd"),
  marker(P2, "paragraph"), text(pid("b", 0), "After"),
);

test("a line that already holds text beside its island is left as it is", () => {
  expect(edit(mixed(), at(P1, 1), type("X")).after).toBe("p Before | p aXb{I}cd | p After");
  expect(edit(mixed(), at(P1, 2), type("X")).after).toBe("p Before | p abX{I}cd | p After");
  expect(edit(mixed(), at(P2, 0), backspace).after).toBe("p Before | p ab{I}cdAfter");
});

test("an empty line beside the island can still be deleted", () => {
  const E = pid("e", 0);
  const above = (): Doc => doc(marker(P0, "paragraph"), text(pid("a", 0), "Before"), marker(E, "paragraph"), ...tableRuns(2));
  expect(edit(above(), at(E, 0), del)).toEqual({ after: "p Before | p {I} | p After", caret: "line 1 @0", undone: true, redone: true });
  const below = (): Doc => doc(...tableRuns(0, 4), marker(E, "paragraph"), ...tableRuns(4));
  expect(edit(below(), at(E, 0), backspace).after).toBe("p Before | p {I} | p After");
});

test("two characters typed after the island undo as one", () => {
  expect(edit(withTable(), at(P1, 1), (r) => { type("X")(r); type("Y")(r); })).toEqual({ after: "p Before | p {I} | p XY | p After", caret: "line 2 @2", undone: true, redone: true });
});

test("bold armed before typing after the island marks the typed text only, not the line it opens", () => {
  // "Before" 0..6, the island's line 7, the island 8, the new line 9, "X" 10.
  let bold: (boolean | undefined)[] = [];
  edit(withTable(), at(P1, 1), (r, h) => {
    h.run(toggleMark(marks.bold));
    type("X")(r);
    bold = [9, 10].map((o) => attributesAt(h.getDoc(), o).bold as boolean | undefined);
  });
  expect(bold).toEqual([undefined, true]);
});

const paste = (plain: string, html: string) => (root: HTMLElement) => {
  const e = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(e, "dataTransfer", { value: { getData: (t: string) => t === "text/plain" ? plain : t === "text/html" ? html : "" } });
  root.dispatchEvent(e);
};

test("pasting after the island lands on a line of its own: plain text, lines, and inline HTML", () => {
  expect(edit(withTable(), at(P1, 1), paste("one", ""))).toEqual({ after: "p Before | p {I} | p one | p After", caret: "line 2 @3", undone: true, redone: true });
  expect(edit(withTable(), at(P1, 1), paste("one\ntwo", "")).after).toBe("p Before | p {I} | p one | p two | p After");
  expect(edit(withTable(), at(P1, 1), paste("one", "<b>one</b>"))).toEqual({ after: "p Before | p {I} | p one | p After", caret: "line 2 @3", undone: true, redone: true });
  expect(edit(withTable(), at(P1, 0), paste("one", "<b>one</b>"))).toEqual({ after: "p Before | p one | p {I} | p After", caret: "line 1 @3", undone: true, redone: true });
});

// A key as the browser sends it: keydown, which the kit's commands may claim, then its beforeinput.
const key = (k: string, inputType: string) => (root: HTMLElement) => {
  const down = new KeyboardEvent("keydown", { key: k, cancelable: true, bubbles: true });
  root.dispatchEvent(down);
  if (!down.defaultPrevented) input(inputType)(root);
};

test("the kit's joins bring no island into a list item or a details", () => {
  const L = pid("l", 0), I = pid("i", 0), D = pid("d", 0), N = pid("n", 0);
  const list = (): Doc => doc(marker(L, "list"), marker(I, "list-item", {}, L), text(pid("it", 0), "Item"), ...tableRuns(2));
  expect(edit(list(), at(I, 4), key("Delete", "deleteContentForward"))).toMatchObject({ after: "ul Item | p {I} | p After", caret: "island" });
  const details = (): Doc => doc(marker(D, "details"), text(pid("s", 0), "Sum"), marker(N, "paragraph", {}, D), text(pid("in", 0), "Inside"), ...tableRuns(2));
  expect(edit(details(), at(P1, 0), key("Backspace", "deleteContentBackward")).after).toBe("details SumInside | p {I} | p After");
  const items = (): Doc => doc(marker(L, "list"), marker(I, "list-item", {}, L), text(pid("it", 0), "Item"), marker(N, "list-item", {}, L), ...tableRuns(3, 4), marker(P2, "paragraph"), text(pid("b", 0), "After"));
  expect(edit(items(), at(N, 0), key("Backspace", "deleteContentBackward"))).toMatchObject({ after: "ul Item{I} | p After", caret: "line -1 @4" });
});
