# Project-phase sublinearization verdict — overlap + pass3 + pass4

- **Status:** Written for human sign-off (Julian). The milestone's committed increment (Tasks 1–6 on
  branch `project-phase-attribution`): the sub-phase attribution infra + the three projector floors
  (overlap, pass-3 block-assembly, pass-4 forest) made incremental.
- **Date:** 2026-07-20
- **Scope:** `projector()` (`packages/projection/src/projector.ts`), measured against a SumTree-backed
  `Doc` via `pnpm bench:attrib` (the now-committed, env-flagged sub-phase attribution — `ZETTEL_PROJ_PHASES`)
  and `pnpm bench:projection` (end-to-end). Every number below is from an actual run; bench noise is
  ~±20% run-to-run, so wall-time deltas use min-of-3 / pass3-normalization where the margin is tight.
- **Basis:** [ADR 011](decisions/011-project-phase-sublinearization.md) + the
  [secondary-index verdict](secondary-index-verdict.md) that named the project phase as the next work.
- **Charter:** profile-first — *name the dominant cost with a number before building*, then fix the
  biggest, re-profile, and continue the cascade until the profile says stop or the bar is met.

## Overall verdict — the three named floors are FIXED and the typical keystroke is transformed; the p95 bar is a documented, precisely-attributed MISS

The milestone set out to make `project()` sublinear per keystroke. **It removed all three O(marks)/O(blocks)
floors it targeted, and the common-case keystroke now decisively meets the bar** — but the falsifiable
p95 latency bar is **not** met, for reasons now measured to the sub-phase:

1. **overlap (pass 2) — FIXED.** The O(marks)×`offsetOf` interval-stab (60.2% @1M, super-linear) became
   a splice-stable rank-keyed segment tree: **O(log marks + k)**. 1,991 → 70 µs/ks @100k (**28×**),
   7,772 → 104 µs @200k (**75×**), **39,452 → 302 µs @1M (130×)** — this single fix dropped the whole 1M
   project mean **65.6 → 17.2 ms (~3.8×)**. The super-linear growth is gone.
2. **pass-3 block-assembly — FIXED.** A block-sequence valve made it O(dirty blocks) on text keystrokes:
   540.6 → 190.9 µs @100k (**−65%**), 1,523 → 460 µs @200k (**−70%**), with reference-stable frozen
   `AssembledBlock`s handed to pass 4.
3. **pass-4 forest — FIXED (route-A→route-B).** Route-A (memoized node reuse) made *allocation* O(dirty)
   but its O(blocks) traversal cost ~15% wall-time (an honest intermediate). Route-B (skip clean subtrees
   via up-front dirty propagation) made the *traversal* O(dirty+depth): **462 → 345 µs @100k, below even
   the pre-route-A base (366 µs) — a net win**; `forestVisits` ≤ dirty+depth.

The profile-first discipline held throughout: every fix was preceded by a measured cause and followed by
a re-profile. The p95 miss is not a mystery — it is the sum of three residuals the milestone deliberately
scoped out, each now named with a number below.

## 1. The bar, and whether it's met (end-to-end, N=100k, 2000 iters)

Bar: **p95 < 2 ms @100k, < 8 ms @1M**, end-to-end = `applyOp` (edit) + `project` (re-projection).

| N=100k | value | bar | verdict |
|---|---:|---:|---|
| **p50** | **1.23 ms** | — | ✅ the typical keystroke, well under bar (was ~5 ms+ at milestone start) |
| mean | 1.52 ms | — | ✅ |
| **p95** | **2.89 ms** | < 2 ms | **MISS** — the tail, §3 |
| p99 | 4.21 ms | — | tail |
| — project p50 / p95 | 0.90 / 2.19 ms | — | the projector's own tail |
| — edit p50 / p95 | 0.42 / 1.18 ms | — | the STORE's tail (prior milestone, §3.3) |

**p50 is a decisive pass; p95 is a documented miss.** The common keystroke is transformed; the tail is not.

### N=1M (project-phase only, 200 iters — end-to-end 1M bench is impractically slow to build)

| N=1M | value | bar | verdict |
|---|---:|---:|---|
| project mean | 17.2 ms | — | was **65.6 ms** pre-milestone (~3.8× on the mean, almost all from overlap) |
| project **p50** | **13.56 ms** | (bar is 8 ms end-to-end) | **MISS** — even the typical keystroke, §3.2 |
| project **p95** | **33.65 ms** | — | **MISS** — the structural (`turnInto`) tail, §3.1 |

