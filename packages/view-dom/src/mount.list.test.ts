// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, blockTypeAt, parentAt, offsetOf } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

// Task 1 of the m3.1c-list-input slice: toggleList() -- a paragraph <->
// bullet-list toggle composed entirely from existing ops (turnInto + indent,
// plus spliceAt for a brand-new list) -- and activeMarks() gaining
// `blockType`. Mirrors mount.api.test.ts's mount + real-Selection caret
// harness throughout.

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

// --- toggle ON: NEW list ---

test("toggleList() on a single paragraph turns it into a new bullet list", () => {
  handle = mount(root, oneBlockDoc("abc"));
  const p = root.querySelector("p");
  if (!p) throw new Error("expected a rendered <p>");
  selectIn(p, 1); // caret after 'a'

  handle.toggleList();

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

  expect(handle.activeMarks().blockType).toBe("list-item");
});

// --- toggle ON: JOIN a preceding list ---

test("toggleList() on a paragraph right after a list-item JOINS that list (one <ul>, not two)", () => {
  handle = mount(root, twoBlockDoc("p1", "p2"));
  const firstP = root.querySelectorAll("p")[0]!;
  selectIn(firstP, 1);
  handle.toggleList(); // p1 -> its own new list

  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect(root.querySelectorAll("p")).toHaveLength(1);

  const secondP = root.querySelector("p")!;
  selectIn(secondP, 1);
  handle.toggleList(); // p2 -> joins p1's list, doesn't start its own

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

// --- toggle OFF ---

test("toggleList() on a list-item toggles it back to a top-level paragraph", () => {
  handle = mount(root, oneItemListDoc("abc"));
  const li = root.querySelector("li");
  if (!li) throw new Error("expected a rendered <li>");
  selectIn(li, 1);

  handle.toggleList();

  // No more <li> -- the item is a top-level paragraph again. (This is a
  // SINGLE-item list, so the now-childless `list` marker itself is left in
  // the doc/DOM as an empty <ul> -- Task 1's toggle-off is turnInto+indent
  // ONLY, composed from existing ops; pruning an orphaned empty container is
  // out of scope here, per the brief. Not asserted null.)
  expect(root.querySelector("li")).toBeNull();
  const p = root.querySelector("p");
  expect(p).not.toBeNull();
  expect(p!.textContent).toBe("abc");

  const d = handle.getDoc();
  const off = offsetOf(d, pid("a", 1))!;
  expect(blockTypeAt(d, off) ?? "paragraph").toBe("paragraph");
  expect(parentAt(d, off)).toBe("root");

  expect(handle.activeMarks().blockType ?? "paragraph").toBe("paragraph");
});

// --- activeMarks().blockType ---

test("activeMarks().blockType reports paragraph vs list-item at the caret", () => {
  handle = mount(root, oneBlockDoc("abc"));
  const p = root.querySelector("p")!;
  selectIn(p, 1);
  expect(handle.activeMarks().blockType ?? "paragraph").toBe("paragraph");
  handle.destroy();

  handle = mount(root, oneItemListDoc("xyz"));
  const li = root.querySelector("li")!;
  selectIn(li, 1);
  expect(handle.activeMarks().blockType).toBe("list-item");
});
