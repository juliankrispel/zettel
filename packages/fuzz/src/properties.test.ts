import { test } from "vitest";
import fc from "fast-check";
import { arbBaseDoc, arbConcurrentPair } from "./arbitraries.js";
import { convergence, markConvergence, anchorStability, projectionTotality, invariants } from "./properties.js";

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
