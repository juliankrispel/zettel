// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import {
  apply, createAllocator, createSchema, defineBlock, deserialize, doc, docAtPath, indent, liveBlockIds, marker, serialize,
  materialize, pid, positionCount, requireIsland, spliceAt, text, tx, type Doc, type Op, type PositionId, type Skip,
} from "@zettel/model";
import { islandSlotDocs, type BlockNode, type IslandNode } from "@zettel/projection";
import { render, type MountHandle } from "@zettel/view-dom";
import { probe } from "@zettel/view-dom/testing";
import { invert, mount, project } from "@zettel/test-islands/bound";
import { kitDefinitions } from "@zettel/test-islands";
import {
  addColumn, addColumnAfter, addColumnBefore, addRow, addRowAfter, addRowBefore,
  attachTableNavigation, cellKey, createTableRuns, deleteCurrentColumn, deleteCurrentRow,
  focusTableCell, removeColumn, removeRow, table, tableContext, tableIsland, tabToCell, toggleHeaderRow,
} from "./index.js";

const T = pid("t", 0);
const tZid = `${T.peer}:${T.counter}`;
const [r0, r1] = [pid("r", 1), pid("r", 2)];
const [c0, c1, c2] = [pid("c", 1), pid("c", 2), pid("c", 3)];
const islands = [table];
const tableSchema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, table.definition] });
const cell = (peer: string, s: string): Doc => doc(marker(pid(peer, 0), "paragraph"), text(pid(peer, 1), s));
const seed = (rows: PositionId[] = [r0, r1], cols: PositionId[] = [c0, c1, c2], cells: Record<string, Doc> = {}): Doc =>
  doc(marker(pid("p", 0), "paragraph"), tableIsland(T, rows, cols, cells));
const slotOf = (d: Doc, slotId: string): Doc => requireIsland(d, T).island.slots[slotId]!;
const ids = (list: readonly PositionId[]): string[] => list.map((id) => `${id.peer}:${id.counter}`);
const rowsOf = (d: Doc): string[] => ids(liveBlockIds(slotOf(d, "rows")));
const change = (d: Doc, peer: string, op: Op, clock?: number, onSkip?: (s: Skip) => void): Doc =>
  apply(d, tx({ peer, origin: "test", ...(clock === undefined ? {} : { clock }) }, op), onSkip);
const bothOrders = (d: Doc, a: [string, Op, number?], b: [string, Op, number?]): [Doc, Doc] => [
  change(change(d, ...a), ...b),
  change(change(d, ...b), ...a),
];
const trs = (root: HTMLElement): HTMLTableRowElement[] => [...root.querySelectorAll("tr")];
const drawn = (d: Doc): HTMLElement => render(project(d), { views: islands }).root;

let handle: MountHandle | undefined;
let host: HTMLElement | undefined;
afterEach(() => { handle?.destroy(); handle = undefined; host?.remove(); host = undefined; });
const mounted = (d: Doc, opts: Parameters<typeof mount>[2] = {}): MountHandle => {
  host = document.createElement("div");
  document.body.appendChild(host);
  handle = mount(host, d, { views: islands, schema: tableSchema, ...opts });
  return handle;
};

test("tableIsland builds rows and columns as slots and stores nothing in props", () => {
  const written = cell("w", "W");
  const run = tableIsland(T, [r0, r1], [c0, c1, c2], { [cellKey(r0, c1)]: written });
  expect(run.props).toEqual({});
  expect(liveBlockIds(run.slots["rows"]!)).toEqual([r0, r1]);
  expect(liveBlockIds(run.slots["columns"]!)).toEqual([c0, c1, c2]);
  expect(run.slots[cellKey(r0, c1)]).toBe(written);
  expect(Object.keys(run.slots).sort()).toEqual(["columns", cellKey(r0, c1), "rows"].sort());
});

test("addRow, addColumn, removeRow and removeColumn are path splices that read no document", () => {
  const x = pid("x", 9), l = pid("l", 4);
  for (const outer of [undefined, [{ islandId: pid("o", 0), slotId: "body" }]]) {
    const at = (slotId: string) => [...(outer ?? []), { islandId: T, slotId }];
    expect(addRow(T, x, r0, outer)).toEqual({ op: "splice", deleteIds: [], insert: { after: r0, content: [marker(x, "table-axis")] }, path: at("rows") });
    expect(addRow(T, x, "start", outer)).toEqual({ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [marker(x, "table-axis")] }, path: at("rows") });
    expect(addColumn(T, x, c0, outer)).toEqual({ op: "splice", deleteIds: [], insert: { after: c0, content: [marker(x, "table-axis")] }, path: at("columns") });
    expect(removeRow(T, r0, l, outer)).toEqual({ op: "splice", deleteIds: [r0], livenessId: l, path: at("rows") });
    expect(removeColumn(T, c0, l, outer)).toEqual({ op: "splice", deleteIds: [c0], livenessId: l, path: at("columns") });
  }
});

