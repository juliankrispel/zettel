// @vitest-environment jsdom
// A view's attribute change (`ctx.setAttr`) commits through the host that owns the changed element:
// the root, or a table cell. The caret may be in another host. It must stay where it was, with focus
// where it was, through the change, its undo and its redo, and nothing may write a caret outside its
// host. The kit's todo checkbox is the shipped caller; the real click is in kitchen-sink.e2e.ts.
import { test, expect, vi } from "vitest";
import { applyOp, attributesAt, doc, marker, text, island, offsetOf, pid, docAtPath, type Doc, type Path, type PositionId } from "@zettel/model";
import { project, type BlockNode, type IslandNode } from "@zettel/projection";
import { tableIsland, cellKey, testSchema, figure, table, addRow } from "@zettel/test-islands";
import { addMark } from "@zettel/test-islands/bound";
import { mount, type MountHandle } from "./mount.js";
import type { Island, IslandRenderCtx } from "./islands/island-view.js";
import { kit } from "@zettel/kit";

const L = pid("l", 0), TI = pid("ti", 0), T = pid("tbl", 0);
const F0 = pid("fig", 0), F1 = pid("fig", 1);
const rows = [pid("row", 0), pid("row", 1)], cols = [pid("col", 0), pid("col", 1)];
const A = cellKey(rows[0]!, cols[0]!), B = cellKey(rows[0]!, cols[1]!);
const slot = (key: string): string => `${T.peer}:${T.counter}|${key}`;
const pathB: Path = [{ islandId: T, slotId: B }];

// A todo, a paragraph "ab" with a figure, and a 2x2 table whose cell B holds a second figure.
const fixture = (): Doc => {
  const cell = (r: number, c: number): Doc => doc(marker(pid(`m${r}`, c), "paragraph"), text(pid(`x${r}`, c), `${r}.${c}`),
    ...(r === 0 && c === 1 ? [island(F1, "figure", { src: "b.png" }, {})] : []));
  const d = doc(
    marker(L, "list"), marker(TI, "list-item", {}, L), text(pid("ti", 1), "todo"),
    marker(pid("p", 0), "paragraph"), text(pid("a", 0), "ab"), island(F0, "figure", { src: "a.png" }, {}),
    marker(pid("p", 1), "paragraph"),
    tableIsland(T, rows, cols, Object.fromEntries(rows.flatMap((row, r) => cols.map((col, c) => [cellKey(row, col), cell(r, c)])))),
  );
  return applyOp(d, addMark(d, 1, 2, "checked", pid("ck", 0), false));
};

const mounted = () => {
  const ctxs = new Map<string, IslandRenderCtx>();
  const spy: Island = { ...figure, view: (node, c) => { ctxs.set(node.id.peer + node.id.counter, c); return figure.view(node, c); } };
  const root = document.createElement("div");
  document.body.appendChild(root);
  const handle: MountHandle = mount(root, fixture(), { views: [...kit.views, table, spy], schema: testSchema });
  let commits = 0;
  handle.onCommit(() => { commits++; });
  const td = (key: string): HTMLElement => root.querySelector<HTMLElement>(`[data-z-slot="${slot(key)}"]`)!;
  const setAttr = (id: PositionId, width: number): void => ctxs.get(id.peer + id.counter)!.setAttr("width", width);
  const done = (): void => { handle.destroy(); root.remove(); };
  return { root, handle, td, setAttr, commits: () => commits, done };
};

const width = (d: Doc, id: PositionId, path: Path = []): unknown =>
  (project(docAtPath(d, path), undefined, { schema: testSchema }).children as BlockNode[])
    .flatMap((b) => b.inline)
    .find((i): i is IslandNode => i.kind === "island" && i.id.peer === id.peer && i.id.counter === id.counter)!.attrs["width"];
const checked = (d: Doc): unknown => attributesAt(d, offsetOf(d, TI)!)["checked"];

