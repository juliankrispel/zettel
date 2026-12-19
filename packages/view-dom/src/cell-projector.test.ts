// @vitest-environment jsdom
// A table cell whose content did not change must not be redrawn. Redrawing a block takes its text
// node out and puts it back, which drops a caret inside it and costs time in every cell of a large
// table. Each case watches a cell's DOM for mutation records while something happens elsewhere.
import { test, expect } from "vitest";
import { doc, marker, text, pid, tx, spliceAt, positionCount, docAtPath, type Doc, type PositionId } from "@zettel/model";
import { tableIsland, addRow, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";

const T = pid("t", 0);
const zT = `${T.peer}:${T.counter}`;
const cols: PositionId[] = [pid("c", 0), pid("c", 1)];
const rows: PositionId[] = [pid("r", 0), pid("r", 1)];
// Cell A has two paragraphs; the others one.
const cellDoc = (row: number, col: number): Doc => row === 0 && col === 0
  ? doc(marker(pid("m0", 0), "paragraph"), text(pid("x0", 0), "first"), marker(pid("n0", 0), "paragraph"), text(pid("y0", 0), "second"))
  : doc(marker(pid(`m${row}`, col), "paragraph"), text(pid(`x${row}`, col), `${row}.${col}`));
const tableDoc = (): Doc => doc(marker(pid("p", 0), "paragraph"), text(pid("o", 0), "Outer"), marker(pid("p", 1), "paragraph"),
  tableIsland(T, rows, cols, Object.fromEntries(rows.flatMap((row, r) => cols.map((col, c) => [cellKey(row, col), cellDoc(r, c)])))));
const A = cellKey(rows[0]!, cols[0]!);
const B = cellKey(rows[0]!, cols[1]!);

const mounted = () => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const handle = mount(root, tableDoc(), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const cell = (slot: string): HTMLElement => root.querySelector<HTMLElement>(`[data-z-slot="${zT}|${slot}"]`)!;
  const done = (): void => { handle.destroy(); root.remove(); };
  return { handle, cell, done };
};

// The mutation records `el`'s subtree receives while `run` runs.
const recordsIn = (el: Node, run: () => void): number => {
  const observer = new MutationObserver(() => {});
  observer.observe(el, { subtree: true, childList: true, characterData: true, attributes: true });
  run();
  const n = observer.takeRecords().length;
  observer.disconnect();
  return n;
};

test.fails("a refresh does not redraw an unchanged cell", () => {
  const { handle, cell, done } = mounted();
  expect(recordsIn(cell(B), () => handle.refresh())).toBe(0);
  done();
});

test.fails("an edit to the outer text does not redraw a cell", () => {
  const { handle, cell, done } = mounted();
  expect(recordsIn(cell(B), () => handle.dispatchRoot(spliceAt(handle.getDoc(), 3, 0, [text(pid("z", 0), "Z")])))).toBe(0);
  done();
});

test.fails("a peer's edit to the outer text does not redraw a cell", () => {
  const { handle, cell, done } = mounted();
  const edit = spliceAt(handle.getDoc(), 3, 0, [text(pid("w", 0), "W")]);
  expect(recordsIn(cell(B), () => handle.applyExternal(tx({ origin: "remote", peer: "peer2" }, edit)))).toBe(0);
  done();
});

test.fails("adding a row does not redraw a kept cell", () => {
  const { handle, cell, done } = mounted();
  const kept = cell(B);
  expect(recordsIn(kept, () => handle.dispatchRoot(addRow(T, pid("a", 10), "start")))).toBe(0);
  expect(cell(B)).toBe(kept);
  done();
});

test.fails("typing in a cell's second paragraph does not redraw its first", () => {
  const { handle, cell, done } = mounted();
  const path = [{ islandId: T, slotId: A }];
  const first = cell(A).querySelector("p")!;
  const slot = docAtPath(handle.getDoc(), path);
  expect(recordsIn(first, () => handle.dispatchRoot(spliceAt(slot, positionCount(slot), 0, [text(pid("typed", 0), "!")], undefined, path)))).toBe(0);
  expect(cell(A).textContent).toBe("firstsecond!");
  done();
});

test("a cell edited by a peer shows the new text", () => {
  const { handle, cell, done } = mounted();
  const path = [{ islandId: T, slotId: B }];
  const slot = docAtPath(handle.getDoc(), path);
  handle.applyExternal(tx({ origin: "remote", peer: "peer2" }, spliceAt(slot, positionCount(slot), 0, [text(pid("q", 0), "?")], undefined, path)));
  expect(cell(B).textContent).toBe("0.1?");
  done();
});
