// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

// Task 2 of the m3.1c-nested-selection slice: proves the LIVE loop through
// mount() for a nested block (list > list-item), not just domPointToOffset /
// offsetToDomPoint in isolation (selection.test.ts already covers those).
// Task 1 (commit 4e01329) closed the container-addressed child-descent gap;
// this file mounts a real nested fixture, dispatches real beforeinput events,
// and checks the caret survives + reconcile stays bounded -- mirroring
// mount.marks.test.ts / mount.input.test.ts's real-dispatched-event harness
// and incremental-gate.test.ts's reference-stability style.
//
// FINDING (recorded, not a bug -- see the report): `doc()` (packages/model's
// fixtures helper) backs onto arrayStore, whose `changedChunks` HINT always
// reports its single "root" chunk changed (array-store.ts) -- exactly the
// non-vacuity behavior incremental-gate.test.ts's Gate 2 documents for FLAT
// docs. The same over-approximation applies here: EVERY block in the tree
// (the <ul> plus each <li>) is projected fresh and reconcile "touches"
// (re-patches) all of them, not just the edited leaf. This is a store-choice
// artifact, not a nested-selection defect -- the number is real (touched()
// below is asserted at its true value, not fudged), and the assertion that
// actually proves reconcile is bounded (no rebuild-every-item) is DOM
// reference-stability: the untouched <li> ELEMENTS survive by reference even
// though reconcile revisited (patched-in-place) their BlockNode.
const threeItemListDoc = () =>
  doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    text(pid("a", 2), "aaa"),
    marker(pid("a", 20), "list-item", {}, pid("a", 0)),
    text(pid("a", 21), "bbb"),
    marker(pid("a", 40), "list-item", {}, pid("a", 0)),
    text(pid("a", 41), "ccc"),
  ); // projects to <ul><li>aaa</li><li>bbb</li><li>ccc</li></ul>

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

