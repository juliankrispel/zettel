# M1 store verdict — SumTree vs ArrayStore (O(log n) reads, O(n) splice, non-sub-linear history)

- **Status:** Written for human sign-off (Julian) — the M1 exit deliverable (M1 Task 5).
- **Date:** 2026-07-19
- **Scope:** The `RunStore` surface (`packages/model/src/store.ts`) as implemented by the two
  backends both exported from `@zettel/model`: `arrayStore` — the permanent oracle /
  differential-harness baseline — and `sumTree` — the B+tree backend (ADR 007: `FANOUT = 32`,
  `LEAF_TARGET = 64` full positions, rebuild-first `applySplice`).
- **Method:** `packages/fuzz/src/bench/store-bench.ts`, run via `pnpm bench`
  (`node --expose-gc --max-old-space-size=24576 --import tsx …`). Real `performance.now()` and
  `process.memoryUsage()` (standalone tsx/node script, not the vitest sandbox). Fixtures: N live
  positions as long text runs with a paragraph marker every 64 positions (so `blockAt` has real
  work); ids are contiguous `base:0..N-1`, all live. Deterministic mulberry32 PRNG. Every number
  below is pasted from an actual run (node v22.22.2, gc exposed, 64 GiB host).

**Overall verdict: PASS, with the honest caveats stated up front.**
1. **Reads are the M1 win and the numbers confirm it.** `offsetOf`/`positionIdAt`/`blockAt` grow
   ~O(n) on ArrayStore and stay ~flat/O(log n) on SumTree — up to **363×** faster at 1M.
2. **`applySplice` is O(n) on BOTH backends and SumTree is actually ~2–2.8× *slower* here.**
   SumTree is rebuild-first (`spliceRuns` → re-chunk → `buildTree`) with **no path-copy /
   structural sharing** yet. There is NO splice speedup in M1. True O(log n) splice is the
   deferred **rider-2** target.
3. **Snapshot retention is NOT sub-linear.** Holding 1000 SumTree versions of a 100k doc cost
   **7.21 GiB** (~7.38 MiB/version) — no tree sharing, so history is *not* cheap yet.
4. **Fuzz-runtime headline:** the read-dominated harness step is **12.6× faster** on SumTree at
   100k; mapping the recorded ~9.5-min ArrayStore 100k model-fuzz onto that ratio gives ≈ **0.8 min**
   on SumTree. The win is attributable to O(log n) reads, not splice.

---

## 1. Reads — O(n) on ArrayStore vs O(log n) on SumTree (CONFIRMED)

Random live id (`offsetOf`) or random live offset (`positionIdAt`/`blockAt`), warm, budgeted;
ratio = ArrayStore / SumTree (higher = SumTree faster).

### `offsetOf(random live id)` — per op

| size | ArrayStore | SumTree | ratio |
|------|-----------:|--------:|------:|
| 1k   |   95.5 ns  |  95.0 ns | 1.01× |
| 100k |  9.436 µs  | 165.3 ns | **57.10×** |
| 1M   | 94.754 µs  | 260.5 ns | **363.78×** |

### `positionIdAt(random live offset)` — per op

| size | ArrayStore | SumTree | ratio |
|------|-----------:|--------:|------:|
| 1k   |   42.6 ns  |  84.9 ns | 0.50× |
| 100k |  3.171 µs  | 308.7 ns | **10.27×** |
| 1M   | 30.698 µs  | 380.9 ns | **80.60×** |

### `blockAt(random live offset)` — per op

| size | ArrayStore | SumTree | ratio |
|------|-----------:|--------:|------:|
| 1k   |   49.8 ns  | 294.2 ns | 0.17× |
| 100k |  4.129 µs  | 875.4 ns | **4.72×** |
| 1M   | 41.431 µs  | 1.499 µs | **27.64×** |

**Reading the numbers.** ArrayStore read cost scales linearly with the doc: `offsetOf`
9.4 µs → 94 µs from 100k → 1M (~10×, as n×10 predicts); `positionIdAt` 3.2 µs → 30.7 µs;
`blockAt` 4.1 µs → 41 µs. SumTree stays essentially flat: `offsetOf` 165 ns → 260 ns (O(1)
id-index lookup + O(leaf) scan), `positionIdAt` 309 ns → 381 ns and `blockAt` 875 ns → 1.5 µs
(summary-guided O(log n) descent). At 1k, SumTree loses on the two descent reads — the tree
walk + summary bookkeeping is pure overhead when a flat scan is only ~40–50 ns — but it has
already won decisively by 100k and the gap widens with n. **This is the M1 headline and it holds
empirically: reads are O(n) on the oracle and ~O(log n) on the tree.**

---

## 2. `applySplice` — O(n) on BOTH; SumTree is slower, NO speedup in M1 (as designed)

Mid-document single-char insert (delete none, insert one text position after the middle id),
base store reused each call; ms/op.

| size | ArrayStore | SumTree | ratio |
|------|-----------:|--------:|------:|
| 1k   |  0.0666 ms | 0.1310 ms | 0.51× |
| 100k | 12.4388 ms | 26.5566 ms | 0.47× |
| 1M   | 154.8644 ms | 432.4500 ms | 0.36× |

