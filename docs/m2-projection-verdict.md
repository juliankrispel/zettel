# M2 projection verdict — incremental projector (Tasks 6–11)

- **Status:** Written for human sign-off (Julian) — the M2 exit deliverable (Task 11).
- **Date:** 2026-07-19
- **Scope:** `projector()` (`packages/projection/src/projector.ts`) — the stateful, per-chunk-memoized
  wrapper around the pure `project(doc)` oracle. Measured against a SumTree-backed `Doc` via
  `packages/fuzz/src/bench/projection-bench.ts` (`pnpm bench:projection`, node v22, gc exposed,
  `--max-old-space-size=8192`). Every number below is from an actual run.
- **Charter:** M2's charter is *projection* incrementality — "re-projecting a keystroke touches
  O(changed), not O(doc)."

## Overall verdict — honest, mixed

**The approach is proven and the common-case win is large, but the stated latency bar is NOT met at
either size, for TWO distinct reasons — one in the store, one in the projector itself:**

1. **Store (ADR 009):** SumTree re-versions downstream leaves on any leaf split/merge (and on every
   front-of-doc edit), so the *dirty set* is unbounded for ~6% of keystrokes → this dominates p95/p99
   at 100k and is catastrophic at 1M (a front edit rebuilds the whole doc: p99 = **86 s** at 1M).
