// @vitest-environment jsdom
// An island's shell is redrawn when what its view read changes (a table's rows, on adding one), but
// a region whose slot did not change keeps its element: `ctx.slot` hands back the one drawn last
// time, with what is inside it and, under a mount, its binding. Drawing every cell afresh, and
// binding each again, made adding a row to a 4,000-row table cost ~300 ms in Chromium.
import { test, expect } from "vitest";
import { doc, marker, text, island, pid, spliceAt, positionCount, docAtPath, defineIsland, materialize, type Doc, type PositionId } from "@zettel/model";
import { tableIsland, addRow, addColumn, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { mount, project, reconcile, render } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";
import { view, type IslandRenderCtx } from "./islands/island-view.js";
import { probe } from "./testing.js";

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

test("adding a first row keeps every other cell's element and the text inside it, in order", () => {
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

test("adding a column keeps every other cell's element, in order", () => {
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

test("a cell typed in before a row is added is drawn and bound afresh, and takes typing", () => {
  const { handle, root, slotOf, done } = mounted();
  const path = [{ islandId: T, slotId: cellKey(rows[3]!, cols[1]!) }];
  const cell = docAtPath(handle.getDoc(), path);
  handle.dispatch(spliceAt(cell, positionCount(cell), 0, [text(pid("typed", 0), "!")], undefined, path));
  const key = slotOf(rows[3]!, cols[1]!);
  const tdBefore = root.querySelector<HTMLElement>(`[data-z-slot="${key}"]`)!;
  handle.dispatch(addRow(T, pid("a", 10), rows[19]!));
  // Its slot changed since the table was drawn, so its element is new, and its binding is on it.
  const td = root.querySelector<HTMLElement>(`[data-z-slot="${key}"]`)!;
  expect(td).not.toBe(tdBefore);
  expect(td.textContent).toBe("3.1!");
  expect(probe(handle).debugCell(key)!.host).toBe(td);
  const textNode = td.querySelector("p")!.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, textNode.textContent!.length);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  td.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "Z", cancelable: true, bubbles: true }));
  expect(materialize(docAtPath(handle.getDoc(), path))).toContain("3.1!Z");
  expect(td.textContent).toBe("3.1!Z");
  expect(probe(handle).escapes()).toBe(0);
  // A cell still takes typing after the row is added.
  const other = docAtPath(handle.getDoc(), [{ islandId: T, slotId: cellKey(rows[0]!, cols[0]!) }]);
  // At the root: the caret is in a cell now, where `dispatch` would add that cell's path.
  handle.dispatchRoot(spliceAt(other, positionCount(other), 0, [text(pid("typed", 1), "?")], undefined, [{ islandId: T, slotId: cellKey(rows[0]!, cols[0]!) }]));
  expect(root.querySelector(`[data-z-slot="${slotOf(rows[0]!, cols[0]!)}"]`)!.textContent).toBe("0.0?");
  done();
});

// Without a mount: an island whose region carries a `data-tone` read from its props.
const body = doc(marker(pid("bm", 0), "paragraph"), text(pid("bx", 0), "hi"));
const toned = (draw: (ctx: IslandRenderCtx, region: HTMLElement) => HTMLElement) =>
  view(defineIsland("toned", { props: { tone: "string", n: "number" } }), (node, ctx) => {
    const shell = document.createElement("aside");
    const region = document.createElement("div");
    region.setAttribute("data-tone", node.props.tone ?? "");
    shell.appendChild(draw(ctx, region));
    return shell;
  });
const placed = toned((ctx, region) => ctx.slot("body", region));
const tonedDoc = (props: Record<string, unknown>, slot: Doc = body): Doc =>
  doc(marker(pid("a", 0), "paragraph"), island(pid("a", 1), "toned", props, { body: slot }));

test("a redrawn island keeps a region whose slot and attributes are unchanged", () => {
  const { root } = render(project(tonedDoc({ tone: "x", n: 1 })), { views: [placed] });
  const region = root.querySelector("aside > div");
  reconcile(root, project(tonedDoc({ tone: "x", n: 2 })), undefined, { views: [placed] });
  expect(root.querySelectorAll("aside")).toHaveLength(1);
  expect(root.querySelector("aside > div")).toBe(region);
  expect(region!.textContent).toBe("hi");
});

test("a redrawn island draws a fresh region when its attributes or its slot changed", () => {
  const { root } = render(project(tonedDoc({ tone: "x", n: 1 })), { views: [placed] });
  const first = root.querySelector("aside > div");
  reconcile(root, project(tonedDoc({ tone: "y", n: 1 })), undefined, { views: [placed] });
  const second = root.querySelector("aside > div");
  expect(second).not.toBe(first);
  expect([second!.getAttribute("data-tone"), second!.textContent]).toEqual(["y", "hi"]);
  const other = doc(marker(pid("bm", 1), "paragraph"), text(pid("bx", 1), "bye"));
  reconcile(root, project(tonedDoc({ tone: "y", n: 2 }, other)), undefined, { views: [placed] });
  const third = root.querySelector("aside > div");
  expect(third).not.toBe(second);
  expect(third!.textContent).toBe("bye");
});

test("a region painted with editable:false is painted afresh on every redraw", () => {
  const readOnly = toned((ctx, region) => ctx.slot("body", region, { editable: false }));
  const { root } = render(project(tonedDoc({ tone: "x", n: 1 })), { views: [readOnly] });
  const first = root.querySelector("aside > div");
  reconcile(root, project(tonedDoc({ tone: "x", n: 2 })), undefined, { views: [readOnly] });
  expect(root.querySelector("aside > div")).not.toBe(first);
  expect(root.querySelector("aside > div")!.textContent).toBe("hi");
});

test("a view that places the element it passed rather than the one ctx.slot returned is refused", () => {
  const ignoring = toned((ctx, region) => { ctx.slot("body", region); return region; });
  const { root } = render(project(tonedDoc({ tone: "x", n: 1 })), { views: [ignoring] });
  expect(() => reconcile(root, project(tonedDoc({ tone: "x", n: 2 })), undefined, { views: [ignoring] }))
    .toThrow(/place the element ctx\.slot returns/);
});

test("a kept element a second ctx.slot call replaced is not looked for", () => {
  const replaced = toned((ctx, region) => {
    const again = region.cloneNode() as HTMLElement;
    ctx.slot("body", region);
    const wrap = document.createElement("section");
    wrap.append(region, ctx.slot("body", again));
    return wrap;
  });
  const { root } = render(project(tonedDoc({ tone: "x", n: 1 })), { views: [replaced] });
  reconcile(root, project(tonedDoc({ tone: "x", n: 2 })), undefined, { views: [replaced] });
  expect(root.querySelectorAll("aside > section > div")[1]!.textContent).toBe("hi");
});

test("a second ctx.slot with the same key while redrawing paints the element it is passed", () => {
  const twice = toned((ctx, region) => {
    // As `region` is passed, so that only the first call can be handed the earlier element.
    const again = region.cloneNode() as HTMLElement;
    const kept = ctx.slot("body", region);
    const second = ctx.slot("body", again);
    const wrap = document.createElement("section");
    wrap.append(kept, second);
    return wrap;
  });
  const { root } = render(project(tonedDoc({ tone: "x", n: 1 })), { views: [twice] });
  reconcile(root, project(tonedDoc({ tone: "x", n: 2 })), undefined, { views: [twice] });
  const [kept, second] = [...root.querySelectorAll<HTMLElement>("aside > section > div")];
  expect(second!.textContent).toBe("hi");
  expect(second!.hasAttribute("data-z-slot")).toBe(true);
  expect([kept!.childNodes.length, kept!.hasAttribute("data-z-slot")]).toEqual([0, false]);
});
