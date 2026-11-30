import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { doc, marker, text, island } from "./fixtures.js";
import { applyOp } from "./ops.js";
import { serialize } from "./serialize.js";
import type { IslandChange } from "./ops.js";
import type { Doc } from "./doc.js";
import { addRow, tableIsland } from "@zettel/test-islands";

// A type name deliberately registered NOWHERE in this repo. The island registry is module-global,
// so a name any other suite might register would make this fixture depend on file execution order.
// The island needs its own id: the preceding text already occupies counter 2.
const UNREGISTERED = "no-such-island-type/v1";

const base: Doc = doc(
  marker(pid("a", 0), "paragraph"),
  text(pid("a", 1), "hello"),
  island(pid("a", 20), UNREGISTERED),
);

// The three silent returns in applyOp, as three ops. Named by the line each one reaches.
const unregisteredType: IslandChange =
  { op: "island", islandId: pid("a", 20), change: { kind: "irrelevant" } };        // ops.ts:65
const targetAbsent: IslandChange =
  { op: "island", islandId: pid("a", 99), change: { kind: "irrelevant" } };       // ops.ts:63
const pathStepAbsent: IslandChange =
  { op: "island", islandId: pid("a", 20), change: { kind: "irrelevant" },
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
  const t = tx({ origin: "test", peer: "a" }, unregisteredType, targetAbsent);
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
  const t = tx({ origin: "test", peer: "a" }, unregisteredType, unregisteredType);
  expect(() => apply(base, t, sink)).not.toThrow();
  expect(skips).toHaveLength(2);
});

// THE NESTED-SLOT SINK FORWARD (ops.ts:55 -- `applyOp(slot, { ...op, path: rest }, onSkip)`). Task
// 1's own claim was "a skip inside a nested island slot reaches the same sink as a top-level one",
// but the three tests above only ever exercise an ABSENT path step (pathStepAbsent, ops.ts:47's
// `if (idx < 0) return skip(...)`), which returns before the recursive call at line 55 is ever
// reached. A path step that resolves successfully and then hits a skip ONE LEVEL DOWN is a
// different code path, and until now nothing pinned it: deleting the `, onSkip` forward at line 55
// makes the nested skip vanish into a bare recursive call with no sink, and every existing test
// still passes.
const OUTER_ISLAND = pid("a", 10);
const INNER_ISLAND = pid("a", 11);
const NESTED_SLOT = "body";

// The outer island's OWN type is irrelevant to this test -- path traversal (ops.ts's path.length>0
// branch) matches on id, not on facet registration, so the outer type is never looked up. What
// matters is the INNER island, sitting in the outer island's slot, is of the unregistered type.
const nestedBase: Doc = doc(
  marker(pid("a", 0), "paragraph"),
  text(pid("a", 1), "hello"),
  island(OUTER_ISLAND, "outer-type-irrelevant-to-path-traversal", {}, {
    [NESTED_SLOT]: doc(island(INNER_ISLAND, UNREGISTERED)),
  }),
);

// A one-step path: [{ islandId: OUTER_ISLAND, slotId: NESTED_SLOT }] resolves at ops.ts's path
// branch, recurses via line 55 into the slot doc with `path: []`, and THAT call hits the
// op:"island" branch (ops.ts:65) against INNER_ISLAND -- unregistered, so it skips. The skip
// happens one level below the call applyOp was invoked with; whether it reaches the ORIGINAL
// caller's sink depends entirely on line 55 forwarding `onSkip` rather than dropping it.
const nestedUnregisteredType: IslandChange = {
  op: "island",
  islandId: INNER_ISLAND,
  change: { kind: "irrelevant" },
  path: [{ islandId: OUTER_ISLAND, slotId: NESTED_SLOT }],
};

// PROVE THE FIXTURE BEFORE THE PROPERTY: if the outer island didn't actually have a `body` slot
// holding one island of the unregistered type, the property test below would pass for free --
// there'd be no skip to forward at any depth, nested or not.
test("fixture: nestedBase's outer island has a slot holding exactly one island, of the unregistered type", () => {
  const outer = [...nestedBase.store.runs()].find((r) => r.kind === "island");
  expect(outer).toBeDefined();
  expect(outer).toMatchObject({ id: OUTER_ISLAND });
  const slotDoc = (outer as { slots: Record<string, Doc> }).slots[NESTED_SLOT];
  expect(slotDoc).toBeDefined();
  const innerIslands = [...slotDoc!.store.runs()].filter((r) => r.kind === "island");
  expect(innerIslands).toHaveLength(1);
  expect(innerIslands[0]).toMatchObject({ id: INNER_ISLAND, islandType: UNREGISTERED });
});

test("a refused addRow (unknown anchor) returns the same doc object", () => {
  const table = pid("t", 0);
  const d = doc(tableIsland(table, [pid("r", 1)], []));
  expect(applyOp(d, addRow(table, pid("b", 10), pid("other-table-row", 3)))).toBe(d);
});

test("a refused splice into a slot that is not stored leaves the doc's bytes unchanged", () => {
  const into = { op: "splice", deleteIds: [], path: [{ islandId: pid("a", 20), slotId: "body" }] } as const;
  const refused = { ...into, insert: { after: pid("b", 9), content: [marker(pid("b", 10), "paragraph")] } };
  const accepted = { ...into, insert: { after: "doc-start" as const, content: [marker(pid("b", 10), "paragraph")] } };
  expect(serialize(applyOp(base, accepted))).not.toBe(serialize(base));
  expect(serialize(applyOp(base, refused))).toBe(serialize(base));
});

test("a delete of ids that are all absent returns the same doc object", () => {
  const gone = { op: "splice", deleteIds: [pid("z", 1), pid("z", 2)], livenessId: pid("z", 3) } as const;
  expect(applyOp(base, gone)).toBe(base);
  const { skips, sink } = collect();
  applyOp(base, gone, sink);
  expect(skips.map((s) => s.code)).toEqual(["target-absent"]);
});

test("a delete of ids that are all absent, through a path into a slot that is not stored, leaves the doc's bytes unchanged", () => {
  const gone = { op: "splice", deleteIds: [pid("z", 1)], livenessId: pid("z", 3), path: [{ islandId: pid("a", 20), slotId: "body" }] } as const;
  expect(serialize(applyOp(base, gone))).toBe(serialize(base));
});

test("a delete with one present and one absent target still deletes the present one", () => {
  const some = { op: "splice", deleteIds: [pid("a", 1), pid("z", 1)], livenessId: pid("z", 3) } as const;
  expect(serialize(applyOp(base, some))).not.toBe(serialize(base));
});

test("a skip inside a nested island slot, reached by a one-step path, reports through the caller's sink", () => {
  const { skips, sink } = collect();
  const out = applyOp(nestedBase, nestedUnregisteredType, sink);
  expect(skips).toEqual([{ code: "unregistered-island-type", detail: UNREGISTERED }]);
  // Same silent-return characterization as the top-level case: the doc comes back unchanged.
  expect(serialize(out)).toBe(serialize(nestedBase));
});
