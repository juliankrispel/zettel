// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { defaultBlocks, doc, marker, text, pid } from "@zettel/model";
import { tableIsland, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { defaultViews } from "./default-views.js";
import { setBlockType } from "./default-keys.js";

// The production "current selection as model offsets" accessor (the seam gap the
// mount-transaction-seam slice surfaced -- see the verdict's
// "A production selection->model-offset seam on `Editor`" deferral). Unblocks comment
// CREATION in the collab prototype's seam-demo page: buildComment needs the live DOM
// selection's [from, to) as MODEL offsets, and until now the only DOM->offset accessor
// (debugResolveDomPoint) was TEST/DEBUG ONLY. selectionOffsets() runs the SAME
// resolveRange path onInput/dispatch already use, promoted to a real API entry.

const oneBlockDoc = (str: string) => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), str));

const ISLAND = pid("t", 0);
const ROW0 = pid("r", 0);
const COL0 = pid("c", 0);
// A doc whose single paragraph contains a 1x1 table; the one cell holds "AA".
const oneByOneTableDoc = () => {
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "AA"));
  const t = tableIsland(ISLAND, [ROW0], [COL0], { [cellKey(ROW0, COL0)]: cell });
  return doc(marker(pid("p", 0), "paragraph"), t);
};
const cellDataZ = `${ISLAND.peer}:${ISLAND.counter}|${cellKey(ROW0, COL0)}`;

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

// Resolves a character offset within `el`'s text content (across any mark-wrapper
// elements) to a {node, offset} DOM point.
const domPointAt = (el: Element, charOffset: number): { node: Node; offset: number } => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = charOffset;
  let last: Text | null = null;
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
    const t = n as Text;
    if (remaining <= t.data.length) return { node: t, offset: remaining };
    remaining -= t.data.length;
    last = t;
  }
  if (last) return { node: last, offset: last.data.length };
  throw new Error("expected a text node");
};

// Selects chars [from, to) inside `el` (a real, non-collapsed Selection when from !== to).
const selectRangeIn = (el: Element, from: number, to: number): void => {
  const a = domPointAt(el, from);
  const b = domPointAt(el, to);
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection");
  sel.removeAllRanges();
  sel.addRange(range);
};

test("selectionOffsets() returns a root-level text selection as model offsets", () => {
  handle = mount(root, oneBlockDoc("hello world"));
  const p = root.querySelector("p")!;
  selectRangeIn(p, 2, 5); // chars "llo"
  // Content starts at model offset 1 (the marker occupies offset 0), so chars [2,5) -> model [3,6).
  expect(handle.selectionOffsets()).toEqual({ from: 3, to: 6 });
});

test("selectionOffsets() resolves a collapsed caret to from === to (not null)", () => {
  handle = mount(root, oneBlockDoc("hello"));
  const p = root.querySelector("p")!;
  selectRangeIn(p, 3, 3); // caret between 'l' and 'o'
  expect(handle.selectionOffsets()).toEqual({ from: 4, to: 4 });
});

test("selectionOffsets() returns null when there is no selection", () => {
  handle = mount(root, oneBlockDoc("hello"));
  window.getSelection()?.removeAllRanges();
  expect(handle.selectionOffsets()).toBeNull();
});

test("selectionOffsets() returns null for a selection inside a table cell (nested-host limitation)", () => {
  handle = mount(root, oneByOneTableDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  const td = root.querySelector<HTMLElement>(`[data-z-slot="${cellDataZ}"]`)!;
  expect(td).toBeTruthy();
  expect(td.textContent).toBe("AA");
  // A selection whose anchor is inside the cell host is foreign to the ROOT binding: the
  // root-delegated accessor returns null (Minor nested-host limitation) rather than a bogus
  // root-space offset from resolving cell DOM nodes against the root's offset map.
  const cellP = td.querySelector("p")!;
  selectRangeIn(cellP, 0, 2); // select "AA" inside the cell
  expect(handle.selectionOffsets()).toBeNull();
});

test("activeSelection() resolves table-cell offsets and reports the slot path", () => {
  handle = mount(root, oneByOneTableDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  const td = root.querySelector<HTMLElement>(`[data-z-slot="${cellDataZ}"]`)!;
  selectRangeIn(td.querySelector("p")!, 0, 2);

  expect(handle.activeSelection()).toEqual({
    from: 1,
    to: 3,
    path: [{ islandId: ISLAND, slotId: cellKey(ROW0, COL0) }],
  });
  // The root-only seam remains intentionally unchanged for comments/presence.
  expect(handle.selectionOffsets()).toBeNull();
});

test("public block commands route to the table-cell binding that owns the selection", () => {
  handle = mount(root, oneByOneTableDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  const td = root.querySelector<HTMLElement>(`[data-z-slot="${cellDataZ}"]`)!;
  selectRangeIn(td.querySelector("p")!, 1, 1);

  handle.run(setBlockType(defaultBlocks["heading-2"]));

  expect(td.querySelector("h2")?.textContent).toBe("AA");
  expect(root.querySelector("table")?.closest("p")).not.toBeNull();
});
