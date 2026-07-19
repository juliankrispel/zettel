// The differential harness (M1 Task 3): validates that a RunStore backend is
// bit-identical to the ArrayStore oracle. Task 4 wires the real SumTree backend as
// storeB — arrayStore vs sumTree must be bit-identical over random op sequences.
import { test, expect } from "vitest";
import fc from "fast-check";
import { arrayStore, sumTree, pid, text, marker, type Run, type RunStore } from "@zettel/model";
import { differential, type SpliceSpec, type StoreFactory } from "./conformance.js";

// A random base run-list: alternating paragraph markers and short text runs, ids
// allocated from agent "base". May be empty — the harness must handle that too.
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

// A LARGE base — long text runs with markers scattered through — so the SumTree
// reaches shapes the small generator never does: with LEAF_TARGET=64 a base of
// hundreds→thousands of positions forces multi-child internal nodes (>3 leaves) and
// often depth-3 / FANOUT-grouped trees (>2048 positions → >32 leaves). checkStep
// cross-checks positionIdAt/blockAt at EVERY live offset, so this drives the summary
// descent (the M1 headline code) against the oracle across the whole deep tree — the
// small generator tops out at ~2 leaves and never exercises it. See M1 review.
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

// Larger splices too — deletes carve tombstones into leaves, inserts land throughout
// (at wraps modularly in specToOp), so rebuilds re-chunk a deep tree.
const arbBigSpecs = fc.array(
  fc.record({ at: fc.integer({ min: 0, max: 5000 }), del: fc.integer({ min: 0, max: 12 }), insText: fc.stringMatching(/^[A-Z]{0,8}$/) }),
  { minLength: 0, maxLength: 20 },
);

test("the differential harness: ArrayStore vs SumTree is bit-identical on LARGE docs (deep tree, FANOUT-grouped)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, arbBigSpecs, (base, specs) => {
      differential(arrayStore, sumTree, base, specs);
    }),
    { numRuns: 60 },
  );
});

test("the differential harness: ArrayStore vs ArrayStore is bit-identical over random op sequences (sanity)", () => {
  fc.assert(
    fc.property(arbBaseRuns, arbSpecs, (base, specs) => {
      differential(arrayStore, arrayStore, base, specs);
    }),
    { numRuns: 2000 },
  );
});

// The real gate (Task 4): the SumTree backend must be bit-identical to the ArrayStore
// oracle after every op — materialize, positionCount, offsetOf (every id, live or
// tombstoned), and the projected tree. Any divergence is the harness doing its job.
test("the differential harness: ArrayStore vs SumTree is bit-identical over random op sequences", () => {
  fc.assert(
    fc.property(arbBaseRuns, arbSpecs, (base, specs) => {
      differential(arrayStore, sumTree, base, specs);
    }),
    { numRuns: 2000 },
  );
});

// Proof the harness is genuine, not vacuously green: a backend that is deliberately
// wrong (offsetOf off-by-one) must be caught. Without this, "storeA === storeB ==
// arrayStore always passes" would be indistinguishable from a harness that never
// actually compares anything.
const brokenOffsetStore: StoreFactory = (runs) => {
  const real = arrayStore(runs);
  const store: RunStore = {
    ...real,
    offsetOf: (id) => {
      const o = real.offsetOf(id);
      return o === null ? null : o + 1; // wrong on purpose
    },
    applySplice: (deleteIds, after, content) =>
      brokenOffsetStore([...real.applySplice(deleteIds, after, content).runs()]),
  };
  return store;
};

test("the differential harness catches a deliberately broken backend (offsetOf off-by-one)", () => {
  const base = [marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi")];
  expect(() => differential(arrayStore, brokenOffsetStore, base, [])).toThrow(/offsetOf/);
});

// A backend that materializes wrong content must also be caught.
const brokenMaterializeStore: StoreFactory = (runs) => {
  const real = arrayStore(runs);
  const store: RunStore = {
    ...real,
    runs: () => [...real.runs()].map((r) => (r.kind === "text" ? { ...r, text: r.text.toUpperCase() } : r)),
  };
  return store;
};

test("the differential harness catches a deliberately broken backend (materialize mismatch)", () => {
  const base = [text(pid("base", 0), "hi")];
  expect(() => differential(arrayStore, brokenMaterializeStore, base, [])).toThrow(/materialize/);
});
