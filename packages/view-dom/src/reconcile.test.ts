// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import {
  doc, marker, text, pid, applyOp, addMark, removeMark,
  sumTree, spliceAt, createAllocator, offsetOf, serializePositionId, type Doc,
} from "@zettel/model";
import { tableIsland, registerBuiltinIslandsForTest, cellKey, builtinViewsForTest } from "@zettel/test-islands";
import { project, projector } from "@zettel/projection";
import { render } from "./render.js";
import { reconcile } from "./reconcile.js";
import { domPointToOffset, offsetToDomPoint } from "./selection.js";

registerBuiltinIslandsForTest();

test("reconciling details preserves its native open state and disclosure DOM", () => {
  const details = pid("a", 0), body = pid("a", 20);
  const d1 = doc(
    marker(details, "details"), text(pid("a", 1), "Details"),
    marker(body, "paragraph", {}, details), text(pid("a", 21), "Body"),
  );
  const { root } = render(d1, project(d1));
  const disclosure = root.querySelector("details")!;
  const summary = disclosure.querySelector("summary")!;
  const paragraph = disclosure.querySelector("p")!;
  disclosure.open = true;

  const d2 = doc(
    marker(details, "details"), text(pid("a", 1), "More details"),
    marker(body, "paragraph", {}, details), text(pid("a", 21), "Body"),
  );
  reconcile(root, project(d2));

  expect(root.querySelector("details")).toBe(disclosure);
  expect(disclosure.open).toBe(true);
  expect(disclosure.querySelector("summary")).toBe(summary);
  expect(summary.textContent).toBe("More details");
  expect(disclosure.querySelector("p")).toBe(paragraph);
});

test("reconciling marked inline content: adding a mark to an unmarked run does not duplicate the untouched marked run (CRITICAL repro)", () => {
  // d1: "a" (unmarked) + "b" (bold) -> DOM: a<strong>b</strong>
  const d1base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "a"), text(pid("base", 2), "b"));
  const d1 = applyOp(d1base, addMark(d1base, 2, 3, "bold", pid("base", 5), true)); // bold over "b"
  const { root } = render(d1, project(d1));
  const p = root.children[0] as HTMLElement;
  expect(p.tagName).toBe("P");
  const strongEl = p.querySelector("strong")!;
  expect(strongEl).not.toBeNull();
  const boldTextNode = strongEl.childNodes[0]!;
  expect(boldTextNode.textContent).toBe("b");

  // d2: same bold-over-"b" mark (UNCHANGED), plus a NEW italic-over-"a" mark.
  const d2base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "a"), text(pid("base", 2), "b"));
  let d2 = applyOp(d2base, addMark(d2base, 2, 3, "bold", pid("base", 5), true)); // same bold mark
  d2 = applyOp(d2, addMark(d2, 1, 2, "italic", pid("base", 6), true)); // italic over "a"
  reconcile(root, project(d2));

  // Block element identity preserved.
  expect(root.children[0]!).toBe(p);
  // No duplication: exactly two top-level inline nodes, <em> and <strong>.
  expect(p.childNodes).toHaveLength(2);
  const [n0, n1] = Array.from(p.childNodes) as [HTMLTableCellElement, HTMLTableCellElement];
  expect(n0.tagName).toBe("EM");
  expect(n0.textContent).toBe("a");
  expect(n1.tagName).toBe("STRONG");
  expect(n1.textContent).toBe("b");
  // The bold run's text node identity is preserved (unchanged run reuses its text node).
  expect(n1.childNodes[0]!).toBe(boldTextNode);
  expect(p.textContent).toBe("ab");
});

test("reconciling marked inline content: toggling bold off removes the <strong> wrapper and keeps the text", () => {
  const d1base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "a"), text(pid("base", 2), "b"));
  const d1 = applyOp(d1base, addMark(d1base, 2, 3, "bold", pid("base", 5), true)); // bold over "b"
  const { root } = render(d1, project(d1));
  const p = root.children[0] as HTMLElement;
  expect(p.querySelector("strong")).not.toBeNull();

  const d2base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "a"), text(pid("base", 2), "b"));
  let d2 = applyOp(d2base, addMark(d2base, 2, 3, "bold", pid("base", 5), true));
  d2 = applyOp(d2, removeMark(d2, 2, 3, "bold", pid("base", 6)));
  reconcile(root, project(d2));

  expect(root.children[0]!).toBe(p);
  expect(p.querySelector("strong")).toBeNull();
  expect(p.textContent).toBe("ab");
});

