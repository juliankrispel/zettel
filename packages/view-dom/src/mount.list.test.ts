// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, blockTypeAt, parentAt, offsetOf, isDeleted } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { toggleList } from "./default-keys.js";

// Task 1 of the m3.1c-list-input slice: toggleList() -- a paragraph <->
// bullet-list toggle composed entirely from existing ops (turnInto + indent,
// plus spliceAt for a brand-new list) -- and the type of the block the
// selection starts in. Mirrors mount.api.test.ts's mount + real-Selection caret
// harness throughout.

// The type of the block the selection starts in, read off the editor state.
const blockType = (): string => {
  const s = handle!.state()!.selection;
  return (s.kind === "range" ? s.start.block : s.block).type;
};

const oneBlockDoc = (str: string) => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), str));

const twoBlockDoc = (s1: string, s2: string) =>
  doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), s1),
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), s2),
  );

// A single list-item, already inside a list: `<ul><li>abc</li></ul>`.
const oneItemListDoc = (str: string) =>
  doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    text(pid("a", 2), str),
  );

// Two list-items sharing one list: `<ul><li>s1</li><li>s2</li></ul>`.
const twoItemListDoc = (s1: string, s2: string) =>
  doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    text(pid("a", 2), s1),
    marker(pid("b", 0), "list-item", {}, pid("a", 0)),
    text(pid("b", 1), s2),
  );

// A two-item list whose SECOND item is empty (no text run at all --
// `pid("b",0)`'s marker is the doc's very last run): `<ul><li>abc</li><li></li></ul>`
// (the second <li> renders with a caret-filler <br>, per render.ts). Used by
// Task 2's empty-item-exit test.
const listWithEmptyLastItemDoc = () =>
  doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    text(pid("a", 2), "abc"),
    marker(pid("b", 0), "list-item", {}, pid("a", 0)),
  );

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

// Resolves a character offset (within `el`'s text content) to a {node, offset}
// DOM point -- same walker mount.api.test.ts's domPointAt uses, generalized to
// any element (a <p> OR a <li>) rather than hardcoding <p>.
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

