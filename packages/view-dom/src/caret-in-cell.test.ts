// @vitest-environment jsdom
// A change at the root that redraws a table (adding a row, here or from a peer) takes every cell out
// of the document for a moment, kept or rebuilt, and the browser drops a caret inside one. The
// caret must come back to the cell it was in, at the same place. A refresh (no document change)
// lost it too: its caret restore went through the root. Focus is checked in table.e2e.ts.
import { test, expect, vi } from "vitest";
import { doc, marker, text, pid, tx, spliceAt, positionCount, docAtPath, type Doc, type PositionId } from "@zettel/model";
import { tableIsland, addRow, removeRow, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";

const T = pid("t", 0);
const zT = `${T.peer}:${T.counter}`;
const cols: PositionId[] = [pid("c", 0), pid("c", 1)];
const rows: PositionId[] = [pid("r", 0), pid("r", 1)];
const cellDoc = (row: number, col: number): Doc => doc(marker(pid(`m${row}`, col), "paragraph"), text(pid(`x${row}`, col), `${row}.${col}`));
const tableDoc = (): Doc => doc(marker(pid("p", 0), "paragraph"), text(pid("o", 0), "Outer"), marker(pid("p", 1), "paragraph"),
  tableIsland(T, rows, cols, Object.fromEntries(rows.flatMap((row, r) => cols.map((col, c) => [cellKey(row, col), cellDoc(r, c)])))));
const A = cellKey(rows[0]!, cols[0]!);
const slotA = `${zT}|${A}`;

const mounted = () => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const handle = mount(root, tableDoc(), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const td = (): HTMLElement => root.querySelector<HTMLElement>(`[data-z-slot="${slotA}"]`)!;
  const done = (): void => { handle.destroy(); root.remove(); };
  return { root, handle, td, done };
};

// A collapsed caret `offset` characters into `el`'s text.
const caretAt = (el: HTMLElement, offset: number): void => {
  const node = [...el.querySelectorAll("p")].map((p) => p.firstChild).find((n) => n !== null)!;
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  el.focus();
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
};

// Which cell holds the caret, and how many characters of that cell precede it.
const caret = (): { slot: string | null; offset: number } => {
  const s = window.getSelection()!;
  if (s.rangeCount === 0) return { slot: null, offset: -1 };
  const r = s.getRangeAt(0);
  const n = r.startContainer;
  const cell = (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement)?.closest("[data-z-slot]") ?? null;
  if (cell === null) return { slot: null, offset: -1 };
  const before = document.createRange();
  before.selectNodeContents(cell);
  before.setEnd(r.startContainer, r.startOffset);
  return { slot: cell.getAttribute("data-z-slot"), offset: before.toString().length };
};

test("adding a row keeps the caret in an unedited cell, at the same place", () => {
  const { handle, td, done } = mounted();
  const kept = td();
  caretAt(kept, 2);
  handle.dispatchRoot(addRow(T, pid("a", 10), "start"));
  expect(td()).toBe(kept);
  expect(caret()).toEqual({ slot: slotA, offset: 2 });
  done();
});

test("adding a row keeps the caret in a cell edited since the table was drawn, which is drawn afresh", () => {
  const { handle, td, done } = mounted();
  const path = [{ islandId: T, slotId: A }];
  const cell = docAtPath(handle.getDoc(), path);
  handle.dispatchRoot(spliceAt(cell, positionCount(cell), 0, [text(pid("typed", 0), "!")], undefined, path));
  const before = td();
  caretAt(before, 4);
  handle.dispatchRoot(addRow(T, pid("a", 10), "start"));
  expect(td()).not.toBe(before);
  expect(caret()).toEqual({ slot: slotA, offset: 4 });
  done();
});

// The nodes each caret written during `run` started in: a write outside the cell is a
// selectionchange a host's presence publisher would send on, of a caret that was never there.
const writtenDuring = (run: () => void): Node[] => {
  const sel = Object.getPrototypeOf(window.getSelection()) as Selection;
  const add = vi.spyOn(sel, "addRange");
  const set = vi.spyOn(sel, "setBaseAndExtent");
  run();
  const nodes = [...add.mock.calls.map(([r]) => r.startContainer), ...set.mock.calls.map(([n]) => n)];
  add.mockRestore();
  set.mockRestore();
  return nodes;
};

test("a peer adding a row keeps the caret in the cell, at the same place, and writes no caret outside it", () => {
  const { handle, td, done } = mounted();
  caretAt(td(), 1);
  const written = writtenDuring(() => handle.applyExternal(tx({ origin: "remote", peer: "peer2" }, addRow(T, pid("q", 10), "start"))));
  expect(caret()).toEqual({ slot: slotA, offset: 1 });
  expect(written.length).toBeGreaterThan(0);
  expect(written.filter((n) => !td().contains(n))).toEqual([]);
  done();
});

// A refresh leaves the cell's DOM alone (unchanged-cell-not-redrawn.test.ts), so the caret is never disturbed
// and nothing needs writing.
test("a refresh keeps the caret in the cell, and writes no caret", () => {
  const { handle, td, done } = mounted();
  caretAt(td(), 1);
  const written = writtenDuring(() => handle.refresh());
  expect(caret()).toEqual({ slot: slotA, offset: 1 });
  expect(written).toEqual([]);
  done();
});

// The table is not redrawn and the cell keeps its nodes, so the caret is where it was: writing it
// again would be a selectionchange for a caret that never moved.
test("a peer's edit to the outer text keeps the caret in the cell and writes no caret", () => {
  const { handle, td, done } = mounted();
  caretAt(td(), 1);
  const edit = spliceAt(handle.getDoc(), 3, 0, [text(pid("w", 0), "W")]);
  const written = writtenDuring(() => handle.applyExternal(tx({ origin: "remote", peer: "peer2" }, edit)));
  expect(caret()).toEqual({ slot: slotA, offset: 1 });
  expect(written).toEqual([]);
  done();
});

test("adding a row leaves a caret in the outer text where it was", () => {
  const { root, handle, done } = mounted();
  const outer = root.querySelector("p")!.firstChild!;
  const range = document.createRange();
  range.setStart(outer, 2);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  handle.dispatchRoot(addRow(T, pid("a", 10), "start"));
  const r = window.getSelection()!.getRangeAt(0);
  expect(r.startContainer.textContent).toBe("Outer");
  expect(r.startOffset).toBe(2);
  done();
});

test("adding a row gives the cell focus back when it had it", () => {
  const { handle, td, done } = mounted();
  caretAt(td(), 1);
  expect(document.activeElement).toBe(td());
  handle.dispatchRoot(addRow(T, pid("a", 10), "start"));
  expect(document.activeElement).toBe(td());
  done();
});

test("a peer adding a row while focus is in an input outside the editor leaves focus there, and the caret in the cell", () => {
  const { handle, td, done } = mounted();
  const input = document.createElement("input");
  document.body.appendChild(input);
  input.focus();
  // Focus first: in jsdom, focusing the input moves the selection out of the cell.
  const range = document.createRange();
  range.setStart(td().querySelector("p")!.firstChild!, 1);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  handle.applyExternal(tx({ origin: "remote", peer: "peer2" }, addRow(T, pid("q", 10), "start")));
  expect(document.activeElement).toBe(input);
  expect(caret()).toEqual({ slot: slotA, offset: 1 });
  input.remove();
  done();
});

test("adding a row with a selection the caller names puts the caret there, not back in the cell", () => {
  const { handle, td, done } = mounted();
  caretAt(td(), 1);
  handle.dispatchRoot(addRow(T, pid("a", 10), "start"), { select: { lo: 2, hi: 2 } });
  const r = window.getSelection()!.getRangeAt(0);
  expect(r.startContainer.textContent).toBe("Outer");
  expect(r.startOffset).toBe(1);
  done();
});

test("removing the row the caret is in does not throw, and leaves no caret in a cell that is gone", () => {
  const { root, handle, td, done } = mounted();
  caretAt(td(), 1);
  handle.dispatchRoot(removeRow(T, rows[0]!, pid("gone", 0)));
  expect(root.querySelector(`[data-z-slot="${slotA}"]`)).toBeNull();
  expect(caret().slot).not.toBe(slotA);
  done();
});

// Undo and redo of a change made at the root with the caret in a cell put the caret back in that
// cell, focused: the undo step records the cell, not the root's reading of the caret (after the
// table). The cell is found again by its key, since undoing the change redraws it.
const addThenCaretIn = (offset: number) => {
  const m = mounted();
  caretAt(m.td(), offset);
  m.handle.dispatchRoot(addRow(T, pid("a", 10), "start"));
  return m;
};
const inCellFocused = (td: () => HTMLElement, offset: number): void => {
  expect(caret()).toEqual({ slot: slotA, offset });
  expect(document.activeElement).toBe(td());
};

test("undoing an added row puts the caret back in its cell, focused", () => {
  const { root, handle, td, done } = addThenCaretIn(2);
  handle.undo();
  expect(root.querySelectorAll("tr").length).toBe(2);
  inCellFocused(td, 2);
  done();
});

test("redoing it puts the caret back in its cell, focused", () => {
  const { root, handle, td, done } = addThenCaretIn(2);
  handle.undo();
  handle.redo();
  expect(root.querySelectorAll("tr").length).toBe(3);
  inCellFocused(td, 2);
  done();
});

test("undo pressed in the cell puts the caret back in it", () => {
  const { root, td, done } = addThenCaretIn(2);
  td().dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, cancelable: true, bubbles: true }));
  expect(root.querySelectorAll("tr").length).toBe(2);
  inCellFocused(td, 2);
  done();
});