// A collapsed caret `offset` characters into the first text node of `p`, with focus on `host`.
const caretAt = (host: HTMLElement, p: Element, offset: number): void => {
  const range = document.createRange();
  range.setStart([...p.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!, offset);
  range.collapse(true);
  host.focus();
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
};

// Which host holds the caret (a cell's slot, or "root"), how many characters of that host precede
// it, and which host has focus.
const at = (root: HTMLElement): { host: string | null; offset: number; focus: string | null } => {
  const hostOf = (n: Node | null): HTMLElement | null => {
    if (n === null || !root.contains(n)) return null;
    const el = n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement!;
    return el.closest<HTMLElement>("[data-z-slot]") ?? root;
  };
  const name = (h: HTMLElement | null): string | null => h === null ? null : h === root ? "root" : h.getAttribute("data-z-slot");
  const focus = name(hostOf(document.activeElement));
  const s = window.getSelection()!;
  if (s.rangeCount === 0) return { host: null, offset: -1, focus };
  const r = s.getRangeAt(0);
  const host = hostOf(r.startContainer);
  if (host === null) return { host: null, offset: -1, focus };
  const before = document.createRange();
  before.selectNodeContents(host);
  before.setEnd(r.startContainer, r.startOffset);
  return { host: name(host), offset: before.toString().length, focus };
};

// The nodes each caret written during `run` started in.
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

const inCellA = { host: slot(A), offset: 2, focus: slot(A) };

test("a figure's width changed outside the table keeps the caret in cell A, through the change, undo and redo", () => {
  const { root, handle, td, setAttr, commits, done } = mounted();
  caretAt(td(A), td(A).querySelector("p")!, 2);
  expect(at(root)).toEqual(inCellA);
  setAttr(F0, 300);
  expect(width(handle.getDoc(), F0)).toBe(300);
  expect(commits()).toBe(1);
  expect(at(root)).toEqual(inCellA);
  handle.undo();
  expect(width(handle.getDoc(), F0)).toBeUndefined();
  expect(at(root)).toEqual(inCellA);
  handle.redo();
  expect(width(handle.getDoc(), F0)).toBe(300);
  expect(at(root)).toEqual(inCellA);
  done();
});

test("a figure's width changed in cell B keeps the caret in cell A, through the change, undo and redo", () => {
  const { root, handle, td, setAttr, commits, done } = mounted();
  caretAt(td(A), td(A).querySelector("p")!, 2);
  setAttr(F1, 300);
  expect(width(handle.getDoc(), F1, pathB)).toBe(300);
  expect(commits()).toBe(1);
  expect(at(root)).toEqual(inCellA);
  handle.undo();
  expect(width(handle.getDoc(), F1, pathB)).toBeUndefined();
  expect(at(root)).toEqual(inCellA);
  handle.redo();
  expect(width(handle.getDoc(), F1, pathB)).toBe(300);
  expect(at(root)).toEqual(inCellA);
  done();
});

test("a figure's width changed in cell B keeps a caret in the root where it was, through the change, undo and redo", () => {
  const { root, handle, setAttr, commits, done } = mounted();
  const p = [...root.querySelectorAll(":scope > p")].find((el) => el.textContent?.startsWith("ab"))!;
  caretAt(root, p, 1);
  const inRoot = at(root);
  expect(inRoot.host).toBe("root");
  expect(inRoot.focus).toBe("root");
  setAttr(F1, 300);
  expect(width(handle.getDoc(), F1, pathB)).toBe(300);
  expect(commits()).toBe(1);
  expect(at(root)).toEqual(inRoot);
  handle.undo();
  expect(width(handle.getDoc(), F1, pathB)).toBeUndefined();
  expect(at(root)).toEqual(inRoot);
  handle.redo();
  expect(at(root)).toEqual(inRoot);
  done();
});

test("a click on a todo's box keeps the caret in cell A, and so does its undo", () => {
  const { root, handle, td, commits, done } = mounted();
  caretAt(td(A), td(A).querySelector("p")!, 2);
  root.querySelector<HTMLInputElement>('input[data-z-task-checkbox="true"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(checked(handle.getDoc())).toBe(true);
  expect(commits()).toBe(1);
  expect(at(root)).toEqual(inCellA);
  handle.undo();
  expect(checked(handle.getDoc())).toBe(false);
  expect(at(root)).toEqual(inCellA);
  done();
});

test("a change made outside the caret's cell writes no caret outside that cell", () => {
  const { td, setAttr, done } = mounted();
  caretAt(td(A), td(A).querySelector("p")!, 2);
  const written = [...writtenDuring(() => setAttr(F0, 300)), ...writtenDuring(() => setAttr(F1, 300))];
  expect(written.filter((n) => !td(A).contains(n))).toEqual([]);
  done();
});

test("undo from another host puts the caret back in the root it was in when the change was made", () => {
  const { root, handle, td, setAttr, done } = mounted();
  const p = [...root.querySelectorAll(":scope > p")].find((el) => el.textContent?.startsWith("ab"))!;
  caretAt(root, p, 1);
  const inRoot = at(root);
  setAttr(F1, 300);
  caretAt(td(A), td(A).querySelector("p")!, 1);
  handle.undo();
  expect(width(handle.getDoc(), F1, pathB)).toBeUndefined();
  expect(at(root)).toEqual(inRoot);
  done();
});

test("Mod-z pressed in cell A undoes a change made in cell B and leaves the caret in A", () => {
  const { root, handle, td, setAttr, done } = mounted();
  caretAt(td(A), td(A).querySelector("p")!, 2);
  setAttr(F1, 300);
  td(A).dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }));
  expect(width(handle.getDoc(), F1, pathB)).toBeUndefined();
  expect(at(root)).toEqual(inCellA);
  done();
});

