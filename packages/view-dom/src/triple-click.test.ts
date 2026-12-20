// @vitest-environment jsdom
// A triple-click selects the clicked block's text, so typing replaces that line and keeps the next
// (Julian 2026-12-20, 'Handle the triple-click'). Measured on main in the kitchen sink: Chromium and
// WebKit end a triple-click's selection at the start of the next block, so typing joined a paragraph
// to the heading after it ("QMarks") and a quote to the code block after it; in WebKit a cell's
// selection ran into the next cell and the edit was refused, and a caption's ran into "The end." and
// the letter landed there. jsdom makes no selection of its own on a click, so each case sets the
// selection the browser makes before the third mousedown.
import { test, expect } from "vitest";
import { doc, marker, text, pid, type Doc, type Run } from "@zettel/model";
import { tableIsland, figureIsland, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { mount } from "@zettel/test-islands/bound";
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
const tripleClick = (pick: (root: HTMLElement) => { from: Element; to: Element }) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, start(), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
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
  };
  h.destroy();
  root.remove();
  return got;
};
const block = (root: HTMLElement, s: string): Element => [...root.querySelectorAll("p, td *, figcaption *")].find((el) => el.textContent === s && el.firstChild?.nodeType === Node.TEXT_NODE)!;

test.fails("a triple-click on a paragraph, then typing, replaces the paragraph and keeps the next", () => {
  const got = tripleClick((root) => ({ from: block(root, "Two lines"), to: block(root, "Marks") }));
  expect(got.lines).toBe("Q | Marks | {T} | {F} | The end.");
  expect(got.prevented).toBe(true);
});

test.fails("a triple-click in a cell, then typing, replaces the cell's text and keeps the next cell", () => {
  const got = tripleClick((root) => ({ from: block(root, "left"), to: block(root, "right") }));
  expect(got.cells).toEqual(["Q", "right"]);
  expect(got.lines).toBe("Two lines | Marks | {T} | {F} | The end.");
});

test.fails("a triple-click in a figure's caption, then typing, replaces the caption and keeps the next line", () => {
  const got = tripleClick((root) => ({ from: block(root, "CAP"), to: block(root, "The end.") }));
  expect(got.caption).toBe("Q");
  expect(got.lines).toBe("Two lines | Marks | {T} | {F} | The end.");
});
