# End-to-End Keystroke Locality — Verdict

- **Status:** Written for human sign-off (Julian) — the milestone exit deliverable (Task 9).
- **Date:** 2026-07-19
- **Scope:** the whole keystroke — `applyOp` (edit) **+** `project` — measured together, on a
  SumTree-backed `Doc`, via `packages/fuzz/src/bench/projection-bench.ts` (`pnpm bench:projection`,
  node v22, `--expose-gc`). Every number below is from an actual run.
- **What shipped:** path-copy `applySplice` + stable leaf identity (Piece 1), `replaceRun` /
  island-uncollapse (Piece 2), incremental forest + cycle-safe valve (Piece 3), position-indexed
  marks (Piece 4). All differential- and immutability-gated, bit-identical to the `arrayStore` /
  `project` oracles throughout.

## Overall verdict — the bar is MISSED, but the milestone's core design is VALIDATED

**The catastrophic cascades are gone; a new, smaller O(n) layer is exposed — one secondary index.**

- The hard problem is solved: the dirty set is **bounded** (84–85% of keystrokes recompute **1 chunk**,
  ≤2 for 99%+), front-of-doc edits went from M2's **86-second** p99 to **1–2 chunks recomputed**, and
  structural sharing is real and **correct** (old retained versions still project identically).
- But the end-to-end latency bar (**p95 < 2 ms @100k, < 8 ms @1M**) is **not met**, and cheap history
  is **not** O(N log n) — both for a *single* shared root cause: the sum-tree's secondary
  **`idIndex`/`leafStart`** maps (every atom → its leaf) are **O(n), rebuilt fresh on every splice and
  held per retained version**, not incrementalized or shared. This is the shortcut Task 2 explicitly
  deferred ("O(leaves) rebuild acceptable; optimize if the bench demands"). The bench demands it.

This is the **same pattern as the M2 verdict**: fixing the dominant O(n) cost (rebuild-first cascade)
exposed the next O(n) layer. Last time it was three costs; this time it is essentially **one index**.

## 1. End-to-end keystroke latency (applyOp + project)

| N | p50 | **p95** | p99 | bar | verdict |
|---|---:|---:|---:|---:|---|
| 100k (2000 iters) | 16.3 ms | **27.1 ms** | 42.7 ms | < 2 ms | **MISS** |
| 1M (500 iters) | 56.2 ms | **449 ms** | 574 ms | < 8 ms | **MISS** |

**Edit vs project split — the edit phase is now the dominant cost:**

| phase | 100k p50 | 100k mean | 1M p50 | 1M p95 | 1M mean |
|---|---:|---:|---:|---:|---:|
| edit (`applyOp`) | 13.6 ms | 8.9 ms | 0.30 ms | **399 ms** | 184 ms |
| project | 3.1 ms | 4.1 ms | 36.9 ms | 59.6 ms | 39.9 ms |

- **The edit phase is bimodal at 1M** (p50 0.30 ms, p95 399 ms) because **mark ops** (`toggleMark`/
  `turnInto`) just append to `markOps` and pay the fast O(log n) path, while **splices** rebuild the
  O(n) `idIndex` (≈400 ms at 1M, ≈13 ms at 100k). The path-copy *tree* edit is genuinely O(log n)
  (mark-op p50 0.30 ms proves it); the O(n) is entirely the secondary-index rebuild riding on splices.
- **The project phase still carries residual O(n)**: the position-indexed mark **insert** is O(marks)
  array-splice on formatting ops, and dirty-detection is an O(chunks) version scan — together ~37 ms
  at 1M. Smaller than the index rebuild, but still over the 8 ms bar on their own.

**Recompute distribution (the win): bounded.** 100k — 1 chunk ×1673 (83.7%), 2 chunks ×311 (15.6%),
tail ≤75 only for the 0.3% wide-range toggles. 1M — 1 chunk ×425 (85.0%), 2 ×73 (14.6%). The memo is
doing exactly what the milestone set out to make it do.

## 2. Front-of-doc edits — M2's catastrophe, now bounded

| N | front-edit mean recomputes | max recomputes | (M2 was) |
|---|---:|---:|---|
| 100k | 1.0 | 2 | all 2000 chunks, p99 up to ~1 s |
| 1M | 1.1 | 2 | all 20 000 chunks, **p99 = 86 s** |

