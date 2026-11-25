import { test, expect } from "vitest";
import { doc, text, marker, island, inlineObject } from "./fixtures.js";
import { pid, createAllocator } from "./ids.js";
import { tx, apply } from "./transaction.js";
import { addMark } from "./marks.js";
import { spliceAt } from "./ops.js";
import { serialize, deserialize } from "./serialize.js";
import type { Doc } from "./doc.js";
import type { IslandRun, InlineObjectRun } from "./runs.js";
import { emptyHistory, commit, undo } from "./history.js";
import {
  registerBuiltinIslandsForTest, tableIsland, pidKey, liveRowIds, isRowDead, reviveRow,
  type TableProps,
} from "@zettel/test-islands";

registerBuiltinIslandsForTest();

// Named-gate model-only tests for the recursive canonical Doc serialization format (ADR 015).
// These are characterization gates, not exploratory tests: each pins a specific claim the
// format engine makes (registry-independence, per-level canonicalization of nested markOps,
// byte-stable idempotence for cross-runtime-risky values, fail-loud on lossy input). DOM-free —
// @zettel/model must not import @zettel/projection (circular dep), so semantics are checked via
// store.runs() / props equality / byte-fixpoint, never via a rendered view.

test("registry-independence: an unregistered island type round-trips losslessly (no registrations)", () => {
  const cell = doc(text(pid("a", 0), "data"));
  const d = doc(marker(pid("p", 0), "paragraph"),
    island(pid("z", 0), "totally-unregistered-widget", { a: 1, nested: { b: [1, 2] } }, { slotX: cell }));
  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s);
  // props + slot survive verbatim
  const isl = [...deserialize(s).store.runs()].find((r) => r.kind === "island") as IslandRun;
  expect(isl.islandType).toBe("totally-unregistered-widget");
  expect(isl.props).toEqual({ a: 1, nested: { b: [1, 2] } });
});

test("table with spans + tombstoned rows + a bold cell round-trips (nested markOps canonicalized)", () => {
  let cell = doc(text(pid("c", 0), "bold me"));
  cell = apply(cell, tx({ origin: "e", agent: "c" }, addMark(cell, 0, 4, "bold", pid("c", 5), true)));
  const props = {
    rowIds: [pid("r", 0), pid("r", 1)],
    colIds: [pid("k", 0)],
    deletedRows: [pid("r", 1)],
    merges: [{ id: pid("m", 0), anchorRow: pid("r", 0), anchorCol: pid("k", 0), rows: [pid("r", 0)], cols: [pid("k", 0)] }],
  };
  const d = doc(island(pid("t", 0), "table", props, { "r0:k0": cell }));
  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s);
  // the bold survives in the rehydrated slot
  const isl = [...deserialize(s).store.runs()].find((r) => r.kind === "island") as IslandRun;
  expect(isl.slots["r0:k0"]?.markOps.length).toBe(1);
});

test("inline-object round-trips with JSON-plain props", () => {
  const d = doc(marker(pid("p", 0), "paragraph"),
    inlineObject(pid("o", 0), "mention", { userId: "u-42", label: "Ada", roles: ["admin", "editor"] }));
  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s);
  const back = deserialize(s);
  const obj = [...back.store.runs()].find((r) => r.kind === "inline-object") as InlineObjectRun;
  expect(obj.objectType).toBe("mention");
  expect(obj.props).toEqual({ userId: "u-42", label: "Ada", roles: ["admin", "editor"] });
});

test("canonical idempotence pins byte behaviour for cross-runtime-risky values (float, non-ASCII, nested bold)", () => {
  let cell = doc(text(pid("c", 0), "bold me"));
  cell = apply(cell, tx({ origin: "e", agent: "c" }, addMark(cell, 0, 4, "bold", pid("c", 5), true)));
  const label = "café — résumé 日本語";
  const d = doc(island(pid("w", 0), "image", { aspectRatio: 1.7777777, label }, { cell }));
  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s); // canonical idempotence
  // pin today's byte behaviour: the float and the non-ASCII string appear verbatim
  expect(s).toContain("1.7777777");
  expect(s).toContain(JSON.stringify(label));
});

test("island props with NaN throw (fail-loud, no silent-lossy record)", () => {
  const d = doc(island(pid("w", 0), "image", { aspectRatio: NaN }));
  expect(() => serialize(d)).toThrow();
});

test("island props with a Date throw (fail-loud, no silent-lossy record)", () => {
  const d = doc(island(pid("w", 0), "image", { createdAt: new Date("2020-01-01") }));
  expect(() => serialize(d)).toThrow();
});

// M1 (Task 2 review amendment): serialize.test.ts's "tombstones + livenessId survive" test only
// asserts `.deleted` — it never byte-fixpoint-checks a doc carrying a real livenessId, nor asserts
// the livenessId itself survives. livenessId is load-bearing for convergence + undo-after-reload,
// so its survival must be pinned directly, not just the deleted flag.
test("tombstone with a livenessId byte-fixpoints and the livenessId survives on the rehydrated run", () => {
  let d = doc(text(pid("a", 0), "abc"));
  const livenessId = pid("a", 9);
  d = apply(d, tx({ origin: "e", agent: "a" }, spliceAt(d, 1, 1, undefined, undefined, undefined, livenessId)));
  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s); // byte fixpoint
  const back = deserialize(s);
  const tombstoned = [...back.store.runs()].find((r) => r.deleted);
  expect(tombstoned).toBeDefined();
  expect(tombstoned?.livenessId).toEqual(livenessId);
});

