// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, positionCount, tableIsland, cellKey, docAtPath, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

// Task 6 (editable-table-cells slice): a beforeinput inside a `ce=true` <td>
// cell host lifts a PATH-PREFIXED op onto the ONE outer doc, so a cell edit is
// a splice in the cell's slot (docAtPath), the top-level offset space still
// counts the whole table as one opaque position, the cell's <td> interior
// re-renders, and no browser mutation escapes preventDefault. Mirrors
// mount.nested.test.ts's real-dispatched-beforeinput + Range-construction
// harness, but the event is dispatched on the CELL host (as a real browser
// fires it: the td is the ce=true editing host inside the ce=false shell).

const ISLAND = pid("t", 0);
const ROW0 = pid("r", 0);
const COL0 = pid("c", 0);
const COL1 = pid("c", 1);

// A doc whose single paragraph contains a 1x1 table; the one cell holds "A".
const oneByOneTableDoc = (): Doc => {
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "A"));
  const t = tableIsland(ISLAND, [ROW0], [COL0], { [cellKey(ROW0, COL0)]: cell });
  return doc(marker(pid("p", 0), "paragraph"), t);
};

// A 1x2 table: cell (r0,c0) holds "AA", cell (r0,c1) holds "BB".
const twoCellTableDoc = (): Doc => {
  const cellA = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "AA"));
  const cellB = doc(marker(pid("m", 1), "paragraph"), text(pid("x", 1), "BB"));
  const t = tableIsland(ISLAND, [ROW0], [COL0, COL1], {
    [cellKey(ROW0, COL0)]: cellA,
    [cellKey(ROW0, COL1)]: cellB,
  });
  return doc(marker(pid("p", 0), "paragraph"), t);
};

const cellDataZ = (rowCol: string): string => `${ISLAND.agent}:${ISLAND.counter}|${rowCol}`;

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

// Places a collapsed DOM Selection at `charOffset` inside the cell host's first
// paragraph text node.
const selectInCell = (td: HTMLElement, charOffset: number): Text => {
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
  return textNode as Text;
};

const fireInsertTextOn = (host: HTMLElement, data: string): void => {
  host.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};

test("cell edit lifts a path-prefixed splice onto the outer doc's cell slot; top-level offset space is unchanged; the <td> re-renders; escapes()===0", () => {
  handle = mount(root, oneByOneTableDoc());
  const td = root.querySelector<HTMLElement>(`[data-z-cell="${cellDataZ(cellKey(ROW0, COL0))}"]`)!;
  expect(td).toBeTruthy();
  expect(td.textContent).toBe("A");

  const topBefore = positionCount(handle.getDoc());

  selectInCell(td, 1); // caret after the "A"
  fireInsertTextOn(td, "X");

  // (a) a path-scoped splice hit the outer doc's cell slot
  const slot = docAtPath(handle.getDoc(), [{ islandId: ISLAND, slotId: cellKey(ROW0, COL0) }]);
  expect(materialize(slot)).toContain("AX");

  // (b) the top-level offset space still counts the table as one position
  expect(positionCount(handle.getDoc())).toBe(topBefore);

  // (c) the cell interior re-rendered to show the new text
  expect(td.textContent).toBe("AX");

  // (d) no browser mutation slipped past preventDefault
  expect(handle.escapes()).toBe(0);

  // caret survives inside the edited cell, right after the inserted char
  const sel = window.getSelection()!;
  expect(sel.rangeCount).toBe(1);
  const r = sel.getRangeAt(0);
  expect(td.contains(r.startContainer)).toBe(true);
  expect(r.startContainer.textContent).toBe("AX");
});

test("per-cell incremental: editing one cell touches only its own dirty blocks, leaves the sibling cell's DOM reference-stable, and the caret survives the edited cell reconciling", () => {
  handle = mount(root, twoCellTableDoc());
  const tdA = root.querySelector<HTMLElement>(`[data-z-cell="${cellDataZ(cellKey(ROW0, COL0))}"]`)!;
  const tdB = root.querySelector<HTMLElement>(`[data-z-cell="${cellDataZ(cellKey(ROW0, COL1))}"]`)!;
  expect(tdA.textContent).toBe("AA");
  expect(tdB.textContent).toBe("BB");

  const tdBElBefore = tdB;
  const tdBParaBefore = tdB.querySelector("p");
  const tdBTextBefore = tdBParaBefore!.firstChild; // the "BB" text node

  selectInCell(tdA, 1); // caret between the two 'A's
  fireInsertTextOn(tdA, "Z");

  // edited cell got the insert; sibling untouched in content
  expect(tdA.textContent).toBe("AZA");
  expect(tdB.textContent).toBe("BB");
  const slotB = docAtPath(handle.getDoc(), [{ islandId: ISLAND, slotId: cellKey(ROW0, COL1) }]);
  expect(materialize(slotB)).toContain("BB");

  // the edited cell binding touched only its own dirty blocks (its single <p>)
  const cellA = handle.debugCell!(cellDataZ(cellKey(ROW0, COL0)))!;
  expect(cellA.touched()).toBeLessThanOrEqual(1);
  expect(cellA.removed()).toBe(0);

  // NON-VACUITY TWIN: the sibling cell's host <td> AND its interior <p>/text
  // node survive by reference across the edit -- reconcile never rebuilt it.
  expect(root.querySelector(`[data-z-cell="${cellDataZ(cellKey(ROW0, COL1))}"]`)).toBe(tdBElBefore);
  expect(tdB.querySelector("p")).toBe(tdBParaBefore);
  expect(tdB.querySelector("p")!.firstChild).toBe(tdBTextBefore);

  // the caret survives inside the edited cell after it reconciled
  const sel = window.getSelection()!;
  const r = sel.getRangeAt(0);
  expect(r.collapsed).toBe(true);
  expect(tdA.contains(r.startContainer)).toBe(true);
  expect(r.startContainer.textContent).toBe("AZA");
  expect(r.startOffset).toBe(2); // between the inserted 'Z' and the trailing 'A'

  expect(handle.escapes()).toBe(0);
});
