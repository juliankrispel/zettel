// @vitest-environment jsdom
// A triple-click selects the clicked block's text, so typing replaces that line and keeps the next
// (Julian 2026-12-20, 'Handle the triple-click'). Measured on main in the kitchen sink: Chromium and
// WebKit end a triple-click's selection at the start of the next block, so typing joined a paragraph
// to the heading after it ("QMarks") and a quote to the code block after it; in WebKit a cell's
// selection ran into the next cell and the edit was refused, and a caption's ran into "The end." and
// the letter landed there. jsdom makes no selection of its own on a click, so each case sets the
// selection the browser makes before the third mousedown.
import { test, expect } from "vitest";
import { applyOp, doc, marker, text, pid, type Doc, type Run } from "@zettel/model";
import { tableIsland, figureIsland, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { addMark, mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";

const r = pid("r", 0), c1 = pid("c", 1), c2 = pid("c", 2);
const cell = (m: string, s: string): Doc => doc(marker(pid(m, 0), "paragraph"), text(pid(`${m}x`, 0), s));
const table = (): Run => tableIsland(pid("t", 0), [r], [c1, c2], { [cellKey(r, c1)]: cell("ma", "left"), [cellKey(r, c2)]: cell("mb", "right") });
const figure = (): Run => figureIsland(pid("f", 0), cell("mm", "IMG"), cell("cm", "CAP"));
const para = (m: string, s: string): Run[] => [marker(pid(m, 0), "paragraph"), text(pid(`${m}x`, 0), s)];
// "Two lines" | "Marks" | table | figure | "The end."
const start = (): Doc => doc(...para("p0", "Two lines"), ...para("p1", "Marks"), marker(pid("pt", 0), "paragraph"), table(), marker(pid("pf", 0), "paragraph"), figure(), ...para("pe", "The end."));

const lines = (root: HTMLElement): string => [...root.children].map((el) => {
  const k = el.cloneNode(true) as HTMLElement;
  for (const i of k.querySelectorAll("[data-z-island]")) i.replaceWith(`{${i.closest("figure") ? "F" : "T"}}`);
  return k.textContent;
}).join(" | ");

// The browser's triple-click selection (from `from`'s text to the start of `to`), then a third
// mousedown on `from`'s text and a typed Q; the lines and the cells' and caption's text after.
const tripleClick = (pick: (root: HTMLElement) => { from: Element; to: Element }, d: Doc = start()) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, d, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const { from, to } = pick(root);
  window.getSelection()!.setBaseAndExtent(from.firstChild!, 0, to, 0);
  const down = new MouseEvent("mousedown", { detail: 3, button: 0, bubbles: true, cancelable: true });
  from.dispatchEvent(down);
  const e = new InputEvent("beforeinput", { inputType: "insertText", data: "Q", cancelable: true, bubbles: true });
  from.dispatchEvent(e);
  const got = {
    prevented: down.defaultPrevented,
    lines: lines(root),
    cells: [...root.querySelectorAll("td")].map((td) => td.textContent),
    caption: root.querySelector("figcaption")?.textContent,
    items: [...root.querySelectorAll("li")].map((li) => li.firstChild?.textContent),
    caret: h.activeSelection(),
  };
  h.destroy();
  root.remove();
  return got;
};
// The element whose first child is the text `s`.
const block = (root: HTMLElement, s: string): Element => [...root.querySelectorAll("*")].find((el) => el.firstChild?.nodeType === Node.TEXT_NODE && el.firstChild.textContent === s)!;

test("a triple-click on a paragraph, then typing, replaces the paragraph and keeps the next", () => {
  const got = tripleClick((root) => ({ from: block(root, "Two lines"), to: block(root, "Marks") }));
  expect(got.lines).toBe("Q | Marks | {T} | {F} | The end.");
  expect(got.prevented).toBe(true);
  expect(got.caret).toEqual({ from: 2, to: 2, path: [] });
});

test("a triple-click in a cell, then typing, replaces the cell's text and keeps the next cell", () => {
  const got = tripleClick((root) => ({ from: block(root, "left"), to: block(root, "right") }));
  expect(got.cells).toEqual(["Q", "right"]);
  expect([got.caret?.from, got.caret?.to, got.caret?.path.length !== 0]).toEqual([2, 2, true]);
  expect(got.lines).toBe("Two lines | Marks | {T} | {F} | The end.");
});

test("a triple-click in a figure's caption, then typing, replaces the caption and keeps the next line", () => {
  const got = tripleClick((root) => ({ from: block(root, "CAP"), to: block(root, "The end.") }));
  expect(got.caption).toBe("Q");
  expect([got.caret?.from, got.caret?.to, got.caret?.path.length !== 0]).toEqual([2, 2, true]);
  expect(got.lines).toBe("Two lines | Marks | {T} | {F} | The end.");
});

test("a triple-click on a list item, then typing, replaces its own text and keeps its nested item", () => {
  const L = pid("l", 0), A = pid("a", 0), L2 = pid("l", 1);
  const list = doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(pid("a", 1), "ab"),
    marker(L2, "list", {}, A),
    marker(pid("c", 0), "list-item", {}, L2), text(pid("c", 1), "c"),
    ...para("pe", "after"),
  );
  const got = tripleClick((root) => ({ from: block(root, "ab"), to: block(root, "c") }), list);
  expect(got.items).toEqual(["Q", "c"]);
  expect(got.lines).toBe("Qc | after");
  expect(got.caret).toEqual({ from: 3, to: 3, path: [] });
});

test("a triple-click on what a view drew (a todo's checkbox) is left to the browser", () => {
  const L = pid("l", 0);
  const root = document.body.appendChild(document.createElement("div"));
  const base = doc(marker(L, "list"), marker(pid("a", 0), "list-item", {}, L), text(pid("a", 1), "todo"));
  const h = mount(root, applyOp(base, addMark(base, 1, 2, "checked", pid("m", 0), false)), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const box = root.querySelector("input[type=checkbox]")!;
  const down = new MouseEvent("mousedown", { detail: 3, button: 0, bubbles: true, cancelable: true });
  box.dispatchEvent(down);
  const prevented = down.defaultPrevented;
  h.destroy();
  root.remove();
  expect(prevented).toBe(false);
});

test("a triple-click in a block holding line breaks (a code block's lines) is left to the browser", () => {
  const root = document.body.appendChild(document.createElement("div"));
  const h = mount(root, doc(marker(pid("k", 0), "code"), text(pid("k", 1), "one\ntwo"), ...para("pe", "after")), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const down = new MouseEvent("mousedown", { detail: 3, button: 0, bubbles: true, cancelable: true });
  block(root, "one\ntwo").dispatchEvent(down);
  const prevented = down.defaultPrevented;
  h.destroy();
  root.remove();
  expect(prevented).toBe(false);
});