**Both backends are O(n) per edit** — ArrayStore 12.4 ms → 154.9 ms and SumTree 26.6 ms →
432.5 ms across 100k → 1M both scale ~linearly. SumTree is **~2–2.8× slower**: it flattens the
whole tree, runs the identical `spliceRuns`, re-chunks, and rebuilds the tree + the full id-index
every edit (ADR 007, rebuild-first). This is deliberate and provably bit-identical to the oracle
(the differential harness gates it), but it means **SumTree delivers no splice advantage in M1**.
The O(log n) win is confined to the summary-guided reads in §1. **True O(log n) splice — path-copy
/ structural sharing so an edit touches only O(log n) nodes — is the deferred rider-2 target.**

---

## 3. Snapshot retention (rider 2) — NOT sub-linear

100k base, 1000 sequential mid-doc edits, **every intermediate version retained in an array**
(nothing GC'd). `global.gc()` called before/after; heapUsed delta.

| backend | versions | wall clock | heapUsed Δ | per version |
|---------|---------:|-----------:|-----------:|------------:|
| ArrayStore | 1001 | 17,627.7 ms (17.61 ms/edit) | 537.91 MiB | **550.27 KiB** |
| SumTree    | 1001 | 47,445.4 ms (47.40 ms/edit) | **7.21 GiB** | **7.38 MiB** |

**History is not cheap yet.** Retaining every version costs ~550 KiB/version on ArrayStore and
**~7.38 MiB/version on SumTree** — SumTree keeps ~13× *more* memory per version because each
rebuilt version owns a fresh full-doc id-index (~100k entries) plus a fresh set of frozen leaf
nodes, with **no structural sharing** between versions. At 100k × 1000 versions this is 7.21 GiB
(the bench needs `--max-old-space-size` bumped to avoid OOM — that OOM is itself the finding). Per
version the cost is linear in doc size, so retention is **NOT sub-linear**; it will only become
cheap once rider-2 path-copy lets consecutive versions share the O(n − log n) unchanged subtree.

**One thing M1 *does* buy toward M2, even without tree sharing:** `buildTree` reuses prior leaf
**chunk identity** positionally via `prevLeaves` — an unchanged leaf keeps its `ChunkId` and
`version`, and a changed leaf bumps `version` (ADR 007). That is the **M2 per-chunk memoization
hook** (a consumer can cache keyed on `{chunkId, version}` and skip recompute for untouched
chunks) — it is *not* tree-level structural sharing and does *not* make retention sub-linear.

---

## 4. Fuzz-runtime headline — the ~9.5-min baseline maps to ≈ 0.8 min on SumTree

The recorded ArrayStore 100k model fuzz was **~9.5 min**, dominated by O(n) `offsetOf` (and the
other reads) run per id/offset per step — an ~O(n²) cost from the differential harness reading over
~every id and offset each step. The bench reproduces that **read-dominated cost model** — a
per-step read pass whose size scales with the doc (`offsetOf` over live ids + `positionIdAt` +
`blockAt` over offsets) plus one `applySplice` — and times **each backend alone** so the ratio is
clean. Per harness-step wall time (steps measured in parentheses):

| doc size | ArrayStore / step | SumTree / step | ratio |
|----------|------------------:|---------------:|------:|
| 1k   |   4.720 ms (848) |  1.981 ms (2020) |  2.38× |
| 10k  |  40.919 ms (98)  | 19.882 ms (202)  |  2.06× |
| 100k | 3716.361 ms (3)  | 295.876 ms (21)  | **12.56×** |

**The win grows with n and is a read win.** ArrayStore per-step cost explodes ~O(n) (4.7 ms →
40.9 ms → 3716 ms), while SumTree grows far slower (2.0 ms → 19.9 ms → 296 ms) because its reads
are O(log n); the residual per-step floor on SumTree is the O(n) `applySplice` it shares with
ArrayStore (and is slightly slower at). At 100k the read-dominated step is **12.6× faster** on
SumTree, so the recorded **~9.5-min** ArrayStore run maps to **≈ 0.8 min (~45 s)** on SumTree.

Caveat on the extrapolation: this attributes the whole speedup to the store's O(log n) reads
(consistent with the recorded cause — "O(n) offsetOf per id per step"). The real harness also runs
`materialize`/`project` per step, which the bench does not, so 0.8 min is an estimate from the
read ratio, not a measured full-run number. The point stands: **the fuzz-runtime win comes from
O(log n) reads, not from splice.**

---

## 5. What M1 did NOT deliver / flagged non-sub-linear

Recorded plainly so the ledger is honest:

- **No splice speedup.** `applySplice` is O(n) on both backends and *slower* on SumTree
  (§2). Rebuild-first by design (ADR 007). True O(log n) splice via path-copy is **rider-2**,
  not done.
- **No structural sharing / cheap history.** Retaining versions is **not sub-linear** — ~7.38
  MiB per 100k-doc version on SumTree, no sharing between versions (§3). Also rider-2.
- **SumTree loses at small n on descent reads.** `positionIdAt`/`blockAt` at 1k are slower on
  SumTree than the flat scan (§1) — the tree only pays off past ~10k. Expected; not a regression.
- **The 0.8-min fuzz figure is an extrapolation**, not a completed 100k-op run (§4).

What M1 *did* deliver: O(log n) summary-guided reads (`offsetOf`/`positionIdAt`/`blockAt`),
bit-identical to the `arrayStore` oracle under the differential harness, plus the `prevLeaves`
chunk-identity reuse that is the M2 per-chunk memoization hook. `arrayStore` remains the permanent
oracle / differential-harness baseline and is never deleted.
