// @vitest-environment jsdom
// A double-click past a line's text puts the caret at the line's end (Julian 2026-12-21, 'Caret at
// the line's end'). Measured on main in the kitchen sink: Chromium and WebKit select only the line
// break there, from the end of the quote's text to the start of the code block, so typing pulled
// the code block's text into the quote; Firefox puts the caret at the line's end. jsdom makes no
// selection of its own on a click, so each case sets the selection the browser makes before the
// double-click's mouseup.
import { test, expect } from "vitest";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { builtinIslandsForTest, testSchema } from "@zettel/test-islands";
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