// Places a real, collapsed DOM Selection at `charOffset` inside `el`.
const selectIn = (el: Element, charOffset: number): void => {
  const { node, offset } = domPointAt(el, charOffset);
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

// Places a real, collapsed DOM Selection element-addressed AT `el` itself
// (domOffset 0) -- for an EMPTY item, whose only child is a caret-filler
// <br>, not a text node (domPointAt above would throw). Mirrors
// mount.nested.test.ts's placeCaretInLi.
const placeCaretIn = (el: Element, domOffset: number): void => {
  const range = document.createRange();
  range.setStart(el, domOffset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

// Dispatches a real, cancelable, bubbling beforeinput InputEvent at rootEl --
// same shape mount.input.test.ts's fireBeforeInput uses, generalized to Enter
// (insertParagraph, no data) and a following typed character.
const fireEnter = (): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

const fireInsertText = (data: string): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

// --- toggle ON: NEW list ---

test("toggleList() on a single paragraph turns it into a new bullet list", () => {
  handle = mount(root, oneBlockDoc("abc"));
  const p = root.querySelector("p");
  if (!p) throw new Error("expected a rendered <p>");
  selectIn(p, 1); // caret after 'a'

  handle.run(toggleList);

  // DOM: <ul><li>abc</li></ul>
  const ul = root.querySelector("ul");
  expect(ul).not.toBeNull();
  expect(ul!.children).toHaveLength(1);
  expect(ul!.children[0]!.tagName).toBe("LI");
  expect(ul!.textContent).toBe("abc");
  expect(root.querySelector("p")).toBeNull();

  // Model: a `list` marker exists, and the block is a `list-item` parented under it.
  const d = handle.getDoc();
  const listMarker = [...d.store.runs()].find((r) => r.kind === "marker" && r.markerType === "list");
  expect(listMarker).toBeDefined();
  const itemOff = offsetOf(d, pid("a", 0));
  expect(itemOff).not.toBeNull();
  expect(blockTypeAt(d, itemOff!)).toBe("list-item");
  const parent = parentAt(d, itemOff!);
  expect(parent).not.toBe("root");
  expect(parent).not.toBeUndefined();

  // Caret stays in the item's text, at the same visual position (after 'a').
  const li = root.querySelector("li")!;
  const sel = window.getSelection()!;
  expect(sel.anchorNode!.parentElement).toBe(li);
  expect(sel.anchorOffset).toBe(1);

  expect(blockType()).toBe("list-item");
});

// --- toggle ON: JOIN a preceding list ---

test("toggleList() on a paragraph right after a list-item JOINS that list (one <ul>, not two)", () => {
  handle = mount(root, twoBlockDoc("p1", "p2"));
  const firstP = root.querySelectorAll("p")[0]!;
  selectIn(firstP, 1);
  handle.run(toggleList); // p1 -> its own new list

  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect(root.querySelectorAll("p")).toHaveLength(1);

  const secondP = root.querySelector("p")!;
  selectIn(secondP, 1);
  handle.run(toggleList); // p2 -> joins p1's list, doesn't start its own

  const uls = root.querySelectorAll("ul");
  expect(uls).toHaveLength(1); // ONE <ul>, not two
  expect(uls[0]!.children).toHaveLength(2);
  expect(uls[0]!.children[0]!.textContent).toBe("p1");
  expect(uls[0]!.children[1]!.textContent).toBe("p2");
  expect(root.querySelector("p")).toBeNull();

  // Both items share the SAME parent (the one list marker).
  const d = handle.getDoc();
  const offA = offsetOf(d, pid("a", 0))!;
  const offB = offsetOf(d, pid("b", 0))!;
  expect(blockTypeAt(d, offA)).toBe("list-item");
  expect(blockTypeAt(d, offB)).toBe("list-item");
  const parentA = parentAt(d, offA);
  const parentB = parentAt(d, offB);
  expect(parentA).toEqual(parentB);
});

test("toggleList() between adjacent bullet lists coalesces them in the same undo unit", () => {
  handle = mount(root, doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "a"),
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "b"),
    marker(pid("c", 0), "paragraph"), text(pid("c", 1), "c"),
  ));
  let paragraphs = root.querySelectorAll("p");
  selectIn(paragraphs[0]!, 1);
  handle.run(toggleList);
  paragraphs = root.querySelectorAll("p");
  selectIn(paragraphs[1]!, 1);
  handle.run(toggleList);
  expect(root.querySelectorAll("ul")).toHaveLength(2);

  selectIn(root.querySelector("p")!, 1);
  handle.run(toggleList);

  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect([...root.querySelectorAll("li")].map((item) => item.textContent)).toEqual(["a", "b", "c"]);
  handle.undo();
  expect(root.querySelectorAll("ul")).toHaveLength(2);
  expect(root.querySelector("p")?.textContent).toBe("b");
});

// --- toggle OFF ---

test("toggleList() on a list-item toggles it back to a top-level paragraph", () => {
  handle = mount(root, oneItemListDoc("abc"));
  const li = root.querySelector("li");
  if (!li) throw new Error("expected a rendered <li>");
  selectIn(li, 1);

  handle.run(toggleList);

  // No more <li> -- the item is a top-level paragraph again. This was a
  // SINGLE-item list, so its now-childless `list` marker is ALSO spliced out
  // in the same compound tx (post-review fix) -- segment.ts emits every
  // marker regardless of children, and render.ts renders a childless `list`
  // as a visible, empty <ul><br></ul>, so leaving it in place would strand a
  // stray empty box on screen. No <ul> at all should remain.
  expect(root.querySelector("li")).toBeNull();
  expect(root.querySelector("ul")).toBeNull();
  const p = root.querySelector("p");
  expect(p).not.toBeNull();
  expect(p!.textContent).toBe("abc");

  const d = handle.getDoc();
  const off = offsetOf(d, pid("a", 1))!;
  expect(blockTypeAt(d, off) ?? "paragraph").toBe("paragraph");
  expect(parentAt(d, off)).toBe("root");

  // The `list` marker itself is now tombstoned -- offsetOf still returns a
  // LIVE collapse-point for a dead id (see doc.ts's offsetOf contract), so
  // "removed" is checked via isDeleted, not a null offset.
  expect(isDeleted(d, pid("a", 0))).toBe(true);

  expect(blockType()).toBe("paragraph");

  // Caret lands back in the paragraph's text, at the same visual position.
  const sel = window.getSelection()!;
  expect(sel.anchorNode!.parentElement).toBe(p);
  expect(sel.anchorOffset).toBe(1);
});

