// The differential harness (M1 Task 3): validates that a RunStore backend is
// bit-identical to the ArrayStore oracle. Task 4 wires the real SumTree backend as
// storeB — arrayStore vs sumTree must be bit-identical over random op sequences.
import { test, expect } from "vitest";
import fc from "fast-check";
import {
  arrayStore, sumTree, pid, text, marker, island, materialize, applyOp, spliceAt, liveLength, hashKeyForTest,
  debugLiveIslandLeafVisits, debugResetLiveIslandLeafVisits, deserialize, serialize,
  type Doc, type IslandRun, type PositionId, type Run, type RunStore, type IdMap,
} from "@zettel/model";
import { project } from "@zettel/projection";
import { differential, makeDoc, specToOp, stableStringify, type SpliceSpec, type StoreFactory } from "./conformance.js";
import { buildAgedRecord } from "./aged-record.js";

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
  reviveCount: fc.nat({ max: 3 }), // Task 6: occasionally resurrect tombstoned ids (non-monotone liveness)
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
  fc.record({ at: fc.integer({ min: 0, max: 5000 }), del: fc.integer({ min: 0, max: 12 }), insText: fc.stringMatching(/^[A-Z]{0,8}$/), reviveCount: fc.nat({ max: 4 }) }),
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
const chunkLiveBounds = (store: RunStore): { id: string; lo: number; hi: number }[] => {
  let lo = 0;
  const out: { id: string; lo: number; hi: number }[] = [];
  for (const c of store.chunks()) {
    const live = c.runs.reduce((n, r) => n + liveLength(r), 0);
    out.push({ id: c.id, lo, hi: lo + live });
    lo += live;
  }
  return out;
};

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

test("hard-shape: delete-across-leaves removes a range spanning exactly two leaves (bit-identical)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, (base) => {
      const bounds = chunkLiveBounds(sumTree(base));
      fc.pre(bounds.length >= 2);
      const first = bounds.find((b) => b.hi > b.lo);
      fc.pre(first !== undefined);
      const i = bounds.indexOf(first!);
      fc.pre(i + 1 < bounds.length);
      const at = Math.max(first!.lo, first!.hi - 1); // last live position of leaf i...
      const del = bounds[i + 1]!.lo - at + 1; // ...deleted range crosses 1 position into leaf i+1
      differential(arrayStore, sumTree, base, [{ at, del, insText: "" }]);
    }),
    { numRuns: 100 },
  );
});

test("hard-shape: delete-spanning->=3-leaves removes a range crossing three leaf boundaries (bit-identical)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, (base) => {
      const bounds = chunkLiveBounds(sumTree(base));
      fc.pre(bounds.length >= 3);
      const first = bounds.find((b, idx) => b.hi > b.lo && idx + 2 < bounds.length);
      fc.pre(first !== undefined);
      const i = bounds.indexOf(first!);
      const at = Math.max(first!.lo, first!.hi - 1); // last live position of leaf i...
      const del = bounds[i + 2]!.lo - at + 1; // ...deleted range crosses fully through leaf i+1 into leaf i+2
      differential(arrayStore, sumTree, base, [{ at, del, insText: "" }]);
    }),
    { numRuns: 100 },
  );
});

test("hard-shape: insert-causing-split overflows a leaf past LEAF_TARGET (bit-identical)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, (base) => {
      const before = chunkLiveBounds(sumTree(base));
      fc.pre(before.length >= 1);
      const at = before[0]!.lo; // the very first leaf — content lands inside it
      // 100 chars comfortably exceeds sumtree.ts's private LEAF_TARGET=64, so this
      // insert cannot fit in the leaf it lands in without splitting on rebuild.
      const insText = "X".repeat(100);
      differential(arrayStore, sumTree, base, [{ at, del: 0, insText }]);
    }),
    { numRuns: 100 },
  );
});

