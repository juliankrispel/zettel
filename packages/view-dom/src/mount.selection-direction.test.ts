// @vitest-environment jsdom
// Defect A: selection DIRECTION. The DOM's Selection carries anchor/focus; a Range is
// normalized start<=end by spec. Reading through getRangeAt(0) destroys direction before
// anything downstream can see it. jsdom 25 models this faithfully:
//   s.setBaseAndExtent(t,5,t,2) -> anchorOffset=5 focusOffset=2, range start=2 end=5
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, spliceAt, type Doc } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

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
  handle = mount(root, baseDoc(), { peer: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 5, t, 2); // anchor right, focus left
  expect(handle.selectionOffsets()).toEqual({ from: 3, to: 6, backward: true });
});

test("a FORWARD selection is reported without the flag", () => {
  handle = mount(root, baseDoc(), { peer: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 2, t, 5);
  expect(handle.selectionOffsets()).toEqual({ from: 3, to: 6 });
});

test("a COLLAPSED caret is never backward", () => {
  handle = mount(root, baseDoc(), { peer: "a" });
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
  handle = mount(root, baseDoc(), { peer: "a" });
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
  handle = mount(root, baseDoc(), { peer: "a" });
  window.getSelection()!.removeAllRanges();
  handle.debugWriteSelection({ lo: 3, hi: 6 });
  const s = window.getSelection()!;
  expect(s.anchorOffset).toBeLessThan(s.focusOffset);
});

// Task 5 (Pin 2): the ANCHOR ROUND-TRIP. `snapshotCaretAsAnchor` names a selection by anchor
// (position id + bias), not by offset, so it can re-resolve to the same logical characters
// after an edit shifts everything around it -- that's the whole reason this primitive exists
// (see mount.caret-anchor.test.ts's three-row gate). Direction has to survive that same
// journey: a snapshot taken while backward must restore backward even after an intervening
// edit, not just in a same-doc round-trip that wouldn't exercise the anchor machinery at all.
//
// The brief for this task sketched `handle.insertText(1, "XY")` to produce the intervening
// edit, but `MountHandle.insertText` takes only a string and inserts at the LIVE selection --
// there is no offset-taking overload. Producing an edit at a specific offset without disturbing
// the selection this test is about to snapshot means going through `dispatch(spliceAt(...))`,
// the same primitive mount.caret-anchor.test.ts uses for its three-row gate.
test("direction survives a snapshot/restore across an edit (Pin 2)", () => {
  handle = mount(root, baseDoc(), { peer: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 5, t, 2); // anchor right, focus left: BACKWARD over "cde"
  const snap = handle.debugSnapshotCaretAsAnchor()!;
  expect(snap.backward).toBe(true);

  // An edit strictly BEFORE the selection (model offset 1, < the selection's lo of 3): anchors
  // must re-resolve to the same characters, shifted by the insert length, and the direction
  // must be untouched by that shift.
  const before = handle.getDoc();
  const op = spliceAt(before, 1, 0, [text(pid("ins", 10), "XY")]);
  handle.dispatch(op);
  const after = handle.getDoc();

  handle.debugRestoreCaretFromAnchor(snap, after);
  const s = window.getSelection()!;
  // The assertion that can tell backward from forward. lo/hi CANNOT.
  expect(s.anchorOffset).toBeGreaterThan(s.focusOffset);
});

test("a forward snapshot restores forward", () => {
  handle = mount(root, baseDoc(), { peer: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 2, t, 5);
  const snap = handle.debugSnapshotCaretAsAnchor()!;
  expect(snap.backward).toBeUndefined(); // exactOptionalPropertyTypes: absent, not false
  handle.debugRestoreCaretFromAnchor(snap, handle.getDoc());
  const s = window.getSelection()!;
  expect(s.anchorOffset).toBeLessThan(s.focusOffset);
});
