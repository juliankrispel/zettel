import { test, vi } from "vitest";
import fc from "fast-check";

// Same fuzz-timeout convention as the other property files.
vi.setConfig({ testTimeout: 30_000 });

import { apply, rebase, serialize, type Doc, type Transaction } from "@zettel/model";
import {
  arbBaseDoc, arbConcurrentPair, arbIslandBase, arbIslandPair, arbMultiAgentBase, arbCrossPair,
  arbMarkerBase, arbMarkerPair,
} from "./arbitraries.js";

// THE RULE-6 DECISION POINT (ADR 015 §Decision, rule 6). Two agents concurrently edit the
// SAME base; apply+rebase in BOTH orders (the standard two-agent convergence harness used
// throughout this package — see properties.ts's `convergence`/`tableConvergence` and
// table-spans-differential.test.ts's `bothOrders`) produces two Docs KNOWN to converge
// (materialize/project identical — that's proven by the existing convergence suites this
// task reuses, not re-proven here). This gate asks a STRICTER question: do they serialize
// to IDENTICAL BYTES? Convergence guarantees atoms and values, not run-list boundaries — if
// RLE run fragmentation heals non-identically across replicas (e.g. one order leaves a
// cross-agent insert as two adjacent same-agent runs while the other order merges them),
// `serialize` would emit different bytes for semantically-identical docs, breaking the
// digest-comparison story ADR 015 builds on.
const bothOrders = (base: Doc, t1: Transaction, t2: Transaction): [Doc, Doc] => [
  apply(apply(base, t1), rebase(t2, t1)),
  apply(apply(base, t2), rebase(t1, t2)),
];

const assertByteIdentical = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const [left, right] = bothOrders(base, t1, t2);
  const sl = serialize(left), sr = serialize(right);
  if (sl !== sr) {
    throw new Error(`converged replicas serialized to DIFFERENT bytes:\n  L=${sl}\n  R=${sr}`);
  }
};

// Corpus 1: flat splice+mark concurrent pairs — the primary corpus (matches
// delivery-order.test.ts's headline family).
test("converged replicas serialize byte-identically: splice+mark concurrent pairs", () => {
  fc.assert(
    fc.property(
      arbBaseDoc.chain((base) => fc.tuple(fc.constant(base), arbConcurrentPair(base))),
      ([base, [t1, t2]]) => assertByteIdentical(base, t1, t2),
    ),
    { numRuns: 3000 },
  );
});

// Corpus 2: cross-agent interleaved inserts — ids from different agents land adjacent in
// document order, which is exactly the shape most likely to produce different RUN
// BOUNDARIES (not different atoms) depending on delivery/rebase order: whichever agent's
// insert lands "between" the other's runs first determines how the run list chunks.
test("converged replicas serialize byte-identically: cross-agent interleaved edits", () => {
  fc.assert(
    fc.property(
      arbMultiAgentBase.chain((base) => fc.tuple(fc.constant(base), arbCrossPair(base))),
      ([base, [t1, t2]]) => assertByteIdentical(base, t1, t2),
    ),
    { numRuns: 3000 },
  );
});

// Corpus 3: marker/block edits.
test("converged replicas serialize byte-identically: marker/block edits", () => {
  fc.assert(
    fc.property(
      arbMarkerBase.chain((base) => fc.tuple(fc.constant(base), arbMarkerPair(base))),
      ([base, [t1, t2]]) => assertByteIdentical(base, t1, t2),
    ),
    { numRuns: 2000 },
  );
});

// Corpus 4: island/table docs.
test("converged replicas serialize byte-identically: island/table docs", () => {
  fc.assert(
    fc.property(
      arbIslandBase.chain((base) => fc.tuple(fc.constant(base), arbIslandPair(base))),
      ([base, [t1, t2]]: [Doc, [Transaction, Transaction]]) => assertByteIdentical(base, t1, t2),
    ),
    { numRuns: 1000 },
  );
});
