import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { doc, marker, text, island } from "./fixtures.js";
import { applyOp, spliceAt, type Op } from "./ops.js";
import { addMark } from "./marks.js";
import { serialize } from "./serialize.js";
import type { Doc } from "./doc.js";
import { addRow, tableIsland } from "@zettel/test-islands";

// A type name declared nowhere in this repo, so no suite's schema or registration can reach it.
// The island needs its own id: the preceding text already occupies counter 2.
const UNREGISTERED = "no-such-island-type/v1";

const base: Doc = doc(
  marker(pid("a", 0), "paragraph"),
  text(pid("a", 1), "hello"),
  island(pid("a", 20), UNREGISTERED),
);

// Two silent returns in applyOp, as two ops: a kind this version does not know, and a path step
// naming an island the doc does not hold.
const unknownKind = { op: "future", payload: { kind: "irrelevant" } } as unknown as Op;
const pathStepAbsent: Op = {
  op: "splice", deleteIds: [], insert: { after: "doc-start", content: [marker(pid("b", 10), "paragraph")] },
  path: [{ islandId: pid("a", 98), slotId: "body" }],
};

// PROVE THE FIXTURE BEFORE THE PROPERTY: the doc holds a real island, of a type nothing declares.
test("fixture: base holds exactly one island, of the unregistered type", () => {
  const islands = [...base.store.runs()].filter((r) => r.kind === "island");
  expect(islands).toHaveLength(1);
  expect(islands[0]).toMatchObject({ islandType: UNREGISTERED });
});

// The doc each of these ops produces must not change when they report: every consumer keeps
// loading the document it loads today.
test("baseline: both silent paths leave the doc byte-identical to its input", () => {
  const bytes = serialize(base);
  expect(serialize(applyOp(base, unknownKind))).toBe(bytes);
  expect(serialize(applyOp(base, pathStepAbsent))).toBe(bytes);
});

import { apply, tx } from "./transaction.js";
import type { Skip } from "./skip.js";

const collect = (): { skips: Skip[]; sink: (s: Skip) => void } => {
  const skips: Skip[] = [];
  return { skips, sink: (s) => skips.push(s) };
};

test("an unknown op kind reports, and returns the same doc object", () => {
  const { skips, sink } = collect();
  const out = applyOp(base, unknownKind, sink);
  expect(skips).toEqual([{ code: "unknown-op", detail: "future" }]);
  expect(out).toBe(base);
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
  const t = tx({ origin: "test", peer: "a" }, unknownKind, pathStepAbsent);
  expect(t.ops).toHaveLength(2); // prove the fixture before the property
  apply(base, t, sink);
  expect(skips.map((s) => s.code)).toEqual(["unknown-op", "island-absent"]);
});

// THE EXPLICIT-LAMBDA GATE (spec §7 gate 2). If `apply` is ever restored to
// `t.ops.reduce(applyOp, doc)`, reduce hands applyOp the op's INDEX as its sink: op 0 gets the
// falsy 0 (silently no sink at all) and op 1 gets 1, which is not callable. This test fails on
// both halves of that — it is the gate for a footgun that has no other symptom.
test("apply threads the caller's sink, never reduce's index argument", () => {
  const { skips, sink } = collect();
  const t = tx({ origin: "test", peer: "a" }, unknownKind, unknownKind);
  expect(() => apply(base, t, sink)).not.toThrow();
  expect(skips).toHaveLength(2);
});

// THE NESTED-SLOT SINK FORWARD (`applyOp(slot, { ...op, path: rest }, onSkip)` in ops.ts's path
// branch). "A skip inside a nested island slot reaches the same sink as a top-level one": the
// tests above only exercise an ABSENT first path step, which returns before the recursive call is
// ever reached. A path step that resolves and then hits a skip ONE LEVEL DOWN is a different code
// path: deleting the `, onSkip` forward makes the nested skip vanish into a bare recursive call.
const OUTER_ISLAND = pid("a", 10);
const INNER_ISLAND = pid("a", 11);
const NESTED_SLOT = "body";

// Path traversal matches on id, never on type, so neither island's type is ever looked up.
const nestedBase: Doc = doc(
  marker(pid("a", 0), "paragraph"),
  text(pid("a", 1), "hello"),
  island(OUTER_ISLAND, "outer-type-irrelevant-to-path-traversal", {}, {
    [NESTED_SLOT]: doc(island(INNER_ISLAND, UNREGISTERED)),
  }),
);

// A two-step path whose first step resolves (OUTER_ISLAND's slot) and whose second names an
// island that slot does not hold: the skip happens one level below the call applyOp was invoked
// with, so whether it reaches the ORIGINAL caller's sink depends on the forward.
const nestedStepAbsent: Op = {
  op: "splice", deleteIds: [], insert: { after: "doc-start", content: [marker(pid("b", 10), "paragraph")] },
  path: [{ islandId: OUTER_ISLAND, slotId: NESTED_SLOT }, { islandId: pid("a", 97), slotId: "body" }],
};

// PROVE THE FIXTURE BEFORE THE PROPERTY: the outer island's slot really is stored, so the first
// step resolves and the skip is reached one level down.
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

// A peer on a newer (or older) version can send an op kind this one does not know. `op: "island"`
// is the example at hand: it was a kind once. Top level and under a path into a stored island's slot.
test("an op of a kind this version does not know is skipped, reported, and the rest of the transaction applies", () => {
  const path = [{ islandId: pid("a", 20), slotId: "body" }];
  const known: Op[] = [
    spliceAt(base, 6, 0, [text(pid("b", 1), "!")]),
    addMark(base, 1, 6, "bold", pid("b", 2), true),
    { op: "splice", deleteIds: [], insert: { after: "doc-start", content: [marker(pid("b", 3), "paragraph")] }, path },
  ];
  const meta = { origin: "peer", peer: "b", clock: 3 };
  const expected = serialize(apply(base, tx(meta, ...known)));
  expect(expected).not.toBe(serialize(base)); // the known ops change something
  for (const unknown of [
    { op: "island", islandId: pid("a", 20), change: { kind: "anything" } },
    { op: "island", islandId: pid("a", 20), change: { kind: "anything" }, path },
  ] as unknown as Op[]) {
    const { skips, sink } = collect();
    let out: Doc | undefined;
    expect(() => { out = apply(base, tx(meta, known[0]!, unknown, known[1]!, known[2]!), sink); }).not.toThrow();
    expect(skips.map((s) => s.code)).toEqual(["unknown-op"]);
    expect(serialize(out!)).toBe(expected);
  }
});

test("a skip inside a nested island slot, reached by a one-step path, reports through the caller's sink", () => {
  const { skips, sink } = collect();
  const out = applyOp(nestedBase, nestedStepAbsent, sink);
  expect(skips.map((s) => s.code)).toEqual(["island-absent"]);
  // Same silent-return characterization as the top-level case: the doc comes back unchanged.
  expect(serialize(out)).toBe(serialize(nestedBase));
});
