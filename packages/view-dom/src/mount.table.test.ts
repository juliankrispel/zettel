// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, positionCount, docAtPath, type Doc, type Op, type PositionId } from "@zettel/model";
import {
  tableIsland, cellKey, addRow, addColumn, removeRow, removeColumn, builtinIslandsForTest, testSchema,
} from "@zettel/test-islands";
import { mount } from "@zettel/test-islands/bound";
import type { MountHandle } from "./mount.js";
import { defaultViews } from "./default-views.js";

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

const cellDataZ = (rowCol: string): string => `${ISLAND.peer}:${ISLAND.counter}|${rowCol}`;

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
  handle = mount(root, oneByOneTableDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  const td = root.querySelector<HTMLElement>(`[data-z-slot="${cellDataZ(cellKey(ROW0, COL0))}"]`)!;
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
  handle = mount(root, twoCellTableDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  const tdA = root.querySelector<HTMLElement>(`[data-z-slot="${cellDataZ(cellKey(ROW0, COL0))}"]`)!;
  const tdB = root.querySelector<HTMLElement>(`[data-z-slot="${cellDataZ(cellKey(ROW0, COL1))}"]`)!;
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
  expect(root.querySelector(`[data-z-slot="${cellDataZ(cellKey(ROW0, COL1))}"]`)).toBe(tdBElBefore);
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

// Part 0 (cross-host undo caret restoration): a 1x2 table (cell A "AA", cell B
// "BB") PLUS a top-level "OUT" text block, so an undo seam can cross THREE
// hosts (cell A -> outer -> cell B). Each host edits the ONE outer doc through
// the shared history/allocator; the view-side undo stack is also shared, and
// each unit's selBefore/selAfter live in the PUSHING host's slot-local offset
// space. Before the fix, doUndo restored the caret via the ACTING binding's map
// (root, since handle.undo() routes to rootBinding), so after the first
// cross-host undo the offsets were read against the wrong host. The fix tags
// every unit with its owning binding and restores through THAT binding's
// map/host -- proven below by the caret landing in the correct <td>/outer host
// at each of the three undos.
const undoSeamDoc = (): Doc => {
  const cellA = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "AA"));
  const cellB = doc(marker(pid("m", 1), "paragraph"), text(pid("x", 1), "BB"));
  const t = tableIsland(ISLAND, [ROW0], [COL0, COL1], {
    [cellKey(ROW0, COL0)]: cellA,
    [cellKey(ROW0, COL1)]: cellB,
  });
  // Block 0 is the outer "OUT" paragraph; block 1 is a separate paragraph that
  // carries the table island (an island renders inline within its block, so it
  // needs its OWN marker to keep it out of the outer text block).
  return doc(marker(pid("p", 0), "paragraph"), text(pid("o", 0), "OUT"), marker(pid("p", 1), "paragraph"), t);
};

// The top-level "OUT" paragraph: the first <p> under root that is NOT inside a
// cell host (cells' own <p>s carry a [data-z-slot] ancestor).
const outerPara = (root: HTMLElement): HTMLParagraphElement => {
  for (const p of root.querySelectorAll("p")) {
    if (!p.closest("[data-z-slot]")) return p as HTMLParagraphElement;
  }
  throw new Error("expected a top-level (non-cell) <p>");
};

