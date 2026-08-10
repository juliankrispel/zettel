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

// Task 4: the WRITE seam. `writeSelection` is the one function that puts a `Sel` back into the
// DOM; these two drive it DIRECTLY via `debugWriteSelection`, not through the anchor round-trip
// (`debugSnapshotCaretAsAnchor`/`debugRestoreCaretFromAnchor`) the brief originally sketched.
// That round-trip still rebuilds a flag-less `Sel` -- `restoreCaretFromAnchor`'s `resolveAnchor`
// pair carries no `backward` field yet, that's Task 5's job (Pin 2) -- so routing through it
// would make this test unable to pass until Task 5 lands, for a reason that has nothing to do
// with whether writeSelection itself preserves direction. Driving writeSelection directly
// isolates exactly the seam Task 4 owns.
test("a BACKWARD Sel round-trips through writeSelection backward", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 5, t, 2); // anchor right, focus left
  const read = handle.selectionOffsets();
  expect(read).toEqual({ from: 3, to: 6, backward: true });
  window.getSelection()!.removeAllRanges();
  handle.debugWriteSelection({ lo: read!.from, hi: read!.to, backward: true });
  const s = window.getSelection()!;
  // The assertion that can tell the two apart. lo/hi CANNOT.
  expect(s.anchorOffset).toBeGreaterThan(s.focusOffset);
});

test("a Sel with NO flag writes forward", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  window.getSelection()!.removeAllRanges();
  handle.debugWriteSelection({ lo: 3, hi: 6 });
  const s = window.getSelection()!;
  expect(s.anchorOffset).toBeLessThan(s.focusOffset);
});
