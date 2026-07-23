import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { island, doc, text } from "./fixtures.js";
import { applyOp } from "./ops.js";
import { getIslandModel } from "./island-registry.js";

// The unknown-island fallback (spec Gate). NO registerBuiltinIslandsForTest() here, so no
// island type has a model facet — an op:"island" against one degrades to today's non-table
// behaviour: a no-op that returns the doc unchanged, never a throw.
test("op:island on an UNREGISTERED island type is a no-op (returns the same doc, no throw)", () => {
  expect(getIslandModel("widget")).toBeUndefined(); // precondition: not registered
  const d = doc(text(pid("a", 0), "x"), island(pid("a", 1), "widget", { rowIds: [pid("r", 0)] }), text(pid("a", 2), "y"));
  const op = { op: "island" as const, islandId: pid("a", 1), change: { kind: "addRow", id: pid("r", 1), after: pid("r", 0) } };
  let after: typeof d | undefined;
  expect(() => { after = applyOp(d, op); }).not.toThrow();
  expect(after).toBe(d); // same reference: the `if (!facet) return doc` early return, no structural change
});

// A missing island (bogus islandId) short-circuits before facet lookup — also a no-op, no throw.
test("op:island against a missing island id is a no-op", () => {
  const d = doc(text(pid("a", 0), "x"));
  const op = { op: "island" as const, islandId: pid("z", 9), change: {} };
  expect(applyOp(d, op)).toBe(d);
});