test("reconciling marked inline content: a text edit inside a bold run (same attrs) preserves the bold text node's identity", () => {
  const d1base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "a"), text(pid("base", 2), "bold"));
  const d1 = applyOp(d1base, addMark(d1base, 2, 6, "bold", pid("base", 5), true)); // bold over "bold"
  const { root } = render(d1, project(d1));
  const p = root.children[0] as HTMLElement;
  const strongEl = p.querySelector("strong")!;
  const boldTextNode = strongEl.childNodes[0]!;
  expect(boldTextNode.textContent).toBe("bold");

  const d2base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "a"), text(pid("base", 2), "BOLDER"));
  const d2 = applyOp(d2base, addMark(d2base, 2, 8, "bold", pid("base", 5), true)); // bold over "BOLDER"
  reconcile(root, project(d2));

  expect(root.children[0]!).toBe(p);
  const newStrongEl = p.querySelector("strong")!;
  expect(newStrongEl.childNodes[0]!).toBe(boldTextNode);
  expect(boldTextNode.textContent).toBe("BOLDER");
});

test("reconciling marked inline content: a block with BOTH its own inline text and a child block keeps the inline content before the child in document order", () => {
  // list-item can contain a nested list (the default schema's nesting rule lets a list-item
  // hold a paragraph or a list) while also carrying its own inline
  // text -- a block can legitimately have non-empty `inline` AND non-empty `children` at once.
  const d1base = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "item"),
    marker(pid("a", 10), "list", {}, pid("a", 1)),
    marker(pid("a", 11), "list-item", {}, pid("a", 10)), text(pid("a", 12), "sub"),
  );
  const { root } = render(d1base, project(d1base));
  const outerItemEl = root.children[0]!.children[0] as HTMLElement; // <li data-z="a:1">
  expect(outerItemEl.tagName).toBe("LI");
  const nestedListEl = outerItemEl.children[0] as HTMLElement; // the nested <ul>
  expect(nestedListEl.tagName).toBe("UL");
  const nestedItemEl = nestedListEl.children[0] as HTMLElement;

  // Mark the outer list-item's own text italic; the nested list is UNCHANGED.
  const d2base = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "item"),
    marker(pid("a", 10), "list", {}, pid("a", 1)),
    marker(pid("a", 11), "list-item", {}, pid("a", 10)), text(pid("a", 12), "sub"),
  );
  const d2 = applyOp(d2base, addMark(d2base, 2, 6, "italic", pid("a", 20), true)); // italic over "item"
  reconcile(root, project(d2));

  expect(root.children[0]!.children[0]!).toBe(outerItemEl);
  // Document order: the outer item's own inline content (now <em>item</em>) precedes its
  // child block (the nested <ul>) -- NOT the other way around.
  expect(outerItemEl.childNodes).toHaveLength(2);
  expect(outerItemEl.childNodes[0]!.nodeName).toBe("EM");
  expect(outerItemEl.childNodes[0]!.textContent).toBe("item");
  expect(outerItemEl.childNodes[1]!).toBe(nestedListEl);
  expect(nestedListEl.children[0]!).toBe(nestedItemEl);
  expect(nestedItemEl.textContent).toBe("sub");
});

test("reconciling marked inline content: a block with own inline text AND a child block does NOT detach the unchanged child block when only the parent's own text changes (minimal-move, not detach-all)", () => {
  // Same combined-content shape as the test above (list-item with its own text plus a nested
  // sub-list), but this one asserts the actual DOM-mutation MECHANISM, not just that the
  // element reference survives -- `.remove()` followed by re-`insertBefore` leaves the SAME
  // object reference (`===` still passes) but is a detach+reattach cycle that collapses any
  // live Selection/Range anchored inside the child (see 018c4b3's MINIMAL-MOVE guarantee).
  // Spying on the nested list element's own `remove` method catches that cycle directly,
  // which a bare `===` identity check on the element cannot.
  const d1base = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "item"),
    marker(pid("a", 10), "list", {}, pid("a", 1)),
    marker(pid("a", 11), "list-item", {}, pid("a", 10)), text(pid("a", 12), "sub"),
  );
  const { root } = render(d1base, project(d1base));
  const outerItemEl = root.children[0]!.children[0] as HTMLElement; // <li data-z="a:1">
  const nestedListEl = outerItemEl.children[0] as HTMLElement; // the nested <ul>, UNCHANGED below
  const removeSpy = vi.spyOn(nestedListEl, "remove");

  // Mark the outer list-item's own text italic; the nested list is UNCHANGED.
  const d2base = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "item"),
    marker(pid("a", 10), "list", {}, pid("a", 1)),
    marker(pid("a", 11), "list-item", {}, pid("a", 10)), text(pid("a", 12), "sub"),
  );
  const d2 = applyOp(d2base, addMark(d2base, 2, 6, "italic", pid("a", 20), true)); // italic over "item"
  reconcile(root, project(d2));

  expect(removeSpy).not.toHaveBeenCalled();
  expect(outerItemEl.children[1]!).toBe(nestedListEl);
  expect(outerItemEl.childNodes[0]!.nodeName).toBe("EM");
  expect(outerItemEl.childNodes[1]!).toBe(nestedListEl);
});