2. **Projector (residual, this milestone's own gap):** even for a *typical* single-chunk edit, the
   per-keystroke **floor** is `buildMarkIndex + assembleForest`, both of which still scale with doc
   size — **2.5 ms @100k → 27 ms @1M**. So the 1M bar (< 8 ms) is missed even when the dirty set *is*
   bounded. This is projection work M2 did not finish, not a store problem.

M2's kill-risk question ("*can* projection be made incremental + correct?") is answered **yes** — the
machinery is bit-identical to the oracle and the p50 at 100k fell 32.5 ms → 2.8 ms. But "incremental"
here still carries an O(blocks + marks) floor, so the falsifiable latency bar is a **documented miss**,
not a pass. Below is exactly where the time goes and what each remaining cost is.

---

## 1. The bar, and whether it's met

Bar: **p95 < 2 ms @100k, < 8 ms @1M**, measured as `project(doc)` wall time per keystroke on a mixed op
stream (insert/delete/mark-toggle/turnInto; mark-toggle ranges mostly small, occasional wide).

| N=100k (2000 iters) | value | bar | verdict |
|---|---:|---:|---|
| p50 | 2.83 ms | — | ~typical keystroke |
| **p95** | **34.63 ms** | < 2 ms | **MISS** (store cascade, §4) |
| p99 | 850.85 ms | — | tail (store cascade / front edit) |

| N=1M (100 iters, projection cost only — see §3) | value | bar | verdict |
|---|---:|---:|---|
| **p50** | **29.42 ms** | — | **already > 8 ms** (projector floor, §2) |
| **p95** | **237.16 ms** | < 8 ms | **MISS** (floor + store cascade) |
| p99 | 85 927 ms | — | front edit = whole-doc rebuild (§4) |

At 100k the **typical** keystroke (p50 2.8 ms) is close to the bar; p95/p99 miss because of the store
cascade (§4). At 1M even the typical keystroke (p50 29 ms) misses, because the projector's fixed floor
scales with doc size (§2).

---

## 2. The projector's residual floor — O(blocks + marks), 2.5 ms → 27 ms

The per-phase breakdown (means over the run; note the *rebuild* phase mean is inflated by the cascade
tail — the **floor** a typical keystroke pays is `buildMarkIndex + dirty-detect + assembleForest`):

| phase | @100k mean | @1M mean | scales as |
|---|---:|---:|---|
| buildMarkIndex (incremental mark index) | 0.91 ms | 10.16 ms | ~O(marks re-resolved past the edit's lower bound) |
| dirty-detect (delta) | 0.22 ms | 2.41 ms | O(chunks) version diff |
| assembleForest (forest *structure* rebuild) | 1.36 ms | 14.66 ms | O(blocks) |
| **floor subtotal (typical keystroke)** | **~2.5 ms** | **~27 ms** | **O(blocks + marks)** |
| dirty-chunk rebuild (mean, tail-inflated) | 28.0 ms | 2312 ms | O(dirty set) — see §4 |

**Two projection-side residuals, both O(doc), neither eliminated by Tasks 8–10:**

- **`assembleForest` still rebuilds the forest *structure* every keystroke** (O(blocks): 1.36 ms@100k →
  14.66 ms@1M). Task 10 made the per-block *inline* incremental (cached + only dirty blocks
  re-assembled), but the block **tree** — grouping blocks, parent-correction, `finalize` — is still
  rebuilt over all blocks each call. Making it O(changed blocks) needs an incremental forest (cache the
  `ProjTree` and patch only changed subtrees).
- **The incremental mark index re-resolves O(marks-past-the-edit) boundaries** (0.91 ms@100k →
  10.16 ms@1M). Task 9's lower-bound reuse is correct but its bound is the *edit position*, so a
  mid/front edit re-resolves a large fraction of marks. Making it O(marks-overlapping-the-dirty-set)
  needs a position-indexed mark structure, not a re-resolve-the-tail scan.

These are the honest "what's left in projection" — additional incremental mechanisms, not a store
problem. They are why 1M misses the bar even when the dirty set is small.

### Before → after @100k (the win is real, on the common case)

Same benchmark shape across rows; sources `.superpowers/sdd/task-{6,8,9,10}-report.md` + this run.

| Stage | p50 | buildMarkIndex | dirty-detect | rebuild (mean) | assembleForest |
|---|---:|---:|---:|---:|---:|
| Task 6 tracer (fingerprint + full rebuilds) | 32.5 ms | 3.5 | 12.4 (fingerprint) | 14.7 | 8.6 |
| Task 8 delta-driven dirtying | 12.2 ms | 3.06 | 0.18 | 13.9 | 8.60 |
| Task 9 + incremental mark index | 10.6 ms | 0.59 | 0.17 | 12.5 | 9.34 |
| Task 10 + block-incremental assembly | 2.47 ms | 0.61 | 0.25 | 12.8 | 1.25 |
| **Task 11 final** | **2.83 ms** | 0.91 | 0.22 | 28.0 | 1.36 |

**p50 32.5 ms → 2.83 ms @100k (~11×).** The three O(positions) hot paths (per-chunk fingerprint, full
mark-index rebuild, full assembleForest inline) are gone; what remains is the O(blocks + marks) floor
above plus the store-driven rebuild tail below.

---

## 3. `applySplice` — a separate, pre-existing O(n) cost (not in the numbers above)

The numbers above are `project(doc)` time only. They exclude `Doc.store.applySplice` (the edit itself),
which per the [M1 verdict](m1-store-verdict.md) is rebuild-first, O(n):

| size | applySplice (SumTree) |
|---|---:|
| 100k | 26.56 ms |
| 1M | 432.45 ms |

So **end-to-end keystroke latency = applySplice + project**; even a perfect O(1) projector costs ≥ 430 ms
per keystroke at 1M from the edit alone. M1-deferred (rider 2), and the primary reason ADR 009 exists.

---

## 4. Recompute distribution + the tails (named, not buried)

Recompute histogram, `projector().recomputes()` per keystroke @100k (2000 iters): **1344 (67.2%) dirty
1 chunk, 300 (15.0%) dirty 2, 236 (11.8%) dirty 3** — i.e. **~94% of keystrokes dirty ≤ 3 chunks**
(chunk-id stability holds). The remaining ~6% form a long tail from 12 up to **2043 chunks** (the whole
doc). That 6% is what wrecks p95/p99.

| category @100k | n | mean | max | mean recomputes | max recomputes |
|---|---:|---:|---:|---:|---:|
| front-of-doc edits (insert@0/delete@0) | 62 | 33.05 ms | 1119 ms | 66.4 | 2043 |
| everything else | 1938 | 31.20 ms | 1142 ms | 55.8 | 2039 |
| wide mark toggles (inherent O(range)) | 16 | 20.05 ms | 35.4 ms | 37.9 | 73 |

| category @1M | n | mean | max | mean recomputes | max recomputes |
|---|---:|---:|---:|---:|---:|
| front-of-doc edits | 2 | 42 991 ms | 85 928 ms | 10 001 | 20 001 |
| everything else | 98 | 1605 ms | 60 410 ms | 357.4 | 13 662 |
| wide mark toggles | 1 | 115.5 ms | — | 25 | 25 |

**Cause of the non-wide-toggle tail (ADR 009, not a projector bug):** SumTree's `buildTree` matches
leaves to the previous version **positionally**. When an edit pushes a leaf past `LEAF_TARGET` (**split**)
or under the merge threshold (**merge**), every *downstream* leaf's index shifts, so
`runsEqual(prevLeaves[i], newLeaf[i])` is false for all of them → every downstream chunk's `version`
bumps. Confirmed by probe: 27 single-char inserts at a fixed offset each dirty 1 chunk, the 28th
triggers a split and dirties 14. **Front edits are the worst case** (all downstream = every chunk).
M2's delta-dirtying is *exact* — it faithfully dirties every chunk the store reports as changed — so
it correctly, not wrongly, rebuilds them all. The store is over-reporting what changed. Scoped as
**ADR 009, piece 2** (content/identity-anchored leaf versioning). The **wide mark toggle** tail is
different and legitimate: O(range) is the correct cost for an edit touching that many positions.

---

## 5. Island-bearing doc (table): good p50, two known limits

Table island (12×12 = 144 cells, 1728 live chars), edited one cell at a time via path-scoped splices,
60 iterations:

| metric | value |
|---|---:|
| mean | 1.06 ms |
| p50 | 0.66 ms |
| p95 | 2.01 ms |
| p99 | 3.35 ms |

Fast because each cell is tiny — but two known, disclosed limits apply: (1) **islands re-project
wholesale** (`buildChunkItems` calls the pure `projectPure(slotDoc)` per cell; editing one cell
re-projects every cell) — deferred per M2 non-goals; (2) **a path-scoped op collapses the outer store
to a single `arrayStore` chunk** (`ops.ts` island/path branch rebuilds as `arrayStore` regardless of the
prior backend), so after the first in-cell edit the whole outer doc is one chunk. Both are store/ops
facts, not projector defects; flagged for the island-incremental follow-up.

---

## 6. Correctness — the gate (this is unambiguous PASS)

- **Oracles retained, interface unchanged:** `project(doc)` and `attributesAt` (via `attrsAt`) remain
  the from-scratch ground truth; `projector()`'s public interface (`project`, `recomputes`,
  `blockRecomputes`) is unchanged since Task 6.
- **Permanent differential gate:** `projection-differential.test.ts` asserts
  `stableStringify(incremental.project(doc)) === stableStringify(project(doc))` after every op over
  fuzzed sequences (SumTree multi-chunk, marks+splices interleaved, arrayStore sanity leg), PLUS
  non-vacuity checks (a version-only / dirtying-disabled projector is caught), PLUS named regressions
  (mark-add across tombstoned/unedited chunks; bias-neighbor). Identity: 0 changes ⇒ 0 recomputes.
  Bounded dirty: single splice ⇒ ≤3 chunks / ≤6 blocks.
- **This run's gate:** `pnpm -s test` = **133 passed / 6 skipped**; `pnpm -s typecheck` clean.

Every latency miss above is a miss on *speed*, never on *correctness* — the incremental projector is
provably identical to the oracle throughout.

---

## 7. Conclusion — what's proven, what's left

**Proven (kill-risk answered):** projection can be made incremental and stay bit-identical to the
oracle; the three O(positions) hot paths are eliminated; the common-case keystroke at 100k is ~11×
faster (32.5 → 2.8 ms) and the dirty set is exact and bounded for ~94% of edits.

**Not met (documented misses, with named causes):**
- **Store — ADR 009:** leaf split/merge (and front edits) re-version downstream chunks → unbounded
  dirty set for ~6% of keystrokes → p95/p99 blown at 100k, catastrophic at 1M. Plus applySplice O(n).
- **Projector residual — this milestone's own unfinished work:** an O(blocks + marks) per-keystroke
  floor (2.5 ms@100k → 27 ms@1M) from (a) the forest *structure* rebuilt over all blocks each call
  and (b) the mark index re-resolving O(marks-past-the-edit). Fixing these — incremental forest
  assembly + a position-indexed mark structure — is what a typical-keystroke 1M pass under budget
  additionally requires.

A documented miss with named causes is the deliverable. The bar is not met; the reasons are precise,
split cleanly between store (ADR 009) and projector residual (further incremental-projection work),
and none is a correctness defect.
