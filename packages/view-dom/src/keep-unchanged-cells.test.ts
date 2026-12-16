// @vitest-environment jsdom
// An island's shell is redrawn when what its view read changes (a table's rows, on adding one), but
// a region whose slot did not change keeps its element: `ctx.slot` hands back the one drawn last
// time, with what is inside it and, under a mount, its binding. Drawing every cell afresh, and
// binding each again, made adding a row to a 4,000-row table cost ~300 ms in Chromium.
import { test, expect } from "vitest";
import { doc, marker, text, pid, spliceAt, positionCount, docAtPath, type Doc, type PositionId } from "@zettel/model";
import { tableIsland, addRow, addColumn, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";

const T = pid("t", 0);
const zT = `${T.peer}:${T.counter}`;
const cols: PositionId[] = [pid("c", 0), pid("c", 1), pid("c", 2)];
const rows: PositionId[] = Array.from({ length: 20 }, (_, i) => pid("r", i));
const cellDoc = (row: number, col: number): Doc => doc(marker(pid(`m${row}`, col), "paragraph"), text(pid(`x${row}`, col), `${row}.${col}`));
const tableDoc = (): Doc => doc(marker(pid("p", 0), "paragraph"), tableIsland(T, rows, cols,
  Object.fromEntries(rows.flatMap((row, r) => cols.map((col, c) => [cellKey(row, col), cellDoc(r, c)])))));

// The live row or column ids of the table, in document order.
const axis = (d: Doc, slot: "rows" | "columns"): PositionId[] =>
  [...docAtPath(d, [{ islandId: T, slotId: slot }]).store.runs()].flatMap((r) => (r.kind === "marker" && !r.deleted ? [r.id] : []));

const mounted = () => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const handle = mount(root, tableDoc(), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const cells = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>("td")];
  const slotOf = (row: PositionId, col: PositionId): string => `${zT}|${cellKey(row, col)}`;
  const done = (): void => { handle.destroy(); root.remove(); };
  return { root, handle, cells, slotOf, done };
};

test.fails("adding a first row keeps every other cell's element and the text inside it, in order", () => {
  const { handle, cells, slotOf, done } = mounted();
  const before = cells();
  const textBefore = before[0]!.querySelector("p")!.firstChild;
  handle.dispatch(addRow(T, pid("a", 10), "start"));
  const after = cells();
  expect(after[0]!.getAttribute("data-z-slot")).toBe(slotOf(pid("a", 10), cols[0]!));
  // In the order the document holds the rows, the new one included.
  const order = axis(handle.getDoc(), "rows");
  expect(order).toHaveLength(21);
  expect(after.map((td) => td.getAttribute("data-z-slot"))).toEqual(order.flatMap((row) => cols.map((col) => slotOf(row, col))));
  // The 60 cells there before are the same elements, still in the document.
  expect(before.filter((td) => after.includes(td))).toHaveLength(60);
  // Not drawn again: the text node inside the first cell is the one there before.
  const first = after.find((td) => td.getAttribute("data-z-slot") === slotOf(rows[0]!, cols[0]!))!;
  expect(first.querySelector("p")!.firstChild).toBe(textBefore);
  expect(first.textContent).toBe("0.0");
  done();
});

test.fails("adding a column keeps every other cell's element, in order", () => {
  const { handle, cells, slotOf, done } = mounted();
  const before = cells();
  handle.dispatch(addColumn(T, pid("k", 5), cols[0]!));
  const after = cells();
  const order = axis(handle.getDoc(), "columns");
  expect(order).toHaveLength(4);
  expect(after.map((td) => td.getAttribute("data-z-slot"))).toEqual(rows.flatMap((row) => order.map((col) => slotOf(row, col))));
  expect(before.filter((td) => after.includes(td))).toHaveLength(60);
  done();
});

test("a cell typed in before a row is added shows its current text after", () => {
  const { handle, root, slotOf, done } = mounted();
  const path = [{ islandId: T, slotId: cellKey(rows[3]!, cols[1]!) }];
  const cell = docAtPath(handle.getDoc(), path);
  handle.dispatch(spliceAt(cell, positionCount(cell), 0, [text(pid("typed", 0), "!")], undefined, path));
  handle.dispatch(addRow(T, pid("a", 10), rows[19]!));
  expect(root.querySelector(`[data-z-slot="${slotOf(rows[3]!, cols[1]!)}"]`)!.textContent).toBe("3.1!");
  // A cell still takes typing after the row is added.
  const other = docAtPath(handle.getDoc(), [{ islandId: T, slotId: cellKey(rows[0]!, cols[0]!) }]);
  handle.dispatch(spliceAt(other, positionCount(other), 0, [text(pid("typed", 1), "?")], undefined, [{ islandId: T, slotId: cellKey(rows[0]!, cols[0]!) }]));
  expect(root.querySelector(`[data-z-slot="${slotOf(rows[0]!, cols[0]!)}"]`)!.textContent).toBe("0.0?");
  done();
});
