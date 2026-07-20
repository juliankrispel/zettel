# Piece D verdict — Chunk `liveLength` + store `changedChunks`

- **Status:** Written for human sign-off (Julian). The slice's committed increment (Tasks 1–2 on branch
  `piece-d-changedchunks`): the projector's O(chunks) dirty-detection baseline made incremental, plus a
  correctness fix (lineage identity) surfaced by the review.
- **Date:** 2026-07-20
- **Scope:** the store (`sumtree.ts`/`array-store.ts`/`store.ts`) + the projector's splice-dirty
  detection (`projector.ts`), measured via `pnpm bench:attrib` and `bench:projection`. Every number from
  an actual run; ~±20% bench noise.
- **Basis:** the [project-phase verdict](project-phase-sublinearization-verdict.md) §3.2 named the
  O(chunks) baseline (pass1 + splice_dirty) as the next lever; ADR 010 Piece D.

## Overall — the target is HIT (splice-dirty is gone), pass1's premise was half-wrong (honestly), and a latent silent-stale bug was found and fixed

The slice set out to take the projector's O(chunks) dirty-detection baseline toward O(dirty). **It did —
`splice_dirty` fell to ~zero — but the two pieces landed unevenly, and the profile-first discipline
corrected a wrong premise along the way:**

1. **`changedChunks` (splice-dirty) — a decisive win.** `splice_dirty`: **~46 µs → 0.31 µs @100k;
   1,241–1,895 µs → 2.70 µs @1M** — an O(chunks) version diff replaced by the store's O(changed)
   single-step delta (the ids `applySplice` already computed). Essentially eliminated.
2. **`Chunk.liveLength` (pass1) — a real but modest win, and an honest correction.** The design premised
   pass1 as "secretly O(n)" (re-walking every run). The re-profile showed only a **17% drop
   (2,487 → 2,072 µs @1M)**: at `LEAF_TARGET=64` the bench doc packs ~1 run/chunk, so the recompute was
   already ~O(chunks), not O(n). `liveLength` is a real *unconditional* win (removes the per-chunk
   `reduce` closure), just not the headline one — and it pays off proportionally to runs-per-chunk, so a
   fragmented doc would show more. Flagged rather than dressed up.
3. **A latent silent-stale bug, found by the review and fixed.** Piece D's first cut keyed the fast path
   on `epoch` arithmetic (`epoch === lastEpoch + 1`). Epoch is a per-lineage counter, so it does NOT
   prove succession — a sibling/branch/**undo** store can share an epoch and be wrongly reused, serving a
   silently corrupted projection. The fix: a **lineage identity token** (`lineage`/`prevLineage` symbols)
   the projector verifies by identity, and — because pass-3/4's structure caches assume forward lineage
   and chunk/block ids collide across independent lineages — a **full `resetIncrementalState()` on any
   foreign-lineage doc**. A RED-first cross-lineage regression proves it (RED: a corrupted tree; GREEN:
   the reset). This closes the trap **before undo/redo builds on it**.

## 1. The bar (end-to-end, N=100k, 2000 iters)

| N=100k | before Piece D | after Piece D | bar | verdict |
|---|---:|---:|---:|---|
| end-to-end **p50** | 1.23 ms | **0.997 ms** | — | ✅ |
| end-to-end **p95** | 2.89 ms | **2.52 ms** | < 2 ms | **MISS** (improved) |
| — project p95 | 2.19 ms | **1.86 ms** | — | the structural-op tail |
| — edit p95 | 1.18 ms | 0.99 ms | — | the store (prior milestone) |

The project phase alone now clears the bar at p95 (1.86 ms), and its p50 is 0.64 ms. The **end-to-end**
p95 still misses (2.52 ms), now driven by the two residuals Piece D deliberately left: the structural-op
tail (route-C) and the store edit tail.

**At N=1M (project-phase, 200 iters):** `splice_dirty` **1,241–1,895 → 0.90 µs**; project mean
**17.2 → 13.68 ms** (~20%); pass1 **2,487 → 1,270 µs**. Still a MISS (bar 8 ms), and the shape is now
unambiguous: **pass4_forest is 53.1% (6,519 µs/ks)** — the `turnInto` structural-op O(blocks) tail. At
1M, route-C is decisively the biggest remaining lever; the O(chunks) baselines Piece D targeted are no
longer the story.

## 2. Sub-phase attribution @100k (post-Piece-D)

| sub-phase | µs/ks | share | note |
|---|---:|---:|---|
| pass4_forest | 299 | 34.8% | top cost — the `turnInto`/marker O(blocks) path (route-C) |
| pass2_total | 251 | 29.2% | overlap boundary resolves + the O(chunks) chunk-cache rebuild |
| pass3_blocks | 184 | 21.4% | O(dirty) on text; O(chunks) fallback on structural ops |
| pass1_chunklist | 105 | 12.2% | O(chunks) iteration (was 190 — `liveLength` + noise) |
| **splice_dirty** | **0.31** | **0.0%** | **`changedChunks` — was ~46 µs** |

## 3. Why the p95 still misses — the two named residuals (unchanged by Piece D, by design)

- **The structural-op tail (route-C).** `turnInto` (~25% of the op mix) + marker insert/delete take the
  O(blocks) pass-3 fallback + pass-4 full path (a blockType change can re-correct children, so the
  structure genuinely rebuilds). This dominates pass4_forest and the p95. Taking it sub-O(blocks) needs
  incremental `childrenOf` maintenance — **route-C**, the next lever.
- **The store edit-phase tail** (~0.99 ms p95) — the SumTree splice, prior milestone.

## 4. Correctness — PASS, and hardened

- Store differential (sumTree ↔ arrayStore, all observables) green; `liveLength` exactness test (verified
  RED-when-broken); projection differential bit-identical throughout; `changedChunks` non-vacuity proof
  (drop an id → RED); epoch-gap fallback test; **the new cross-lineage regression** (foreign doc → reset →
  correct, RED without the reset). Full suite 208 passed / 6 skipped; typecheck clean.
- `changedChunks` is a HINT (backends differ in chunk granularity) — validated indirectly by the
  projection differential + non-vacuity, never bit-compared. `arrayStore`, `project`, `attributesAt`, the
  corrected-parent/cycle valve — untouched.

## 5. Conclusion — what's done, what's next

**Done & reviewed:** splice-dirty is O(changed) (essentially free); pass1 is O(chunks) (modest, honestly
scoped); a latent epoch/lineage silent-stale bug is closed before undo builds on it. p50 fell to
0.997 ms; project-phase p95 now clears the bar.

**Named, not yet fixed (priority order):**
- **route-C — the structural-op tail** (`turnInto`/marker → incremental `childrenOf`, sub-O(blocks)). The
  single biggest remaining p95 lever, at both 100k and 1M.
- **The store edit-phase tail** (splice O(leaves) index rebuild — prior milestone's residual).
- A fully-general cross-lineage projector (beyond the reset): only if a real consumer needs *efficient*
  branch switching; the reset is correct, just O(doc) on a foreign switch. Owned by the undo slice.
