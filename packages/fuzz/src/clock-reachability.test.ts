// The causal clock's goal, as a property: any peer that has seen a value can overwrite it,
// whatever the peers are called and in whatever order transactions arrive. Plus the existing
// convergence properties re-run with transactions that carry arbitrary clocks (absent, 0 and
// equal included), so the clock cannot have bought reachability at the price of convergence.
import { expect, test } from "vitest";
import fc from "fast-check";

import {
  apply, rebase, serialize, doc, text, pid, tx, spliceAt, revive, isDeleted, positionIdAt, highClock, type Doc, type Transaction,
} from "@zettel/model";
import { registerBuiltinIslandsForTest } from "@zettel/test-islands";
import {
  arbBaseDoc, arbConcurrentPair, arbMultiAgentBase, arbCrossPair, arbIslandBase, arbIslandPair,
  arbClock, arbClockedPair, arbClockReachability, clockReachabilityBase,
} from "./arbitraries.js";
import {
  clockReachability, convergence, markConvergence, nestedConvergence, tableConvergence,
  reviveRegisterConvergence, serializeRoundTrip, idUniquenessReachable,
} from "./properties.js";

registerBuiltinIslandsForTest(); // table row/column liveness and comment resolved apply through the island facets

// Byte identity across both rebase orders. `convergence` compares `materialize`, which cannot
// see WHICH stamp won a liveness register (two deletes read the same either way); the bytes can.
const bytesConverge = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const l = serialize(apply(apply(base, t1), rebase(t2, t1)));
  const r = serialize(apply(apply(base, t2), rebase(t1, t2)));
  if (l !== r) throw new Error(`clocked replicas serialized to DIFFERENT bytes:\n  L=${l}\n  R=${r}`);
};

test("clockReachability: the lowest-named agent's later write stands on text liveness, link/bold marks, table row/column liveness and comment resolved, in every delivery order", () => {
  fc.assert(
    fc.property(arbClockReachability, (s) => clockReachability(clockReachabilityBase, s.causal, s.delivery, s.probes)),
    { numRuns: 1000 },
  );
});

// Non-vacuity: the property only bites when some OTHER agent wrote a target before the lowest
// agent's final write (otherwise a name-first comparison would pass too), and when the agent
// names really are arbitrary. Measured over a fixed-seed sample, not assumed.
test("clockReachability's corpus reaches contested targets and awkward agent names", () => {
  const sample = fc.sample(arbClockReachability, { numRuns: 500, seed: 20261125 });
  const contested = sample.filter((s) => s.causal.some((t) => t.meta.agent !== s.lowest)).length;
  const prefix = sample.filter((s) => s.agents.some((a) => a !== s.lowest && a.startsWith(s.lowest))).length;
  // Upper case sorts below lower case under `<` ("Z" < "a"), the ordering a human would not guess.
  const mixedCase = sample.filter((s) => /^[A-Z]/.test(s.lowest) && s.agents.some((a) => /^[a-z]/.test(a))).length;
  const delivered = sample.filter((s) => s.delivery.some((t, i) => t !== s.causal[i])).length;
  expect(contested / sample.length).toBeGreaterThan(0.5);
  expect(prefix).toBeGreaterThan(0);
  expect(mixedCase).toBeGreaterThan(0);
  expect(delivered / sample.length).toBeGreaterThan(0.9); // delivery really is reordered
});

// A pinned instance: "a" sorts below "b", so under a name-first comparison b's delete would beat
// a's later revive forever. With the clock, a's revive (clock 2) stands in both orders.
test("clockReachability pins: a lower-named agent revives what a higher-named agent deleted", () => {
  const base: Doc = doc(text(pid("base", 0), "x"));
  const t1: Transaction = tx({ origin: "b", agent: "b", clock: 1 }, spliceAt(base, 0, 1, undefined, undefined, undefined, pid("b", 0)));
  const t2: Transaction = tx({ origin: "a", agent: "a", clock: 2 }, revive(base, [pid("base", 0)], pid("a", 0)));
  const probes = [{ name: "base:0 deleted", read: (d: Doc) => isDeleted(d, pid("base", 0)), expected: false }];
  clockReachability(base, [t1, t2], [t1, t2], probes);
  clockReachability(base, [t1, t2], [t2, t1], probes);
});