test("undo puts the caret in the cell the row was added from, not the one it has moved to", () => {
  const { root, handle, td, done } = addThenCaretIn(2);
  caretAt(root.querySelector<HTMLElement>(`[data-z-slot="${zT}|${cellKey(rows[0]!, cols[1]!)}"]`)!, 1);
  handle.undo();
  inCellFocused(td, 2);
  done();
});

test("adding a row writes no caret outside the cell", () => {
  const { handle, td, done } = mounted();
  caretAt(td(), 2);
  const written = writtenDuring(() => handle.dispatchRoot(addRow(T, pid("a", 10), "start")));
  expect(written.filter((n) => !td().contains(n))).toEqual([]);
  done();
});

test("undoing the removal of the caret's own row puts the caret back in its cell", () => {
  const { handle, td, done } = mounted();
  caretAt(td(), 1);
  handle.dispatchRoot(removeRow(T, rows[0]!, pid("gone", 0)));
  handle.undo();
  inCellFocused(td, 1);
  done();
});

test("redoing the removal of the caret's own row puts the caret just after the table, in the editor", () => {
  const { root, handle, td, done } = mounted();
  caretAt(td(), 1);
  handle.dispatchRoot(removeRow(T, rows[0]!, pid("gone", 0)));
  handle.undo();
  handle.redo();
  expect(root.querySelector(`[data-z-slot="${slotA}"]`)).toBeNull();
  const r = window.getSelection()!.getRangeAt(0);
  const table = root.querySelector("table")!;
  expect([r.startContainer, r.startOffset]).toEqual([table.parentNode, [...table.parentNode!.childNodes].indexOf(table) + 1]);
  expect(root.contains(document.activeElement)).toBe(true);
  done();
});

