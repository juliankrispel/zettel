// Hard-shape differential gates: edits that force a leaf to SPLIT (overflow past
// LEAF_TARGET) or collapse a leaf's live span, each with its deterministic
// non-vacuity proof. Split out of differential.test.ts (see differential-corpus.ts
// for why) — tests, generators and numRuns unchanged.
import { test, expect } from "vitest";
import fc from "fast-check";
import { arrayStore, sumTree, pid, text, applyOp, spliceAt } from "@zettel/model";
import { differential, makeDoc } from "./conformance.js";
import { arbBigBaseRuns, chunkLiveBounds } from "./differential-corpus.js";

test("hard-shape: insert-causing-split overflows a leaf past LEAF_TARGET (bit-identical)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, (base) => {
      const before = chunkLiveBounds(sumTree(base));
      fc.pre(before.length >= 1);
      const at = before[0]!.lo; // the very first leaf — content lands inside it
      // 100 chars comfortably exceeds sumtree.ts's private LEAF_TARGET=64, so this
      // insert cannot fit in the leaf it lands in without splitting on rebuild.
      const insText = "X".repeat(100);
      differential(arrayStore, sumTree, base, [{ at, del: 0, insText }]);
    }),
    { numRuns: 100 },
  );
});

// Non-vacuity proof for insert-causing-split, on a HAND-BUILT fixture rather than
// the property's random base: rebuild-first re-chunks the WHOLE document on every
// edit (a global re-flow), so "does the leaf count increase" is not a safe general
// property of the random corpus above (whole-document slack can absorb an insert
// without growing the count) — but it IS true for THIS specific shape: a single
// leaf already exactly at LEAF_TARGET, with nothing else in the doc to reflow into.
test("hard-shape: insert-causing-split genuinely forces a split (deterministic non-vacuity proof)", () => {
  const oneFullLeaf = [text(pid("base", 0), "x".repeat(64))]; // exactly LEAF_TARGET, one leaf, no slack anywhere
  let d = makeDoc(oneFullLeaf, sumTree);
  expect(chunkLiveBounds(d.store).length).toBe(1);
  d = applyOp(d, spliceAt(d, 10, 0, [text(pid("ins", 64), "X".repeat(100))]));
  expect(chunkLiveBounds(d.store).length).toBeGreaterThan(1); // genuinely split
});

// Task 3's Low finding, closed: a single insert whose content alone is >128
// atoms (well past 2×LEAF_TARGET) forces splitBalanced's 3+-piece branch, which
// the earlier insert-causing-split property (100 chars, 2-piece regime) never
// reached. Large enough (on a doc with a 32-leaf, zero-slack root — see the
// sumtree.test.ts unit test alongside this one) to also push a single leaf's
// split fan-out past 2×FANOUT children, which used to break
// rebuildAndSplit's parent-overflow split (a fixed 2-way cut, so BOTH halves
// could still exceed FANOUT) — fixed to pack into ceil(len/FANOUT) balanced
// groups, mirroring buildTree's own packing.
test("hard-shape: large single paste (>128 atoms) overflows a leaf into 3+ pieces (bit-identical)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, (base) => {
      const before = chunkLiveBounds(sumTree(base));
      fc.pre(before.length >= 1);
      const at = before[0]!.lo;
      const insText = "X".repeat(300); // >> 2*LEAF_TARGET(64) -> forces splitBalanced's >=3-piece branch
      differential(arrayStore, sumTree, base, [{ at, del: 0, insText }]);
    }),
    { numRuns: 60 },
  );
});

// A paste of more than 32 leaves (over 2,048 characters) into a document of one or two leaves:
// a leaf root splits into more pieces than one internal node may hold, so the new root has to be
// packed, not wrapped. Deletes and revives in the same runs; every tree checked at every step.
const arbSmallBase = fc.tuple(fc.integer({ min: 1, max: 64 }), fc.boolean()).map(([n, two]) =>
  two ? [text(pid("base", 0), "a".repeat(n)), text(pid("base", 100), "b".repeat(64))] : [text(pid("base", 0), "a".repeat(n))]);
const arbPasteSpecs = fc.array(
  fc.oneof(
    fc.record({ at: fc.nat(), del: fc.constant(0), insText: fc.integer({ min: 2_100, max: 3_000 }).map((n) => "P".repeat(n)) }),
    fc.record({ at: fc.nat(), del: fc.integer({ min: 1, max: 300 }), insText: fc.constant("") }),
    fc.record({ at: fc.nat(), del: fc.constant(0), insText: fc.constant(""), reviveCount: fc.integer({ min: 1, max: 300 }) }),
  ),
  { minLength: 1, maxLength: 2 },
);
test("hard-shape: large pastes into a one- or two-leaf document keep every node at 32 children or fewer (bit-identical)", () => {
  fc.assert(
    fc.property(arbSmallBase, arbPasteSpecs, (base, specs) => {
      differential(arrayStore, sumTree, base, [{ at: 1, del: 0, insText: "P".repeat(2_600) }, ...specs], { idSpacing: 10_000 });
    }),
    { numRuns: 5 }, // each run checks every id at every step: about 4 s a run
  );
});

test("hard-shape: delete-causing-merge empties a whole leaf, forcing neighbors to re-pack (bit-identical)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, (base) => {
      const before = chunkLiveBounds(sumTree(base));
      const target = before.find((b) => b.hi > b.lo);
      fc.pre(target !== undefined);
      const at = target!.lo;
      const del = target!.hi - target!.lo; // annihilate this leaf's entire live content
      differential(arrayStore, sumTree, base, [{ at, del, insText: "" }]);
    }),
    { numRuns: 100 },
  );
});

// Non-vacuity proof for delete-causing-merge, on a hand-built fixture — with a
// finding worth naming explicitly: `chunkRuns` packs leaves by FULL length
// ("target full positions (tombstones incl.) per leaf", sumtree.ts) precisely so
// leaf shape doesn't fluctuate with tombstone density. That means, TODAY, a
// delete-only splice can never change the CHUNK COUNT under rebuild-first — total
// full length is monotonically non-decreasing over a doc's lifetime (deletes
// tombstone, never shrink runLength), so leaf count is a pure function of it.
// "Merge" in the underflow-triggers-a-rebalance sense this shape names doesn't
// exist yet — that's new code path-copy adds (design spec, Piece 1's split/merge
// policy). The honest non-vacuity proof available today is narrower but still
// real: the targeted leaf's LIVE span genuinely collapses to zero-width, which is
// exactly the pre-condition path-copy's underflow/merge logic will later key off.
test("hard-shape: delete-causing-merge genuinely empties a target leaf's live span (deterministic non-vacuity proof)", () => {
  const twoFullLeaves = [text(pid("base", 0), "x".repeat(64)), text(pid("base", 64), "y".repeat(64))];
  let d = makeDoc(twoFullLeaves, sumTree);
  const before = chunkLiveBounds(d.store);
  expect(before.length).toBe(2);
  d = applyOp(d, spliceAt(d, 0, 64, undefined, undefined, undefined, pid("del", 0))); // annihilate the entire first leaf's live content
  const after = chunkLiveBounds(d.store);
  expect(after.length).toBe(2); // chunk count unaffected — full length (tombstones incl.) is unchanged by a delete
  expect(after[0]!.lo).toBe(after[0]!.hi); // ...but the targeted leaf's live span genuinely collapsed to zero-width
});
