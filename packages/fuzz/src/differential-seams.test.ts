// Hard-shape differential gates: edits that land EXACTLY on a chunk seam.
// Split out of differential.test.ts (see differential-corpus.ts for why) — the tests,
// their generators and their numRuns are unchanged, only their file is.
import { test } from "vitest";
import fc from "fast-check";
import { arrayStore, sumTree } from "@zettel/model";
import { differential } from "./conformance.js";
import { arbBigBaseRuns, chunkLiveBounds } from "./differential-corpus.js";

test("hard-shape: insert-at-leaf-end lands exactly on a chunk seam (bit-identical)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, (base) => {
      const bounds = chunkLiveBounds(sumTree(base));
      fc.pre(bounds.length >= 2);
      const at = bounds[0]!.hi; // exactly the end of the first leaf / start of the second
      differential(arrayStore, sumTree, base, [{ at, del: 0, insText: "END" }]);
    }),
    { numRuns: 100 },
  );
});

test("hard-shape: insert-at-leaf-start lands exactly on a chunk seam (bit-identical)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, (base) => {
      const bounds = chunkLiveBounds(sumTree(base));
      fc.pre(bounds.length >= 2);
      const at = bounds[bounds.length - 1]!.lo; // exactly the start of the LAST leaf
      differential(arrayStore, sumTree, base, [{ at, del: 0, insText: "START" }]);
    }),
    { numRuns: 100 },
  );
});

test("hard-shape: delete-to-boundary removes a range ending exactly at a chunk seam (bit-identical)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, (base) => {
      const bounds = chunkLiveBounds(sumTree(base));
      const leaf = bounds.find((b) => b.hi - b.lo >= 2); // needs >=2 live positions to carve an interior start
      fc.pre(leaf !== undefined);
      const at = leaf!.lo + 1; // interior of the leaf...
      const del = leaf!.hi - at; // ...deleted range ends exactly at the leaf's own boundary
      differential(arrayStore, sumTree, base, [{ at, del, insText: "" }]);
    }),
    { numRuns: 100 },
  );
});
