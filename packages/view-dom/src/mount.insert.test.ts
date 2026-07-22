// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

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