test("reconciling marked inline content: block element identity is preserved on a format toggle", () => {
  const d1 = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  const { root } = render(d1, project(d1));
  const p = root.children[0] as HTMLElement;

  const d2base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  const d2 = applyOp(d2base, addMark(d2base, 1, 3, "bold", pid("base", 5), true)); // bold over "hi"
  reconcile(root, project(d2));

  expect(root.children[0]!).toBe(p);
  expect(p.querySelector("strong")).not.toBeNull();
  expect(p.textContent).toBe("hi");
});

test("text-only change in block 2 preserves block 1's element and updates block 2's text node data", () => {
  const d1 = doc(
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "one"),
    marker(pid("base", 3), "paragraph"), text(pid("base", 4), "two"),
  );
  const { root, map } = render(d1, project(d1));
  const block1El = root.children[0]!;
  const block2El = root.children[1]!;
  const block2TextNode = block2El.childNodes[0]!;

  const d2 = doc(
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "one"),
    marker(pid("base", 3), "paragraph"), text(pid("base", 4), "TWO changed"),
  );
  const newMap = reconcile(root, project(d2)).offsetMap;

  expect(root.children).toHaveLength(2);
  expect(root.children[0]!).toBe(block1El);
  expect(root.children[1]!).toBe(block2El);
  // The inline text node itself is preserved; only its .data changed.
  expect(block2El.childNodes[0]!).toBe(block2TextNode);
  expect(block2TextNode.textContent).toBe("TWO changed");
  expect(block1El.textContent).toBe("one");

  // Fresh OffsetMap has the same shape as render's.
  expect(newMap.blocks.get(block1El as HTMLElement)!.markerId).toEqual(pid("base", 0));
  expect(newMap.blocks.get(block2El as HTMLElement)!.markerId).toEqual(pid("base", 3));
  expect(newMap.blocks.get(block2El as HTMLElement)!.inlines[0]!.node).toBe(block2TextNode);
  expect(newMap.blocks.get(block2El as HTMLElement)!.inlines[0]!.len).toBe("TWO changed".length);
});

test("inserting a block between two preserves the originals and places the new one between", () => {
  const d1 = doc(
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "first"),
    marker(pid("base", 3), "paragraph"), text(pid("base", 4), "third"),
  );
  const { root } = render(d1, project(d1));
  const firstEl = root.children[0]!;
  const thirdEl = root.children[1]!;

  const d2 = doc(
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "first"),
    marker(pid("base", 5), "paragraph"), text(pid("base", 6), "second"),
    marker(pid("base", 3), "paragraph"), text(pid("base", 4), "third"),
  );
  const newMap = reconcile(root, project(d2)).offsetMap;

  expect(root.children).toHaveLength(3);
  expect(root.children[0]!).toBe(firstEl);
  expect(root.children[2]!).toBe(thirdEl);
  const middle = root.children[1]!;
  expect(middle.textContent).toBe("second");
  expect(middle.getAttribute("data-z")).toBe("base:5");
  expect(newMap.blocks.get(middle as HTMLElement)).toBeDefined();
});

test("removing a block removes its element and preserves the siblings' node identity", () => {
  const d1 = doc(
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "first"),
    marker(pid("base", 5), "paragraph"), text(pid("base", 6), "second"),
    marker(pid("base", 3), "paragraph"), text(pid("base", 4), "third"),
  );
  const { root } = render(d1, project(d1));
  const firstEl = root.children[0]!;
  const middleEl = root.children[1]!;
  const thirdEl = root.children[2]!;

  const d2 = doc(
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "first"),
    marker(pid("base", 3), "paragraph"), text(pid("base", 4), "third"),
  );
  const newMap = reconcile(root, project(d2)).offsetMap;

  expect(root.children).toHaveLength(2);
  expect(root.children[0]!).toBe(firstEl);
  expect(root.children[1]!).toBe(thirdEl);
  expect(root.contains(middleEl)).toBe(false);
  expect(newMap.blocks.has(middleEl as HTMLElement)).toBe(false);
});