// The caret is restored from anchors held in the cell, which follow its text: redoing a root change
// that edited the caret's own cell puts it where the change left it, not at its old offset (which
// the shorter cell no longer has).
test("redoing a root deletion in the caret's own cell puts the caret where the deletion left it", () => {
  const { handle, td, done } = mounted();
  caretAt(td(), 3);
  const path = [{ islandId: T, slotId: A }];
  const cell = docAtPath(handle.getDoc(), path);
  handle.dispatchRoot(spliceAt(cell, positionCount(cell) - 1, 1, [], undefined, path, pid("live", 0)));
  inCellFocused(td, 2);
  handle.undo();
  inCellFocused(td, 3);
  expect(() => handle.redo()).not.toThrow();
  inCellFocused(td, 2);
  done();
});

// With the cell gone the caret goes just after where the table was, in the editor: for the change
// itself and its redo alike, and clamped to the doc's end when the table itself was deleted.
const afterTable = (root: HTMLElement): void => {
  const r = window.getSelection()!.getRangeAt(0);
  const table = root.querySelector("table");
  const p = root.querySelector('[data-z="p:1"]')!;
  expect([r.startContainer, r.startOffset]).toEqual([p, table === null ? 0 : [...p.childNodes].indexOf(table) + 1]);
  expect(root.contains(document.activeElement)).toBe(true);
};