// Non-vacuity proof for insert-causing-split, on a HAND-BUILT fixture rather than
// the property's random base: rebuild-first re-chunks the WHOLE document on every
// edit (a global re-flow), so "does the leaf count increase" is not a safe general
// property of the random corpus above (whole-document slack can absorb an insert
// without growing the count) — but it IS true for THIS specific shape: a single
// leaf already exactly at LEAF_TARGET, with nothing else in the doc to reflow into.
test("hard-shape: insert-causing-split genuinely forces a split (deterministic non-vacuity proof)", () => {
  const oneFullLeaf = [text(pid("base", 0), "x".repeat(64))]; // exactly LEAF_TARGET, one leaf, no slack anywhere
  let d = makeDoc(oneFullLeaf, sumTree);
  expect(chunkLiveBounds(d.store).length).toBe(1);
  d = applyOp(d, spliceAt(d, 10, 0, [text(pid("ins", 0), "X".repeat(100))]));
  expect(chunkLiveBounds(d.store).length).toBeGreaterThan(1); // genuinely split
});

// COMBINED shape (whole-branch review recommendation): a single splice that BOTH
// deletes across ≥2 leaves AND inserts overflow-causing content — exercising
// tryFastRangeDelete's buildLeafReplacement split branch (range delete + content-leaf
// split in one op). The random corpus hits this stochastically; this is a deterministic
// regression pinning it, bit-identical to the arrayStore oracle.
test("hard-shape: COMBINED range-delete-across-leaves + overflow-causing insert in one splice (bit-identical)", () => {
  const base = [text(pid("base", 0), "x".repeat(256))]; // 256/LEAF_TARGET(64) => 4 leaves
  const bounds = chunkLiveBounds(sumTree(base));
  expect(bounds.length).toBeGreaterThanOrEqual(3); // genuinely multi-leaf (non-vacuity)
  // delete [50,150) spans leaf0→leaf1→into leaf2 (≥2 boundaries); insert 80 chars (>64) at 50 overflows → split
  differential(arrayStore, sumTree, base, [{ at: 50, del: 100, insText: "Z".repeat(80) }]);
  // and the delete-into-tombstones variant on an already-tombstoned doc (delete then combined)
  differential(arrayStore, sumTree, base, [
    { at: 200, del: 30, insText: "" },                 // tombstone a later range first
    { at: 40, del: 90, insText: "W".repeat(75) },       // then a combined range-delete + overflow split
  ]);
});

test("hard-shape: sumtree-revive undo of a multi-leaf range delete is bit-identical", () => {
  const base: Run[] = [];
  for (let i = 0; i < 3_000; i++) base.push(marker(pid("base", i), "paragraph"));
  expect(chunkLiveBounds(sumTree(base)).length).toBeGreaterThan(10);

  differential(arrayStore, sumTree, base, [
    { at: 900, del: 1_200, insText: "" },
    { at: 0, del: 0, insText: "", reviveCount: 1_200 },
  ]);
});

// Task 3's Low finding, closed: a single insert whose content alone is >128
// atoms (well past 2×LEAF_TARGET) forces splitBalanced's 3+-piece branch, which
// the earlier insert-causing-split property (100 chars, 2-piece regime) never
// reached. Large enough (on a doc with a 32-leaf, zero-slack root — see the
// sumtree.test.ts unit test alongside this one) to also push a single leaf's
// split fan-out past 2×FANOUT children, which used to break
// rebuildAndSplit's parent-overflow split (a fixed 2-way cut, so BOTH halves
// could still exceed FANOUT) — fixed to pack into ceil(len/FANOUT) balanced
// groups, mirroring buildTree's own packing.
test("hard-shape: large single paste (>128 atoms) overflows a leaf into 3+ pieces (bit-identical)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, (base) => {
      const before = chunkLiveBounds(sumTree(base));
      fc.pre(before.length >= 1);
      const at = before[0]!.lo;
      const insText = "X".repeat(300); // >> 2*LEAF_TARGET(64) -> forces splitBalanced's >=3-piece branch
      differential(arrayStore, sumTree, base, [{ at, del: 0, insText }]);
    }),
    { numRuns: 60 },
  );
});

test("hard-shape: delete-causing-merge empties a whole leaf, forcing neighbors to re-pack (bit-identical)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, (base) => {
      const before = chunkLiveBounds(sumTree(base));
      const target = before.find((b) => b.hi > b.lo);
      fc.pre(target !== undefined);
      const at = target!.lo;
      const del = target!.hi - target!.lo; // annihilate this leaf's entire live content
      differential(arrayStore, sumTree, base, [{ at, del, insText: "" }]);
    }),
    { numRuns: 100 },
  );
});