test("reordering two blocks preserves both elements' identity and swaps DOM order", () => {
  const d1 = doc(
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "alpha"),
    marker(pid("base", 3), "paragraph"), text(pid("base", 4), "beta"),
  );
  const { root } = render(d1, project(d1));
  const alphaEl = root.children[0]!;
  const betaEl = root.children[1]!;

  // A doc where beta's marker now precedes alpha's marker in sequence order.
  const d2 = doc(
    marker(pid("base", 3), "paragraph"), text(pid("base", 4), "beta"),
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "alpha"),
  );
  reconcile(root, project(d2));

  expect(root.children).toHaveLength(2);
  expect(root.children[0]!).toBe(betaEl);
  expect(root.children[1]!).toBe(alphaEl);
});

test("reconciling a nested child block's text preserves parent and sibling child identity", () => {
  const d1 = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "one"),
    marker(pid("a", 3), "list-item", {}, pid("a", 0)), text(pid("a", 4), "two"),
  );
  const { root } = render(d1, project(d1));
  const listEl = root.children[0]!;
  const item1El = listEl.children[0]!;
  const item2El = listEl.children[1]!;

  const d2 = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "one"),
    marker(pid("a", 3), "list-item", {}, pid("a", 0)), text(pid("a", 4), "TWO"),
  );
  reconcile(root, project(d2));

  expect(root.children[0]!).toBe(listEl);
  expect(listEl.children[0]!).toBe(item1El);
  expect(listEl.children[1]!).toBe(item2El);
  expect(item2El.textContent).toBe("TWO");
});

test("a nested child block being inserted preserves the parent and the existing children", () => {
  const d1 = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "one"),
  );
  const { root } = render(d1, project(d1));
  const listEl = root.children[0]!;
  const item1El = listEl.children[0]!;

  const d2 = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "one"),
    marker(pid("a", 5), "list-item", {}, pid("a", 0)), text(pid("a", 6), "two"),
  );
  reconcile(root, project(d2));

  expect(root.children[0]!).toBe(listEl);
  expect(listEl.children).toHaveLength(2);
  expect(listEl.children[0]!).toBe(item1El);
  expect(listEl.children[1]!.textContent).toBe("two");
});

test("a block whose blockType changed keeps the same data-z but gets a new element with the new tag", () => {
  const d1 = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  const { root } = render(d1, project(d1));
  const originalEl = root.children[0]!;
  expect(originalEl.tagName).toBe("P");

  const d2 = doc(marker(pid("base", 0), "heading"), text(pid("base", 1), "hi"));
  const newMap = reconcile(root, project(d2)).offsetMap;

  expect(root.children).toHaveLength(1);
  const newEl = root.children[0]!;
  expect(newEl.tagName).toBe("H1");
  expect(newEl).not.toBe(originalEl);
  expect(newEl.getAttribute("data-z")).toBe("base:0");
  expect(newEl.textContent).toBe("hi");
  expect(newMap.blocks.get(newEl as HTMLElement)).toBeDefined();
  expect(newMap.blocks.has(originalEl as HTMLElement)).toBe(false);
});

test("a block's canonical CLI handle is its native anchor id through initial render and tag replacement", () => {
  const blockId = pid("writer@example.com", 42);
  const handle = serializePositionId(blockId);
  const d1 = doc(marker(blockId, "paragraph"), text(pid("writer@example.com", 43), "hi"));
  const { root } = render(d1, project(d1));
  const originalEl = root.children[0] as HTMLElement;

  expect(originalEl.id).toBe(handle);
  expect(originalEl.getAttribute("data-z")).toBe("writer@example.com:42");

  const d2 = doc(marker(blockId, "heading"), text(pid("writer@example.com", 43), "hi"));
  reconcile(root, project(d2));
  const replacementEl = root.children[0] as HTMLElement;

  expect(replacementEl).not.toBe(originalEl);
  expect(replacementEl.tagName).toBe("H1");
  expect(replacementEl.id).toBe(handle);
  expect(replacementEl.getAttribute("data-z")).toBe("writer@example.com:42");
});

test("reconcile on an empty block adds and removes the <br> filler consistently with render", () => {
  const d1 = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  const { root } = render(d1, project(d1));
  const el = root.children[0]!;
  expect(el.querySelector("br")).toBeNull();

  const d2 = doc(marker(pid("base", 0), "paragraph"));
  reconcile(root, project(d2));
  expect(root.children[0]!).toBe(el);
  expect(el.innerHTML).toBe("<br>");

  const d3 = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "back"));
  reconcile(root, project(d3));
  expect(root.children[0]!).toBe(el);
  expect(el.querySelector("br")).toBeNull();
  expect(el.textContent).toBe("back");
});

