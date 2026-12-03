// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, sumTree, type Doc } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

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

// MEASUREMENT (follow-up to Task 2, recommended by review): the tests above use
// `doc()` (arrayStore-backed), whose `changedChunks` HINT always reports its
// single root chunk changed -- so touched()===4 there proves NOTHING about
// nested-store locality, only arrayStore's known non-vacuity (Gate 2). This
// SINCE GATE 1d (2026-09-25) THE TWO HALVES AGREE: recording a fresh subtree's descendants in
// nodeMap made the first edit after mount as cheap as the second. The cold/warm contrast this
// was built to expose is now an equality, and that equality is what it guards.
// test swaps in a sumTree-backed fixture, built leaf-by-leaf exactly like
// incremental-gate.test.ts's flatRuns recipe, to measure the REAL number for a
// CONTAINER-CHILD edit on a locality-aware store.
//
// Leaf layout (LEAF_TARGET=64, see sumtree.ts): greedy chunkRuns packs runs
// leaf-by-leaf with no lookahead, so a lone 1-atom container marker always
// merges into whatever leaf follows it -- there is no way to give the `list`
// marker a private leaf without an artificial padding run (which would itself
// become spurious block content). Instead the fixture accepts that leaf 0
// holds [list marker, item0 marker, item0 text] (64 atoms exactly: item0's
// text is 62 chars, 1 shorter than the flat convention, to absorb the list
// marker's 1 atom) -- and gives items 1 and 2 the textbook flat-block shape
// (marker + 63-char text = 64 atoms), each alone in its own leaf:
//   leaf0: list-marker + item0-marker + item0-text(62)  == 64 atoms
//   leaf1: item1-marker + item1-text(63)                == 64 atoms  <- edited
//   leaf2: item2-marker + item2-text(63)                == 64 atoms
// PositionId counters use 100-wide gaps per item (0, 10/11, 100/101, 200/201)
// so no packed counter range can alias another.
const nestedSumTreeDoc = (): Doc => {
  const listId = pid("a", 0);
  const runs = [
    marker(listId, "list"),
    marker(pid("a", 10), "list-item", {}, listId),
    text(pid("a", 11), "AAA" + "a".repeat(59)), // 62 chars: fills leaf 0 alongside the 2 markers above
    marker(pid("a", 100), "list-item", {}, listId),
    text(pid("a", 101), "BBB" + "b".repeat(60)), // 63 chars: item 1 alone fills leaf 1 exactly
    marker(pid("a", 200), "list-item", {}, listId),
    text(pid("a", 201), "CCC" + "c".repeat(60)), // 63 chars: item 2 alone fills leaf 2 exactly
  ];
  return { store: sumTree(runs), markOps: [] };
};

