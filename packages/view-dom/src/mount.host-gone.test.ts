// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { probe } from "./testing.js";
import { doc, marker, text, pid, positionCount, spliceAt, tx, type Doc, type Skip } from "@zettel/model";
import { tableIsland, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";
import { kit } from "@zettel/kit";

// Host-gone: a peer change removes the island a nested host reads. The surface must not throw
// mid-render, and the island's element and its cell binding both go.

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
  handle = mount(root, empty, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema, onSkip: (s) => skips.push(s) });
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

// A peer deletes the table; the user's next keystroke still targets the now-detached cell host.
// Core's commit throws on any skipped local op, so this pins that a path through a deleted island
// still resolves (the island stays as a tombstone) and the input handler does not throw.
const typeInto = (host: HTMLElement, data: string): void => {
  host.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};
const caretAtEnd = (host: HTMLElement): void => {
  const tn = host.querySelector("p")!.firstChild!;
  const range = document.createRange();
  range.setStart(tn, tn.textContent!.length);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
};
const peerDeletesTable = (h: MountHandle): void => {
  const before = h.getDoc();
  const op = spliceAt(before, positionCount(before) - 1, 1, undefined, undefined, undefined, pid("peer", 999));
  h.applyExternal(tx({ origin: "remote", peer: "peer" }, op));
};
const cellSelector = `[data-z-slot="${tableZid}|${cellSlotId}"]`;

test("typing into a cell after a peer deleted its table does not throw", () => {
  const skips: Skip[] = [];
  handle = mount(root, tableDoc(), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema, onSkip: (s) => skips.push(s) });
  const commits: unknown[] = [];
  handle.onCommit((t) => commits.push(t));
  const td = root.querySelector<HTMLElement>(cellSelector)!;
  expect(td).toBeTruthy();
  caretAtEnd(td);
  peerDeletesTable(handle);
  const docAfterDelete = handle.getDoc();
  expect(root.querySelectorAll(`[data-z-island="${tableZid}"]`).length).toBe(0);
  expect(td.isConnected).toBe(false);

  // (a) beforeinput on the old, detached cell host: no re-focus.
  expect(() => typeInto(td, "x")).not.toThrow();
  expect(root.querySelectorAll("table").length).toBe(0);
  expect(root.querySelectorAll(`[data-z-island="${tableZid}"]`).length).toBe(0);
  // Observed: the event on the detached host reaches no listener -- dropped, not committed.
  expect(handle.getDoc()).toBe(docAfterDelete);
  expect(commits).toEqual([]);
  expect(skips).toEqual([]);
  expect(td.textContent).toBe("CELL");
  expect(root.textContent).toBe("");

  // (b) the handle's insertText, still with no re-focus.
  expect(() => handle!.insertText("y")).not.toThrow();
  expect(root.querySelectorAll("table").length).toBe(0);
  // Observed: with no focus the handle falls back to the root document -- the text lands in the
  // root paragraph after the root marker, as exactly one commit; nothing reaches the dead island.
  expect(root.textContent).toBe("y");
  expect(td.textContent).toBe("CELL");
  expect(positionCount(handle.getDoc())).toBe(positionCount(docAfterDelete) + 1);
  expect(commits.length).toBe(1);
  expect(skips).toEqual([]);
});

test("undo then typing after a peer deleted the table does not throw", () => {
  const skips: Skip[] = [];
  handle = mount(root, tableDoc(), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema, onSkip: (s) => skips.push(s) });
  const td = root.querySelector<HTMLElement>(cellSelector)!;
  caretAtEnd(td);
  typeInto(td, "X");
  expect(td.textContent).toBe("CELLX");
  peerDeletesTable(handle);
  expect(root.querySelectorAll("table").length).toBe(0);

  expect(() => handle!.undo()).not.toThrow();
  expect(root.querySelectorAll("table").length).toBe(0);
  // Observed: the undo does not throw and resurrects nothing: the table stays deleted, the root
  // is untouched (only the root paragraph remains), nothing skipped.
  expect(root.textContent).toBe("");
  expect(positionCount(handle.getDoc())).toBe(1);
  expect(skips).toEqual([]);
  expect(() => handle!.insertText("z")).not.toThrow();
  expect(root.querySelectorAll("table").length).toBe(0);
  expect(root.textContent).toBe("z");
  expect(skips).toEqual([]);
});

test("deleting a placed island via an external splice: no throw, host cardinality drops to zero", () => {
  handle = mount(root, tableDoc(), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });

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
  expect(probe(handle).debugCell(`${tableZid}|${cellSlotId}`)).toBeUndefined(); // the cell binding itself is gone too
});
