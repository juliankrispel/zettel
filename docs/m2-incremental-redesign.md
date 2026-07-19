# M2 incremental redesign — post-profile design note

*Date: 2026-07-19. Triggered by the diagnostic profile (`.superpowers/sdd/progress-m2.md` → PROFILE
RESULT). The per-chunk-memo tracer (Task 6) is correct but misses the latency bar ~20× at 100k
because it pays three fixed O(n)-per-keystroke costs regardless of how little changed. This note
designs the three incremental mechanisms that remove them. Every change is gated by the existing
projection-differential harness (incremental == fresh `project`, bit-identical) — correctness cannot
regress.*

## The profile, in one line

Dirty set is **already bounded** (~85% of keystrokes recompute 1–4 chunks — M1 chunk-id stability
holds). The miss is three fixed O(n) costs paid every keystroke: (1) `buildMarkIndex` rebuild
(O(marks), 8.9%), (2) the fingerprint-every-chunk pass to *detect* the dirty set (O(chunks·marks),
31.6%), (3) `assembleForest` full-forest rebuild (O(positions), 22%). Rebuild (37.5%) is
tail-dominated by wide-range mark toggles, which are inherently O(range) and fine.

## The enabling theorem (verified in Task 7, independently confirmed in review)

A chunk's projected content changes **iff** (a) its runs changed (its store `version` bumped), or
(b) a mark op whose resolved interval overlaps it was added/removed. A pure delete elsewhere never
changes an all-live unedited chunk's rendering (monotone prefix-sum; coverage flips only for a
deleted anchor/position itself). **So the dirty set can be computed EXACTLY from the op delta** — the
fingerprint was only a conservative proxy for this, and an expensive one.

`doc.markOps` is **append-only** (add/removeMark both append a `MarkOp`; LWW resolves them) — so the
mark delta between two projector calls is just the new tail `markOps.slice(prevCount)`.

## Mechanism 1 — delta-driven dirtying (replaces the fingerprint pass) — biggest win

The projector holds, across calls: `prevChunkVersion: Map<ChunkId, number>`, `prevMarkOpCount`,
`prevLiveLength`. On `project(newDoc)`:

1. **Splice-dirty:** diff `chunkId → version` (new vs prev) → chunks that are new or version-bumped.
   O(chunks). (This O(chunks) scan is the accepted floor from the spec's reframed open question; a
   store-side changed-chunk signal is the deferred escape if it ever dominates — it will not here,
   the fingerprint was the cost.)
2. **Mark-dirty:** `newOps = newDoc.markOps.slice(prevMarkOpCount)`. Resolve each new op's `[s,e)` in
   `newDoc` (O(Δmarks·log n)); for each, find the chunks its interval overlaps (via chunk live-offset
   bounds) → add to the dirty set. O(Δmarks · overlapped-chunks).
3. **Dirty = union.** Rebuild those chunks (re-resolve their marks, re-segment runs); reuse cached
   `items` for the rest. **No per-chunk fingerprint.**

Correctness: exact by the theorem. The differential harness (which already includes mark ops, splices,
turnInto, indent on multi-chunk sumTree docs) is the gate — if delta-dirtying ever misses a chunk,
incremental diverges from fresh and the test throws.

## Mechanism 2 — incremental mark index (replaces the per-call `buildMarkIndex` rebuild)

`buildMarkIndex(doc)` resolves ALL mark anchors every call (O(marks·log n)). Make it stateful: keep
`resolved: ResolvedMark[]` across calls and update by the edit, not from scratch.

> **Correction (implemented in Task 9, verified PROVABLY CORRECT in review).** The original arithmetic
> "shift boundaries `≥ o` by `δ`" idea below is **WRONG** and was NOT shipped — it breaks on
> `resolveAnchor`'s sentinel anchors (`doc-start`→0, `doc-end`→`positionCount`) and on `after`-bias
> ties at the splice point (resolution is `offsetOf(id)+1`, not a linear function of a stored offset).
> A sorted-view binary-search variant is also wrong (sentinel ties diverge, corrupting sort order).
> **What shipped:** keep `resolved` in `doc.markOps` order (never re-sorted — preserves the LWW fold);
> on each call **re-resolve (via the real `resolveAnchor`) every boundary at/past a safe lower bound
> `o`, and reuse the cached resolution for boundaries strictly below `o`**; append+resolve new mark
> ops. Delegating all bias/sentinel/tombstone logic back to `resolveAnchor` is what makes it correct.
> `s` and `e` are re-resolved independently (straddling marks). The lower bound `o` =
> `firstSpliceDirtyChunk.lo + commonPrefixLiveLength(prev runs, new runs)` — a true global lower bound
> on any changed resolved offset (position ids are never reused, so the first live-id mismatch is the
> edit point; everything below it lives in the version-unchanged prefix and cannot move). This makes
> the **multi-region fallback unnecessary** — re-resolving the whole `≥ o` tail handles any number of
> disjoint edits above `o`. Cost is O(marks) comparisons + O(re-resolved · log n), not "near zero" —
> measured 3.06ms→0.59ms at 100k. Correctness proof + the two rejected designs: Task 9 report.

Correctness gate: the mark-index unit oracle (`attrsAt == attributesAt` through splices+marks) plus the
differential harness. If a resolution is ever stale, `attrsAt` diverges from `attributesAt` and/or
incremental diverges from fresh.

## Mechanism 3 — block-incremental assembly (replaces the full `assembleForest`)

Today assembly concatenates ALL chunks' items and rebuilds the whole forest (O(positions)). Cache
per-block assembled inline (`Map<BlockId, InlineNode[]>`); a block is dirty iff a chunk overlapping it
is dirty (from Mechanism 1's dirty set). Re-assemble only dirty blocks (concat their chunks' cached
`SegItem` inline + seam-merge via `attrsEqual`); reuse cached inline for clean blocks; rebuild the
forest over blocks (O(blocks), already cheap). Use `blockAt` under the Task 4 contract (nearest live
marker strictly before `o`; a chunk that *starts with* a marker is its own block, handled explicitly).
Evict vanished block ids.

Correctness gate: the differential harness (this changes cost, not output).

## What stays O(range) — and that's correct

A wide-range mark toggle (e.g. "select 5000 chars, bold") legitimately dirties every chunk it
overlaps — O(range) is the right cost for an edit touching that many positions. The latency bar is
judged on **typical** keystrokes (single char / small selection). The benchmark's mark-toggle range
distribution should reflect real editing (mostly small ranges, occasional large) so p95 measures the
typical path; the O(range) tail is reported, not hidden.

## Execution (incremental, re-benchmark between — differential green throughout)

- **Task 8:** Mechanism 1 (delta-driven dirtying). Re-benchmark: expect the fingerprint 31.6% gone.
- **Task 9:** Mechanism 2 (incremental mark index). Re-benchmark: expect buildMarkIndex 8.9% gone.
- **Task 10:** Mechanism 3 (block-incremental assembly). Re-benchmark: expect assembleForest 22% gone.
- **Task 11:** Final keystroke benchmark (100k + 1M) + `docs/m2-projection-verdict.md` — honest p50/p95/p99
  against the bar, recompute distribution, the O(range) tail called out.

The projector's public interface (`project(doc)`, `recomputes()`) is unchanged; all three mechanisms
are internal. The differential harness gates every step.