// M4 (final-review hardening): a malformed body container (runs/markOps not an array) throws a
// NAMESPACED @zettel/model error, consistent with the envelope errors above — not a stray TypeError.
// Still scoped to the envelope: run/op CONTENTS stay faithful; only the containers are shape-checked.
test("deserialize rejects a non-array `runs` with a namespaced error", () => {
  expect(() => deserialize('{"v":1,"runs":5}')).toThrow(/@zettel\/model:.*runs.*array/i);
});
test("deserialize rejects a non-array `markOps` with a namespaced error", () => {
  expect(() => deserialize('{"v":1,"runs":[],"markOps":5}')).toThrow(/@zettel\/model:.*markOps.*array/i);
});

// Final-review Finding 1: ADR 016's legacy-compatibility rule (a pre-register `deletedRows`
// tombstone list is still READ as a dead-at-−∞ fallback, coexisting with the current
// `rowLiveness` LWW register) is otherwise only asserted in pieces — this pins it END-TO-END,
// in one test, through the model's own serialize/deserialize + liveRowIds/isRowDead readers +
// a real History undo. A doc "mid-migration" carries BOTH representations at once: ROW_A is
// dead via the legacy `deletedRows` array (never written by current code, only ever loaded),
// ROW_B is dead via a `rowLiveness` register entry (the current write path), and ROW_C is live
// — untouched by either. If either representation stopped round-tripping, or `isRowDead`
// stopped reading one of them, this test fails.
test("legacy deletedRows + register rowLiveness coexist on DIFFERENT rows: serialize/deserialize byte-fixpoints, liveRowIds/isRowDead read both identically before and after, and a real undo on the register row still works post-reload", () => {
  const TABLE = pid("t", 0);
  const ROW_A = pid("r", 0); // dead via the LEGACY deletedRows list
  const ROW_B = pid("r", 1); // dead via the CURRENT rowLiveness register
  const ROW_C = pid("r", 2); // live — neither representation touches it
  const COL = pid("k", 0);
  // Seed agent "0" sorts BELOW "a" (pidCompare is agent-first, ADR 012), so the "a"-authored
  // revive below is GUARANTEED to dominate the seed's register entry regardless of counter —
  // this test is about the legacy+register COEXISTENCE round-trip, not the separate
  // (already-characterized) cross-agent agent-sort race.
  const seedLivenessId = pid("0", 9);

  const base = tableIsland(TABLE, [ROW_A, ROW_B, ROW_C], [COL]);
  const props: TableProps = {
    ...(base.props as unknown as TableProps),
    deletedRows: [ROW_A], // legacy shape (ADR 016 load-compat only — never written by current code)
    rowLiveness: { [pidKey(ROW_B)]: { deleted: true, livenessId: seedLivenessId } }, // current register write
  };
  const before: Doc = doc({ ...base, props: props as unknown as IslandRun["props"] });

  const findTable = (d: Doc): IslandRun =>
    [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === "table")!;

  // Pre-round-trip: both representations read as dead, ROW_C stays live.
  expect(isRowDead(findTable(before), ROW_A)).toBe(true);
  expect(isRowDead(findTable(before), ROW_B)).toBe(true);
  expect(isRowDead(findTable(before), ROW_C)).toBe(false);
  expect(liveRowIds(findTable(before))).toEqual([ROW_C]);

  const s = serialize(before);
  expect(serialize(deserialize(s))).toBe(s); // byte-fixpoint — both representations round-trip verbatim

  const after = deserialize(s);

  // Post-round-trip: the SAME dual read, identical verdicts.
  expect(isRowDead(findTable(after), ROW_A)).toBe(true);
  expect(isRowDead(findTable(after), ROW_B)).toBe(true);
  expect(isRowDead(findTable(after), ROW_C)).toBe(false);
  expect(liveRowIds(findTable(after))).toEqual([ROW_C]);

  // A real edit+undo on the REGISTER row, after reload, still works — the legacy row (never a
  // write target) is left untouched throughout.
  let d = after;
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);
  const beforeRevive = d;
  const t = tx({ origin: "test", agent: "a" }, reviveRow(TABLE, ROW_B, pid("a", 100)));
  d = apply(d, t);
  h = commit(h, t, beforeRevive);
  expect(isRowDead(findTable(d), ROW_B)).toBe(false);
  expect(isRowDead(findTable(d), ROW_A)).toBe(true); // legacy row unaffected

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(isRowDead(findTable(d), ROW_B)).toBe(true); // undo restores the register row's PRE-op (dead) verdict
  expect(isRowDead(findTable(d), ROW_A)).toBe(true); // legacy row still unaffected
});