// Non-vacuity proof for delete-causing-merge, on a hand-built fixture — with a
// finding worth naming explicitly: `chunkRuns` packs leaves by FULL length
// ("target full positions (tombstones incl.) per leaf", sumtree.ts) precisely so
// leaf shape doesn't fluctuate with tombstone density. That means, TODAY, a
// delete-only splice can never change the CHUNK COUNT under rebuild-first — total
// full length is monotonically non-decreasing over a doc's lifetime (deletes
// tombstone, never shrink runLength), so leaf count is a pure function of it.
// "Merge" in the underflow-triggers-a-rebalance sense this shape names doesn't
// exist yet — that's new code path-copy adds (design spec, Piece 1's split/merge
// policy). The honest non-vacuity proof available today is narrower but still
// real: the targeted leaf's LIVE span genuinely collapses to zero-width, which is
// exactly the pre-condition path-copy's underflow/merge logic will later key off.
test("hard-shape: delete-causing-merge genuinely empties a target leaf's live span (deterministic non-vacuity proof)", () => {
  const twoFullLeaves = [text(pid("base", 0), "x".repeat(64)), text(pid("base", 64), "y".repeat(64))];
  let d = makeDoc(twoFullLeaves, sumTree);
  const before = chunkLiveBounds(d.store);
  expect(before.length).toBe(2);
  d = applyOp(d, spliceAt(d, 0, 64, undefined, undefined, undefined, pid("del", 0))); // annihilate the entire first leaf's live content
  const after = chunkLiveBounds(d.store);
  expect(after.length).toBe(2); // chunk count unaffected — full length (tombstones incl.) is unchanged by a delete
  expect(after[0]!.lo).toBe(after[0]!.hi); // ...but the targeted leaf's live span genuinely collapsed to zero-width
});

// Full FULL-space id enumeration for a run list, tagged with liveness — used below
// to sample live/tombstoned/cross-agent ids for the id-space immutability check.
// (Deleted runs are RETAINED in `runs()` with `.deleted === true`, not removed —
// see array-store.ts/sumtree.ts — so this single walk covers both live and
// tombstoned ids without needing to track deletes as the op sequence applies.)
const idSpaceOf = (runs: readonly Run[]): { id: PositionId; deleted: boolean }[] => {
  const out: { id: PositionId; deleted: boolean }[] = [];
  for (const r of runs) {
    if (r.kind === "text") {
      for (let i = 0; i < r.text.length; i++) {
        out.push({ id: pid(r.startId.agent, r.startId.counter + i), deleted: r.deleted === true });
      }
    } else {
      out.push({ id: r.id, deleted: r.deleted === true });
    }
  }
  return out;
};

// Pick up to `n` entries spread evenly across `arr` (not just a prefix) — a cheap
// way to get variety out of a deterministic sample.
const spreadSample = <T,>(arr: readonly T[], n: number): T[] => {
  if (arr.length <= n) return [...arr];
  const out: T[] = [];
  for (let j = 0; j < n; j++) out.push(arr[Math.floor((j * arr.length) / n)]!);
  return out;
};