test("reconcile's OffsetMap orders nested block entries post-order, like render's, so caret resolution still finds the deepest block", () => {
  // Regression test: map.blocks must iterate children before their parent (see the
  // findBlock comment in selection.ts) both when built by render AND by reconcile.
  const d1 = doc(
    marker(pid("b", 0), "list"),
    marker(pid("b", 1), "list-item", {}, pid("b", 0)), text(pid("b", 2), "aa"),
    marker(pid("b", 20), "list-item", {}, pid("b", 0)), text(pid("b", 21), "bb"),
  );
  const { root } = render(d1, project(d1));

  // Reconcile against an equivalent doc (text-only change) so the map is rebuilt fresh
  // by reconcile rather than by render.
  const d2 = doc(
    marker(pid("b", 0), "list"),
    marker(pid("b", 1), "list-item", {}, pid("b", 0)), text(pid("b", 2), "aa"),
    marker(pid("b", 20), "list-item", {}, pid("b", 0)), text(pid("b", 21), "bb changed"),
  );
  const map = reconcile(root, project(d2)).offsetMap;

  const item2 = root.children[0]!.children[1]!;
  const item2Text = item2.childNodes[0]!;
  expect(item2Text.textContent).toBe("bb changed");

  const offset = domPointToOffset(d2, map, item2Text, 1);
  // If findBlock incorrectly matched the outer <ul> (whose own inlines are empty)
  // instead of the <li>, this would come back as 1 (the list's own content-start)
  // instead of 6 (item2's content-start, one past "b").
  expect(offset).toBe(6);
});

test("a container block's blockType change preserves descendant block element identity", () => {
  // blockquote and list-item can both contain a paragraph child (the default schema's
  // nesting rule), so retagging the container from one to the
  // other while the child is untouched is a reachable case, not a hypothetical one.
  const d1 = doc(
    marker(pid("base", 0), "blockquote"),
    marker(pid("base", 1), "paragraph", {}, pid("base", 0)), text(pid("base", 2), "hi"),
  );
  const { root } = render(d1, project(d1));
  const containerEl = root.children[0]!;
  expect(containerEl.tagName).toBe("BLOCKQUOTE");
  const childEl = containerEl.children[0]!;
  expect(childEl.tagName).toBe("P");
  const childTextNode = childEl.childNodes[0]!;

  const d2 = doc(
    marker(pid("base", 0), "list-item"),
    marker(pid("base", 1), "paragraph", {}, pid("base", 0)), text(pid("base", 2), "hi"),
  );
  const newMap = reconcile(root, project(d2)).offsetMap;

  expect(root.children).toHaveLength(1);
  // Retagging to `list-item` makes the block root-invalid (the schema's nesting rule:
  // root holds no list-items), so the reading encloses it in a shadow `<ul>`. The container under test
  // is now one level down; the identity claims below are unchanged by that enclosure,
  // which is exactly what this test is here to check.
  const shadowEl = root.children[0]!;
  expect(shadowEl.tagName).toBe("UL");
  expect(shadowEl.hasAttribute("data-z")).toBe(false); // a shadow carries no record identity
  const newContainerEl = shadowEl.children[0]!;
  expect(newContainerEl.tagName).toBe("LI");
  // The container's own tag changed, so its identity loss is legitimate.
  expect(newContainerEl).not.toBe(containerEl);
  // But the untouched child block element must be REUSED (moved), not recreated.
  expect(newContainerEl.firstElementChild?.tagName).toBe("BR");
  expect(childEl.parentElement).toBe(newContainerEl);
  expect(childEl.childNodes[0]!).toBe(childTextNode);
  expect(childEl.textContent).toBe("hi");
  expect(newMap.blocks.get(childEl as HTMLElement)).toBeDefined();
  expect(newMap.blocks.get(childEl as HTMLElement)!.markerId).toEqual(pid("base", 1));
});

