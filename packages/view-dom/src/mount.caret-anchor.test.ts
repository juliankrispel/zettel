// @vitest-environment jsdom
// Anchor-based caret snapshot across an edit (mount-transaction-seam design doc,
// "Grounding to confirm in the plan (amendment 3)"): mount's Sel is OFFSET-based
// (writeSelection resolves via offsetToDomPoint(doc, map, offset)), so a raw
// numeric offset snapshot would land on the WRONG character once an edit
// inserts/deletes text before it. `snapshotCaretAsAnchor`/`restoreCaretFromAnchor`
// close that gap by naming the caret via an anchor (packages/model's
// anchorAt/resolveAnchor) that re-resolves to the same logical character after
// any edit -- the primitive `applyExternal` (Task 4) will use to preserve the
// local caret across a remote edit.
//
// The three-row gate: a splice lands BEFORE, INSIDE, and AFTER the
// caret/selection; in each case snapshot -> apply the edit -> restore must land
// on the SAME LOGICAL CHARACTER the caret named, not the same numeric offset.
// A raw-offset snapshot passes row (c) but fails row (a) (see the comment on
// that test) -- that's the RED this primitive fixes.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, spliceAt, type Doc } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

// marker at offset 0, "abcdefgh" at offsets 1..8 (positionCount = 9).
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

const domPointAt = (el: Element, charOffset: number): { node: Node; offset: number } => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = charOffset;
  let node = walker.nextNode();
  let last: Text | null = null;
  while (node) {
    const t = node as unknown as Text;
    const len = t.data.length;
    if (remaining <= len) return { node: t, offset: remaining };
    remaining -= len;
    last = t;
    node = walker.nextNode();
  }
  if (last) return { node: last, offset: last.data.length };
  throw new Error("expected an element with a text child");
};
// `charOffset` is relative to the block's own text content (offset - 1 in
// model terms, since the marker occupies model offset 0).
const selectAt = (el: Element, loChar: number, hiChar: number = loChar): void => {
  const a = domPointAt(el, loChar);
  const b = domPointAt(el, hiChar);
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

test("row (a) before: insert strictly before the caret shifts the restored caret by the insert length", () => {
  handle = mount(root, baseDoc());
  const p = root.querySelector("p")!;
  selectAt(p, 4); // model offset 5 ("abcd|efgh")

  const snap = handle.debugSnapshotCaretAsAnchor();
  expect(snap).not.toBeNull();

  // Insert 2 chars at model offset 2 (< 5, strictly before the caret).
  const before = handle.getDoc();
  const op = spliceAt(before, 2, 0, [text(pid("ins", 10), "XY")]);
  handle.dispatch(op);
  const after = handle.getDoc();

  const restored = handle.debugRestoreCaretFromAnchor(snap!, after);
  // Still before the same char ('e'): shifted by the insert length.
  expect(restored).toEqual({ lo: 7, hi: 7 });
});

test("row (b) inside: deleting a char inside a selection shrinks the restored range but keeps its edges on the same surviving characters", () => {
  handle = mount(root, baseDoc());
  const p = root.querySelector("p")!;
  // model offsets [3,6) = "cde" ("ab|cde|fgh")
  selectAt(p, 2, 5);

  const snap = handle.debugSnapshotCaretAsAnchor();
  expect(snap).not.toBeNull();

  // Delete 1 char at model offset 4 (the 'd', strictly inside the selection).
  const before = handle.getDoc();
  const op = spliceAt(before, 4, 1, undefined, undefined, undefined, pid("del", 0));
  handle.dispatch(op);
  const after = handle.getDoc();

  const restored = handle.debugRestoreCaretFromAnchor(snap!, after);
  // 'c' is still at offset 3; 'e' (was at 5) is now at offset 4 -- the range
  // shrinks to [3,5) = "ce", still bracketing the same surviving content.
  expect(restored).toEqual({ lo: 3, hi: 5 });
});

test("row (c) after: insert strictly after the caret leaves the restored caret unchanged", () => {
  handle = mount(root, baseDoc());
  const p = root.querySelector("p")!;
  selectAt(p, 4); // model offset 5 ("abcd|efgh")

  const snap = handle.debugSnapshotCaretAsAnchor();
  expect(snap).not.toBeNull();

  // Insert 2 chars at model offset 7 (> 5, strictly after the caret).
  const before = handle.getDoc();
  const op = spliceAt(before, 7, 0, [text(pid("ins", 10), "XY")]);
  handle.dispatch(op);
  const after = handle.getDoc();

  const restored = handle.debugRestoreCaretFromAnchor(snap!, after);
  expect(restored).toEqual({ lo: 5, hi: 5 });
});

test("snapshotCaretAsAnchor returns null when there is no resolvable selection", () => {
  handle = mount(root, baseDoc());
  const sel = window.getSelection();
  sel?.removeAllRanges();
  expect(handle.debugSnapshotCaretAsAnchor()).toBeNull();
});
