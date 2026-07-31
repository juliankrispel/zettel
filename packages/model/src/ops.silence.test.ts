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
