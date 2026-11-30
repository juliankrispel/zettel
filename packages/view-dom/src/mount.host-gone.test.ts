// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, positionCount, spliceAt, tx, type Doc, type Skip } from "@zettel/model";
import { tableIsland, cellKey, registerBuiltinIslandsForTest, builtinViewsForTest } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";

// Host-gone: a peer change removes the island a nested host reads. The surface must not throw
// mid-render, and the island's element and its cell binding both go.

beforeEach(() => registerBuiltinIslandsForTest());

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

// A placed table deleted by a peer splice: its host and cell binding go. Counted by node
// cardinality, not first match.

const TABLE_ID = pid("tbl", 0);
const ROW0 = pid("row", 0);
const COL0 = pid("col", 0);
const cellSlotId = cellKey(ROW0, COL0);
const tableZid = `${TABLE_ID.peer}:${TABLE_ID.counter}`;

const tableDoc = (): Doc => {
  const cellDoc = doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CELL"));
  const t = tableIsland(TABLE_ID, [ROW0], [COL0], { [cellSlotId]: cellDoc });
  return doc(marker(pid("p", 0), "paragraph"), t);
};

// An undo that removes the island whose cell the user just typed into: the cell's binding may be
// read after its island is gone, which must neither throw nor report a skipped hook.
test("undoing the insertion of a table the user typed into: no throw, no hook-threw skip, no <table> left", () => {
  const skips: Skip[] = [];
  const empty = doc(marker(pid("p", 0), "paragraph"));
  handle = mount(root, empty, { views: builtinViewsForTest, onSkip: (s) => skips.push(s) });
  const cell = doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CELL"));
  const table = tableIsland(TABLE_ID, [ROW0], [COL0], { [cellSlotId]: cell });
  handle.dispatch(spliceAt(handle.getDoc(), positionCount(handle.getDoc()), 0, [table]));

  const td = root.querySelector<HTMLElement>(`[data-z-slot="${tableZid}|${cellSlotId}"]`)!;
  expect(td).toBeTruthy();
  const tn = td.querySelector("p")!.firstChild!;
  const range = document.createRange();
  range.setStart(tn, tn.textContent!.length);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  td.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "X", cancelable: true, bubbles: true }));
  expect(td.textContent).toBe("CELLX");

  expect(() => {
    for (let i = 0; i < 4 && root.querySelector("table") !== null; i++) handle!.undo();
  }).not.toThrow();
  expect(root.querySelector("table")).toBeNull();
  expect(skips.filter((s) => s.code === "hook-threw")).toEqual([]);
});

test("deleting a placed island via an external splice: no throw, host cardinality drops to zero", () => {
  handle = mount(root, tableDoc(), { views: builtinViewsForTest });

  // Fixture check first: the host genuinely exists before the delete.
  expect(root.querySelectorAll(`[data-z-island="${tableZid}"]`).length).toBe(1);
  expect(root.querySelectorAll(`[data-z-slot="${tableZid}|${cellSlotId}"]`).length).toBe(1);

  const before = handle.getDoc();
  const count = positionCount(before);
  const op = spliceAt(before, count - 1, 1, undefined, undefined, undefined, pid("peer", 999));

  expect(() => handle!.applyExternal(tx({ origin: "remote", peer: "peer" }, op))).not.toThrow();

  // Node CARDINALITY, not first-match: both the island shell and its cell host are gone,
  // not just "no longer the first querySelector hit".
  expect(root.querySelectorAll(`[data-z-island="${tableZid}"]`).length).toBe(0);
  expect(root.querySelectorAll(`[data-z-slot="${tableZid}|${cellSlotId}"]`).length).toBe(0);
  expect(handle.debugCell!(`${tableZid}|${cellSlotId}`)).toBeUndefined(); // the cell binding itself is gone too
});