**1M is a bigger, and differently-shaped, miss than 100k.** overlap is no longer the 1M cost (302 µs,
2%); the 1M project p50 is now dominated by the **O(chunks) baselines** — pass1_chunklist (2,487 µs) +
splice_dirty (1,241 µs) + the pass-2 chunk-cache rebuild (the O(chunks) part of pass2_total's 2,637 µs) ≈
**~6 ms of O(chunks) work in EVERY keystroke** — and the p95 by pass4_forest (5,759 µs average, 37.7%),
which is high only because **~25% of the op mix is `turnInto`** and turnInto trips `structureChanged`
(its blockType change can re-correct children — §3.1), taking the O(blocks) route-A path at 10,000 blocks.
So the 1M bar needs BOTH the O(chunks) cascade step (Piece D, §3.2) AND the structural-op route-C (§3.1).

## 2. Sub-phase attribution — where the project phase goes now (@100k, post-milestone)

Committed `bench:attrib` (`ZETTEL_PROJ_PHASES=1`), summed ≈ measured within 0.1%:

| sub-phase | before milestone | after | note |
|---|---:|---:|---|
| pass2_overlap | 1,991.6 µs (60.6%) | **70.3 µs** | interval tree |
| pass3_blocks | 540.6 µs | **~50 µs** on text (O(dirty)) | valve; O(chunks) fallback on marker ops |
| pass4_forest | 379 µs | **~50 µs** on text (O(dirty+depth)) | route-B skip; full route-A on structural ops |
| **pass1_chunklist** | ~190 µs | **~190 µs (UNCHANGED)** | **O(chunks) — the untouched floor, §3.2** |
| pass2 boundary-resolve | — | ~240 µs | overlap's O(log marks) boundary `offsetOf`s |

## 3. Why the p95 misses — three named residuals, all scoped out of this milestone

### 3.1 The structural-op tail (the project p95 driver)
Two flavors: **marker insert/delete** changes the block *sequence* → pass 3 takes its O(chunks) fallback
AND pass 4 the full path. **`turnInto`** is subtler and, at ~25% of the op mix, dominates the 1M tail:
pass 3 stays fast (the marker id is unchanged, so the block sequence is), but pass 4 trips
`structureChanged` because the blockType change lands in `changedOrNewRoots` — and a blockType change
**can re-correct that block's children** (invalid-nesting containment depends on the parent's type, ADR
008), so `childrenOf` genuinely can move. So route-B correctly falls back to the O(blocks) route-A path.
This is **correct by design**, but it is O(blocks) and these ops populate p95/p99 (and the 1M pass4
average). Taking `turnInto`/marker ops off the O(blocks) path needs incremental `childrenOf` maintenance
(patch only the affected children, not rebuild) — the explicitly-deferred route-C.

### 3.2 The O(chunks) baseline — pass 1 (and its cousins), untouched
`project()` re-walks every chunk each keystroke: pass 1 materializes `[lo,hi)` bounds, splice_dirty diffs
versions, and pass 2 rebuilds the chunk cache — all O(chunks). At 100k this is a ~190 µs pass-1 baseline;
**at 1M these three together are ~6 ms in EVERY keystroke (pass1 2,487 + splice_dirty 1,241 + pass-2 cache
rebuild), which is why even the 1M p50 (13.56 ms) misses the 8 ms bar.** This is the final cascade step
ADR 011 §2 named: expose the store's `changedSince`/Piece D and patch the chunk list + dirty diff instead
of re-walking. Not built this milestone; **the single biggest lever for the 1M bar.**

### 3.3 The edit phase (the store, prior milestone)
`applyOp` p95 is 1.18 ms @100k — that is the SumTree splice (O(leaves) index rebuild + HAMT), not the
projector. It rode in from the secondary-index milestone (documented there). Wide mark toggles are
legitimately O(range). Neither is projector work.

## 4. Correctness — PASS, gated bit-identically throughout

- The incremental `projector()` is **bit-identical** to the pure `project()` oracle over the projection
  differential corpus (23/23) after every task — the permanent gate.
- Each subtle task added **named RED-first regressions** (the M2 cycle-break lesson): the overlap
  tombstone-collapse/bias-inversion witness; pass-3 `turnInto`-stays-fast + multi-chunk-block + leaf-split;
  pass-4 **cycle-break non-strand** + deep-reparent identity ripple + inline-only reuse; route-B
  visit-count + skip. Each task ran a **non-vacuity proof** (force the fast path / force node reuse / force
  `structureChanged=false` ⇒ differential RED) proving the gate reads through the cache it guards.
- `arrayStore`, `buildForestFromCorrectedParents`/`buildForest` (the oracle), `attributesAt`, and the
  corrected-parent/cycle valve are **untouched**. No classes; no deps. Full suite 203 passed / 6 skipped;
  typecheck clean.
- One config note (final-review catch): `packages/projection/tsconfig.json` gained `"types": ["node"]`
  so the attribution infra's `process`/`performance` typecheck. `process` is `typeof`-guarded at runtime;
  but this widens Node globals into a package upstream of the browser view packages, so a Node-only API
  would now typecheck and only fail at bundle time — worth narrowing when those view packages land.

## 5. Conclusion — what's done, what's next

**Done & reviewed (opus on every subtle task):** the three projector floors are incremental; the typical
keystroke fell from ~5 ms+ to **1.23 ms p50**; sub-phase attribution is now committed infrastructure
(`bench:attrib`), so the next person profiles instead of hand-instrumenting a fourth time.

**Named, not yet fixed (each with a number, in priority order):**
- **pass 1 O(chunks) via `changedSince`/Piece D** — cuts ~190 µs/keystroke @100k and the ~4.4 ms wall
  @1M; the biggest remaining lever, especially for the 1M bar.
- **The structural-op tail (route-C)** — incremental `childrenOf` maintenance to take `turnInto`/marker
  ops off the O(blocks) path; the p95 driver at 100k.
- **The store edit-phase tail** — splice O(leaves) index rebuild (prior milestone's residual).

A documented result with every remaining cost measured and named is the deliverable. The profiler earned
its keep: the milestone fixed exactly what the profile said to, in the order it said to, and the p95 miss
is not a fog — it is three residuals, each with a byte/µs number and a scoped next step.