// [Finding 2, design spec] Structural sharing hides old-version corruption: the
// differential harness above only ever checks the CURRENT doc, so an accidental
// mutation of a shared node (breaking path-copy's immutability) would silently
// corrupt an OLDER version and go undetected. This property instead retains a
// version-k Doc mid-sequence, keeps advancing a SEPARATE reference through every
// remaining op, and re-verifies the retained snapshot still materializes/projects
// exactly as it did at capture time. It passes trivially today (rebuild-first
// shares nothing — no later edit could possibly reach an earlier Doc's nodes) and
// MUST stay green once Piece 1's path-copy introduces sharing: a later edit that
// mutates a node the version-k doc shares (instead of copying it) would flip this
// property red. This is the acceptance gate that structural sharing is truly
// persistent (design spec exit criterion 4).
test("immutability: a retained old version is never mutated by later edits", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, arbBigSpecs.filter((s) => s.length >= 4), (base, specs) => {
      const k = Math.floor(specs.length / 2);
      let d = makeDoc(base, sumTree);
      let plan = makeDoc(base, arrayStore); // op-generation oracle, never under test
      let kept: Doc | null = null;
      let keptSnap: { m: string; t: string } | null = null;
      let keptIdSnap: { id: PositionId; off: number | null; del: boolean }[] | null = null;
      // Plain for-loop (not `specs.forEach`): the current TS toolchain narrows a
      // `let` reassigned inside a forEach callback to `never` at the post-loop use
      // site (a closure-narrowing quirk, reproduced in isolation), which a
      // same-scope for-loop does not trigger.
      for (let i = 0; i < specs.length; i++) {
        const spec = specs[i]!;
        const op = specToOp(plan, spec, i);
        plan = applyOp(plan, op);
        d = applyOp(d, op);
        if (i === k) {
          kept = d;
          keptSnap = { m: materialize(d), t: stableStringify(project(d)) };
          // ID-SPACE sample: neither `materialize` nor `project` ever reads
          // `idIndex` (Finding 2's own scope), so a HAMT node mutated in place by a
          // LATER edit could corrupt `offsetOf`/`isDeleted` on this retained
          // version without the snapshot above ever noticing. Sample ~8 ids
          // spanning live / tombstoned / cross-agent (base uses agent "base";
          // inserts use "ins0", "ins1", ... — see specToOp) and snapshot their
          // id-space reads too, to be re-verified after all later edits below.
          const entries = idSpaceOf([...d.store.runs()]);
          const liveIds = entries.filter((e) => !e.deleted).map((e) => e.id);
          const deadIds = entries.filter((e) => e.deleted).map((e) => e.id);
          const crossAgentIds = entries.filter((e) => e.id.agent !== "base").map((e) => e.id);
          const sampleIds = [
            ...spreadSample(liveIds, 3),
            ...spreadSample(deadIds, 3),
            ...spreadSample(crossAgentIds, 3),
          ];
          keptIdSnap = sampleIds.map((id) => ({ id, off: d.store.offsetOf(id), del: d.store.isDeleted(id) }));
        }
      }
      // After ALL later edits, the captured version-k Doc must still project/materialize as it did at k.
      if (kept && keptSnap) {
        expect(materialize(kept)).toBe(keptSnap.m);
        expect(stableStringify(project(kept))).toBe(keptSnap.t);
      }
      // ...and its ID-SPACE reads (offsetOf/isDeleted) must be unchanged too — the
      // property materialize/project alone are blind to (see comment above).
      if (kept && keptIdSnap) {
        for (const s of keptIdSnap) {
          expect(kept.store.offsetOf(s.id)).toBe(s.off);
          expect(kept.store.isDeleted(s.id)).toBe(s.del);
        }
      }
    }),
    { numRuns: 200 },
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

test("liveIslands agrees with the ArrayStore oracle across delete and revive", () => {
  differential(
    arrayStore,
    sumTree,
    [marker(pid("base", 0), "paragraph"), island(pid("base", 1), "figure"), text(pid("base", 2), "x")],
    [
      { at: 1, del: 1, insText: "" },
      { at: 0, del: 0, insText: "", reviveCount: 1 },
    ],
  );
});

const islandFingerprint = (store: RunStore): string => stableStringify(
  [...store.liveIslands()].map((run) => ({ id: run.id, islandType: run.islandType })),
);

const islandRunsOracle = (store: RunStore): string => stableStringify(
  [...store.runs()]
    .filter((run): run is IslandRun => run.kind === "island" && run.deleted !== true)
    .map((run) => ({ id: run.id, islandType: run.islandType })),
);

const expectIslandParity = (oracle: RunStore, tree: RunStore): void => {
  expect(islandFingerprint(oracle)).toBe(islandRunsOracle(oracle));
  expect(islandFingerprint(tree)).toBe(islandRunsOracle(tree));
  expect(islandFingerprint(tree)).toBe(islandFingerprint(oracle));
};

const expectTreeIslandCost = (tree: RunStore, expected: string, leafVisits: number): void => {
  debugResetLiveIslandLeafVisits();
  expect(islandFingerprint(tree)).toBe(expected);
  expect(debugLiveIslandLeafVisits()).toBe(leafVisits);
};

