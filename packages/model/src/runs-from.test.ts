import { test, expect } from "vitest";
import { sumTree, debugRunsFromLeafVisits, debugResetRunsFromLeafVisits } from "./sumtree.js";
import { arrayStore } from "./array-store.js";
import { marker, text, pid } from "./index.js";
import type { RunStore } from "./store.js";

const runs = () => [
  marker(pid("a", 1), "paragraph"), text(pid("a", 2), "one"),
  marker(pid("a", 5), "paragraph"), text(pid("a", 6), "two"),
];

const backends: readonly [string, () => RunStore][] = [
  ["sumTree", () => sumTree(runs())],
  ["arrayStore", () => arrayStore(runs())],
];

for (const [name, make] of backends) {
  test(`${name}: runsFrom starts at the run holding the id`, () => {
    const s = make();
    const got = [...s.runsFrom(pid("a", 5))];
    expect(got.map((r) => r.kind)).toEqual(["marker", "text"]);
    // `Run` is a union and TextRun carries no `.id` (only `.startId`), so `got[0]!.id` doesn't
    // type-check as written in the brief -- narrow on `kind` first (already asserted above).
    const first = got[0]!;
    if (first.kind === "text") throw new Error("unreachable: kind asserted marker above");
    expect(first.id).toEqual(pid("a", 5));
  });

  test(`${name}: runsFrom from an id INSIDE a text run yields that run first`, () => {
    const s = make();
    // pid("a",6) starts a 3-position text run; ask for its interior.
    const got = [...s.runsFrom(pid("a", 7))];
    expect(got.length).toBe(1);
    expect(got[0]!.kind).toBe("text");
  });

  test(`${name}: runsFrom on an unknown id is empty, not a throw`, () => {
    expect([...make().runsFrom(pid("zzz", 99))]).toEqual([]);
  });
}

// Boundedness: the entire reason runsFrom exists (see store.ts's doc comment) is that arriving
// at a far-away run costs O(log n)/leaf-local work, not O(record). A content-only equality check
// (the fuzz differential's runsFrom self-consistency check) cannot prove this: a regression that
// scans every leaf from 0 before arriving at `id`'s leaf is OUTPUT-identical to arriving directly
// (the generator's own `started` skip-guard discards every run before the true one either way),
// so only a leaf-visit COUNT can catch it. See sumtree.ts's `debugRunsFromLeafVisits` doc comment
// for the full argument, and the task report for the measured proof (the brief's literal mutation
// — yield from leaf 0 instead of `from` — passes the content differential unchanged, 0/27 red,
// and only THIS test catches it).
test("sumTree: runsFrom arrives at a far leaf in O(1) leaf visits, not O(leaves)", () => {
  // LEAF_TARGET = 64 positions/leaf; 500 one-position marker runs span several leaves.
  const many = Array.from({ length: 500 }, (_, i) => marker(pid("a", i), "paragraph"));
  const s = sumTree(many);
  const farId = pid("a", 499); // the last position -- the last leaf
  debugResetRunsFromLeafVisits();
  const it = s.runsFrom(farId)[Symbol.iterator]();
  const first = it.next();
  expect(first.done).toBe(false);
  expect(first.value!.id).toEqual(farId);
  expect(debugRunsFromLeafVisits()).toBe(1);
});
