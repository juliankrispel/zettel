import { test, vi } from "vitest";
import fc from "fast-check";

// Heavy property tests (fast-check numRuns 2000 each, concurrent CRDT edits +
// convergence checks) routinely exceed vitest's 5s default testTimeout under
// parallel load -> spurious timeout failures on the full suite. Raise the
// per-file timeout generously; it never masks a real failure (assertions fail
// immediately; a genuine hang is still caught at 30s), only removes flake.
vi.setConfig({ testTimeout: 30_000 });
import { doc, text, pid, positionIdAt } from "@zettel/model";
import {
  arbBaseDoc, arbConcurrentPair, arbIslandBase, arbIslandPair, arbMarkerBase, arbMarkerPair,
  arbMultiAgentBase, arbCrossPair, arbCoincidentInsertTriple, arbTableStressPair,
} from "./arbitraries.js";
import {
  convergence, markConvergence, anchorStability, projectionTotality, invariants, nestedConvergence,
  tableConvergence, islandTotality, projectionTotalityRich, correctionDeterminism, nonInterleaving,
  idUniquenessReachable, reviveRegisterConvergence, correctionLocality,
} from "./properties.js";
import { registerBuiltinIslandsForTest } from "@zettel/test-islands";

registerBuiltinIslandsForTest(); // table structural ops (arbIslandPair/arbTableStressPair) apply through the model facet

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
        idUniquenessReachable(base, t1, t2);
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
        idUniquenessReachable(base, t1, t2);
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
        idUniquenessReachable(base, t1, t2);
        correctionLocality(base, t1);
        correctionLocality(base, t2);
      },
    ),
    { numRuns: 2000 },
  );
});

// Slice 5 Task 5: broadened cross-agent fuzz at scale. Tombstones (Task 3) make the "BA"
// cross-agent re-anchor divergence converge — this verifies that holds over a much larger
// sample of multi-agent, deletion-heavy interleavings, not just the one regression case.
test("cross-agent convergence holds over multi-agent deletion-heavy pairs", () => {
  fc.assert(
    fc.property(
      arbMultiAgentBase.chain((base) => arbCrossPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        convergence(base, t1, t2);
        anchorStability(base, t1, t2);
        idUniquenessReachable(base, t1, t2);
      },
    ),
    { numRuns: 2000 },
  );
});

// Convergence alone only asserts application orders AGREE; it says nothing about whether they
// agree on something SENSIBLE. This forces three agents to insert distinct multi-char blocks at
// the exact same anchor and asserts each block lands as a contiguous, unshredded substring
// (Fugue's "maximal non-interleaving") across multiple interleaving orders.
test("coincident multi-char inserts stay contiguous (non-interleaving), three-way", () => {
  fc.assert(
    fc.property(
      arbBaseDoc.chain((base) => arbCoincidentInsertTriple(base).map((triple) => ({ base, triple }))),
      ({ base, triple: [t1, t2, t3] }) => nonInterleaving(base, t1, t2, t3),
    ),
    { numRuns: 2000 },
  );
});

// Durable gate for the "liveness register through rebase" hole: two concurrent deletes of a
// shared position (random livenessIds) + a revive (random third id) must converge on
// materialize AND id-uniqueness across BOTH rebase orders, regardless of id ordering. The
// interesting cases are where the revive id sits BETWEEN the two delete ids (the exact
// divergence the fix closes), which random agent/counter ids hit densely.
test("concurrent delete/revive of a shared position converges through rebase (register LWW-max)", () => {
  const arbId = fc.record({ agent: fc.constantFrom("a", "b", "c", "m", "p", "q", "z"), counter: fc.nat(4) })
    .map(({ agent, counter }) => pid(agent, counter));
  fc.assert(
    fc.property(arbId, arbId, arbId, (delId1, delId2, reviveId) => {
      const base = doc(text(pid("base", 0), "a"));
      reviveRegisterConvergence(base, positionIdAt(base, 0), delId1, delId2, reviveId);
    }),
    { numRuns: 2000 },
  );
});

// islands.ts's insertOrdered/removeId still filter row/col id-lists with no tombstone (ADR 006
// flags this as a divergence risk). This forces the two highest-risk shapes — concurrent
// same-anchor addRow/addColumn, and concurrent remove-row/insert-after-that-row — and checks
// the id-list still converges cross-agent at scale.
test("table row/column id-list converges under concurrent same-anchor structural edits", () => {
  fc.assert(
    fc.property(
      arbIslandBase.chain((base) => arbTableStressPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => tableConvergence(base, t1, t2),
    ),
    { numRuns: 2000 },
  );
});
