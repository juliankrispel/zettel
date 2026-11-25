import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { docAtPath } from "./islands.js";
import { tableIsland, cellKey, cellAt } from "@zettel/test-islands";
import { spliceAt } from "./ops.js";
import { tx, apply, invert, opInvertible } from "./transaction.js";
import { addMark, attributesAt } from "./marks.js";
import type { Path } from "./islands.js";

// A 1x1 table whose single cell holds "AB".
const rowId = pid("r", 0), colId = pid("c", 0);
const cellPath: Path = [{ islandId: pid("t", 0), slotId: cellKey(rowId, colId) }];
const tableDoc = () => doc(
  tableIsland(pid("t", 0), [rowId], [colId], { [cellKey(rowId, colId)]: doc(text(pid("cell", 0), "AB")) }),
);

test("docAtPath resolves the slot doc reached by the path; empty path is the doc itself", () => {
  const d = tableDoc();
  expect(docAtPath(d, [])).toBe(d);
  const slot = docAtPath(d, cellPath);
  expect([...slot.store.runs()].map((r) => (r.kind === "text" ? r.text : "")).join("")).toBe("AB");
});

test("a path-scoped splice op is now invertible", () => {
  const insert = { ...spliceAt(docAtPath(tableDoc(), cellPath), 2, 0, [text(pid("me", 0), "X")]), path: cellPath };
  expect(opInvertible(insert)).toBe(true);
});

test("apply(invert(cell insert)) returns the doc to its exact prior state", () => {
  const before = tableDoc();
  // insert "X" at slot-offset 2 (end of "AB") inside the cell, path-scoped to the outer doc
  const op = { ...spliceAt(docAtPath(before, cellPath), 2, 0, [text(pid("me", 0), "X")]), path: cellPath };
  const t = tx({ origin: "type", agent: "me" }, op);
  const after = apply(before, t);
  // sanity: the cell now reads "ABX"
  const islAfter = [...after.store.runs()].find((r) => r.kind === "island")!;
  expect([...cellAt(islAfter as never, rowId, colId).store.runs()].map((r) => (r.kind === "text" ? r.text : "")).join("")).toBe("ABX");
  const inv = invert(t, before);
  expect(inv.barrier).toBe(false);
  if (inv.barrier === false) {
    const restored = apply(after, inv.tx);
    // structural equality back to `before` — the cell reads "AB" again and the inserted id is a tombstone
    const islBack = [...restored.store.runs()].find((r) => r.kind === "island")!;
    expect([...cellAt(islBack as never, rowId, colId).store.runs()].filter((r) => !r.deleted).map((r) => (r.kind === "text" ? r.text : "")).join("")).toBe("AB");
  }
});

test("a path-scoped MARK op inverts along the path and round-trips (bold on cell text)", () => {
  const before = tableDoc(); // cell = "AB"
  const slot = docAtPath(before, cellPath);
  // Bold just offset [1,2) ("B"). Using a non-zero start forces the mark's start anchor
  // onto a real in-doc position ref (not the universal "doc-start" sentinel), so resolving
  // it against the wrong doc (the outer doc instead of the cell's slot doc) genuinely
  // produces a different — wrong — offset instead of coincidentally landing on the same
  // sentinel value in both docs.
  const op = { ...addMark(slot, 1, 2, "bold", pid("me", 0), true), path: cellPath }; // bold "B" in the cell
  const t = tx({ origin: "bold", agent: "me" }, op);
  const after = apply(before, t);
  // the cell's offset 1 ("B") is now bold
  const islAfter = [...after.store.runs()].find((r) => r.kind === "island")!;
  expect(attributesAt(cellAt(islAfter as never, rowId, colId), 1)["bold"]).toBe(true);
  const inv = invert(t, before);
  expect(inv.barrier).toBe(false);
  if (inv.barrier === false) {
    // every inverse op still targets the cell
    for (const m of inv.tx.ops) expect((m as { path?: unknown }).path).toEqual(cellPath);
    const islBack = [...apply(after, inv.tx).store.runs()].find((r) => r.kind === "island")!;
    expect(attributesAt(cellAt(islBack as never, rowId, colId), 1)["bold"]).toBeUndefined(); // bold removed → prior state
  }
});

test("a delete inside a cell inverts to a revive (round-trips)", () => {
  const before = tableDoc();
  const slot = docAtPath(before, cellPath);
  // delete 'A' — deleteCount > 0 requires an explicit livenessId (spliceAt throws otherwise)
  const op = { ...spliceAt(slot, 0, 1, undefined, undefined, undefined, pid("del", 0)), path: cellPath };
  const t = tx({ origin: "del", agent: "me" }, op);
  const after = apply(before, t);
  const islAfter = [...after.store.runs()].find((r) => r.kind === "island")!;
  expect([...cellAt(islAfter as never, rowId, colId).store.runs()].filter((r) => !r.deleted).map((r) => (r.kind === "text" ? r.text : "")).join("")).toBe("B");
  const inv = invert(t, before);
  expect(inv.barrier).toBe(false);
  if (inv.barrier === false) {
    const islBack = [...apply(after, inv.tx).store.runs()].find((r) => r.kind === "island")!;
    expect([...cellAt(islBack as never, rowId, colId).store.runs()].filter((r) => !r.deleted).map((r) => (r.kind === "text" ? r.text : "")).join("")).toBe("AB");
  }
});