test("reconciling a link mark's URL change: block identity preserved, touched === 1, new href shown (proves reconcile.ts is tag-agnostic for <a>, zero changes needed)", () => {
  const d1base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  const d1 = applyOp(d1base, addMark(d1base, 1, 3, "link", pid("base", 5), "https://old.example"));
  const { root } = render(d1, project(d1));
  const p = root.children[0] as HTMLElement;
  const oldA = p.querySelector("a")!;
  expect(oldA).not.toBeNull();
  expect(oldA.getAttribute("href")).toBe("https://old.example");
  const linkTextNode = oldA.childNodes[0]!;
  expect(linkTextNode.textContent).toBe("hi");

  // Same block, URL changed: remove the old link mark and add a new one with a higher id
  // (a fresh addMark supersedes, same as removeMark + addMark would).
  const d2base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  let d2 = applyOp(d2base, addMark(d2base, 1, 3, "link", pid("base", 5), "https://old.example"));
  d2 = applyOp(d2, removeMark(d2, 1, 3, "link", pid("base", 6)));
  d2 = applyOp(d2, addMark(d2, 1, 3, "link", pid("base", 7), "https://new.example"));
  const result = reconcile(root, project(d2));

  expect(result.touched).toBe(1);
  expect(root.children[0]!).toBe(p); // block element identity preserved
  const newA = p.querySelector("a")!;
  expect(newA).not.toBeNull();
  expect(newA.getAttribute("href")).toBe("https://new.example");
  expect(newA.textContent).toBe("hi");
});

test("reconciling a bold edit to the MIDDLE of a fully-linked run: the run enters the shared anchor (still ONE <a>, now with a nested <strong>), touched === 1, block identity preserved, and text-node identities preserved for the unchanged link segments -- then the reverse (removing the bold) collapses back to one <a> with no <strong>", () => {
  // d1: whole text "linktext" under one link mark, no bold -> DOM: one <a> wrapping a single
  // bare text node.
  const d1base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "linktext"));
  const d1 = applyOp(d1base, addMark(d1base, 1, 9, "link", pid("base", 5), "https://z"));
  const { root } = render(d1, project(d1));
  const p = root.children[0] as HTMLElement;
  expect(p.querySelectorAll("a")).toHaveLength(1);
  const oldA = p.querySelector("a")!;
  expect(oldA.childNodes).toHaveLength(1);
  const wholeTextNode = oldA.childNodes[0]!;
  expect(wholeTextNode.textContent).toBe("linktext");
  expect(p.querySelector("strong")).toBeNull();

  // d2: same link, PLUS bold over the middle "kte" (offsets 4..7) -- the projector now splits
  // this into three runs (link / link+bold / link) that must coalesce back under one <a>.
  const d2base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "linktext"));
  let d2 = applyOp(d2base, addMark(d2base, 1, 9, "link", pid("base", 5), "https://z"));
  d2 = applyOp(d2, addMark(d2, 4, 7, "bold", pid("base", 6), true));
  const result2 = reconcile(root, project(d2));

  expect(result2.touched).toBe(1); // one changed block
  expect(root.children[0]!).toBe(p); // block identity preserved

  expect(p.querySelectorAll("a")).toHaveLength(1); // still ONE anchor, not three
  const midA = p.querySelector("a")!;
  expect(midA.getAttribute("href")).toBe("https://z");
  expect(midA.textContent).toBe("linktext");
  expect(midA.childNodes).toHaveLength(3);
  const [pre, strong, post] = Array.from(midA.childNodes) as [Node, HTMLElement, Node];
  expect(pre.nodeType).toBe(Node.TEXT_NODE);
  expect(pre.textContent).toBe("lin");
  expect(strong.tagName).toBe("STRONG");
  expect(strong.textContent).toBe("kte");
  expect(post.nodeType).toBe(Node.TEXT_NODE);
  expect(post.textContent).toBe("xt");
  // Positional reuse: run 0 ("lin"/prefix of the old whole-text node) and the tail segment
  // are patched from the SAME original text node instance where positional index lines up.
  // The original single run (index 0, "linktext") is reused as index 0's node ("lin") --
  // same Text instance, `.data` patched down to the new run's slice.
  expect(pre).toBe(wholeTextNode);

  // d3: remove the bold -> back to one <a>, no <strong>, single bare text node.
  const d3base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "linktext"));
  let d3 = applyOp(d3base, addMark(d3base, 1, 9, "link", pid("base", 5), "https://z"));
  d3 = applyOp(d3, addMark(d3, 4, 7, "bold", pid("base", 6), true));
  d3 = applyOp(d3, removeMark(d3, 4, 7, "bold", pid("base", 7)));
  const result3 = reconcile(root, project(d3));

  expect(result3.touched).toBe(1);
  expect(root.children[0]!).toBe(p);
  expect(p.querySelectorAll("a")).toHaveLength(1);
  const finalA = p.querySelector("a")!;
  expect(finalA.getAttribute("href")).toBe("https://z");
  expect(finalA.textContent).toBe("linktext");
  expect(p.querySelector("strong")).toBeNull();
  expect(finalA.childNodes).toHaveLength(1);
});

