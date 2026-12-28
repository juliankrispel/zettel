// @vitest-environment jsdom
// A double-click past a line's text puts the caret at the line's end (Julian 2026-12-21, 'Caret at
// the line's end'). Measured on main in the kitchen sink: Chromium and WebKit select only the line
// break there, from the end of the quote's text to the start of the code block, so typing pulled
// the code block's text into the quote. jsdom makes no selection of its own on a click, so each
// case sets the selection the browser makes before the double-click's mouseup.
import { test, expect } from "vitest";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { builtinIslandsForTest, cellKey, figureIsland, tableIsland, testSchema } from "@zettel/test-islands";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";

// "One two" | code "const x"
const start = (): Doc => doc(marker(pid("p", 0), "paragraph"), text(pid("a", 0), "One two"), marker(pid("k", 0), "code"), text(pid("b", 0), "const x"));
const lines = (root: HTMLElement): string => [...root.children].map((el) => `${el.tagName.toLowerCase()} ${el.textContent}`).join(" | ");
const textNode = (root: HTMLElement, s: string): Text => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent === s) return walker.currentNode as Text;
  throw new Error(`no text ${s}`);
};

// The browser's double-click selection, then the double-click's mouseup on the first line and a
// typed X; the lines after. `clicks` is the mouseup's click count.
const doubleClick = (select: (root: HTMLElement) => [Node, number, Node, number], clicks = 2) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, start(), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const [a, ao, f, fo] = select(root);
  window.getSelection()!.setBaseAndExtent(a, ao, f, fo);
  textNode(root, "One two").parentElement!.dispatchEvent(new MouseEvent("mouseup", { detail: clicks, button: 0, bubbles: true, cancelable: true }));
  textNode(root, "One two").dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "X", cancelable: true, bubbles: true }));
  const got = lines(root);
  h.destroy();
  root.remove();
  return got;
};

test("a double-click past a line's text, selecting only its line break, then typing, types at the line's end", () => {
  expect(doubleClick((root) => [textNode(root, "One two"), 7, root.children[1]!, 0])).toBe("p One twoX | pre const x");
});

test("a double-click on a word, then typing, replaces the word", () => {
  expect(doubleClick((root) => [textNode(root, "One two"), 4, textNode(root, "One two"), 7])).toBe("p One X | pre const x");
});

test("a selection holding text and the line break is left as it is", () => {
  expect(doubleClick((root) => [textNode(root, "One two"), 4, root.children[1]!, 0])).toBe("p One Xconst x");
});

test("a mouse drag that selects only the line break is left as it is", () => {
  expect(doubleClick((root) => [textNode(root, "One two"), 7, root.children[1]!, 0], 1)).toBe("p One twoXconst x");
});

// WebKit's double-click past a slot's text selects out of the slot (measured in the kitchen sink):
// past a cell's text into the next cell, where typing was refused and the letter lost, and past a
// caption's text to the start of the line after, where the letter landed. The caret goes to the
// end of the slot's text, so typing goes there. `offset` is where in `from` the selection starts
// (its end when absent); `selection` is where it is after the mouseup.
const slotDoubleClick = (from: string, out: string, offset?: number) => {
  const root = document.body.appendChild(document.createElement("div"));
  const r = pid("r", 0), c1 = pid("c", 1), c2 = pid("c", 2);
  const cell = (m: string, s: string): Doc => doc(marker(pid(m, 0), "paragraph"), text(pid(`${m}x`, 0), s));
  const h = mount(root, doc(
    marker(pid("p", 0), "paragraph"), tableIsland(pid("t", 0), [r], [c1, c2], { [cellKey(r, c1)]: cell("ma", "left"), [cellKey(r, c2)]: cell("mb", "right") }),
    marker(pid("p", 1), "paragraph"), figureIsland(pid("f", 0), cell("mm", "IMG"), cell("cm", "CAP")),
    marker(pid("p", 2), "paragraph"), text(pid("e", 0), "After"),
  ), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const at = textNode(root, from);
  const s = window.getSelection()!;
  s.setBaseAndExtent(at, offset ?? at.length, textNode(root, out).parentElement!, 0);
  at.parentElement!.dispatchEvent(new MouseEvent("mouseup", { detail: 2, button: 0, bubbles: true, cancelable: true }));
  const selection = [s.anchorOffset, s.isCollapsed];
  at.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "X", cancelable: true, bubbles: true }));
  const got = { selection, cells: [...root.querySelectorAll("td")].map((td) => td.textContent), caption: root.querySelector("figcaption")?.textContent, last: root.lastElementChild?.textContent };
  h.destroy();
  root.remove();
  return got;
};

