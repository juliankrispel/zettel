import { test } from "vitest";
import fc from "fast-check";
import { arbBaseDoc, arbConcurrentPair, arbIslandBase, arbIslandPair, arbMarkerBase, arbMarkerPair } from "./arbitraries.js";
import { convergence, markConvergence, anchorStability, projectionTotality, invariants, nestedConvergence, tableConvergence, islandTotality, projectionTotalityRich, correctionDeterminism } from "./properties.js";

test("M0 properties hold over concurrent splice pairs", () => {
  fc.assert(
    fc.property(
      arbBaseDoc.chain((base) => arbConcurrentPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        convergence(base, t1, t2);
        markConvergence(base, t1, t2);
        anchorStability(base, t1, t2);
        projectionTotality(base, t1, t2);
        invariants(base, t1, t2);
      },
    ),
    { numRuns: 2000 }, // raised toward 100k in Task/Slice 5
  );
});

test("island properties hold over concurrent nested + structural edits", () => {
  fc.assert(
    fc.property(
      arbIslandBase.chain((base) => arbIslandPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        nestedConvergence(base, t1, t2);
        tableConvergence(base, t1, t2);
        islandTotality(base, t1, t2);
      },
    ),
    { numRuns: 2000 },
  );
});

test("marker/correction properties hold over concurrent block-property edits", () => {
  fc.assert(
    fc.property(
      arbMarkerBase.chain((base) => arbMarkerPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        projectionTotalityRich(base, t1, t2);
        correctionDeterminism(base, t1, t2);
      },
    ),
    { numRuns: 2000 },
  );
});
