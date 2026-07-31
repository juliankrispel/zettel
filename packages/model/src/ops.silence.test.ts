import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { doc, marker, text, island } from "./fixtures.js";
import { applyOp } from "./ops.js";
import { serialize } from "./serialize.js";
import type { IslandChange } from "./ops.js";
import type { Doc } from "./doc.js";

// A type name deliberately registered NOWHERE in this repo. The island registry is module-global,
// so a name any other suite might register would make this fixture depend on file execution order.
const UNREGISTERED = "no-such-island-type/v1";

const base: Doc = doc(
  marker(pid("a", 0), "paragraph"),
  text(pid("a", 1), "hello"),
  island(pid("a", 2), UNREGISTERED),
);

// The three silent returns in applyOp, as three ops. Named by the line each one reaches.
const unregisteredType: IslandChange =
  { op: "island", islandId: pid("a", 2), change: { kind: "irrelevant" } };        // ops.ts:65
const targetAbsent: IslandChange =
  { op: "island", islandId: pid("a", 99), change: { kind: "irrelevant" } };       // ops.ts:63
const pathStepAbsent: IslandChange =
  { op: "island", islandId: pid("a", 2), change: { kind: "irrelevant" },
    path: [{ islandId: pid("a", 98), slotId: "body" }] };                          // ops.ts:47

// PROVE THE FIXTURE BEFORE THE PROPERTY: if `base` did not actually contain an island of the
// unregistered type, every assertion below would pass against a doc that never reached line 65.
test("fixture: base holds exactly one island, of the unregistered type", () => {
  const islands = [...base.store.runs()].filter((r) => r.kind === "island");
  expect(islands).toHaveLength(1);
  expect(islands[0]).toMatchObject({ islandType: UNREGISTERED });
});

// CHARACTERIZATION BASELINE (captured 2026-07-31 from the PRE-change implementation). The doc each
// of these three ops produces must not change when they learn to report. This is the convergence
// claim of the spec's §4 as a test: every existing consumer that forgets to register keeps loading
// the document it loads today.
test("baseline: all three silent paths leave the doc byte-identical to its input", () => {
  const bytes = serialize(base);
  expect(serialize(applyOp(base, unregisteredType))).toBe(bytes);
  expect(serialize(applyOp(base, targetAbsent))).toBe(bytes);
  expect(serialize(applyOp(base, pathStepAbsent))).toBe(bytes);
});

import { apply, tx } from "./transaction.js";
import type { Skip } from "./skip.js";

const collect = (): { skips: Skip[]; sink: (s: Skip) => void } => {
  const skips: Skip[] = [];
  return { skips, sink: (s) => skips.push(s) };
};

test("an island op against an unregistered type reports, and still returns the doc", () => {
  const { skips, sink } = collect();
  const out = applyOp(base, unregisteredType, sink);
  expect(skips).toEqual([{ code: "unregistered-island-type", detail: UNREGISTERED }]);
  expect(serialize(out)).toBe(serialize(base));
});

test("an island op whose target is absent reports island-absent", () => {
  const { skips, sink } = collect();
  applyOp(base, targetAbsent, sink);
  expect(skips).toHaveLength(1);
  expect(skips[0]!.code).toBe("island-absent");
});

test("a path step naming an absent island reports island-absent", () => {
  const { skips, sink } = collect();
  applyOp(base, pathStepAbsent, sink);
  expect(skips).toHaveLength(1);
  expect(skips[0]!.code).toBe("island-absent");
});

// THE ≥2-OPS HONESTY CONDITION (spec §7 gate 1). A single-op fixture cannot distinguish
// "reported once per op" from "reported once per transaction", AND it passes under the reduce
// trap for the wrong reason: reduce would feed index 0, which is falsy, so `onSkip?.()` would
// no-op and the test would see zero skips only if it expected zero. Two ops, both skipping, is
// the smallest fixture that can tell the truth here.
test("apply reports once PER OP, not once per transaction", () => {
  const { skips, sink } = collect();
  const t = tx({ origin: "test", agent: "a" }, unregisteredType, targetAbsent);
  expect(t.ops).toHaveLength(2); // prove the fixture before the property
  apply(base, t, sink);
  expect(skips.map((s) => s.code)).toEqual(["unregistered-island-type", "island-absent"]);
});

// THE EXPLICIT-LAMBDA GATE (spec §7 gate 2). If `apply` is ever restored to
// `t.ops.reduce(applyOp, doc)`, reduce hands applyOp the op's INDEX as its sink: op 0 gets the
// falsy 0 (silently no sink at all) and op 1 gets 1, which is not callable. This test fails on
// both halves of that — it is the gate for a footgun that has no other symptom.
test("apply threads the caller's sink, never reduce's index argument", () => {
  const { skips, sink } = collect();
  const t = tx({ origin: "test", agent: "a" }, unregisteredType, unregisteredType);
  expect(() => apply(base, t, sink)).not.toThrow();
  expect(skips).toHaveLength(2);
});