// A real click focuses the box first, the selection staying in the cell (Chromium; jsdom's focus()
// moves it, so it is put back); the change redraws the item and the focused box with it, so focus
// falls out of the editor. It goes back to the caret's host, or typing and Mod-z go nowhere.
test("a click on a todo's box that took focus gives focus back to the caret's cell", () => {
  const { root, handle, td, done } = mounted();
  caretAt(td(A), td(A).querySelector("p")!, 2);
  const range = window.getSelection()!.getRangeAt(0);
  const box = root.querySelector<HTMLInputElement>('input[data-z-task-checkbox="true"]')!;
  box.focus();
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  expect(document.activeElement).toBe(box);
  expect(at(root)).toEqual({ host: slot(A), offset: 2, focus: "root" });
  box.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(checked(handle.getDoc())).toBe(true);
  expect(at(root)).toEqual(inCellA);
  handle.undo();
  expect(checked(handle.getDoc())).toBe(false);
  expect(at(root)).toEqual(inCellA);
  done();
});

// Focus moved to `el` with the selection left where it is, as a click on a control does in
// Chromium (jsdom's focus() moves the selection into the control, so it is put back).
const focusKeepingSelection = (el: HTMLElement): void => {
  const range = window.getSelection()!.getRangeAt(0);
  el.focus();
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  expect(document.activeElement).toBe(el);
};

test("focus on a control outside the editor stays there through a root change and an attribute change made with the caret in a cell", () => {
  const { root, handle, td, setAttr, done } = mounted();
  caretAt(td(A), td(A).querySelector("p")!, 2);
  const button = document.body.appendChild(document.createElement("button"));
  focusKeepingSelection(button);
  handle.dispatchRoot(addRow(T, pid("add", 10), "start"));
  expect(document.activeElement).toBe(button);
  setAttr(F0, 300);
  expect(document.activeElement).toBe(button);
  expect(at(root).host).toBe(slot(A));
  button.remove();
  done();
});

// The figure rebuilds its shell on a width change and focuses its new handle itself, after setAttr.
test("keyboard resizing a figure outside the table, with the caret in a cell, keeps focus on the figure's handle", () => {
  const { root, handle, td, done } = mounted();
  caretAt(td(A), td(A).querySelector("p")!, 2);
  const fig = (): HTMLElement => root.querySelector<HTMLElement>(`figure[data-z-island="fig:0"]`)!;
  Object.defineProperty(fig(), "clientWidth", { value: 600 });
  fig().querySelector("img")!.getBoundingClientRect = () => ({ width: 200 }) as DOMRect;
  focusKeepingSelection(fig().querySelector<HTMLElement>(".zettel-figure-resize")!);
  fig().querySelector(".zettel-figure-resize")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  expect(width(handle.getDoc(), F0)).toBe(210);
  expect(document.activeElement).toBe(fig().querySelector(".zettel-figure-resize"));
  done();
});

test("a click on a todo's box in a cell that took focus leaves a caret in the root where it was, focus back on the root", () => {
  const L2 = pid("l", 2), I2 = pid("i", 2), T2 = pid("tbl", 2), R2 = pid("row", 2), K2 = pid("col", 2);
  let cell = doc(marker(L2, "list"), marker(I2, "list-item", {}, L2), text(pid("i", 3), "todo"));
  cell = applyOp(cell, addMark(cell, 1, 2, "checked", pid("ck", 2), false));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const handle = mount(root, doc(marker(pid("p", 2), "paragraph"), text(pid("p", 3), "abc"), tableIsland(T2, [R2], [K2], { [cellKey(R2, K2)]: cell })),
    { schema: testSchema, views: [...kit.views, table] });
  caretAt(root, root.querySelector("p")!, 2);
  const inRoot = at(root);
  expect(inRoot).toEqual({ host: "root", offset: 2, focus: "root" });
  const box = root.querySelector<HTMLInputElement>("table input[data-z-task-checkbox]")!;
  focusKeepingSelection(box);
  box.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(at(root)).toEqual(inRoot);
  handle.undo();
  expect(at(root)).toEqual(inRoot);
  handle.destroy();
  root.remove();
});