// --- Existing convergence properties, with transactions carrying arbitrary clocks. Same run
// counts as their clockless originals in properties.test.ts / serialize-roundtrip.test.ts.

test("clocked: convergence, mark convergence and the serialize round-trip hold over concurrent splice+mark pairs", () => {
  fc.assert(
    fc.property(
      arbBaseDoc.chain((base) => arbClockedPair(arbConcurrentPair(base)).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        convergence(base, t1, t2);
        markConvergence(base, t1, t2);
        bytesConverge(base, t1, t2);
        idUniquenessReachable(base, t1, t2);
        serializeRoundTrip(apply(apply(base, t1), rebase(t2, t1)));
        serializeRoundTrip(apply(apply(base, t2), rebase(t1, t2)));
      },
    ),
    { numRuns: 3000 },
  );
});

test("clocked: convergence and the serialize round-trip hold over multi-agent deletion-heavy pairs", () => {
  fc.assert(
    fc.property(
      arbMultiAgentBase.chain((base) => arbClockedPair(arbCrossPair(base)).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        convergence(base, t1, t2);
        bytesConverge(base, t1, t2);
        idUniquenessReachable(base, t1, t2);
        serializeRoundTrip(apply(apply(base, t1), rebase(t2, t1)));
      },
    ),
    { numRuns: 3000 },
  );
});

test("clocked: nested/table convergence and the serialize round-trip hold over island pairs", () => {
  fc.assert(
    fc.property(
      arbIslandBase.chain((base) => arbClockedPair(arbIslandPair(base)).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        nestedConvergence(base, t1, t2);
        tableConvergence(base, t1, t2);
        bytesConverge(base, t1, t2);
        idUniquenessReachable(base, t1, t2);
        serializeRoundTrip(apply(apply(base, t1), rebase(t2, t1)));
      },
    ),
    { numRuns: 2000 },
  );
});

test("clocked: concurrent delete/revive of a shared position converges through rebase", () => {
  const arbId = fc.record({ agent: fc.constantFrom("a", "b", "c", "m", "p", "q", "z"), counter: fc.nat(4) })
    .map(({ agent, counter }) => pid(agent, counter));
  fc.assert(
    fc.property(arbId, arbId, arbId, arbClock, arbClock, arbClock, (delId1, delId2, reviveId, c1, c2, c3) => {
      const base = doc(text(pid("base", 0), "a"));
      reviveRegisterConvergence(base, positionIdAt(base, 0), delId1, delId2, reviveId, [c1, c2, c3]);
    }),
    { numRuns: 2000 },
  );
});

// Non-vacuity for the clocked corpora: clocks really arrive in documents, and the draw covers
// absent clocks, zero, and ties between the two sides.
test("clocked pairs carry absent, zero, equal and unequal clocks, and the clocks reach the document", () => {
  const sample = fc.sample(arbBaseDoc.chain((base) => arbClockedPair(arbConcurrentPair(base)).map((pair) => ({ base, pair }))), { numRuns: 500, seed: 7 });
  const clocks = sample.flatMap(({ pair }) => pair.map((t) => t.meta.clock));
  expect(clocks.some((c) => c === undefined)).toBe(true);
  expect(clocks.some((c) => c === 0)).toBe(true);
  expect(sample.some(({ pair: [a, b] }) => a.meta.clock !== undefined && a.meta.clock > 0 && a.meta.clock === b.meta.clock)).toBe(true);
  expect(sample.some(({ pair: [a, b] }) => (a.meta.clock ?? 0) !== (b.meta.clock ?? 0))).toBe(true);
  expect(sample.some(({ base, pair: [t1, t2] }) => highClock(apply(apply(base, t1), rebase(t2, t1))) > 0)).toBe(true);
});
