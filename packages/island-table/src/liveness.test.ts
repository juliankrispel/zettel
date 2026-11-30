// Per-id LWW liveness registers — the axis-level analogue of the atom `livenessId`
// model. removeRow/removeColumn now WRITE a register entry (never a monotonic
// tombstone-only append); reviveRow/reviveColumn write the opposite verdict. Two
// writes to the SAME id converge on whichever carries the higher livenessId (pidCompare),
// regardless of delivery order. The legacy deletedRows/deletedCols arrays
// stay load-compat ONLY: read as dead-at-−∞ when the register has no entry for an id, but never
// written by current code.
import { expect, test } from "vitest";
import { pid, pidCompare } from "@zettel/model";
import {
  tableIsland, applyTableChange, liveRowIds,
  removeRow, reviveRow, pidKey, type TableProps, type TableChange,
} from "./index.js";

const propsOf = (island: ReturnType<typeof applyTableChange>): TableProps => island.props as unknown as TableProps;
const cIds = (ids: readonly { peer: string; counter: number }[]): string[] => ids.map((p) => `${p.peer}:${p.counter}`);

test("removeRow then reviveRow (higher livenessId) makes the row live again", () => {
  const t = tableIsland(pid("t", 0), [pid("r", 0), pid("r", 1)], [pid("c", 0)]);
  const lidA = pid("a", 1);
  const lidB = pid("a", 2); // same peer, higher counter -> strictly wins pidCompare
  expect(pidCompare(lidB, lidA)).toBeGreaterThan(0);

  const removed = applyTableChange(t, { kind: "setRowLiveness", id: pid("r", 0), deleted: true, livenessId: lidA }, 0);
  expect(cIds(liveRowIds(removed))).toEqual(["r:1"]); // r:0 dead

  const revived = applyTableChange(removed, { kind: "setRowLiveness", id: pid("r", 0), deleted: false, livenessId: lidB }, 0);
  expect(cIds(liveRowIds(revived))).toEqual(["r:0", "r:1"]); // r:0 live again

  // same thing via the public builders (removeRow/reviveRow)
  const t2 = tableIsland(pid("t", 1), [pid("r", 0), pid("r", 1)], [pid("c", 0)]);
  const removed2 = applyTableChange(t2, removeRow(pid("t", 1), pid("r", 0), lidA).change as TableChange, 0);
  const revived2 = applyTableChange(removed2, reviveRow(pid("t", 1), pid("r", 0), lidB).change as TableChange, 0);
  expect(cIds(liveRowIds(revived2))).toEqual(["r:0", "r:1"]);
});

test("LWW: a lower-livenessId write loses to an existing higher one, regardless of order", () => {
  const base = tableIsland(pid("t", 0), [pid("r", 0), pid("r", 1)], [pid("c", 0)]);
  const lidLow = pid("a", 1);
  const lidHigh = pid("b", 1); // "b" > "a" peer-first -> lidHigh wins pidCompare over lidLow

  // Order 1: high arrives first (revive), then a stale low-livenessId remove arrives -> loses.
  const highFirst = applyTableChange(base, { kind: "setRowLiveness", id: pid("r", 0), deleted: false, livenessId: lidHigh }, 0);
  const highThenLow = applyTableChange(highFirst, { kind: "setRowLiveness", id: pid("r", 0), deleted: true, livenessId: lidLow }, 0);

  // Order 2: low arrives first (remove), then the higher-livenessId revive arrives -> wins.
  const lowFirst = applyTableChange(base, { kind: "setRowLiveness", id: pid("r", 0), deleted: true, livenessId: lidLow }, 0);
  const lowThenHigh = applyTableChange(lowFirst, { kind: "setRowLiveness", id: pid("r", 0), deleted: false, livenessId: lidHigh }, 0);

  // Both orders converge on the SAME verdict: deleted:false, livenessId lidHigh (the higher id wins).
  expect(propsOf(highThenLow).rowLiveness?.[pidKey(pid("r", 0))]).toEqual({ deleted: false, livenessId: lidHigh });
  expect(propsOf(lowThenHigh).rowLiveness?.[pidKey(pid("r", 0))]).toEqual({ deleted: false, livenessId: lidHigh });
  expect(cIds(liveRowIds(highThenLow))).toEqual(cIds(liveRowIds(lowThenHigh)));
  expect(cIds(liveRowIds(highThenLow))).toEqual(["r:0", "r:1"]); // r:0 live under both orders
});

test("legacy deletedRows array reads as dead-at-−∞; a real revive overrides it", () => {
  const legacy = tableIsland(pid("t", 0), [pid("r", 0), pid("r", 1)], [pid("c", 0)]);
  const withLegacyTombstone = { ...legacy, props: { ...legacy.props, deletedRows: [pid("r", 0)] } };
  expect(cIds(liveRowIds(withLegacyTombstone))).toEqual(["r:1"]); // r:0 dead-at-−∞ via the legacy list

  const revived = applyTableChange(withLegacyTombstone, { kind: "setRowLiveness", id: pid("r", 0), deleted: false, livenessId: pid("a", 1) }, 0);
  expect(cIds(liveRowIds(revived))).toEqual(["r:0", "r:1"]); // any REAL register entry overrides the legacy dead-at-−∞ fallback
  // the legacy array itself is untouched (load-compat, never mutated by writes)
  expect(propsOf(revived).deletedRows).toEqual([pid("r", 0)]);
});
