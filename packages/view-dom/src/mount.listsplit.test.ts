// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

// Bug-fix slice: un-listing a list-item (Shift+Tab on a top-level item, or
// toggleList() off) used to TELEPORT the item to the bottom, below the rest
// of the list, instead of leaving it in place -- because the projection's
// buildForestFromCorrectedParents orders sibling/root blocks by their
// marker's DOCUMENT position, and the un-listed item's marker sits AFTER the
// `list` marker in the document. The fix (unlistSplitOps in mount.ts):
// relocate the SAME-list siblings that come AFTER the leaving item into a
// NEW root `list` marker inserted just before the first of them, so document
// order matches render order; and remove the original list if it has no
// items before the leaving one. Mirrors mount.list.test.ts/
// mount.listdepth.test.ts's mount + real-Selection caret harness + gesture-
// driven (mark-parented) fixture discipline throughout.

const oneBlockDoc = (str: string) => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), str));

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

const placeCaretIn = (el: Element, domOffset: number): void => {
  const range = document.createRange();
  range.setStart(el, domOffset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

const fireEnter = (): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

const fireInsertText = (data: string): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

const fireTab = (shiftKey = false): void => {
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

// Builds a 3-item list ("first", "second", "" [empty]) via the REAL
// toggleList()+Enter+insertText gesture, so every item is MARK-parented (not
// field-parented) -- required fixture discipline per the prior list slices'
// Critical findings (gating on raw `markerType` undercounts mark-parented
// siblings).
const buildThreeItemList = (): void => {
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length); // caret at end of "first"
  handle!.toggleList(); // "first" -> new list, item1 mark-parented
  let li = root.querySelector("li")!;
  selectIn(li, li.textContent!.length);
  fireEnter(); // item2, empty
  fireInsertText("second"); // item2 now "second"
  const items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length);
  fireEnter(); // item3, empty -- left as "" (empty last item)
};

test("Shift+Tab on the FIRST item of a 3-item list leaves it IN PLACE (regression for the teleport bug), splitting the list", () => {
  handle = mount(root, oneBlockDoc("first"));
  buildThreeItemList(); // <ul><li>first</li><li>second</li><li></li></ul>

  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect(root.querySelectorAll("li")).toHaveLength(3);

  const items = root.querySelectorAll("li");
  selectIn(items[0]!, 1); // caret in "first"

  fireTab(true); // Shift+Tab -- outdent the FIRST item

  // The bug: "first" used to teleport BELOW the remaining list. The fix: it
  // stays IN PLACE, above the remaining items -- root children in order are
  // <p>first</p> THEN <ul><li>second</li><li></li></ul>.
  const rootChildren = [...root.children];
  const pIdx = rootChildren.findIndex((c) => c.tagName === "P" && c.textContent === "first");
  const ulIdx = rootChildren.findIndex((c) => c.tagName === "UL");
  expect(pIdx).toBeGreaterThanOrEqual(0);
  expect(ulIdx).toBeGreaterThanOrEqual(0);
  expect(pIdx).toBeLessThan(ulIdx); // <p>first</p> comes BEFORE the <ul>, not after

  // Exactly one <ul>, with the two remaining items, in a NEW list marker (the
  // original list is gone -- it had no items before "first").
  const uls = root.querySelectorAll("ul");
  expect(uls).toHaveLength(1);
  expect(uls[0]!.children).toHaveLength(2);
  expect(uls[0]!.children[0]!.textContent).toBe("second");
  expect(uls[0]!.children[1]!.textContent).toBe("");

  const ps = root.querySelectorAll("p");
  expect(ps).toHaveLength(1);
  expect(ps[0]!.textContent).toBe("first");

  // Caret stays in "first".
  const sel = window.getSelection()!;
  expect(ps[0]!.contains(sel.anchorNode)).toBe(true);
  expect(sel.anchorOffset).toBe(1);
});

test("Shift+Tab on the MIDDLE item of a 3-item list splits the list around it", () => {
  handle = mount(root, oneBlockDoc("first"));
  buildThreeItemList(); // <ul><li>first</li><li>second</li><li></li></ul>

  const items = root.querySelectorAll("li");
  selectIn(items[1]!, 1); // caret in "second"

  fireTab(true); // Shift+Tab -- outdent the MIDDLE item

  // Root order: <ul>first</ul>, <p>second</p>, <ul>[empty]</ul>.
  const rootChildren = [...root.children];
  expect(rootChildren.map((c) => c.tagName)).toEqual(["UL", "P", "UL"]);

  const uls = root.querySelectorAll("ul");
  expect(uls).toHaveLength(2);
  expect(uls[0]!.children).toHaveLength(1);
  expect(uls[0]!.children[0]!.textContent).toBe("first");
  expect(uls[1]!.children).toHaveLength(1);
  expect(uls[1]!.children[0]!.textContent).toBe("");

  const ps = root.querySelectorAll("p");
  expect(ps).toHaveLength(1);
  expect(ps[0]!.textContent).toBe("second");

  const sel = window.getSelection()!;
  expect(ps[0]!.contains(sel.anchorNode)).toBe(true);
  expect(sel.anchorOffset).toBe(1);
});

test("Shift+Tab on the LAST item of a 3-item list is unchanged (regression): no new list marker, item lands below", () => {
  handle = mount(root, oneBlockDoc("first"));
  buildThreeItemList(); // <ul><li>first</li><li>second</li><li></li></ul>

  const items = root.querySelectorAll("li");
  placeCaretIn(items[2]!, 0); // item3 is empty (caret-filler <br>)

  fireTab(true); // Shift+Tab -- outdent the LAST item

  // No new list marker: exactly ONE <ul>, with the two preceding items, then
  // the paragraph below it.
  const rootChildren = [...root.children];
  expect(rootChildren.map((c) => c.tagName)).toEqual(["UL", "P"]);

  const uls = root.querySelectorAll("ul");
  expect(uls).toHaveLength(1);
  expect(uls[0]!.children).toHaveLength(2);
  expect(uls[0]!.children[0]!.textContent).toBe("first");
  expect(uls[0]!.children[1]!.textContent).toBe("second");

  const ps = root.querySelectorAll("p");
  expect(ps).toHaveLength(1);
  expect(ps[0]!.textContent).toBe("");

  const sel = window.getSelection()!;
  expect(ps[0]!.contains(sel.anchorNode)).toBe(true);
});

test("Shift+Tab on a SINGLE-item list outdents it to a bare paragraph, no <ul> remains", () => {
  handle = mount(root, oneBlockDoc("solo"));
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle.toggleList(); // "solo" -> one-item list

  expect(root.querySelectorAll("li")).toHaveLength(1);
  const li = root.querySelector("li")!;
  selectIn(li, 1);

  fireTab(true); // Shift+Tab

  expect(root.querySelectorAll("ul")).toHaveLength(0);
  expect(root.querySelectorAll("li")).toHaveLength(0);
  const ps = root.querySelectorAll("p");
  expect(ps).toHaveLength(1);
  expect(ps[0]!.textContent).toBe("solo");

  const sel = window.getSelection()!;
  expect(ps[0]!.contains(sel.anchorNode)).toBe(true);
  expect(sel.anchorOffset).toBe(1);
});

test("toggleList()-off on the FIRST item of a 3-item list splits the list the same way (no teleport)", () => {
  handle = mount(root, oneBlockDoc("first"));
  buildThreeItemList(); // <ul><li>first</li><li>second</li><li></li></ul>

  const items = root.querySelectorAll("li");
  selectIn(items[0]!, 1); // caret in "first"

  handle.toggleList(); // toggle OFF the FIRST item

  const rootChildren = [...root.children];
  const pIdx = rootChildren.findIndex((c) => c.tagName === "P" && c.textContent === "first");
  const ulIdx = rootChildren.findIndex((c) => c.tagName === "UL");
  expect(pIdx).toBeGreaterThanOrEqual(0);
  expect(ulIdx).toBeGreaterThanOrEqual(0);
  expect(pIdx).toBeLessThan(ulIdx); // in place, NOT teleported below

  const uls = root.querySelectorAll("ul");
  expect(uls).toHaveLength(1);
  expect(uls[0]!.children).toHaveLength(2);
  expect(uls[0]!.children[0]!.textContent).toBe("second");
  expect(uls[0]!.children[1]!.textContent).toBe("");

  const ps = root.querySelectorAll("p");
  expect(ps).toHaveLength(1);
  expect(ps[0]!.textContent).toBe("first");

  const sel = window.getSelection()!;
  expect(ps[0]!.contains(sel.anchorNode)).toBe(true);
  expect(sel.anchorOffset).toBe(1);
});

test("Undo after outdenting the first item restores the original single 3-item list exactly", () => {
  handle = mount(root, oneBlockDoc("first"));
  buildThreeItemList(); // <ul><li>first</li><li>second</li><li></li></ul>

  const beforeMaterialize = materialize(handle.getDoc());
  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect(root.querySelectorAll("li")).toHaveLength(3);

  const items = root.querySelectorAll("li");
  selectIn(items[0]!, 1);
  fireTab(true); // Shift+Tab -- outdent first item (splits the list)

  // Sanity: split happened.
  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect(root.querySelectorAll("p")).toHaveLength(1);

  handle.undo();

  // Original structure restored exactly: one <ul>, three <li>s, no <p>.
  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect(root.querySelectorAll("li")).toHaveLength(3);
  expect(root.querySelectorAll("p")).toHaveLength(0);
  const restoredItems = root.querySelectorAll("li");
  expect(restoredItems[0]!.textContent).toBe("first");
  expect(restoredItems[1]!.textContent).toBe("second");
  expect(restoredItems[2]!.textContent).toBe("");

  expect(materialize(handle.getDoc())).toBe(beforeMaterialize);
});

// --- Step 5: sub-list outdent, investigated and characterized (NOT fixed --
// verified CLEAN with NO code change) ---
//
// The `outdentItem` SUB-LIST branch (LP !== "root") was probed for the same
// class of bug: does outdenting the FIRST item of a nested sub-list teleport
// it relative to its still-nested siblings, the way the top-level case did?
// Empirically (this test), NO: the promoted item lands immediately after its
// former PARENT's entire subtree (nested siblings included), which is the
// ONLY structurally valid position for a promoted item -- an <li> cannot be
// split to interleave flat content around its own nested <ul>, and this
// matches standard outliner semantics (Notion/Workflowy: outdenting a
// sub-item makes it the ex-parent's next sibling, not something inserted
// before the ex-parent). Applying `unlistSplitOps`'s "new list marker for
// trailing siblings" treatment here would additionally be BLOCKED by
// containment (`list-item -> [paragraph, list]`; a `list` cannot be a direct
// child of another `list`, so a "new list, no parent field" the way the
// root-level fix does it has no legal home at the grandparent-list level).
// So the `outdentItem` sub-list branch is left UNCHANGED (no
// `unlistSplitOps` call) -- this test documents/locks in its already-correct
// behavior as a residual note for the verdict, not a residual DEFECT.
test("Shift+Tab outdents the FIRST item of a nested 2-item sub-list to become the parent's next sibling -- no teleport, sub-list branch left unchanged", () => {
  handle = mount(root, oneBlockDoc("a"));
  const p = root.querySelector("p")!;
  selectIn(p, 1);
  handle.toggleList(); // "a" -> new list, item1 "a"
  const li = root.querySelector("li")!;
  selectIn(li, 1);
  fireEnter(); // item2, empty, sibling of item1
  fireInsertText("b"); // item2 = "b"
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, 1); // caret in item2 ("b")
  fireTab(); // nest item2 under item1: item1 has sub-list L containing item2 ("b")

  // Add item3 ("c") as a SIBLING of item2 within the sub-list (Enter at end of nested item2).
  const innerLiBefore = root.querySelector("ul")!.children[0]!.querySelector("ul")!.children[0]!;
  selectIn(innerLiBefore, 1); // end of "b"
  fireEnter();
  fireInsertText("c");

  const beforeMaterialize = materialize(handle.getDoc());

  // Outdent the FIRST sub-item ("b").
  const subItemsBefore = root.querySelector("ul")!.children[0]!.querySelector("ul")!.querySelectorAll("li");
  expect(subItemsBefore).toHaveLength(2);
  expect(subItemsBefore[0]!.textContent).toBe("b");
  expect(subItemsBefore[1]!.textContent).toBe("c");
  selectIn(subItemsBefore[0]!, 1);
  fireTab(true); // Shift+Tab

  // "a" keeps its sub-list, now containing ONLY "c" -- "b" is NOT interleaved
  // there, and did NOT vanish or duplicate.
  const outerUl = root.querySelector("ul")!;
  expect(outerUl.children).toHaveLength(2); // item1 ("a"), item "b" (promoted)
  const item1Li = outerUl.children[0]!;
  expect(item1Li.childNodes[0]!.textContent).toBe("a");
  const innerUl = item1Li.querySelector("ul")!;
  expect(innerUl).not.toBeNull();
  expect(innerUl.children).toHaveLength(1);
  expect(innerUl.children[0]!.textContent).toBe("c");

  // "b" is promoted to be item1's NEXT SIBLING -- right after item1's WHOLE
  // subtree (including "c"), not before it and not interleaved.
  expect(outerUl.children[1]!.tagName).toBe("LI");
  expect(outerUl.children[1]!.textContent).toBe("b");
  expect(root.querySelectorAll("p")).toHaveLength(0); // still a list-item, not a paragraph

  // Caret stays in "b".
  const sel = window.getSelection()!;
  expect(outerUl.children[1]!.contains(sel.anchorNode)).toBe(true);

  // One undo unit: a single undo() call restores the pre-outdent structure exactly.
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(beforeMaterialize);
  const restoredOuterUl = root.querySelector("ul")!;
  const restoredInnerUl = restoredOuterUl.children[0]!.querySelector("ul")!;
  expect(restoredInnerUl.children).toHaveLength(2);
  expect(restoredInnerUl.children[0]!.textContent).toBe("b");
  expect(restoredInnerUl.children[1]!.textContent).toBe("c");
});