test("removing the caret's own row puts the caret just after the table, in the editor", () => {
  const { root, handle, td, done } = mounted();
  caretAt(td(), 1);
  handle.dispatchRoot(removeRow(T, rows[0]!, pid("gone", 0)));
  afterTable(root);
  done();
});

test("deleting the table with the caret in it, then undo and redo, does not throw and leaves the caret in the editor", () => {
  const { root, handle, td, done } = mounted();
  caretAt(td(), 2);
  handle.dispatchRoot(spliceAt(handle.getDoc(), positionCount(handle.getDoc()) - 1, 1, [], undefined, undefined, pid("live", 1)));
  afterTable(root);
  handle.undo();
  inCellFocused(td, 2);
  expect(() => handle.redo()).not.toThrow();
  afterTable(root);
  done();
});

// A root change whose caller names the selection after it, made with the caret in a cell: the caret
// goes where the caller said, with the editor focused; undo puts it back in the cell, focused; redo
// puts it where the caller said again, focused.
const namedFromCell = () => {
  const m = mounted();
  caretAt(m.td(), 1);
  m.handle.dispatchRoot(addRow(T, pid("a", 10), "start"), { select: { lo: 2, hi: 2 } });
  return m;
};
const atNamed = (root: HTMLElement): void => {
  const r = window.getSelection()!.getRangeAt(0);
  expect([r.startContainer.textContent, r.startOffset]).toEqual(["Outer", 1]);
  expect(document.activeElement).toBe(root);
};

test.fails("a root change with a named selection, made from a cell, focuses the editor at that selection", () => {
  const { root, done } = namedFromCell();
  atNamed(root);
  done();
});

test.fails("undoing it puts the caret back in the cell, focused", () => {
  const { handle, td, done } = namedFromCell();
  handle.undo();
  inCellFocused(td, 1);
  done();
});

test.fails("redoing it puts the caret at the named selection again, focused", () => {
  const { root, handle, done } = namedFromCell();
  handle.undo();
  handle.redo();
  atNamed(root);
  done();
});

// Direction rides the held anchors: a selection made right to left in a cell stays right to left.
test("a backward selection in a cell stays backward, in place, through a root change, its undo and its redo", () => {
  const { handle, td, done } = mounted();
  const t = td().querySelector("p")!.firstChild!;
  td().focus();
  window.getSelection()!.setBaseAndExtent(t, 3, t, 1);
  document.dispatchEvent(new Event("selectionchange"));
  const backward = (): void => {
    const s = window.getSelection()!;
    expect([s.anchorNode?.parentElement?.closest("[data-z-slot]")?.getAttribute("data-z-slot"), s.anchorOffset, s.focusOffset]).toEqual([slotA, 3, 1]);
    expect(s.focusNode).toBe(s.anchorNode);
    expect(document.activeElement).toBe(td());
  };
  handle.dispatchRoot(addRow(T, pid("a", 10), "start"));
  backward();
  handle.undo();
  backward();
  handle.redo();
  backward();
  done();
});
