import { test } from "vitest";
import fc from "fast-check";
import {
  arbBaseDoc, arbConcurrentPair, arbIslandBase, arbIslandPair, arbMarkerBase, arbMarkerPair,
  arbMultiAgentBase, arbCrossPair, arbCoincidentInsertTriple, arbTableStressPair,
} from "./arbitraries.js";
import {
  convergence, markConvergence, anchorStability, projectionTotality, invariants, nestedConvergence,
  tableConvergence, islandTotality, projectionTotalityRich, correctionDeterminism, nonInterleaving,
} from "./properties.js";
import { registerBuiltinIslandsForTest } from "@zettel/test-islands";

registerBuiltinIslandsForTest(); // table structural ops (arbIslandPair/arbTableStressPair) apply through the model facet

// Slice 5 Task 6: the model-exit criterion. Mirrors every property block in properties.test.ts
// (each still at 2000 runs there) but at 100k runs — the real stress test for the table id-list
// (islands.ts's filter-based insertOrdered/removeId, flagged by ADR 006 as a divergence risk
// no tombstone protects against), and for every other convergence/totality/determinism property
// besides.
//
// Gated on ZETTEL_EXHAUSTIVE=1 so the default `pnpm test` (2k, fast) is unaffected; invoke via
// `pnpm fuzz:exhaustive`.
const RUN = process.env["ZETTEL_EXHAUSTIVE"] === "1";
const t = RUN ? test : test.skip;
// Target is 100k per family, but per-family 100k on the naive O(n) reference store exceeds
// practical wall-clock (the M1 sum-tree store is what unlocks true 100k). `ZETTEL_EXHAUSTIVE_RUNS`
// overrides the count so CI/dev can pick the highest cap that completes in bounded time; the
// achieved cap is recorded in docs/correction-verdict.md / the Slice 5 report. See ADR 006 / plan.
const RUNS = Number(process.env["ZETTEL_EXHAUSTIVE_RUNS"] ?? 100_000);
const TIMEOUT_MS = 10 * 60 * 1000; // generous per-family ceiling, not the expected wall-clock

t("exhaustive: M0 splice/mark convergence + anchor stability + totality at 100k", () => {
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
    { numRuns: RUNS },
  );
}, TIMEOUT_MS);

t("exhaustive: island nested/table convergence + totality at 100k", () => {
  fc.assert(
    fc.property(
      arbIslandBase.chain((base) => arbIslandPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        nestedConvergence(base, t1, t2);
        tableConvergence(base, t1, t2);
        islandTotality(base, t1, t2);
      },
    ),
    { numRuns: RUNS },
  );
}, TIMEOUT_MS);

t("exhaustive: marker/correction projection totality + determinism at 100k", () => {
  fc.assert(
    fc.property(
      arbMarkerBase.chain((base) => arbMarkerPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        projectionTotalityRich(base, t1, t2);
        correctionDeterminism(base, t1, t2);
      },
    ),
    { numRuns: RUNS },
  );
}, TIMEOUT_MS);

t("exhaustive: cross-agent convergence over multi-agent deletion-heavy pairs at 100k", () => {
  fc.assert(
    fc.property(
      arbMultiAgentBase.chain((base) => arbCrossPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        convergence(base, t1, t2);
        anchorStability(base, t1, t2);
      },
    ),
    { numRuns: RUNS },
  );
}, TIMEOUT_MS);

t("exhaustive: coincident multi-char inserts stay non-interleaving, three-way, at 100k", () => {
  fc.assert(
    fc.property(
      arbBaseDoc.chain((base) => arbCoincidentInsertTriple(base).map((triple) => ({ base, triple }))),
      ({ base, triple: [t1, t2, t3] }) => nonInterleaving(base, t1, t2, t3),
    ),
    { numRuns: RUNS },
  );
}, TIMEOUT_MS);

// CRITICAL: the real test of whether the table id-list diverges cross-agent — filter-based
// insertOrdered/removeId (ADR 006) at 50x the sample size of the default suite's 2k run.
t("exhaustive: table row/column id-list convergence under structural stress at 100k", () => {
  fc.assert(
    fc.property(
      arbIslandBase.chain((base) => arbTableStressPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => tableConvergence(base, t1, t2),
    ),
    { numRuns: RUNS },
  );
}, TIMEOUT_MS);
