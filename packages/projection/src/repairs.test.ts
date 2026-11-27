import { expect, test } from "vitest";
import { pid, marker, text, doc, apply, island, tx, indent } from "@zettel/model";
import { tableIsland, cellKey } from "@zettel/test-islands";
import { corrections, type Repair } from "./repairs.js";
import { project } from "./project.js";
import { defineIslandProjection } from "./island-registry.js";

test("corrections reports a repair for an orphaned parent", () => {
  const d = doc(marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "x"));
  const reps = corrections(d);
  expect(reps).toHaveLength(1);
  expect(reps[0]!.reason).toBe("orphaned-parent");
  // applying the repair makes the doc project the same, now with no fired correction
  const repaired = apply(d, reps[0]!.tx);
  expect(corrections(repaired)).toHaveLength(0);
  expect(project(repaired).children).toHaveLength(1);
});

test("a well-formed doc reports no repairs", () => {
  const d = doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "x"));
  expect(corrections(d)).toEqual([]);
});

test("corrections reports 'cycle' for two markers each parented to the other", () => {
  const d = doc(
    marker(pid("a", 0), "list-item", {}, pid("a", 1)),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    text(pid("a", 2), "x"),
  );
  const reps = corrections(d);
  expect(reps.length).toBeGreaterThan(0);
  expect(reps[0]!.reason).toBe("cycle");
});

test("corrections reports 'invalid-nesting' for a heading parented under a paragraph", () => {
  const d = doc(
    marker(pid("a", 0), "paragraph"),
    marker(pid("a", 1), "heading", {}, pid("a", 0)),
    text(pid("a", 2), "x"),
  );
  const reps = corrections(d);
  expect(reps).toHaveLength(1);
  expect(reps[0]!.reason).toBe("invalid-nesting");
});

// Slice 5 regression: corrections() must be tombstone-aware (mirror project.ts's live-space walk).
// Before the tombstone guard, a preceding dead run desynced corrections()'s offset from live space.
test("regression: corrections() reports invalid-nesting correctly when a tombstone precedes the marker", () => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab"), marker(pid("a", 3), "heading", {}, pid("a", 0)), text(pid("a", 4), "h"));
  d = apply(d, { ops: [{ op: "splice", deleteIds: [pid("a", 1), pid("a", 2)], livenessId: pid("t", 900) }], meta: { origin: "t", agent: "t" } }); // tombstone "ab"
  const reps = corrections(d);
  expect(reps).toHaveLength(1);
  expect(reps[0]!.reason).toBe("invalid-nesting"); // heading under paragraph
  expect(reps[0]!.markerId).toEqual(pid("a", 3));
});

test("regression: a tombstoned marker produces no phantom repair", () => {
  let d = doc(marker(pid("b", 0), "list-item", {}, pid("z", 9)), text(pid("b", 1), "x")); // orphaned marker
  d = apply(d, { ops: [{ op: "splice", deleteIds: [pid("b", 0)], livenessId: pid("t", 900) }], meta: { origin: "t", agent: "t" } }); // tombstone the marker
  expect(corrections(d)).toEqual([]); // deleted marker is invisible -> no repair
});

test("corrections recurses into island slot docs", () => {
  // A table island whose one live cell (r0,c0) holds a blockquote parented under a
  // list-item — invalid per the schema's nesting rule (list-items allow prose/list/code children,
  // but not blockquote).
  const cellDoc = doc(
    marker(pid("s", 0), "list-item"),
    marker(pid("s", 1), "blockquote", {}, pid("s", 0)),
    text(pid("s", 2), "x"),
  );
  const rowId = pid("r", 0), colId = pid("c", 0);
  const t = tableIsland(pid("t", 0), [rowId], [colId], { [cellKey(rowId, colId)]: cellDoc });
  const d = doc(t);

  const reps = corrections(d);
  const inSlot = reps.find((r) => r.reason === "invalid-nesting");
  expect(inSlot).toBeDefined();
  expect(inSlot!.tx.ops[0]!.op).not.toBe("island-file");
  if (inSlot!.tx.ops[0]!.op !== "island-file") expect(inSlot!.tx.ops[0]!.path?.length).toBeGreaterThan(0); // path-scoped into the slot

  // applying the repair fixes the slot doc's nesting — idempotent w.r.t. corrections:
  // the in-slot invalid-nesting is gone after the repair is applied.
  const repaired = apply(d, inSlot!.tx);
  expect(corrections(repaired).some((r) => r.reason === "invalid-nesting")).toBe(false);
});

// Island-registry carried debt: repairs.ts's island recursion only ever consulted a
// registered type's `liveSlots` for the per-slot recursion; the projection facet's own
// `corrections(island)` — the island's OWN structural repairs (e.g. merged-cell
// containment, once spans land) — was registered but never called. Table/figure both
// return `corrections: () => []` today, so this was silent dead wiring. A stub island
// type proves the facet call is LIVE (the repair surfaces) and PATH-CORRECT (prefixed
// into the slot the marker lives in) — real docs are unaffected either way.
test("repairs.ts wires an island's own corrections facet, path-prefixed into the slot its marker lives in", () => {
  const SLOT = "body";
  const markerId = pid("stub", 0);

  defineIslandProjection("stubcorr", {
    project: (isl, projectSlot) => ({
      kind: "island", id: isl.id, islandType: isl.islandType, props: isl.props,
      slots: { [SLOT]: projectSlot(isl.slots[SLOT] ?? doc()) },
    }),
    liveSlots: (isl) => [{ slotId: SLOT, slotDoc: isl.slots[SLOT] ?? doc() }],
    // A stub structural repair "authored inside the island": indents `markerId` under
    // "root" — a real, marker-addressed change targeting a position INSIDE the island's
    // own slot doc, exactly like the per-block repairs this module already builds.
    // Surfacing it proves the wiring is live; its path proves the wiring is correct.
    corrections: (isl) => {
      const slotDoc = isl.slots[SLOT];
      if (slotDoc === undefined) return [];
      return [{
        reason: "stub-own-correction",
        markerId,
        tx: tx({ origin: "$repair", agent: "$repair" }, indent(slotDoc, markerId, "root", pid("$repair", 0))),
      }];
    },
  });

  const islandId = pid("i", 0);
  const slotDoc = doc(marker(markerId, "paragraph"), text(pid("stub", 1), "x"));
  const d = doc(island(islandId, "stubcorr", {}, { [SLOT]: slotDoc }));

  const reps = corrections(d);
  const own = reps.find((r) => r.reason === "stub-own-correction");
  expect(own).toBeDefined(); // LIVE: the facet's own corrections() was actually called
  // PATH-CORRECT: the repair's op was authored with no path (relative to the slot doc);
  // repairs.ts must prefix it with exactly the island's own address before it's usable.
  expect(own!.tx.ops[0]!.op).not.toBe("island-file");
  if (own!.tx.ops[0]!.op !== "island-file") expect(own!.tx.ops[0]!.path).toEqual([{ islandId, slotId: SLOT }]);
});
