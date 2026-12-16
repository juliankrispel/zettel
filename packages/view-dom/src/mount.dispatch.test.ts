// @vitest-environment jsdom
// Commands IN (the mount transaction seam): `MountHandle.dispatch`
// commits a caller-built op (or ops) through the SAME commit -> history -> render ->
// selection loop typing/toggleMark/toggleList use -- one undo unit, real render, no
// destroy()+remount. Two op families are gated: a plain text splice, and a path
// splice that changes a table's structure (addColumn).
import { test, expect, beforeEach, afterEach } from "vitest";
import { probe } from "./testing.js";
import { doc, marker, text, pid, materialize, positionCount, spliceAt, docAtPath, type Doc } from "@zettel/model";
import type { PositionId } from "@zettel/model";
import { tableIsland, cellKey, addColumn, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";

const oneBlockDoc = (str: string): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), str));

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

// Places a collapsed DOM Selection at `charOffset` inside `el`'s first text node --
// mirrors mount.backspace.test.ts's own domPointAt/selectIn helpers.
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

test("dispatch of a text (splice) op edits the doc and renders the DOM", () => {
  handle = mount(root, oneBlockDoc("hello"));
  const p = root.querySelector("p")!;
  selectIn(p, 2); // caret between "he" and "llo" -- offset 3 in doc terms (marker + 2 chars)

  handle.dispatch(spliceAt(handle.getDoc(), 3, 0, [text(pid("ins", 10), "XY")]));

  // materialize includes the paragraph marker's own " " (doc.ts's materialize: a marker
  // run renders as a literal space) -- " heXYllo", not "heXYllo".
  expect(materialize(handle.getDoc())).toBe(" heXYllo");
  expect(root.querySelector("p")!.textContent).toBe("heXYllo");
});

test("dispatch of a text op is a single undo unit: undo() reverts it exactly", () => {
  handle = mount(root, oneBlockDoc("hello"));
  const before = materialize(handle.getDoc());
  const p = root.querySelector("p")!;
  selectIn(p, 2);

  handle.dispatch(spliceAt(handle.getDoc(), 3, 0, [text(pid("ins", 10), "XY")]));
  expect(materialize(handle.getDoc())).not.toBe(before);

  handle.undo();
  expect(materialize(handle.getDoc())).toBe(before);
  expect(root.querySelector("p")!.textContent).toBe("hello");
});

test("dispatch accepts an array of ops as ONE compound transaction / ONE undo unit", () => {
  handle = mount(root, oneBlockDoc("hello"));
  const before = materialize(handle.getDoc());

  handle.dispatch([
    spliceAt(handle.getDoc(), 1, 0, [text(pid("ins1", 10), "A")]), // -> "Ahello"
  ]);
  const mid = handle.getDoc();
  handle.dispatch([
    spliceAt(mid, positionCount(mid), 0, [text(pid("ins2", 11), "B")]), // append "B" at doc end
  ]);
  expect(materialize(handle.getDoc())).toBe(" AhelloB");

  // two separate dispatch calls -> two undo units: one undo() only reverts the second.
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" Ahello");
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(before);
});

// --- structural island op: table addColumn ---

const ISLAND = pid("t", 0);
const ROW0 = pid("r", 0);
const COL0 = pid("c", 0);
const COL1 = pid("c", 1);

const cellDataZ = (rowCol: string): string => `${ISLAND.peer}:${ISLAND.counter}|${rowCol}`;

// A 1x2 table: cell (r0,c0) holds "AA", cell (r0,c1) holds "BB" -- mirrors
// mount.table.test.ts's twoCellTableDoc.
const twoCellTableDoc = (): Doc => {
  const cellA = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "AA"));
  const cellB = doc(marker(pid("m", 1), "paragraph"), text(pid("x", 1), "BB"));
  const t = tableIsland(ISLAND, [ROW0], [COL0, COL1], {
    [cellKey(ROW0, COL0)]: cellA,
    [cellKey(ROW0, COL1)]: cellB,
  });
  return doc(marker(pid("p", 0), "paragraph"), t);
};