// Collapsed DOM Selection at `charOffset` inside `p`'s first text node.
const caretInPara = (p: HTMLParagraphElement, charOffset: number): void => {
  const tn = p.firstChild;
  if (!tn || tn.nodeType !== Node.TEXT_NODE) throw new Error("expected a text node in the <p>");
  const range = document.createRange();
  range.setStart(tn, charOffset);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

const slotText = (h: MountHandle, rowCol: string): string =>
  materialize(docAtPath(h.getDoc(), [{ islandId: ISLAND, slotId: rowCol }]));

test("Mod-b over a range in a cell, dispatched at the cell host, bolds the text once", () => {
  handle = mount(root, twoCellTableDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  const td = root.querySelector<HTMLElement>(`[data-z-slot="${cellDataZ(cellKey(ROW0, COL0))}"]`)!;
  const tn = selectInCell(td, 0);
  window.getSelection()!.getRangeAt(0).setEnd(tn, 2); // "AA" selected
  const e = new KeyboardEvent("keydown", { key: "b", ctrlKey: true, cancelable: true, bubbles: true });
  td.dispatchEvent(e);
  const slot = docAtPath(handle.getDoc(), [{ islandId: ISLAND, slotId: cellKey(ROW0, COL0) }]);
  // The event bubbles to the root host too; it still makes one mark op, not an add and a remove.
  // Not red-proven: it stays green with the root's `handled`, `isForeign` and view-owned guards
  // each disabled, so what keeps the root from acting a second time is not yet named.
  expect([e.defaultPrevented, slot.markOps.map((m) => [m.action, m.type]), [...td.querySelectorAll("strong")].map((s) => s.textContent), handle.bailed()])
    .toEqual([true, [["add", "bold"]], ["AA"], 0]);
});

test("cross-host undo restores the caret into the OWNING host: type in cell A, outer, cell B; undo x3 unwinds B/outer/A with the caret in the right host each time", () => {
  handle = mount(root, undoSeamDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  const tdA = root.querySelector<HTMLElement>(`[data-z-slot="${cellDataZ(cellKey(ROW0, COL0))}"]`)!;
  const tdB = root.querySelector<HTMLElement>(`[data-z-slot="${cellDataZ(cellKey(ROW0, COL1))}"]`)!;
  const outer = outerPara(root);
  expect(tdA.textContent).toBe("AA");
  expect(tdB.textContent).toBe("BB");
  expect(outer.textContent).toBe("OUT");

  // --- three edits across three hosts ---
  selectInCell(tdA, 2); // caret after "AA"
  fireInsertTextOn(tdA, "a"); // cell A -> "AAa"
  expect(tdA.textContent).toBe("AAa");

  caretInPara(outerPara(root), 3); // caret after "OUT"
  fireInsertTextOn(root, "o"); // outer -> "OUTo" (root binding handles; selection not in a cell)
  expect(outerPara(root).textContent).toBe("OUTo");

  selectInCell(tdB, 2); // caret after "BB"
  fireInsertTextOn(tdB, "b"); // cell B -> "BBb"
  expect(tdB.textContent).toBe("BBb");

  // all three edits live on the ONE outer doc
  expect(slotText(handle, cellKey(ROW0, COL0))).toContain("AAa");
  expect(slotText(handle, cellKey(ROW0, COL1))).toContain("BBb");

  const caretHost = (): { inA: boolean; inOuter: boolean; inB: boolean; offset: number } => {
    const sel = window.getSelection()!;
    expect(sel.rangeCount).toBe(1);
    const rr = sel.getRangeAt(0);
    return {
      inA: tdA.contains(rr.startContainer),
      inOuter: outerPara(root).contains(rr.startContainer),
      inB: tdB.contains(rr.startContainer),
      offset: rr.startOffset,
    };
  };

  // --- undo 1: unwinds cell B; doc reverts AND caret lands back in cell B ---
  handle.undo();
  expect(tdB.textContent).toBe("BB");
  expect(slotText(handle, cellKey(ROW0, COL1))).toContain("BB");
  expect(slotText(handle, cellKey(ROW0, COL1))).not.toContain("BBb");
  {
    const c = caretHost();
    expect(c.inB).toBe(true);
    expect(c.inA).toBe(false);
    expect(c.inOuter).toBe(false);
    expect(c.offset).toBe(2); // caret before the just-removed "b", i.e. after "BB"
  }

  // --- undo 2: unwinds the OUTER edit; caret lands back in the outer text.
  // The outer edit is owned by the ROOT binding (=== the acting binding for
  // handle.undo()), so this restore is SAME-host and synchronous. ---
  handle.undo();
  expect(outerPara(root).textContent).toBe("OUT");
  expect(materialize(handle.getDoc())).toContain("OUT");
  {
    const c = caretHost();
    expect(c.inOuter).toBe(true);
    expect(c.inA).toBe(false);
    expect(c.inB).toBe(false);
    expect(c.offset).toBe(3); // caret after "OUT", where the "o" was removed
  }

  // --- undo 3: unwinds cell A; caret lands back in cell A ---
  handle.undo();
  expect(tdA.textContent).toBe("AA");
  expect(slotText(handle, cellKey(ROW0, COL0))).toContain("AA");
  expect(slotText(handle, cellKey(ROW0, COL0))).not.toContain("AAa");
  {
    const c = caretHost();
    expect(c.inA).toBe(true);
    expect(c.inOuter).toBe(false);
    expect(c.inB).toBe(false);
    expect(c.offset).toBe(2); // caret after "AA", where the "a" was removed
  }

  expect(handle.escapes()).toBe(0);
});

// Cross-cell burst-continue guard (final-review blocker): the per-binding
// burst trackers (`lastGroup`/`lastBlock`/`lastCaretAfter`) are NOT reset when
// focus leaves a binding, so cell B can still believe it is mid-burst even
// after cell A committed in between. WITHOUT the `tailOwnedByMe` guard, coming
// back to the END of B's text and typing contiguously reuses B's earlier
// `lastGroup` -- reusing an undoGroup across a NON-CONTIGUOUS run (model log
// [B(gB), A(gA), B(gB)]) collapses BOTH B edits into one history unit, so a
// single undo marks B's first edit undone too, and it mutates the A-owned
// undoStack tail this binding doesn't own. The guard forces a fresh group, so
// the three edits are three independent undo units.
test("burst-continue is gated on the undo tail: type B, type A, return to END of B and type contiguously, then undo x3 -- each undo reverts exactly ONE edit (B's first edit stays undoable) with the caret in the owning host", () => {
  handle = mount(root, twoCellTableDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  const tdA = root.querySelector<HTMLElement>(`[data-z-slot="${cellDataZ(cellKey(ROW0, COL0))}"]`)!;
  const tdB = root.querySelector<HTMLElement>(`[data-z-slot="${cellDataZ(cellKey(ROW0, COL1))}"]`)!;
  expect(tdA.textContent).toBe("AA");
  expect(tdB.textContent).toBe("BB");

  // --- edit 1: type "x" in cell B (unit gB), caret ends at offset 3 ("BBx") ---
  selectInCell(tdB, 2); // caret after "BB"
  fireInsertTextOn(tdB, "x");
  expect(tdB.textContent).toBe("BBx");

  // --- edit 2: type "y" in cell A (unit gA); shared undoStack tail is now
  // A's unit, but B's binding STILL holds lastGroup=gB, lastCaretAfter=3 ---
  selectInCell(tdA, 2); // caret after "AA"
  fireInsertTextOn(tdA, "y");
  expect(tdA.textContent).toBe("AAy");

  // --- edit 3: return to the END of B's text (offset 3, exactly lastCaretAfter)
  // and type "z" CONTIGUOUSLY. curBlock===lastBlock and lo===lastCaretAfter, so
  // without the tail-owner guard `continues` would be true and reuse gB. ---
  selectInCell(tdB, 3); // caret at end of "BBx"
  fireInsertTextOn(tdB, "z");
  expect(tdB.textContent).toBe("BBxz");

  // all three edits live on the ONE outer doc, in three distinct cells/units
  expect(slotText(handle, cellKey(ROW0, COL0))).toContain("AAy");
  expect(slotText(handle, cellKey(ROW0, COL1))).toContain("BBxz");

  const caretHost = (): { inA: boolean; inB: boolean; offset: number } => {
    const sel = window.getSelection()!;
    expect(sel.rangeCount).toBe(1);
    const rr = sel.getRangeAt(0);
    return { inA: tdA.contains(rr.startContainer), inB: tdB.contains(rr.startContainer), offset: rr.startOffset };
  };

  // --- undo 1: reverts ONLY the "z" (B's second edit). B -> "BBx", A untouched.
  // WITHOUT the guard, gB reuse would collapse both B edits and this undo would
  // send B straight to "BB" while leaving the caret in A. ---
  handle.undo();
  expect(slotText(handle, cellKey(ROW0, COL1))).toContain("BBx");
  expect(slotText(handle, cellKey(ROW0, COL1))).not.toContain("BBxz");
  expect(slotText(handle, cellKey(ROW0, COL0))).toContain("AAy"); // A's edit still stands
  {
    const c = caretHost();
    expect(c.inB).toBe(true);
    expect(c.inA).toBe(false);
    expect(c.offset).toBe(3); // caret where the "z" was removed, after "BBx"
  }

  // --- undo 2: reverts the "y" in cell A. A -> "AA"; B still "BBx". ---
  handle.undo();
  expect(slotText(handle, cellKey(ROW0, COL0))).toContain("AA");
  expect(slotText(handle, cellKey(ROW0, COL0))).not.toContain("AAy");
  expect(slotText(handle, cellKey(ROW0, COL1))).toContain("BBx"); // B's first edit still stands
  {
    const c = caretHost();
    expect(c.inA).toBe(true);
    expect(c.inB).toBe(false);
    expect(c.offset).toBe(2); // caret where the "y" was removed, after "AA"
  }

  // --- undo 3: reverts B's FIRST edit ("x"). B -> "BB". This is the crux: with
  // the guard, B's first edit is STILL its own live unit and fully reverts here
  // (not a no-op) -- proof it never got conflated with the "z" edit's group. ---
  handle.undo();
  expect(slotText(handle, cellKey(ROW0, COL1))).toContain("BB");
  expect(slotText(handle, cellKey(ROW0, COL1))).not.toContain("BBx");
  {
    const c = caretHost();
    expect(c.inB).toBe(true);
    expect(c.inA).toBe(false);
    expect(c.offset).toBe(2); // caret where the "x" was removed, after "BB"
  }

  expect(handle.escapes()).toBe(0);
});

// A 2x2 table, every cell written: cell (ri, cj) holds "ij".
const ROW1 = pid("r", 1);
const gridDoc = (): Doc => {
  const cells = Object.fromEntries([ROW0, ROW1].flatMap((r, i) => [COL0, COL1].map((c, j) =>
    [cellKey(r, c), doc(marker(pid(`m${i}${j}`, 0), "paragraph"), text(pid(`x${i}${j}`, 0), `${i}${j}`))])));
  return doc(marker(pid("p", 0), "paragraph"), tableIsland(ISLAND, [ROW0, ROW1], [COL0, COL1], cells));
};
const shape = (): number[] => [...root.querySelectorAll("tr")].map((tr) => tr.querySelectorAll("td").length);
const tdAt = (row: PositionId, col: PositionId): HTMLElement =>
  root.querySelector<HTMLElement>(`[data-z-slot="${cellDataZ(cellKey(row, col))}"]`)!;
// A keystroke at the end of a cell lands in that cell's slot and nowhere else.
const typeAtEnd = (row: PositionId, col: PositionId, ch: string): void => {
  const td = tdAt(row, col);
  const was = td.textContent!;
  const top = materialize(handle!.getDoc());
  selectInCell(td, was.length);
  fireInsertTextOn(td, ch);
  expect(tdAt(row, col).textContent).toBe(was + ch);
  expect(slotText(handle!, cellKey(row, col))).toBe(` ${was}${ch}`);
  expect(materialize(handle!.getDoc())).toBe(top);
  expect(handle!.escapes()).toBe(0);
};
// The change is one undo unit; after undo and after redo the table matches the document and its
// cells take keystrokes.
const undoRedo = (op: Op, changed: number[], row: PositionId, col: PositionId): void => {
  const original = shape();
  handle!.dispatchRoot(op);
  expect(shape()).toEqual(changed);
  handle!.undo();
  expect(shape()).toEqual(original);
  handle!.redo();
  expect(shape()).toEqual(changed);
  typeAtEnd(row, col, "y");
  handle!.undo();
  handle!.undo();
  expect(shape()).toEqual(original);
  typeAtEnd(row, col, "z");
};

test("add row through the mounted editor: one undo unit, undo and redo redraw it, cells stay editable", () => {
  handle = mount(root, gridDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  undoRedo(addRow(ISLAND, pid("a", 10), ROW0), [2, 2, 2], ROW1, COL1);
});

test("add column through the mounted editor: one undo unit, undo and redo redraw it, cells stay editable", () => {
  handle = mount(root, gridDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  undoRedo(addColumn(ISLAND, pid("a", 10), COL0), [3, 3], ROW1, COL1);
});

test("remove column through the mounted editor: one undo unit, undo and redo redraw it, cells stay editable", () => {
  handle = mount(root, gridDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  undoRedo(removeColumn(ISLAND, COL0, pid("a", 10)), [1, 1], ROW1, COL1);
});

test("remove row through the mounted editor: a neighbouring row takes keystrokes while it is gone, and undo shows its text again", () => {
  handle = mount(root, gridDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  typeAtEnd(ROW0, COL0, "w");
  handle.dispatchRoot(removeRow(ISLAND, ROW0, pid("a", 10)));
  expect(shape()).toEqual([2]);
  typeAtEnd(ROW1, COL0, "n");
  handle.undo();
  expect(tdAt(ROW1, COL0).textContent).toBe("10");
  handle.undo();
  expect(shape()).toEqual([2, 2]);
  expect(tdAt(ROW0, COL0).textContent).toBe("00w");
  handle.redo();
  expect(shape()).toEqual([2]);
  typeAtEnd(ROW1, COL1, "y");
  handle.undo();
  handle.undo();
  expect(shape()).toEqual([2, 2]);
  expect(tdAt(ROW0, COL0).textContent).toBe("00w");
  typeAtEnd(ROW0, COL0, "v");
});

test("dispatch of a table change with the caret in a cell throws commit refused; dispatchRoot applies it", () => {
  handle = mount(root, gridDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  typeAtEnd(ROW0, COL0, "w");
  expect(() => handle!.dispatch(addRow(ISLAND, pid("a", 10), ROW1))).toThrow(/commit refused: island-absent/);
  expect(shape()).toEqual([2, 2]);
  handle.undo();
  expect(tdAt(ROW0, COL0).textContent).toBe("00");
  handle.dispatchRoot(addRow(ISLAND, pid("a", 10), ROW1));
  expect(shape()).toEqual([2, 2, 2]);
});

// A cell that was never written paints one implicit block; focusing it writes the block. That
// write is not the person's act, so it is not an undo step.
const halfWrittenDoc = (): Doc => {
  const cellA = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "AA"));
  return doc(marker(pid("p", 0), "paragraph"), tableIsland(ISLAND, [ROW0], [COL0, COL1], { [cellKey(ROW0, COL0)]: cellA }));
};
const focusCell = (row: PositionId, col: PositionId): void => {
  tdAt(row, col).dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
};
const caretAtStartOf = (td: HTMLElement): void => {
  const range = document.createRange();
  range.setStart(td.querySelector("p")!, 0);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
};
const blocksIn = (row: PositionId, col: PositionId): number =>
  positionCount(docAtPath(handle!.getDoc(), [{ islandId: ISLAND, slotId: cellKey(row, col) }]));

test("focusing a never-written cell is not an undo step", () => {
  handle = mount(root, halfWrittenDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  expect(blocksIn(ROW0, COL1)).toBe(0);
  focusCell(ROW0, COL1);
  expect(blocksIn(ROW0, COL1)).toBe(1);
  const seeded = handle.getDoc();
  expect(() => handle!.undo()).not.toThrow();
  expect(handle.getDoc()).toBe(seeded);
  fireInsertTextOn(tdAt(ROW0, COL1), "Z");
  expect(slotText(handle, cellKey(ROW0, COL1))).toBe(" Z");
  expect(handle.escapes()).toBe(0);
});

test("add row, focus a cell of the new row, undo: the row is gone in one undo", () => {
  handle = mount(root, gridDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  const ROW2 = pid("a", 10);
  handle.dispatchRoot(addRow(ISLAND, ROW2, ROW1));
  expect(shape()).toEqual([2, 2, 2]);
  focusCell(ROW2, COL0);
  expect(() => handle!.undo()).not.toThrow();
  expect(shape()).toEqual([2, 2]);
  handle.redo();
  expect(shape()).toEqual([2, 2, 2]);
  focusCell(ROW2, COL0);
  caretAtStartOf(tdAt(ROW2, COL0));
  fireInsertTextOn(tdAt(ROW2, COL0), "q");
  expect(slotText(handle, cellKey(ROW2, COL0))).toBe(" q");
  expect(handle.escapes()).toBe(0);
});

test("typing in a seeded cell then undo removes the text and keeps the caret in the cell", () => {
  handle = mount(root, halfWrittenDoc(), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  focusCell(ROW0, COL1);
  caretAtStartOf(tdAt(ROW0, COL1));
  fireInsertTextOn(tdAt(ROW0, COL1), "x");
  expect(slotText(handle, cellKey(ROW0, COL1))).toBe(" x");
  expect(() => handle!.undo()).not.toThrow();
  expect(slotText(handle, cellKey(ROW0, COL1))).toBe(" ");
  const anchor = window.getSelection()!.anchorNode;
  expect(anchor !== null && tdAt(ROW0, COL1).contains(anchor)).toBe(true);
  fireInsertTextOn(tdAt(ROW0, COL1), "y");
  expect(slotText(handle, cellKey(ROW0, COL1))).toBe(" y");
  expect(slotText(handle, cellKey(ROW0, COL0))).toBe(" AA");
});

test("typing in a cell reads the rows and columns slots zero times", () => {
  const rowIds = Array.from({ length: 20 }, (_, i) => pid("r", i + 1));
  const colIds = Array.from({ length: 5 }, (_, i) => pid("c", i + 1));
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "A"));
  const t = tableIsland(ISLAND, rowIds, colIds, { [cellKey(rowIds[0]!, colIds[0]!)]: cell });
  let on = false, reads = 0;
  const counted = (d: Doc): Doc => {
    const inner = d.store.runs.bind(d.store);
    return { ...d, store: { ...d.store, runs: () => { if (on) reads++; return inner(); } } };
  };
  const counting = { ...t, slots: { ...t.slots, rows: counted(t.slots["rows"]!), columns: counted(t.slots["columns"]!) } };
  handle = mount(root, doc(marker(pid("p", 0), "paragraph"), counting), { views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema });
  const td = root.querySelector<HTMLElement>(`[data-z-slot="${cellDataZ(cellKey(rowIds[0]!, colIds[0]!))}"]`)!;
  selectInCell(td, 1);
  on = true;
  for (let i = 0; i < 10; i++) fireInsertTextOn(td, "x");
  on = false;
  expect(td.textContent).toBe("Axxxxxxxxxx");
  expect(reads).toBe(0);
});

test("a mounted table draws its rows with decorations and the mount's tree transforms on", () => {
  const d = doc(
    marker(pid("h", 0), "heading"), text(pid("h", 1), "hidden"),
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "seen"),
    tableIsland(ISLAND, [pid("r", 1), pid("r", 2)], [COL0, COL1]),
  );
  handle = mount(root, d, {
    views: [...defaultViews, ...builtinIslandsForTest], schema: testSchema,
    decorations: () => [{ block: pid("p", 0), from: 0, to: 2, className: "lit" }],
    showBlock: (type) => type !== "heading",
  });
  expect(root.querySelector(".lit")).not.toBeNull();
  expect(root.textContent).not.toContain("hidden");
  const widths = (): number[] => [...root.querySelectorAll("tr")].map((tr) => tr.querySelectorAll("td").length);
  expect(widths()).toEqual([2, 2]);
  handle.dispatch(addRow(ISLAND, pid("a", 10), pid("r", 2)));
  expect(widths()).toEqual([2, 2, 2]);
});
