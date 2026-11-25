// Per-id LWW liveness registers (ADR 016) — the axis-level analogue of the atom `livenessId`
// model. removeRow/removeColumn/unmergeCells now WRITE a register entry (never a monotonic
// tombstone-only append); reviveRow/reviveColumn/reviveMerge write the opposite verdict. Two
// writes to the SAME id converge on whichever carries the higher livenessId (pidCompare, ADR
// 012), regardless of delivery order. The legacy deletedRows/deletedCols/deletedMerges arrays
// stay load-compat ONLY: read as dead-at-−∞ when the register has no entry for an id, but never
// written by current code.
import { expect, test } from "vitest";
import { pid, pidCompare } from "@zettel/model";
import {
  tableIsland, applyTableChange, resolveMerges, liveRowIds,
  removeRow, reviveRow, pidKey, type TableProps, type TableChange,
} from "./index.js";

const propsOf = (island: ReturnType<typeof applyTableChange>): TableProps => island.props as unknown as TableProps;
const cIds = (ids: readonly { agent: string; counter: number }[]): string[] => ids.map((p) => `${p.agent}:${p.counter}`);

test("removeRow then reviveRow (higher livenessId) makes the row live again", () => {
  const t = tableIsland(pid("t", 0), [pid("r", 0), pid("r", 1)], [pid("c", 0)]);
  const lidA = pid("a", 1);
  const lidB = pid("a", 2); // same agent, higher counter -> strictly wins pidCompare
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
  const lidHigh = pid("b", 1); // "b" > "a" agent-first -> lidHigh wins pidCompare over lidLow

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

test("spans resolver output is unchanged: liveRowIds/resolveMerges read registers, same result as the old deleted-list on equivalent state", () => {
  const [r0, r1, r2, c0, mId] = [pid("r", 0), pid("r", 1), pid("r", 2), pid("c", 0), pid("m", 0)];

  // Register-state doc: r1 removed via the register.
  const registerDoc = tableIsland(pid("t", 0), [r0, r1, r2], [c0]);
  const withMergeReg = applyTableChange(registerDoc, { kind: "mergeCells", id: mId, anchorRow: r0, anchorCol: c0, rows: [r0, r1, r2], cols: [c0] }, 0);
  const registerState = applyTableChange(withMergeReg, { kind: "setRowLiveness", id: r1, deleted: true, livenessId: pid("a", 1) }, 0);

  // Legacy-equivalent doc: r1 dead via the OLD deletedRows array, no register entry at all.
  const legacyBase = tableIsland(pid("t", 1), [r0, r1, r2], [c0]);
  const withMergeLegacy = applyTableChange(legacyBase, { kind: "mergeCells", id: mId, anchorRow: r0, anchorCol: c0, rows: [r0, r1, r2], cols: [c0] }, 0);
  const legacyState = { ...withMergeLegacy, props: { ...withMergeLegacy.props, deletedRows: [r1] } };

  expect(cIds(liveRowIds(registerState))).toEqual(cIds(liveRowIds(legacyState)));

  const regReading = resolveMerges(propsOf(registerState));
  const legacyReading = resolveMerges(propsOf(legacyState));
  expect(regReading.merges).toEqual(legacyReading.merges);
  expect([...regReading.covered]).toEqual([...legacyReading.covered]);
  expect(regReading.notes).toEqual(legacyReading.notes);
  // sanity: both actually resolved to the middle-row-removed shape (rowSpan 2, contiguous, no notes)
  expect(regReading.notes).toEqual([]);
  expect(regReading.merges).toEqual([{ id: mId, anchorRow: r0, anchorCol: c0, rowSpan: 2, colSpan: 1 }]);
});