test("reconciling identical trees is a no-op that preserves all node identities", () => {
  const d1 = doc(
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "one"),
    marker(pid("base", 3), "paragraph"), text(pid("base", 4), "two"),
  );
  const { root } = render(d1, project(d1));
  const block1El = root.children[0]!;
  const block2El = root.children[1]!;
  const text1Node = block1El.childNodes[0]!;
  const text2Node = block2El.childNodes[0]!;

  reconcile(root, project(d1));

  expect(root.children[0]!).toBe(block1El);
  expect(root.children[1]!).toBe(block2El);
  expect(block1El.childNodes[0]!).toBe(text1Node);
  expect(block2El.childNodes[0]!).toBe(text2Node);
});

// Regression test (M3.1c reconcile fix). `reconcile` rebuilds a FRESH `map.blocks` every call
// (see the file-level comment on `reconcile`). The reference-skip FAST PATH in
// `reconcileChildren` (`if (cached) { el = cached.el; map.blocks.set(el, cached.entry); ... }`)
// used to copy ONLY the reference-skipped block's OWN entry into that fresh map -- never its
// descendants'. For a LEAF block that's harmless (no descendants to lose). For a CONTAINER
// block (a `list` with `list-item` children) that gets reference-skipped because the edit
// landed in a SIBLING container instead, its children's entries were silently dropped from
// the fresh `map.blocks` every subsequent reconcile: `domPointToOffset` for a caret in that
// untouched container's child collapses to the container's own start, and `offsetToDomPoint`
// for an offset inside that child throws "offset maps to no block" -- both reachable on the
// production sumTree store (e.g. undo/redo restoring a selection into an untouched sibling
// list). Needs a sumTree fixture (not arrayStore) so the reference-skip fast path actually
// engages -- mirrors reconcile.incremental.test.ts's and incremental-gate.test.ts's leaf-sizing
// recipe and mount.nested.test.ts's nestedSumTreeDoc.
const twoSiblingListsDoc = (): Doc => {
  // List A: 2 items, sized to exactly fill 2 sumTree leaves -- list-marker + item0-marker +
  // item0-text(62) == 64 atoms; item1-marker + item1-text(63) == 64 atoms alone (identical
  // recipe to mount.nested.test.ts's nestedSumTreeDoc). List A totals exactly 128 atoms (2
  // leaves), so list B below starts on a fresh leaf boundary and is NEVER touched by an edit
  // confined to list A's leaves -- the precondition for list B's whole subtree (including its
  // children) to come back reference-identical from the projector.
  const runs = [
    marker(pid("a", 0), "list"),
    marker(pid("a", 10), "list-item", {}, pid("a", 0)),
    text(pid("a", 11), "AAA" + "a".repeat(59)), // 62 chars
    marker(pid("a", 100), "list-item", {}, pid("a", 0)),
    text(pid("a", 101), "BBB" + "b".repeat(60)), // 63 chars
    // List B: same shape, its own leaves, untouched by every edit below.
    marker(pid("b", 0), "list"),
    marker(pid("b", 10), "list-item", {}, pid("b", 0)),
    text(pid("b", 11), "CCC" + "c".repeat(59)), // 62 chars
    marker(pid("b", 100), "list-item", {}, pid("b", 0)),
    text(pid("b", 101), "DDD" + "d".repeat(60)), // 63 chars
  ];
  return { store: sumTree(runs), markOps: [] };
};

