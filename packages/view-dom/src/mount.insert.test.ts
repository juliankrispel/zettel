// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const emptyParagraph = () => doc(marker(pid("a", 0), "paragraph"));

test("insertText with no prior selection inserts at the doc's live end", () => {
  handle = mount(root, emptyParagraph());
  handle.insertText("abc");
  expect(root.querySelector("p")!.textContent).toBe("abc");
  expect(materialize(handle.getDoc())).toBe(" abc"); // marker renders as a leading space
});

test("insertText is one undo unit; undo removes exactly the inserted text", () => {
  handle = mount(root, emptyParagraph());
  handle.insertText("abc");
  handle.undo();
  expect(root.querySelector("p")!.textContent).toBe("");
  expect(materialize(handle.getDoc())).toBe(" ");
});

test("a second insertText extends at the caret left by the first", () => {
  handle = mount(root, emptyParagraph());
  handle.insertText("ab");
  handle.insertText("cd");
  expect(root.querySelector("p")!.textContent).toBe("abcd");
});

test("insertText into an existing paragraph appends at the end (live-end fallback)", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi")));
  handle.insertText("!");
  expect(root.querySelector("p")!.textContent).toBe("hi!");
});

// Places a collapsed caret at `charOffset` within the first text node under `el`.
const caretAt = (el: Element, charOffset: number): void => {
  const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
  if (node === null) throw new Error("expected a text node");
  const range = document.createRange();
  range.setStart(node, charOffset);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

test("insertText lands at a real MID-document selection, not the live end", () => {
  // Distinguishes 'insert at current selection' from 'always append': a real
  // caret between 'he|llo' must place the text there, not at the end.
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello")));
  caretAt(root.querySelector("p")!, 2); // he|llo
  handle.insertText("XY");
  expect(root.querySelector("p")!.textContent).toBe("heXYllo"); // NOT "helloXY"
});

test("insertText replaces a real non-collapsed selection", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello")));
  const node = document.createTreeWalker(root.querySelector("p")!, NodeFilter.SHOW_TEXT).nextNode()!;
  const range = document.createRange();
  range.setStart(node, 1); range.setEnd(node, 4); // select 'ell'
  const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(range);
  handle.insertText("X");
  expect(root.querySelector("p")!.textContent).toBe("hXo"); // 'ell' replaced by 'X'
});