test("two peers adding a row after the same row agree on the order, in both delivery orders", () => {
  const [ab, ba] = bothOrders(seed(), ["a", addRow(T, pid("a", 10), r0)], ["b", addRow(T, pid("b", 10), r0)]);
  expect(rowsOf(ab)).toEqual(rowsOf(ba));
  expect(rowsOf(ab)).toEqual(["r:1", "b:10", "a:10", "r:2"]);
});

test("a row added after a row another peer removed is shown in its place, in both delivery orders", () => {
  const [ab, ba] = bothOrders(seed(), ["a", removeRow(T, r0, pid("a", 11))], ["b", addRow(T, pid("b", 10), r0)]);
  expect(rowsOf(ab)).toEqual(rowsOf(ba));
  expect(rowsOf(ab)).toEqual(["b:10", "r:2"]);
});

test("a remove and a revive of the same row agree, the later clock winning, in both delivery orders", () => {
  const removed = change(seed(), "a", removeRow(T, r1, pid("a", 11)), 1);
  const revive: Op = { op: "splice", deleteIds: [], reviveIds: [r1], livenessId: pid("a", 12), path: [{ islandId: T, slotId: "rows" }] };
  const [az, za] = bothOrders(removed, ["a", revive, 3], ["z", removeRow(T, r1, pid("z", 13)), 2]);
  expect(rowsOf(az)).toEqual(rowsOf(za));
  expect(rowsOf(az)).toEqual(["r:1", "r:2"]);
});

test("a removed row's cells stay stored, and the inverse of the remove makes the row live again", () => {
  const before = seed([r0, r1], [c0], { [cellKey(r0, c0)]: cell("w", "kept") });
  const t = tx({ peer: "a", origin: "test" }, removeRow(T, r0, pid("a", 11)));
  const after = apply(before, t);
  expect(rowsOf(after)).toEqual(["r:2"]);
  expect(Object.keys(requireIsland(after, T).island.slots)).toContain(cellKey(r0, c0));
  const inv = invert(t, before, createAllocator("a", 100));
  const undone = apply(after, inv);
  expect(rowsOf(undone)).toEqual(["r:1", "r:2"]);
  expect(trs(drawn(undone))[0]!.textContent).toBe("kept");
});

test("an unknown anchor refuses the insert", () => {
  const other = pid("other-table-row", 3);
  const skips: Skip[] = [];
  const before = seed();
  let after: Doc | undefined;
  expect(() => { after = change(before, "a", addRow(T, pid("a", 10), other), undefined, (s) => skips.push(s)); }).not.toThrow();
  expect(skips.map((s) => s.code)).toEqual(["anchor-absent"]);
  expect(after).toBe(before);
  expect(rowsOf(after!)).toEqual(["r:1", "r:2"]);
  expect(trs(drawn(after!))).toHaveLength(2);
});

test("text and nested blocks in the rows slot do not change the table", () => {
  const path = [{ islandId: T, slotId: "rows" }];
  const d = seed();
  const typed = change(d, "a", spliceAt(slotOf(d, "rows"), 1, 0, [text(pid("a", 20), "words")], undefined, path));
  const nested = change(typed, "a", indent(slotOf(typed, "rows"), r1, r0, pid("a", 21), path));
  expect(positionCount(docAtPath(nested, path))).toBe(7);
  expect(rowsOf(nested)).toEqual(["r:1", "r:2"]);
  const rows = trs(drawn(nested));
  expect(rows).toHaveLength(2);
  expect(rows.map((tr) => tr.querySelectorAll("td").length)).toEqual([3, 3]);
});

test("the view draws live rows × live columns, one region per pair, in order", () => {
  const d = seed();
  const rows = trs(drawn(d));
  expect(rows).toHaveLength(2);
  expect(rows.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.getAttribute("data-z-slot")))).toEqual(
    [r0, r1].map((r) => [c0, c1, c2].map((c) => `${tZid}|${cellKey(r, c)}`)),
  );
  const h = mounted(d);
  h.dispatch(removeRow(T, r0, pid("a", 11)));
  expect(trs(host!)).toHaveLength(1);
  expect(trs(host!)[0]!.querySelectorAll("td")).toHaveLength(3);
});

test("an unwritten cell is an empty region without a mount and holds one block under a mount", () => {
  const d = seed([r0], [c0, c1], { [cellKey(r0, c0)]: cell("w", "W") });
  const unwritten = (root: HTMLElement): HTMLElement => root.querySelector<HTMLElement>(`[data-z-slot="${tZid}|${cellKey(r0, c1)}"]`)!;
  expect(unwritten(drawn(d)).childNodes).toHaveLength(0);
  mounted(d);
  expect(unwritten(host!).children).toHaveLength(1);
});