`insert@0`/`delete@0` now path-copy only the first leaf (+ its split) and share every downstream leaf
→ **≤ 2 chunks dirty**, at any doc size. The single worst failure mode of M2 is eliminated. (The
front-edit *latency* is still elevated — mean 398 ms at 1M — but that is the O(n) `idIndex` rebuild on
the splice, not a cascade; it falls out when the index is fixed.)

## 3. Allocation + GC (Finding 6)

| N | net heap / edit | GC pause / edit |
|---|---:|---:|
| 100k | 837 KiB | 0.00 ms |
| 1M | **16.3 MiB** | 0.00 ms |

16 MiB allocated per edit at 1M is the O(n) `idIndex` map being rebuilt from scratch each splice —
the allocation signature of the same bottleneck. (GC pauses register 0 in the bracketed windows
because `gc()` is called at window edges; the cost shows up as allocation volume, not pause time.)

## 4. Island-bearing doc — the collapse is fixed

| metric | value |
|---|---:|
| p50 | 0.83 ms |
| p95 | 4.16 ms |
| p99 | 5.11 ms |

Editing one table cell now path-copies **only the island's own chunk** (`replaceRun`) — the outer
document stays a multi-chunk SumTree instead of collapsing to one `arrayStore` chunk (M2 §5, fixed).
Fast because each cell is tiny; the one remaining limit (that dirty island chunk still re-projects all
144 cells wholesale) is the deferred per-cell island-incremental follow-up, out of scope here.

## 5. Cheap history — sharing is CORRECT but NOT cheap (same root cause)

300 retained versions of a 100k doc (immutability re-verified on 5 old samples):

| metric | value |
|---|---:|
| retained heap, 300 versions | 2071 MiB |
| **per retained version** | **7.07 MiB** |
| one standalone full doc | 7.75 MiB |
| O(N·n) baseline (300 × full) | 2326 MiB |
| **actual / O(N·n)** | **89%** |
| old-version verification (5 samples) | **ALL MATCH — immutability holds** |

The target was **O(N log n)**. We got **89% of O(N·n)** — a retained version costs ~91% of a full
standalone doc. The *tree* is genuinely shared (that's the 11% savings, and why the old versions still
project correctly), but the per-version O(n) `idIndex`/`leafStart` maps dominate the footprint and are
not shared. **Cheap history is not achieved** — and it's the *same* `idIndex` bottleneck, so the same
one fix lands both cheap history and edit latency.

## 6. Correctness — unambiguous PASS

- Oracles retained: `project`/`attributesAt`/`arrayStore`, signatures unchanged.
- Gates green throughout: the **differential harness** (arrayStore ↔ sumTree bit-identical over all
  splice/seam/range/replaceRun shapes), the **immutability property** (retained old versions never
  mutated — re-confirmed by §5's live check), the **bounded-dirty property** (`recomputes() ≤ 8`), the
  **`attrsAt == attributesAt`** mark oracle, and the **incremental-forest cycle regressions**
  (formation AND breaking). Full suite green; typecheck clean.
- Every latency miss above is a miss on *speed*, never on *correctness*.

## 7. Conclusion — what's proven, what's left

**Proven:** the path-copy store makes tree edits O(log n) with a **bounded dirty set** at any doc size;
M2's catastrophic front-edit / split cascades are **eliminated**; the island collapse is fixed;
structural sharing is real and correct. The architecture's render-locality thesis holds at the tree
level.

**Not met, with a single named cause:** the end-to-end bar and cheap-history are both blocked by the
sum-tree's **secondary `idIndex`/`leafStart` maps** — O(n) rebuilt per splice, O(n) held per version.
The clean fix is to **incrementalize them under path-copy** (only the changed leaves' entries update /
share the rest) or **eliminate the flat map**, resolving id → leaf by O(log n) tree descent instead.
That single change turns the edit phase O(n) → O(log n) and history 89%-of-O(N·n) → O(N log n).
Two smaller project-phase residuals (mark-index insert O(marks) on formatting ops; O(chunks)
dirty-detect) are the next tier after that.

A documented miss with one precisely-named cause is the deliverable. The hard problem — bounded,
correct, incremental projection over a persistent store — is solved; the remaining work is a
secondary-index optimization, scoped and evidenced by the numbers above.