test("toggleList() on ONE item of a two-item list keeps the list (other item stays in its <ul>)", () => {
  handle = mount(root, twoItemListDoc("s1", "s2"));
  const items = root.querySelectorAll("li");
  expect(items).toHaveLength(2);
  const firstLi = items[0]!;
  selectIn(firstLi, 1);

  handle.run(toggleList); // toggle OFF just the first item

  // The <ul> REMAINS -- the second item is still a live list-item inside it.
  const ul = root.querySelector("ul");
  expect(ul).not.toBeNull();
  expect(ul!.children).toHaveLength(1);
  expect(ul!.children[0]!.tagName).toBe("LI");
  expect(ul!.textContent).toBe("s2");

  // The toggled item is now a top-level paragraph.
  const p = root.querySelector("p");
  expect(p).not.toBeNull();
  expect(p!.textContent).toBe("s1");

  const d = handle.getDoc();
  // The list marker itself is NOT removed -- it still has a live position.
  const listOff = offsetOf(d, pid("a", 0));
  expect(listOff).not.toBeNull();

  const firstOff = offsetOf(d, pid("a", 1))!;
  expect(blockTypeAt(d, firstOff) ?? "paragraph").toBe("paragraph");
  expect(parentAt(d, firstOff)).toBe("root");

  // The second item's own marker run was never explicitly turnInto'd (its
  // "list-item" comes from the fixture's run-level markerType, not a mark),
  // so its EFFECTIVE type/parent -- mark ?? run field, exactly infoForMarker's
  // rule -- is checked the same way the mount itself reports it: via
  // the editor state at a caret placed inside it.
  const remainingLi = root.querySelector("li")!;
  selectIn(remainingLi, 1);
  expect(blockType()).toBe("list-item");
});

// --- toggle OFF: MARK-parented siblings (the real toggleList()/Enter gesture,
// not a field-parented fixture) ---
//
// The two tests above ("keeps the list" / oneItemListDoc's fixtures) build
// their list-items via `marker(id, "list-item", {}, parent)` -- i.e.
// FIELD-parented (`run.markerType === "list-item"` directly). But
// toggleList()'s own toggle-ON path (`intoList` in default-keys.ts)
// builds a list-item via `turnInto` + `indent`, which are pure MARK ops
// (addMark): the underlying marker RUN keeps `markerType: "paragraph"`, and
// "list-item" only ever exists as a blockType MARK over that run's own
// position. So every sibling item actually produced by toggleList() (new-list
// or join-preceding) is MARK-parented, never field-parented -- these two
// tests reproduce that real shape and guard against a regression where the
// toggle-OFF childless-list detector undercounts mark-parented siblings
// (gating on `r.markerType` instead of the EFFECTIVE type/parent) and
// wrongly splices out a `list` marker that a surviving item is still
// (mark-)parented under, orphaning that item to root as a bare <li>.