test("removing the last row then adding one at start", () => {
  const d = seed([r0], [c0], { [cellKey(r0, c0)]: cell("w", "old") });
  const h = mounted(d);
  h.dispatch(removeRow(T, r0, pid("a", 11)));
  expect(rowsOf(h.getDoc())).toEqual([]);
  expect(trs(host!)).toHaveLength(0);
  h.dispatch(addRow(T, pid("a", 12), "start"));
  expect(rowsOf(h.getDoc())).toEqual(["a:12"]);
  expect(trs(host!)).toHaveLength(1);
  expect(host!.querySelector("td")!.textContent).toBe("");
});

test("removing the last column then adding one at start", () => {
  const d = seed([r0], [c0], { [cellKey(r0, c0)]: cell("w", "old") });
  const h = mounted(d);
  h.dispatch(removeColumn(T, c0, pid("a", 11)));
  expect(ids(liveBlockIds(slotOf(h.getDoc(), "columns")))).toEqual([]);
  expect(host!.querySelectorAll("td")).toHaveLength(0);
  h.dispatch(addColumn(T, pid("a", 12), "start"));
  expect(ids(liveBlockIds(slotOf(h.getDoc(), "columns")))).toEqual(["a:12"]);
  expect(host!.querySelectorAll("td")).toHaveLength(1);
  expect(host!.querySelector("td")!.textContent).toBe("");
});

test("a table under a schema with no paragraph block still draws its rows and columns", () => {
  const lines = createSchema({ name: "lines", version: 1, textBlock: "line", use: [defineBlock("line"), table.definition] });
  const d = doc(marker(pid("p", 0), "line"), tableIsland(T, [r0, r1], [c0, c1, c2]));
  mounted(d, { schema: lines });
  expect(trs(host!).map((tr) => tr.querySelectorAll("td").length)).toEqual([3, 3]);
});

// The axis markers are the island's own type, not a vocabulary block. Under a schema that declares
// no `paragraph` (and no `table-axis`), rows and columns are added, removed, drawn, undone and
// round-tripped as under the kit.
const axisTypes = (d: Doc): string[] =>
  ["rows", "columns"].flatMap((s) => [...slotOf(d, s).store.runs()].flatMap((r) => r.kind === "marker" ? [r.markerType] : []));

test("rows and columns are table-axis markers, and work under a schema with no paragraph", () => {
  const lines = createSchema({ name: "lines", version: 1, textBlock: "line", use: [defineBlock("line"), table.definition] });
  const d = doc(marker(pid("p", 0), "line"), tableIsland(T, [r0, r1], [c0, c1, c2]));
  expect(new Set(axisTypes(d))).toEqual(new Set(["table-axis"]));
  const h = mounted(d, { schema: lines });
  const shape = (root: HTMLElement): number[] => trs(root).map((tr) => tr.querySelectorAll("td").length);

  h.dispatch(addRow(T, pid("a", 10), r1));
  h.dispatch(addColumn(T, pid("a", 11), c2));
  expect(shape(host!)).toEqual([4, 4, 4]);
  h.dispatch(removeRow(T, r0, pid("a", 12)));
  h.dispatch(removeColumn(T, c0, pid("a", 13)));
  expect(shape(host!)).toEqual([3, 3]);
  expect(new Set(axisTypes(h.getDoc()))).toEqual(new Set(["table-axis"]));

  h.undo();
  expect(shape(host!)).toEqual([4, 4]);
  h.undo();
  expect(shape(host!)).toEqual([4, 4, 4]);
  expect(rowsOf(h.getDoc())).toEqual(["r:1", "r:2", "a:10"]);

  const back = deserialize(serialize(h.getDoc()));
  expect(rowsOf(back)).toEqual(rowsOf(h.getDoc()));
  expect(ids(liveBlockIds(slotOf(back, "columns")))).toEqual(["c:1", "c:2", "c:3", "a:11"]);
  expect(shape(render(project(back, undefined, { schema: lines }), { views: islands }).root)).toEqual([4, 4, 4]);
  expect(probe(h).escapes()).toBe(0);
});