test("liveIslands agrees through a tombstoned parent and the resulting shadow container", () => {
  const parent = pid("shadow", 0);
  const islandId = pid("shadow-island", 0);
  const base: Run[] = [
    marker(parent, "ordered-list"),
    marker(pid("shadow", 1), "list-item", {}, parent),
    island(islandId, "figure"),
  ];
  const del: SpliceSpec = { at: 0, del: 1, insText: "" };
  const reviveParent: SpliceSpec = { at: 0, del: 0, insText: "", reviveCount: 1 };

  const plan = makeDoc(base, arrayStore);
  const damaged = applyOp(makeDoc(base, sumTree), specToOp(plan, del, 0));
  const shadow = project(damaged).children[0];
  expect(shadow?.kind).toBe("shadow");
  expect(shadow?.children[0]?.inline.find((node) => node.kind === "island"))
    .toMatchObject({ kind: "island", id: islandId });

  differential(arrayStore, sumTree, base, [del, reviveParent]);
});

test("liveIslands refolds an aged split tree across sole-island delete, revive, and reload", () => {
  const baseRuns = [...buildAgedRecord(512).store.runs()];
  const islandId = pid("ratchet-island", 0);
  const inserted = island(islandId, "figure");
  const insertionPoint = pid("aged", 256 * 64 + 31);
  let oracle = arrayStore(baseRuns);
  let tree = sumTree(baseRuns);
  const chunksBefore = [...tree.chunks()].length;

  oracle = oracle.applySplice([], [], undefined, insertionPoint, [inserted]);
  tree = tree.applySplice([], [], undefined, insertionPoint, [inserted]);
  expect([...tree.chunks()].length).toBe(chunksBefore + 1); // insertion split one full aged leaf
  expectIslandParity(oracle, tree);
  const oneIsland = islandFingerprint(oracle);
  expectTreeIslandCost(tree, oneIsland, 1);

  oracle = oracle.applySplice([islandId], [], pid("ratchet-liveness", 0), "doc-start", []);
  tree = tree.applySplice([islandId], [], pid("ratchet-liveness", 0), "doc-start", []);
  expectIslandParity(oracle, tree);
  expectTreeIslandCost(tree, "[]", 0); // stale-positive ancestors would enter a leaf here

  oracle = oracle.applySplice([], [islandId], pid("ratchet-liveness", 1), "doc-start", []);
  tree = tree.applySplice([], [islandId], pid("ratchet-liveness", 1), "doc-start", []);
  expectIslandParity(oracle, tree);
  expectTreeIslandCost(tree, oneIsland, 1);

  const reloaded = deserialize(serialize({ store: tree, markOps: [], unplaced: new Map() }));
  expect(islandFingerprint(reloaded.store)).toBe(oneIsland);
  expectTreeIslandCost(reloaded.store, oneIsland, 1);
});