// Places a real, collapsed DOM Selection at `charOffset` within the
// itemIndex-th <li>'s (non-empty) text node inside the mounted <ul>.
const selectInItem = (itemIndex: number, charOffset: number): void => {
  const ul = root.querySelector("ul");
  if (!ul) throw new Error("expected a rendered <ul>");
  const li = ul.children[itemIndex] as HTMLElement | undefined;
  if (!li) throw new Error(`expected a <li> at index ${itemIndex}`);
  const textNode = li.firstChild;
  if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
    throw new Error(`expected <li> ${itemIndex} to have a text child (use placeCaretInLi for an empty item)`);
  }
  const range = document.createRange();
  range.setStart(textNode, charOffset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

// Places a real, collapsed DOM Selection element-addressed AT the <li> itself
// (domOffset 0) -- for an empty item, whose only child is a <br> filler, not
// a text node (mirrors selection.test.ts's "empty item" container-addressed
// case, but through a real DOM Selection rather than domPointToOffset directly).
const placeCaretInLi = (li: HTMLElement, domOffset: number): void => {
  const range = document.createRange();
  range.setStart(li, domOffset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

const fireInsertText = (data: string): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

const fireBackspace = (): void => {
  const event = new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

test("type inside a nested item: char lands in item 2 only, other items unchanged, caret stays in item 2, escapes()===0", () => {
  handle = mount(root, threeItemListDoc());
  selectInItem(1, 1); // caret inside item 1's "bbb", between the two 'b's
  fireInsertText("X");

  const ul = root.querySelector("ul")!;
  expect(ul.children).toHaveLength(3);
  expect(ul.children[0]!.textContent).toBe("aaa"); // item 0 untouched
  expect(ul.children[1]!.textContent).toBe("bXbb"); // item 1 got the insert
  expect(ul.children[2]!.textContent).toBe("ccc"); // item 2 untouched
  expect(materialize(handle.getDoc())).toBe("  aaa bXbb ccc");

  // Caret stays INSIDE item 1's (now-updated) text node, right after the
  // inserted char -- not escaped to item 0/2, not lost to a collapse at the
  // <ul>/<li> element level.
  const sel = window.getSelection()!;
  expect(sel.rangeCount).toBe(1);
  const r = sel.getRangeAt(0);
  expect(r.collapsed).toBe(true);
  expect(ul.children[1]!.contains(r.startContainer)).toBe(true);
  expect(r.startContainer.textContent).toBe("bXbb");
  expect(r.startOffset).toBe(2); // between the inserted 'X' and the second 'b'

  expect(handle.escapes()).toBe(0); // no browser mutation slipped past preventDefault
});

test("reconcile bounded: the insert reaches every block's BlockNode (arrayStore's known over-approximation, see the file-header FINDING), but the untouched <li> DOM elements are reference-stable, and nothing is removed", () => {
  handle = mount(root, threeItemListDoc());
  const ul = root.querySelector("ul")!;
  const item0Before = ul.children[0];
  const item2Before = ul.children[2]; // captured BEFORE the edit, per-item element identity

  selectInItem(1, 1);
  fireInsertText("X");

  // The real, verified number for this arrayStore-backed fixture: all 4
  // blocks (<ul> + 3 <li>s) get re-patched, per Gate 2's documented
  // non-vacuity behavior for arrayStore -- NOT the sumTree-backed touched===1
  // this slice's brief predicted for a locality-aware store. Recorded here
  // rather than papered over (see the report).
  expect(handle.touched()).toBe(4);
  expect(handle.removed()).toBe(0); // no element structurally left the tree

  // The signal that actually proves reconcile did NOT rebuild every item:
  // the two untouched <li> elements kept their DOM identity across the edit
  // (reconcile's key-based reuse patches in place; it never recreates an
  // element whose data-z key still matches) -- mirrors incremental-gate's
  // reference-stability assertions (Gate 1/3).
  const ulAfter = root.querySelector("ul")!;
  expect(ulAfter).toBe(ul); // the <ul> container itself is stable too
  expect(ulAfter.children[0]).toBe(item0Before);
  expect(ulAfter.children[2]).toBe(item2Before);
});

test("caret in an empty item: typing lands the char in that item, <br> filler is replaced by real text, caret stays inside it", () => {
  const emptyItemDoc = doc(marker(pid("i", 0), "list"), marker(pid("i", 1), "list-item", {}, pid("i", 0)));
  handle = mount(root, emptyItemDoc);

  const ul = root.querySelector("ul")!;
  const li = ul.children[0] as HTMLElement;
  expect(li.innerHTML).toBe("<br>"); // starts empty (marker only, <br> filler)

  placeCaretInLi(li, 0); // element-addressed caret -- no text node exists yet
  fireInsertText("Q");

  expect(li.textContent).toBe("Q"); // the item became non-empty
  expect(li.querySelector("br")).toBeNull(); // filler is gone
  expect(materialize(handle.getDoc())).toBe("  Q");

  const sel = window.getSelection()!;
  const r = sel.getRangeAt(0);
  expect(r.collapsed).toBe(true);
  expect(li.contains(r.startContainer)).toBe(true);
  expect(r.startContainer.textContent).toBe("Q");
  expect(r.startOffset).toBe(1); // right after the inserted char

  expect(handle.escapes()).toBe(0);
});

test("backspace within an item stays within the item: only that item's text shortens, sibling items are unaffected and reference-stable, caret stays inside", () => {
  handle = mount(root, threeItemListDoc());
  const ul = root.querySelector("ul")!;
  const item0Before = ul.children[0];
  const item2Before = ul.children[2];
  const li1 = ul.children[1] as HTMLElement;

  selectInItem(1, 1); // caret between the first 'b' and the rest of "bbb" -- mid-item, nowhere near a block boundary
  fireBackspace();

  expect(li1.textContent).toBe("bb"); // one char deleted, still inside item 1
  expect(ul.children[0]!.textContent).toBe("aaa");
  expect(ul.children[2]!.textContent).toBe("ccc");
  expect(materialize(handle.getDoc())).toBe("  aaa bb ccc");

  // No merge across the list boundary happened -- still 3 items, siblings'
  // elements untouched by reference (mid-item backspace never approaches the
  // block boundary where a merge/outdent gesture would even be considered;
  // that boundary case is explicitly deferred input per the brief, not
  // asserted here).
  expect(ul.children).toHaveLength(3);
  expect(ul.children[0]).toBe(item0Before);
  expect(ul.children[2]).toBe(item2Before);

  const sel = window.getSelection()!;
  const r = sel.getRangeAt(0);
  expect(r.collapsed).toBe(true);
  expect(li1.contains(r.startContainer)).toBe(true);
  expect(r.startContainer.textContent).toBe("bb");
  expect(r.startOffset).toBe(0); // caret sits where the deleted 'b' was

  expect(handle.escapes()).toBe(0);
});