// --- live shell-rebuild rebind bug: a LIVE dispatch(addColumn(...)) rebuilds the table
// shell (captureInline builds fresh <td> hosts, detaches the old ones). A surviving
// cell's slot key K0 persists across the rebuild, but its DOM host does not --
// ensureCells must REBIND K0 to the fresh host (destroy the stale binding, create a new
// one), not silently skip-create (key present) and then destroy-on-cleanup (host
// detached), which nets to NO binding at all and mis-routes a keystroke to the outer doc.

// Places a collapsed DOM Selection at `charOffset` inside the cell host's first paragraph
// text node -- mirrors mount.table.test.ts's own selectInCell helper.
const selectInCell = (td: HTMLElement, charOffset: number): void => {
  const p = td.querySelector("p");
  if (!p) throw new Error("expected a <p> inside the cell");
  const textNode = p.firstChild;
  if (!textNode || textNode.nodeType !== Node.TEXT_NODE) throw new Error("expected a text node inside the cell's <p>");
  const range = document.createRange();
  range.setStart(textNode, charOffset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection");
  sel.removeAllRanges();
  sel.addRange(range);
};
const fireInsertTextOn = (host: HTMLElement, data: string): void => {
  host.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};

test("a LIVE dispatch(addColumn(...)) keeps the surviving slot host and keeps edits routed to it", () => {
  handle = mount(root, twoCellTableDoc(), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const keyA = cellDataZ(cellKey(ROW0, COL0));
  const tdBefore = root.querySelector<HTMLElement>(`[data-z-slot="${keyA}"]`)!;
  // A binding's own function: a binding built again has a new one.
  const bindingBefore = probe(handle).debugCell(keyA)!.touched;

  handle.dispatch(addColumn(ISLAND, pid("zz", 0), COL1));

  expect(root.querySelectorAll("td")).toHaveLength(3);
  const td = root.querySelector<HTMLElement>(`[data-z-slot="${keyA}"]`)!;
  // The shell was rebuilt, but the cell's slot did not change: its <td> and binding are kept.
  expect(td).toBe(tdBefore);
  expect(td.textContent).toBe("AA");
  expect(probe(handle).debugCell(keyA)!.touched).toBe(bindingBefore);

  const topBefore = positionCount(handle.getDoc());
  selectInCell(td, 2); // caret after "AA"
  fireInsertTextOn(td, "Z");

  // The keystroke lifted a path-prefixed splice onto the cell's OWN slot -- the
  // top-level offset space (the table still counts as one position) is unchanged,
  // and the cell's slot doc (not the outer doc) picked up the new character.
  expect(positionCount(handle.getDoc())).toBe(topBefore);
  const slot = docAtPath(handle.getDoc(), [{ islandId: ISLAND, slotId: cellKey(ROW0, COL0) }]);
  expect(materialize(slot)).toContain("AAZ");
  expect(td.textContent).toBe("AAZ");

  // No browser mutation escaped preventDefault (the tell-tale of mis-routing to the
  // outer doc: isForeign(selAnchor()) fails to recognize the new host as owned).
  expect(probe(handle).escapes()).toBe(0);
});

test("dispatchRoot(addColumn(...)) is one undo unit: undo() redraws the table without the column and rebinds its cells", () => {
  handle = mount(root, twoCellTableDoc(), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const keyA = cellDataZ(cellKey(ROW0, COL0));
  const keyB = cellDataZ(cellKey(ROW0, COL1));
  const tdCount = root.querySelectorAll("td").length;
  const tdBefore = root.querySelector<HTMLElement>(`[data-z-slot="${keyA}"]`)!;

  handle.dispatchRoot(addColumn(ISLAND, pid("zz", 0), COL1));
  expect(root.querySelectorAll("td")).toHaveLength(tdCount + 1);
  expect(root.querySelector<HTMLElement>(`[data-z-slot="${keyA}"]`)).toBe(tdBefore);
  expect(probe(handle).debugCell(keyA)).toBeDefined();

  handle.undo();
  expect(root.querySelectorAll("td")).toHaveLength(tdCount);
  expect(probe(handle).debugCell(keyA)).toBeDefined();
  expect(probe(handle).debugCell(keyB)).toBeDefined();
  const td = root.querySelector<HTMLElement>(`[data-z-slot="${keyA}"]`)!;
  expect(root.contains(td)).toBe(true);

  selectInCell(td, 2);
  fireInsertTextOn(td, "Z");
  expect(td.textContent).toBe("AAZ");
  const slot = docAtPath(handle.getDoc(), [{ islandId: ISLAND, slotId: cellKey(ROW0, COL0) }]);
  expect(materialize(slot)).toContain("AAZ");
});

// --- Clock-dominance symmetry:
// `applyExternal` already advances the shared allocator's high-water past every id it
// integrates (mount.applyExternal.test.ts's own "Pin 1" test); `dispatch` commits
// CALLER-BUILT ops through the same commit -> history -> render -> selection loop, but
// with ids the CALLER minted -- possibly under mount's OWN peer (another session of the
// same user, or a caller that pre-allocated ids some other way). If dispatch never
// observes those ids, a LATER native edit (typing, toggleMark, ...) mints its own id
// straight off the allocator's untouched high-water, which can rank BELOW an id the
// caller already committed under the same peer -- silently losing pidCompare dominance
// for any future same-peer LWW comparison. This is the RED case: a
// dispatched op whose id counter is far ABOVE the allocator's current high-water, then a
// native edit right after -- the native edit's freshly-minted id must come out STRICTLY
// GREATER than the dispatched id's counter.
test("dispatch observes the ids in the ops it commits: a later native edit's id strictly dominates a same-peer dispatched id", () => {
  handle = mount(root, oneBlockDoc("hello"), { peer: "user" }); // allocator starts at counter 1
  const before = handle.getDoc();

  // A caller-built splice under the SAME peer as mount ("user"), with a counter far
  // ahead of the allocator's untouched high-water -- simulating another session of the
  // same user, or a caller that minted this id some other way.
  const dispatchedId: PositionId = pid("user", 500);
  handle.dispatch(spliceAt(before, positionCount(before), 0, [text(dispatchedId, "X")]));
  expect(materialize(handle.getDoc())).toBe(" helloX");

  // A native edit right after, caret explicitly placed at the doc's new end (after the
  // dispatched "X") so the appended text is unambiguous: insertText mints its own id
  // straight off the allocator.
  const p = root.querySelector("p")!;
  selectIn(p, 6); // "helloX" is 6 chars -- caret after the dispatched "X"
  handle.insertText("Y");
  expect(materialize(handle.getDoc())).toBe(" helloXY");

  const inserted = [...handle.getDoc().store.runs()].find(
    (r) => r.kind === "text" && !r.deleted && r.text.includes("Y"),
  ) as { kind: "text"; startId: PositionId; text: string } | undefined;
  expect(inserted).toBeDefined();
  // The run may have coalesced with the adjacent dispatched "X" run (contiguous same-kind
  // insert) -- locate "Y"'s OWN id within the run rather than assuming it's the run's
  // startId.
  const yIndex = inserted!.text.indexOf("Y");
  // The load-bearing assertion: the native edit's id must be under the SAME peer (both
  // mount and the dispatched op used "user") and STRICTLY dominate (greater counter than)
  // the dispatched id it followed -- not just "different". Absent the fix, the allocator's
  // high-water was never advanced by dispatch, so this mints at counter 1 (or wherever the
  // allocator's untouched sequence was), well UNDER 500 -- a collision at the pidCompare
  // dominance level, exactly what clock dominance (applyExternal's own guarantee) protects against.
  expect(inserted!.startId.peer).toBe("user");
  expect(inserted!.startId.counter + yIndex).toBeGreaterThan(dispatchedId.counter);
});