test("fromHtml places each cell at its grid position, a spanning cell at its top-left, and claims only a table with a cell", () => {
  const ctx = {
    alloc: createAllocator("p", 1),
    slot: (nodes: Iterable<Node>): Doc => { const s = [...nodes].map((n) => n.textContent).join(""); return cell(`s${s}`, s); },
  };
  const el = (html: string): HTMLElement => new DOMParser().parseFromString(html, "text/html").body.firstElementChild as HTMLElement;
  const run = table.fromHtml!(el(`<table><tr><td rowspan="2">A</td><td>B</td></tr><tr><td>C</td></tr><tr><td colspan="2">D</td></tr></table>`))!(ctx);
  const [rows, cols] = [liveBlockIds(run.slots["rows"]!), liveBlockIds(run.slots["columns"]!)];
  expect([rows.length, cols.length]).toEqual([3, 2]);
  const cells = Object.entries(run.slots).filter(([key]) => key !== "rows" && key !== "columns");
  const textAt = (r: number, c: number): string => materialize(run.slots[cellKey(rows[r]!, cols[c]!)]!);
  expect(cells).toHaveLength(4);
  expect([textAt(0, 0), textAt(0, 1), textAt(1, 1), textAt(2, 0)]).toEqual([" A", " B", " C", " D"]);
  expect(table.fromHtml!(el(`<table></table>`))).toBeNull();
  expect(table.fromHtml!(el(`<p>A</p>`))).toBeNull();
});

test("the table registers nothing", () => {
  const d = seed([r0, r1], [c0, c1, c2], { [cellKey(r1, c2)]: cell("w", "W") });
  const node = (project(d).children[0] as BlockNode).inline[0] as IslandNode;
  expect(Object.keys(node.slots).sort()).toEqual(["columns", cellKey(r1, c2), "rows"].sort());
  expect(Object.keys(islandSlotDocs(node)!).sort()).toEqual(["columns", cellKey(r1, c2), "rows"].sort());
  const grown = change(d, "a", addRow(T, pid("a", 10), r1));
  expect(rowsOf(grown)).toEqual(["r:1", "r:2", "a:10"]);
  expect(positionCount(slotOf(grown, "rows"))).toBe(3);
});

test("table commands: Tab navigation, auto-row append, row/column add/delete, and headerRow toggle", () => {
  const d = seed([r0, r1], [c0, c1], {
    [cellKey(r0, c0)]: cell("c00", "A1"),
    [cellKey(r0, c1)]: cell("c01", "B1"),
    [cellKey(r1, c0)]: cell("c10", "A2"),
    [cellKey(r1, c1)]: cell("c11", "B2"),
  });
  const h = mounted(d);
  const ed = {
    peer: "u",
    get doc() { return h.getDoc(); },
    activeSelection: () => h.activeSelection(),
    dispatchRoot: (op: Op | readonly Op[]) => h.dispatchRoot(op),
  };

  // Focus cell (r0, c0) and inspect tableContext.
  expect(focusTableCell(host!, T, r0, c0)).toBe(true);
  expect(tableContext(ed)).toMatchObject({ rowIndex: 0, colIndex: 0, headerRow: false });

  // Toggle headerRow -> row 0 renders as <th> cells!
  expect(toggleHeaderRow(ed)).toBe(true);
  expect(trs(host!)[0]!.querySelectorAll("th")).toHaveLength(2);
  expect(trs(host!)[1]!.querySelectorAll("td")).toHaveLength(2);

  // Tab advances across cells and appends a new row at the bottom-right cell.
  const detach = attachTableNavigation(ed, host!);
  expect(focusTableCell(host!, T, r0, c0)).toBe(true);
  expect(tabToCell(ed, host!, 1)).toBe(true);
  expect(tableContext(ed)).toMatchObject({ rowIndex: 0, colIndex: 1 });
  expect(tabToCell(ed, host!, -1)).toBe(true);
  expect(tableContext(ed)).toMatchObject({ rowIndex: 0, colIndex: 0 });

  // Jump to last cell (r1, c1) and press Tab via KeyboardEvent -> appends 3rd row & focuses (r2, c0).
  expect(focusTableCell(host!, T, r1, c1)).toBe(true);
  host!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", cancelable: true, bubbles: true }));
  expect(trs(host!)).toHaveLength(3);
  expect(tableContext(ed)).toMatchObject({ rowIndex: 2, colIndex: 0 });

  // Row and column insertion/deletion commands.
  expect(addRowBefore(ed)).not.toBeNull();
  expect(trs(host!)).toHaveLength(4);
  expect(addRowAfter(ed)).not.toBeNull();
  expect(trs(host!)).toHaveLength(5);
  expect(deleteCurrentRow(ed)).toBe(true);
  expect(trs(host!)).toHaveLength(4);

  expect(focusTableCell(host!, T, r0, c0)).toBe(true);
  expect(addColumnAfter(ed)).not.toBeNull();
  expect(addColumnBefore(ed)).not.toBeNull();
  expect(trs(host!)[1]!.querySelectorAll("td")).toHaveLength(4);
  expect(deleteCurrentColumn(ed)).toBe(true);
  expect(trs(host!)[1]!.querySelectorAll("td")).toHaveLength(3);

  // createTableRuns builds a 2x3 table with populated cells.
  const runs = createTableRuns(createAllocator("p", 1), 2, 3);
  expect(runs).toHaveLength(2);
  expect(runs[1]!.kind).toBe("island");
  detach();
});
