// @vitest-environment jsdom
// An island owns its line (Julian 2026-12-19, 'Block joins, split inserts'): text never comes to
// share a block with an island. Typed or pasted text beside one starts a line of its own; a
// Backspace or Delete across an island line's edge moves the caret, or selects the island it moves
// into, and joins nothing; a range delete stops at an island's line. Found in the kitchen sink,
// where typing after a pasted table joined its paragraph, and a delete up to a table's line folded
// the table into the blockquote before it.
import { test, expect } from "vitest";
import { doc, marker, text, pid, type Doc, type PositionId } from "@zettel/model";
import { tableIsland, figureIsland, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";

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