test("toggleList() OFF on one item of a JOINED (mark-parented) two-item list keeps the list -- the other item stays a <li> in a surviving <ul>", () => {
  handle = mount(root, twoBlockDoc("p1", "p2"));
  const firstP = root.querySelectorAll("p")[0]!;
  selectIn(firstP, 1);
  handle.run(toggleList); // p1 -> new list (mark-parented list-item)

  const secondP = root.querySelector("p")!;
  selectIn(secondP, 1);
  handle.run(toggleList); // p2 -> JOINS p1's list (also mark-parented)

  // Sanity: one <ul>, two mark-parented <li>s before toggling anything off.
  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect(root.querySelectorAll("li")).toHaveLength(2);

  const firstLi = root.querySelectorAll("li")[0]!;
  selectIn(firstLi, 1);
  handle.run(toggleList); // toggle p1 OFF

  // p1 is a root paragraph again.
  const ps = root.querySelectorAll("p");
  expect(ps).toHaveLength(1);
  expect(ps[0]!.textContent).toBe("p1");

  // p2 must STILL be a <li> inside a surviving <ul> -- NOT an orphaned bare
  // <li> promoted to root (the bug: the list marker gets wrongly spliced out
  // because p2's mark-parented list-item-ness was undercounted as "no other
  // live children").
  const uls = root.querySelectorAll("ul");
  expect(uls).toHaveLength(1);
  expect(uls[0]!.querySelectorAll("li")).toHaveLength(1);
  expect(uls[0]!.textContent).toBe("p2");

  // No bare <li> sitting directly under root (i.e. NOT wrapped in a <ul>).
  const rootLis = [...root.children].filter((c) => c.tagName === "LI");
  expect(rootLis).toHaveLength(0);

  const d = handle.getDoc();
  const offB = offsetOf(d, pid("b", 0))!;
  expect(blockTypeAt(d, offB)).toBe("list-item");
  expect(parentAt(d, offB)).not.toBe("root");
});

test("toggleList() OFF on the second (Enter-created) item of a list keeps the first (mark-parented) item as a <li> in a surviving <ul>", () => {
  handle = mount(root, oneBlockDoc("abc"));
  const p = root.querySelector("p")!;
  selectIn(p, 3);
  handle.run(toggleList); // -> new list, one MARK-parented item "abc"

  const li = root.querySelector("li")!;
  selectIn(li, 3); // caret at the end of "abc"
  fireEnter(); // adds item 2 (empty, field-parented sibling), same list

  expect(root.querySelectorAll("li")).toHaveLength(2);

  const items = root.querySelectorAll("li");
  placeCaretIn(items[1]!, 0); // item 2 is empty (only a caret-filler <br>) -- element-addressed, like listWithEmptyLastItemDoc's test
  handle.run(toggleList); // toggle item 2 OFF

  // Item 1 ("abc") must STILL be a <li> inside a surviving <ul> -- not an
  // orphaned bare <li> at root, and the list must not have been destroyed
  // (the bug: item 1 is mark-parented, so it was undercounted as "no other
  // live children" and the list marker got spliced out from under it).
  const uls = root.querySelectorAll("ul");
  expect(uls).toHaveLength(1);
  expect(uls[0]!.querySelectorAll("li")).toHaveLength(1);
  expect(uls[0]!.textContent).toBe("abc");

  const rootLis = [...root.children].filter((c) => c.tagName === "LI");
  expect(rootLis).toHaveLength(0);

  const d = handle.getDoc();
  const offA = offsetOf(d, pid("a", 0))!;
  expect(blockTypeAt(d, offA)).toBe("list-item");
  expect(parentAt(d, offA)).not.toBe("root");
});

// --- the block type at the caret ---

test("the state reads paragraph vs list-item at the caret", () => {
  handle = mount(root, oneBlockDoc("abc"));
  const p = root.querySelector("p")!;
  selectIn(p, 1);
  expect(blockType()).toBe("paragraph");
  handle.destroy();

  handle = mount(root, oneItemListDoc("xyz"));
  const li = root.querySelector("li")!;
  selectIn(li, 1);
  expect(blockType()).toBe("list-item");
});

