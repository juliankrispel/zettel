// Piece D.1 gate: `chunk.liveLength` (from the leaf summary / the store's single
// root chunk) must be EXACT — equal to sum(runLiveLength) over that chunk's own
// runs — for BOTH backends, at every step of a random op sequence. This pins the
// store contract independently of the projector, which (after this slice) trusts
// the field instead of recomputing it. Arbitraries mirror differential.test.ts's
// arbBaseRuns/arbBigBaseRuns/arbSpecs/arbBigSpecs (duplicated locally, same
// precedent as projection-differential.test.ts).
import { test } from "vitest";
import fc from "fast-check";
import {
  arrayStore, sumTree, pid, text, marker, applyOp, liveLength as runLiveLength,
  type Doc, type Run, type RunStore,
} from "@zettel/model";
import { makeDoc, specToOp, type SpliceSpec } from "./conformance.js";

type StoreFactory = (runs: readonly Run[]) => RunStore;

const arbBaseRuns: fc.Arbitrary<Run[]> = fc
  .array(fc.record({ isMarker: fc.boolean(), s: fc.stringMatching(/^[a-z]{0,4}$/) }), { minLength: 0, maxLength: 6 })
  .map((parts) => {
    const runs: Run[] = [];
    let c = 0;
    for (const p of parts) {
      if (p.isMarker) runs.push(marker(pid("base", c++), "paragraph"));
      else if (p.s.length) { runs.push(text(pid("base", c), p.s)); c += p.s.length; }
    }
    return runs;
  });

const arbSpliceSpec: fc.Arbitrary<SpliceSpec> = fc.record({
  at: fc.integer({ min: 0, max: 40 }),
  del: fc.integer({ min: 0, max: 5 }),
  insText: fc.stringMatching(/^[A-Z]{0,4}$/),
});

const arbSpecs = fc.array(arbSpliceSpec, { minLength: 0, maxLength: 15 });

// A LARGE base so SumTree builds a multi-leaf, FANOUT-grouped tree (see
// differential.test.ts's arbBigBaseRuns for the full rationale).
const arbBigBaseRuns: fc.Arbitrary<Run[]> = fc
  .array(fc.record({ isMarker: fc.boolean(), s: fc.stringMatching(/^[a-z]{20,120}$/) }), { minLength: 16, maxLength: 40 })
  .map((parts) => {
    const runs: Run[] = [];
    let c = 0;
    for (const p of parts) {
      if (p.isMarker) runs.push(marker(pid("base", c++), "paragraph"));
      else { runs.push(text(pid("base", c), p.s)); c += p.s.length; }
    }
    return runs;
  });

const arbBigSpecs = fc.array(
  fc.record({ at: fc.integer({ min: 0, max: 5000 }), del: fc.integer({ min: 0, max: 12 }), insText: fc.stringMatching(/^[A-Z]{0,8}$/) }),
  { minLength: 0, maxLength: 20 },
);

// Every chunk's liveLength must equal the sum of runLiveLength over its own runs.
const assertLiveLengthExact = (d: Doc, label: string, step: number): void => {
  for (const chunk of d.store.chunks()) {
    const expected = chunk.runs.reduce((n, r) => n + runLiveLength(r), 0);
    if (chunk.liveLength !== expected) {
      throw new Error(
        `liveLength exactness (${label}): chunk ${JSON.stringify(chunk.id)} at step ${step}: got ${chunk.liveLength}, expected ${expected}`,
      );
    }
  }
};

const checkExactness = (
  storeFactory: StoreFactory,
  label: string,
  base: readonly Run[],
  specs: readonly SpliceSpec[],
): void => {
  let planDoc = makeDoc(base, arrayStore);
  let d = makeDoc(base, storeFactory);
  assertLiveLengthExact(d, label, 0);
  specs.forEach((spec, i) => {
    const op = specToOp(planDoc, spec, i);
    planDoc = applyOp(planDoc, op);
    d = applyOp(d, op);
    assertLiveLengthExact(d, label, i + 1);
  });
};

test("liveLength exactness: arrayStore matches sum(runLiveLength) over its own runs", () => {
  fc.assert(
    fc.property(arbBaseRuns, arbSpecs, (base, specs) => {
      checkExactness(arrayStore, "arrayStore", base, specs);
    }),
  );
});

test("liveLength exactness: sumTree matches sum(runLiveLength) per chunk", () => {
  fc.assert(
    fc.property(arbBaseRuns, arbSpecs, (base, specs) => {
      checkExactness(sumTree, "sumTree", base, specs);
    }),
  );
});

test("liveLength exactness: sumTree LARGE (deep tree, FANOUT-grouped, many chunks)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, arbBigSpecs, (base, specs) => {
      checkExactness(sumTree, "sumTree-large", base, specs);
    }),
    { numRuns: 50 },
  );
});
