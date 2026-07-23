import { test, expect } from "vitest";
import { doc, text, marker, island, inlineObject } from "./fixtures.js";
import { pid } from "./ids.js";
import { tx, apply } from "./transaction.js";
import { addMark } from "./marks.js";
import { spliceAt } from "./ops.js";
import { serialize, deserialize } from "./serialize.js";
import type { IslandRun, InlineObjectRun } from "./runs.js";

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
