// Shared corpus for the differential conformance gates. These generators and the
// seam helper used to live in differential.test.ts; they moved here when that file
// was split by shape (seams / spans / splits) so the heavy property tests could run
// as separate vitest FILES — vitest parallelises by file, and all of them in one
// file meant ~115s of the suite's ~123s wall time running single-file, serial.
// Nothing about the corpus itself changed in that move.
import fc from "fast-check";
import { pid, text, marker, liveLength, type Run, type RunStore } from "@zettel/model";
import { type SpliceSpec } from "./conformance.js";

// A random base run-list: alternating paragraph markers and short text runs, ids
// allocated from agent "base". May be empty — the harness must handle that too.
export const arbBaseRuns: fc.Arbitrary<Run[]> = fc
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

export const arbSpliceSpec: fc.Arbitrary<SpliceSpec> = fc.record({
  at: fc.integer({ min: 0, max: 40 }),
  del: fc.integer({ min: 0, max: 5 }),
  insText: fc.stringMatching(/^[A-Z]{0,4}$/),
  reviveCount: fc.nat({ max: 3 }), // Task 6: occasionally resurrect tombstoned ids (non-monotone liveness)
});

export const arbSpecs = fc.array(arbSpliceSpec, { minLength: 0, maxLength: 15 });

// A LARGE base — long text runs with markers scattered through — so the SumTree
// reaches shapes the small generator never does: with LEAF_TARGET=64 a base of
// hundreds→thousands of positions forces multi-child internal nodes (>3 leaves) and
// often depth-3 / FANOUT-grouped trees (>2048 positions → >32 leaves). checkStep
// cross-checks positionIdAt/blockAt at EVERY live offset, so this drives the summary
// descent (the M1 headline code) against the oracle across the whole deep tree — the
// small generator tops out at ~2 leaves and never exercises it. See M1 review.
export const arbBigBaseRuns: fc.Arbitrary<Run[]> = fc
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
export const arbBigSpecs = fc.array(
  fc.record({ at: fc.integer({ min: 0, max: 5000 }), del: fc.integer({ min: 0, max: 12 }), insText: fc.stringMatching(/^[A-Z]{0,8}$/), reviveCount: fc.nat({ max: 4 }) }),
  { minLength: 0, maxLength: 20 },
);

// ── Hard-shape splice generators (design spec Findings 1 & 4) ──────────────────
//
// The random `arbBigSpecs` corpus above lands wherever `at` happens to fall — it
// rarely, if ever, hits an EXACT chunk seam or a range that spans a precise number
// of leaves. Piece 1's hardest code (a persistent path-copy edit) is exactly the
// boundary cases: seam re-canonicalization on insert, multi-leaf range delete +
// rebalance. These shapes target real seams by reading them straight off a built
// SumTree's `[...store.chunks()]` live offsets, so they land on/across leaf
// boundaries by construction rather than by chance.
//
// All of these PASS today: rebuild-first's `applySplice` always recompresses the
// WHOLE run list globally (spliceRuns → buildTree), so it is already bit-identical
// to arrayStore for every one of these shapes — chunk boundaries are an internal
// packing detail, never observable. They exist here so the SAME shapes are already
// in the corpus (and proven green against the oracle) before Tasks 2-4 swap in
// path-copy, whose seam/range code these shapes are specifically built to exercise.

// { id, live-offset [lo, hi) } per chunk of a built SumTree — mirrors the
// `chunkBounds` helper in projection-differential.test.ts (duplicated rather than
// shared: that helper reads a `Doc`, this one reads a bare `RunStore` straight from
// `sumTree(base)`, before any Doc/markOps wrapping).
export const chunkLiveBounds = (store: RunStore): { id: string; lo: number; hi: number }[] => {
  let lo = 0;
  const out: { id: string; lo: number; hi: number }[] = [];
  for (const c of store.chunks()) {
    const live = c.runs.reduce((n, r) => n + liveLength(r), 0);
    out.push({ id: c.id, lo, hi: lo + live });
    lo += live;
  }
  return out;
};