test("liveIslands refolds aged ancestors when replaceRun changes the island count", () => {
  const baseRuns = [...buildAgedRecord(512).store.runs()];
  const id = pid("aged", 256 * 64); // an existing marker in the middle of the aged tree
  let oracle = arrayStore(baseRuns);
  let tree = sumTree(baseRuns);

  oracle = oracle.replaceRun(id, island(id, "figure"));
  tree = tree.replaceRun(id, island(id, "figure"));
  expectIslandParity(oracle, tree);
  expectTreeIslandCost(tree, islandFingerprint(oracle), 1);

  oracle = oracle.replaceRun(id, marker(id, "paragraph"));
  tree = tree.replaceRun(id, marker(id, "paragraph"));
  expectIslandParity(oracle, tree);
  expectTreeIslandCost(tree, "[]", 0);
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
    applySplice: (deleteIds, reviveIds, livenessId, after, content) =>
      brokenOffsetStore([...real.applySplice(deleteIds, reviveIds, livenessId, after, content).runs()]),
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

// ── Task 5: replaceRun differential coverage ────────────────────────────────
//
// replaceRun is NOT an Op — it's a direct `RunStore` method (Task 6's island content
// updates bypass the Op/applySplice path entirely for exactly this reason: locality),
// so it isn't covered by `differential()` above, which only drives Op sequences
// through `applySplice`. This property instead builds a LARGE base (big text runs +
// markers, forcing SumTree multi-leaf/multi-level shapes — same generator shape as
// `arbBigBaseRuns`) with an island run spliced in at a random position, calls
// `store.replaceRun` directly against BOTH an arrayStore- and a sumTree-backed Doc
// with an updated island (same id, different props), and asserts materialize/project/
// every id's offsetOf stay bit-identical — plus that the pre-replaceRun store is
// never mutated (structural-sharing immutability, mirroring the applySplice
// retained-version property above).
const idsOfRuns = (runs: readonly Run[]): PositionId[] => {
  const out: PositionId[] = [];
  for (const r of runs) {
    if (r.kind === "text") for (let i = 0; i < r.text.length; i++) out.push(pid(r.startId.agent, r.startId.counter + i));
    else out.push(r.id);
  }
  return out;
};

const arbReplaceRunBase: fc.Arbitrary<{ base: Run[]; islandId: PositionId }> = fc
  .array(fc.record({ isMarker: fc.boolean(), s: fc.stringMatching(/^[a-z]{20,120}$/) }), { minLength: 4, maxLength: 20 })
  .chain((parts) => fc.record({ parts: fc.constant(parts), islandIdx: fc.integer({ min: 0, max: parts.length }) }))
  .map(({ parts, islandIdx }) => {
    const islandId = pid("isl", 0);
    const runs: Run[] = [];
    let c = 0;
    parts.forEach((p, i) => {
      if (i === islandIdx) runs.push(island(islandId, "widget", { rows: 1 })); // NOT "table" — segment.ts special-cases that islandType and expects TableProps (rowIds/colIds), which this generic props shape doesn't provide
      if (p.isMarker) runs.push(marker(pid("base", c++), "paragraph"));
      else { runs.push(text(pid("base", c), p.s)); c += p.s.length; }
    });
    if (islandIdx === parts.length) runs.push(island(islandId, "widget", { rows: 1 }));
    return { base: runs, islandId };
  });

test("replaceRun (Task 5): direct RunStore method is bit-identical between arrayStore and sumTree, and never mutates the old store", () => {
  fc.assert(
    fc.property(arbReplaceRunBase, fc.integer({ min: 0, max: 99 }), ({ base, islandId }, newRows) => {
      const docA = makeDoc(base, arrayStore);
      const docB = makeDoc(base, sumTree);
      const updated = island(islandId, "widget", { rows: newRows });

      const storeA2 = docA.store.replaceRun(islandId, updated);
      const storeB2 = docB.store.replaceRun(islandId, updated);
      const docA2: Doc = { store: storeA2, markOps: docA.markOps, unplaced: docA.unplaced };
      const docB2: Doc = { store: storeB2, markOps: docB.markOps, unplaced: docB.unplaced };

      const mA = materialize(docA2), mB = materialize(docB2);
      if (mA !== mB) throw new Error(`replaceRun materialize mismatch\n  A=${mA}\n  B=${mB}`);

      const pA = stableStringify(project(docA2)), pB = stableStringify(project(docB2));
      if (pA !== pB) throw new Error(`replaceRun project mismatch\n  A=${pA}\n  B=${pB}`);

      expect(storeA2.liveLength()).toBe(storeB2.liveLength());
      expect(storeA2.fullLength()).toBe(storeB2.fullLength());

      for (const id of idsOfRuns(base)) {
        expect(storeA2.offsetOf(id)).toBe(storeB2.offsetOf(id));
        expect(storeA2.isDeleted(id)).toBe(storeB2.isDeleted(id));
      }

      // immutability: the pre-replaceRun stores are untouched by either backend
      expect(stableStringify([...docA.store.runs()])).toBe(stableStringify(base));
      expect(stableStringify([...docB.store.runs()])).toBe(stableStringify(base));
    }),
    { numRuns: 300 },
  );
});

test("replaceRun (Task 5): throws a clear error on both backends for id-not-found / text-run / id-mismatch", () => {
  const islandId = pid("isl", 0);
  const base: Run[] = [text(pid("base", 0), "hello"), island(islandId, "widget", { rows: 1 })];
  for (const factory of [arrayStore, sumTree] as const) {
    const store = factory(base);
    expect(() => store.replaceRun(pid("nope", 0), island(pid("nope", 0), "widget", {}))).toThrow();
    expect(() => store.replaceRun(pid("base", 0), island(pid("base", 0), "widget", {}))).toThrow(/text run/);
    expect(() => store.replaceRun(islandId, island(pid("other", 0), "widget", {}))).toThrow();
  }
});

// ── M2 Task 2: id-hamt.ts broken-backend non-vacuity proof ─────────────────
//
// id-hamt.ts (the persistent HAMT that Task 3 wires in as the sum-tree's
// idIndex) claims path-copy: `set` never mutates an existing node, only copies
// the nodes on the root→leaf path and shares every other subtree by reference.
// id-hamt.test.ts's persistence tests (and this file's own "immutability: a
// retained old version is never mutated by later edits" property above, once
// Task 3 lands) only prove the REAL implementation satisfies that — they say
// nothing about whether the check itself would catch a genuinely broken one.
//
// This test builds a deliberately broken map with the same bitmap+children
// shape as a HAMT node, but whose `set` MUTATES the shared node's `children`
// array in place and hands back a wrapper that still points at that same
// (now-mutated) node, instead of copying it. It proves that doing so violates
// persistence: an OLD snapshot's `get` for a key changes after a LATER,
// unrelated `set` — i.e. the exact failure the persistence property exists to
// catch WOULD fire against this backend. Without this, "the real HAMT happens to
// pass id-hamt.test.ts" would be indistinguishable from "id-hamt.test.ts never
// actually exercises persistence at all."
interface BrokenHamtNode {
  readonly bitmap: number;
  readonly children: (readonly [string, number] | undefined)[];
}

// Reuses id-hamt.ts's own hash (exported for exactly this kind of test) purely
// for a realistic slot assignment — the bug under test is the mutation, not the
// hashing.
const brokenSlot = (key: string): number => hashKeyForTest(key) % 8;

const makeBrokenIdMap = (node: BrokenHamtNode): IdMap<number> => ({
  get: (key) => {
    const slot = node.children[brokenSlot(key)];
    return slot && slot[0] === key ? slot[1] : undefined;
  },
  set: (key, v) => {
    // BUG (deliberate): a correct path-copy `set` would build a NEW node (and a
    // new `children` array) here, leaving `node` and every existing snapshot
    // pointing at it untouched. This mutates the shared array in place instead.
    node.children[brokenSlot(key)] = [key, v];
    return makeBrokenIdMap(node); // wraps the SAME (now-mutated) node — no copy
  },
  // Folds through the same broken `set`, so the batched write is broken in exactly
  // the same way — the proof is about the mutation, and batching must not become an
  // accidental escape hatch from it.
  setAll: (entries) => {
    let m: IdMap<number> = makeBrokenIdMap(node);
    for (const [k, v] of entries) m = m.set(k, v);
    return m;
  },
});

test("broken-backend non-vacuity proof: an in-place-mutating IdMap fails the persistence invariant", () => {
  const empty = makeBrokenIdMap({ bitmap: 0, children: new Array(8).fill(undefined) });
  const snapshotOld = empty.set("k", 1);
  expect(snapshotOld.get("k")).toBe(1);

  // A later `set`, unrelated from the old snapshot's point of view — a correct
  // persistent HAMT would leave `snapshotOld` completely unaffected.
  const snapshotNew = snapshotOld.set("k", 2);
  expect(snapshotNew.get("k")).toBe(2);

  // THE BUG surfaces here: because `set` mutated the shared node instead of
  // copying it, the OLD snapshot's `get` picked up the later write too — this is
  // exactly what id-hamt.test.ts's persistence tests (and the sum-tree's
  // "retained old version" property) are built to catch. Assert it explicitly:
  // the persistence invariant genuinely fails for this backend.
  expect(snapshotOld.get("k")).not.toBe(1); // it should have stayed 1 — it didn't
  expect(snapshotOld.get("k")).toBe(2); // it silently absorbed the later set
});