// --- Task 2: context-aware split (Enter in a list) ---

test("Enter at the end of a list-item creates a new same-type sibling, and the new item is where typing lands", () => {
  handle = mount(root, oneItemListDoc("abc"));
  const li = root.querySelector("li")!;
  selectIn(li, 3); // caret at the end of "abc"

  fireEnter();

  // ONE list, TWO items -- the second starts empty.
  expect(root.querySelectorAll("ul")).toHaveLength(1);
  let items = root.querySelectorAll("li");
  expect(items).toHaveLength(2);
  expect(items[0]!.textContent).toBe("abc");
  expect(items[1]!.textContent).toBe("");

  // Caret lands INSIDE the new (second) item.
  const selAfterSplit = window.getSelection()!;
  expect(items[1]!.contains(selAfterSplit.anchorNode)).toBe(true);
  expect(blockType()).toBe("list-item");

  // Typing "d" lands in that new item -- DOM ends up <ul><li>abc</li><li>d</li></ul>.
  fireInsertText("d");
  expect(root.querySelectorAll("ul")).toHaveLength(1);
  items = root.querySelectorAll("li");
  expect(items).toHaveLength(2);
  expect(items[0]!.textContent).toBe("abc");
  expect(items[1]!.textContent).toBe("d");
});

test("Enter mid-item splits the text at the caret into two same-type siblings under the same list", () => {
  handle = mount(root, oneItemListDoc("abc"));
  const li = root.querySelector("li")!;
  selectIn(li, 1); // caret after 'a'

  fireEnter();

  expect(root.querySelectorAll("ul")).toHaveLength(1); // still ONE list, not two
  const items = root.querySelectorAll("li");
  expect(items).toHaveLength(2);
  expect(items[0]!.textContent).toBe("a");
  expect(items[1]!.textContent).toBe("bc");

  // Both halves are still list-items (same list, not a stray paragraph).
  selectIn(items[0]!, 0);
  expect(blockType()).toBe("list-item");
  selectIn(items[1]!, 0);
  expect(blockType()).toBe("list-item");
});

test("Enter in an EMPTY list-item EXITS the list to a root paragraph; a preceding item is unaffected", () => {
  handle = mount(root, listWithEmptyLastItemDoc());
  const itemsBefore = root.querySelectorAll("li");
  expect(itemsBefore).toHaveLength(2);
  const emptyLi = itemsBefore[1]!;
  placeCaretIn(emptyLi, 0); // element-addressed -- the item's only child is a caret-filler <br>

  fireEnter();

  // Only ONE <li> remains (the exited item is no longer a list-item at all);
  // the preceding item is untouched.
  const itemsAfter = root.querySelectorAll("li");
  expect(itemsAfter).toHaveLength(1);
  expect(itemsAfter[0]!.textContent).toBe("abc");
  const ul = root.querySelector("ul");
  expect(ul).not.toBeNull(); // the list itself survives -- it still has one live item
  expect(ul!.children).toHaveLength(1);

  // The exited item is now a root <p>, empty, with the caret inside it.
  const p = root.querySelector("p");
  expect(p).not.toBeNull();
  expect(p!.textContent).toBe("");
  const sel = window.getSelection()!;
  expect(p!.contains(sel.anchorNode)).toBe(true);
  expect(blockType()).toBe("paragraph");
});

test("Enter in a non-list paragraph splits into two paragraphs, unchanged (regression -- no list behavior)", () => {
  handle = mount(root, oneBlockDoc("xy"));
  const p = root.querySelector("p")!;
  selectIn(p, 1); // caret after 'x'

  fireEnter();

  expect(root.querySelector("ul")).toBeNull();
  expect(root.querySelector("li")).toBeNull();
  const ps = root.querySelectorAll("p");
  expect(ps).toHaveLength(2);
  expect(ps[0]!.textContent).toBe("x");
  expect(ps[1]!.textContent).toBe("y");
});