test("reference-skipped CONTAINER re-records its children into the fresh OffsetMap: a caret in an untouched sibling list's second item resolves to that item (not the list's own start), and offsetToDomPoint into it does not throw", () => {
  const doc1 = twoSiblingListsDoc();
  const p = projector();
  const tree1 = p.project(doc1);

  const root = document.createElement("div");
  const gen1 = reconcile(root, tree1, undefined);
  expect(gen1.removed).toBe(0);

  const listBEl = root.children[1]!;
  expect(listBEl.tagName).toBe("UL");
  const itemB1ElBefore = listBEl.children[1]!;

  // Edit ONLY inside list A's second item: a same-length-preserving delete (no leaf split),
  // well inside item A1's text -- list B's leaves are untouched, so the projector hands back
  // the SAME list-B BlockNode object (whole subtree, including its children) by reference.
  const alloc = createAllocator("edit", 1000);
  const lid = alloc.alloc(1)[0]!;
  const itemA1TextOffset = offsetOf(doc1, pid("a", 101))! + 5; // well inside item A1's text
  const doc2 = applyOp(doc1, spliceAt(doc1, itemA1TextOffset, 1, undefined, undefined, undefined, lid));

  const tree2 = p.project(doc2);
  // Precondition: list B's BlockNode is reference-identical across the edit -- the fast path's
  // trigger. If this ever fails, the assertions below would pass/fail for the wrong reason.
  expect(tree2.children[1]).toBe(tree1.children[1]);

  const gen2 = reconcile(root, tree2, gen1.nodeMap);
  const map = gen2.offsetMap;

  const listBElAfter = root.children[1]!;
  expect(listBElAfter).toBe(listBEl); // list B's own element survives by reference
  const itemB1El = listBElAfter.children[1]!;
  expect(itemB1El).toBe(itemB1ElBefore); // item B1's element also survives by reference

  // domPointToOffset for a caret addressed AT item B1 itself (the reviewer's repro: an
  // element-addressed collapsed selection landing at the block, e.g. `(li, 0)`) must resolve
  // to item B1's OWN content-start -- not list B's start (the pre-fix collapse).
  const itemB1Start = offsetOf(doc2, pid("b", 100))! + 1; // item B1's marker position + 1
  const listBStart = offsetOf(doc2, pid("b", 0))! + 1; // list B's own marker position + 1
  expect(itemB1Start).not.toBe(listBStart); // sanity: these really are different offsets
  const itemB1Text = "DDD" + "d".repeat(60);
  expect(domPointToOffset(doc2, map, itemB1El, 0)).toBe(itemB1Start);
  expect(domPointToOffset(doc2, map, itemB1El, 1)).toBe(itemB1Start + itemB1Text.length);

  // offsetToDomPoint for an offset inside item B1's text must resolve INTO item B1, not throw
  // "offset maps to no block" (the pre-fix crash reachable via writeCaret/writeSelection).
  const midB1Offset = itemB1Start + 3; // a few chars into item B1's own text
  const point = offsetToDomPoint(doc2, map, midB1Offset);
  expect(itemB1El.contains(point.node)).toBe(true);
});

test("reconcile keeps a table island's <table> shell and <td> cell hosts reference-stable (interior untouched) across an edit to a DIFFERENT, outer paragraph", () => {
  const T = pid("t", 0), R = pid("r", 0), C0 = pid("c", 0), C1 = pid("c", 1);
  const tableCells = {
    [cellKey(R, C0)]: doc(marker(pid("p0", 0), "paragraph"), text(pid("p0", 1), "A")),
    [cellKey(R, C1)]: doc(marker(pid("p1", 0), "paragraph"), text(pid("p1", 1), "B")),
  };
  const d1 = doc(
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"), // the outer paragraph (will be edited)
    marker(pid("base", 10), "paragraph"), tableIsland(T, [R], [C0, C1], tableCells), // the table (untouched)
  );
  const { root } = render(d1, project(d1), { views: builtinViewsForTest });
  expect(root.children).toHaveLength(2);

  const table = root.querySelector("table")!;
  expect(table).not.toBeNull();
  const [td0, td1] = Array.from(table.querySelectorAll("td")) as [HTMLTableCellElement, HTMLTableCellElement];
  expect(td0.textContent).toBe("A");
  expect(td1.textContent).toBe("B");
  const td0Para = td0.querySelector("p")!; // the cell's OWN interior element (rendered by renderBlock)
  const td1Para = td1.querySelector("p")!;

  // Edit ONLY the outer paragraph's text: "hi" -> "hiya". The table (and its cells' content)
  // is byte-for-byte the same run in d2 as in d1.
  const d2 = doc(
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hiya"),
    marker(pid("base", 10), "paragraph"), tableIsland(T, [R], [C0, C1], tableCells),
  );
  reconcile(root, project(d2), undefined, undefined, { views: builtinViewsForTest });

  // The outer paragraph's own edit actually landed.
  expect(root.children[0]!.textContent).toBe("hiya");

  // The table shell + its cell hosts are the SAME element instances as before the reconcile --
  // never torn down and rebuilt just because a SIBLING block's content changed.
  const tableAfter = root.querySelector("table")!;
  expect(tableAfter).toBe(table);
  expect(tableAfter.getAttribute("contenteditable")).toBe("false");
  const [td0After, td1After] = Array.from(tableAfter.querySelectorAll("td")) as [HTMLTableCellElement, HTMLTableCellElement];
  expect(td0After).toBe(td0);
  expect(td1After).toBe(td1);
  expect(td0After.getAttribute("contenteditable")).toBe("true");

  // The cells' INTERIOR was never touched (not even re-rendered in place): same child element
  // instances, same content, proving reconcile never descended into a cell host.
  expect(td0After.querySelector("p")).toBe(td0Para);
  expect(td1After.querySelector("p")).toBe(td1Para);
  expect(td0After.textContent).toBe("A");
  expect(td1After.textContent).toBe("B");
});