// THE MEASUREMENT (real numbers, verified by direct instrumentation before
// writing these assertions -- not guessed): touched() for a nested-block edit
// depends on whether reconcile's NodeMap cache has been "warmed" for this
// container's children yet, and does NOT depend on sumTree leaf overflow --
// a same-length backspace (no leaf split at all) shows the identical pattern.
//
// Root cause (traced in reconcile.ts): on the very first mount, the whole
// `list` subtree has no prior DOM to match against, so the top-level block
// loop takes reconcileChildren's "no existing element at all" branch and
// builds the ENTIRE <ul>+3<li> subtree in one `renderBlock` call -- which
// (per its own comment) does NOT register the 3 nested list-item BlockNodes
// into `nodeMap` individually, only the `list` block itself is recorded.
// So immediately after mount, `nodeMap` has zero entries for any list-item.
//
// EDIT 1 (right after mount -- "cold cache"): even though the projector
// gives item 0 and item 2 back the SAME BlockNode reference they had before
// (verified independently: only `list` and item 1 get fresh objects), the
// reference-skip fast path in reconcileChildren (`cached = prev?.get(b)`)
// MISSES for every list-item regardless, because `prev` (mount's nodeMap
// from the initial render) never had entries for them to hit. All 4 blocks
// (the `list` wrapper + all 3 `list-item`s) fall through to the slow path
// and get counted as touched -- touched===4, matching arrayStore's Gate-2
// non-vacuity number, but for a completely different, real reason (a
// one-time cold-cache gap, not an over-approximating HINT).
//
// EDIT 2 (same shape, right after edit 1 -- "warm cache"): edit 1's slow
// path DID register each list-item into ITS OWN nodeMap entry (the ordinary
// "CHANGED/NEW" branch's `nodeMap.set(b, ...)`), so by edit 2 the cache is
// primed. Now the fast path hits for item 0 and item 2 (stable BlockNode
// refs, per the projector), and only `list` (its `children` array is a new
// object on every projection, so it's never reference-stable) and item 1
// (the actually-edited block) fall through -- touched===2. This is the
// nested-store analogue of Gate 1's flat touched===1: not literally 1,
// because a container's own wrapper BlockNode is inherently unstable across
// ANY child edit, but genuinely O(dirty) -- exactly 1 (container) + 1 (the
// edited child), with untouched siblings truly skipped, not just DOM-stable.
//
// So the answer to "O(dirty) or conservative" is BOTH, sequenced: the first
// post-mount edit to a freshly-mounted container is unconditionally
// conservative (O(container's children), a one-time cost from how the
// initial subtree was built); every edit after that is O(dirty) again, just
// with a container's fixed +1 overhead for the ever-new wrapper object.
test("MEASUREMENT -- nested sumTree locality: touched()/removed() for two sequential middle-item edits (cold cache, then warm cache), and which elements stay reference-stable", () => {
  handle = mount(root, nestedSumTreeDoc());
  const ul = root.querySelector("ul")!;
  expect(ul.children).toHaveLength(3);
  expect(ul.children[0]!.textContent).toBe("AAA" + "a".repeat(59));
  expect(ul.children[1]!.textContent).toBe("BBB" + "b".repeat(60));
  expect(ul.children[2]!.textContent).toBe("CCC" + "c".repeat(60));

  const ulAtMount = ul;
  const item0AtMount = ul.children[0];
  const item2AtMount = ul.children[2];

  // EDIT 1: a same-length-preserving backspace (not insertText) well inside
  // item 1's text -- deliberately NOT a leaf-overflowing edit (see the
  // header comment: overflow/split is not what drives this number).
  selectInItem(1, 5);
  fireBackspace();

  const ulAfter1 = root.querySelector("ul")!;
  expect(ulAfter1).toBe(ulAtMount); // the <ul> element itself survives by reference
  expect(ulAfter1.children).toHaveLength(3);
  expect(ulAfter1.children[1]!.textContent).toBe("BBBb" + "b".repeat(58)); // one char deleted

  // COLD CACHE NOW COSTS WHAT WARM DOES. This read 4 -- container plus all 3 items -- until Gate 1d
  // (2026-09-25): a freshly rendered subtree recorded only its ROOT in nodeMap, so on the first
  // edit after mount every item missed the reference-skip and was revisited. `renderBlock` now
  // records descendants as it builds them, so item 0 and item 2 are skipped on this edit exactly as
  // they are on the next one. The cold/warm gap this test was written to measure has closed; both
  // halves are kept because the EQUALITY is now the thing worth guarding.
  expect(handle.touched()).toBe(2); // container wrapper + item 1 -- the O(dirty) number, cold
  expect(handle.removed()).toBe(0);
  // Their DOM elements survive by reference, as they always did -- but now they are not even
  // revisited, which is the stronger claim the warm half below has always made.
  expect(ulAfter1.children[0]).toBe(item0AtMount);
  expect(ulAfter1.children[2]).toBe(item2AtMount);

  const item0AfterEdit1 = ulAfter1.children[0];
  const item2AfterEdit1 = ulAfter1.children[2];

  // EDIT 2: the identical shape of edit, now against a WARM nodeMap cache.
  selectInItem(1, 4);
  fireBackspace();

  const ulAfter2 = root.querySelector("ul")!;
  expect(ulAfter2).toBe(ulAtMount);
  expect(ulAfter2.children).toHaveLength(3);
  expect(ulAfter2.children[1]!.textContent).toBe("BBBb" + "b".repeat(57)); // a second char deleted
  expect(materialize(handle.getDoc())).toContain("BBBb" + "b".repeat(57));

  expect(handle.touched()).toBe(2); // warm cache: the SAME number as cold, above
  expect(handle.removed()).toBe(0);
  // Reconcile genuinely skipped item 0/item 2 -- as it also did on edit 1 since Gate 1d. Kept as a
  // pair: if the cold number ever drifts above this one again, the nodeMap recording regressed.
  expect(ulAfter2.children[0]).toBe(item0AfterEdit1);
  expect(ulAfter2.children[2]).toBe(item2AfterEdit1);

  expect(handle.escapes()).toBe(0);
});