test("a double-click past a cell's text that WebKit runs into the next cell, then typing, types at the cell's end", () => {
  expect(slotDoubleClick("left", "right")).toEqual({ selection: [4, true], cells: ["leftX", "right"], caption: "CAP", last: "After" });
});

test("a double-click past a caption's text that WebKit runs to the line after, then typing, types at the caption's end", () => {
  expect(slotDoubleClick("CAP", "After")).toEqual({ selection: [3, true], cells: ["left", "right"], caption: "CAPX", last: "After" });
});

// The same selection run on into the next island: it ends inside an island, so it holds none whole.
// (Not measured in a browser; on main the cell's binding collapsed it.)
test("a double-click past a cell's text that runs into the next island, then typing, types at the cell's end", () => {
  expect(slotDoubleClick("right", "IMG")).toEqual({ selection: [5, true], cells: ["left", "rightX"], caption: "CAP", last: "After" });
});

test("a double-click selection from the middle of a cell's text out of the cell is left as it is", () => {
  expect(slotDoubleClick("left", "right", 2)).toMatchObject({ selection: [2, false] });
});

// A selection holding a whole island holds something, though no text: here a figure whose media
// and caption are empty.
test("a double-click selection across a whole island with no text is left as it is", () => {
  const root = document.body.appendChild(document.createElement("div"));
  const h = mount(root, doc(
    marker(pid("p", 0), "paragraph"), text(pid("b", 0), "Before"),
    marker(pid("p", 1), "paragraph"), figureIsland(pid("f", 0), doc(marker(pid("mm", 0), "paragraph")), doc(marker(pid("cm", 0), "paragraph"))),
    marker(pid("p", 2), "paragraph"), text(pid("e", 0), "After"),
  ), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const s = window.getSelection()!;
  s.setBaseAndExtent(textNode(root, "Before"), 6, textNode(root, "After").parentElement!, 0);
  textNode(root, "Before").parentElement!.dispatchEvent(new MouseEvent("mouseup", { detail: 2, button: 0, bubbles: true, cancelable: true }));
  const got = [s.anchorOffset, s.isCollapsed];
  h.destroy();
  root.remove();
  expect(got).toEqual([6, false]);
});


// WebKit's double-click past a closed details block's summary selects from the summary's end past
// the hidden body (measured in the kitchen sink, Julian 2026-12-21, 'WebKit details data loss'):
// it reads as a line break, and typing deleted the hidden paragraph and the callout's title after
// it. The selection holds no text that is drawn, so the caret goes to its start. jsdom draws
// nothing, so the body's paragraph is made to report itself not drawn.
test("a double-click past a closed details block's summary, selecting across its hidden body, then typing, types at the summary's end", () => {
  const proto = HTMLElement.prototype as { checkVisibility?: () => boolean };
  proto.checkVisibility = function (this: HTMLElement) { return this.textContent !== "Hidden"; };
  try {
    const root = document.body.appendChild(document.createElement("div"));
    const D = pid("d", 0);
    const h = mount(root, doc(
      marker(D, "details"), text(pid("d", 1), "Why"),
      marker(pid("d", 10), "paragraph", {}, D), text(pid("d", 11), "Hidden"),
      marker(pid("p", 0), "paragraph"), text(pid("e", 0), "After"),
    ), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
    window.getSelection()!.setBaseAndExtent(textNode(root, "Why"), 3, textNode(root, "After").parentElement!, 0);
    textNode(root, "Why").parentElement!.dispatchEvent(new MouseEvent("mouseup", { detail: 2, button: 0, bubbles: true, cancelable: true }));
    textNode(root, "Why").dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "X", cancelable: true, bubbles: true }));
    const got = [...root.querySelectorAll("[data-z-details-summary], p")].map((el) => el.textContent);
    h.destroy();
    root.remove();
    expect(got).toEqual(["WhyX", "Hidden", "After"]);
  } finally { delete proto.checkVisibility; }
});
