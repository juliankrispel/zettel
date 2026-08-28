// Hard-shape differential gates: edits whose RANGE spans two or more leaves, plus
// the revive that undoes one. Split out of differential.test.ts (see
// differential-corpus.ts for why) — tests, generators and numRuns unchanged.
import { test, expect } from "vitest";
import fc from "fast-check";
import { arrayStore, sumTree, pid, text, marker, type Run } from "@zettel/model";
import { differential } from "./conformance.js";
import { arbBigBaseRuns, chunkLiveBounds } from "./differential-corpus.js";

test("hard-shape: delete-across-leaves removes a range spanning exactly two leaves (bit-identical)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, (base) => {
      const bounds = chunkLiveBounds(sumTree(base));
      fc.pre(bounds.length >= 2);
      const first = bounds.find((b) => b.hi > b.lo);
      fc.pre(first !== undefined);
      const i = bounds.indexOf(first!);
      fc.pre(i + 1 < bounds.length);
      const at = Math.max(first!.lo, first!.hi - 1); // last live position of leaf i...
      const del = bounds[i + 1]!.lo - at + 1; // ...deleted range crosses 1 position into leaf i+1
      differential(arrayStore, sumTree, base, [{ at, del, insText: "" }]);
    }),
    { numRuns: 100 },
  );
});

test("hard-shape: delete-spanning->=3-leaves removes a range crossing three leaf boundaries (bit-identical)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, (base) => {
      const bounds = chunkLiveBounds(sumTree(base));
      fc.pre(bounds.length >= 3);
      const first = bounds.find((b, idx) => b.hi > b.lo && idx + 2 < bounds.length);
      fc.pre(first !== undefined);
      const i = bounds.indexOf(first!);
      const at = Math.max(first!.lo, first!.hi - 1); // last live position of leaf i...
      const del = bounds[i + 2]!.lo - at + 1; // ...deleted range crosses fully through leaf i+1 into leaf i+2
      differential(arrayStore, sumTree, base, [{ at, del, insText: "" }]);
    }),
    { numRuns: 100 },
  );
});

// COMBINED shape (whole-branch review recommendation): a single splice that BOTH
// deletes across ≥2 leaves AND inserts overflow-causing content — exercising
// tryFastRangeDelete's buildLeafReplacement split branch (range delete + content-leaf
// split in one op). The random corpus hits this stochastically; this is a deterministic
// regression pinning it, bit-identical to the arrayStore oracle.
test("hard-shape: COMBINED range-delete-across-leaves + overflow-causing insert in one splice (bit-identical)", () => {
  const base = [text(pid("base", 0), "x".repeat(256))]; // 256/LEAF_TARGET(64) => 4 leaves
  const bounds = chunkLiveBounds(sumTree(base));
  expect(bounds.length).toBeGreaterThanOrEqual(3); // genuinely multi-leaf (non-vacuity)
  // delete [50,150) spans leaf0→leaf1→into leaf2 (≥2 boundaries); insert 80 chars (>64) at 50 overflows → split
  differential(arrayStore, sumTree, base, [{ at: 50, del: 100, insText: "Z".repeat(80) }]);
  // and the delete-into-tombstones variant on an already-tombstoned doc (delete then combined)
  differential(arrayStore, sumTree, base, [
    { at: 200, del: 30, insText: "" },                 // tombstone a later range first
    { at: 40, del: 90, insText: "W".repeat(75) },       // then a combined range-delete + overflow split
  ]);
});

test("hard-shape: sumtree-revive undo of a multi-leaf range delete is bit-identical", () => {
  const base: Run[] = [];
  for (let i = 0; i < 3_000; i++) base.push(marker(pid("base", i), "paragraph"));
  expect(chunkLiveBounds(sumTree(base)).length).toBeGreaterThan(10);

  differential(arrayStore, sumTree, base, [
    { at: 900, del: 1_200, insText: "" },
    { at: 0, del: 0, insText: "", reviveCount: 1_200 },
  ]);
});
