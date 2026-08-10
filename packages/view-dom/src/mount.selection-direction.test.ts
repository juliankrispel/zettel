// @vitest-environment jsdom
// Defect A: selection DIRECTION. The DOM's Selection carries anchor/focus; a Range is
// normalized start<=end by spec. Reading through getRangeAt(0) destroys direction before
// anything downstream can see it. jsdom 25 models this faithfully:
//   s.setBaseAndExtent(t,5,t,2) -> anchorOffset=5 focusOffset=2, range start=2 end=5
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

const baseDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefgh"));

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const textNode = (): Text => {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const n = w.nextNode();
  if (n === null) throw new Error("no text node");
  return n as Text;
};

test("a BACKWARD selection is reported as backward", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 5, t, 2); // anchor right, focus left
  expect(handle.selectionOffsets()).toEqual({ from: 3, to: 6, backward: true });
});

test("a FORWARD selection is reported without the flag", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 2, t, 5);
  expect(handle.selectionOffsets()).toEqual({ from: 3, to: 6 });
});

test("a COLLAPSED caret is never backward", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 4, t, 4);
  expect(handle.selectionOffsets()).toEqual({ from: 5, to: 5 });
});
