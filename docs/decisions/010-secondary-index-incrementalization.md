# 010 — Secondary-index incrementalization (the last O(n) layer)

- **Status:** Proposed — the scoped next milestone. Surfaced by the end-to-end locality verdict; the
  path-copy store + incremental projector eliminated the cascades but exposed one more O(n) layer.
- **Date:** 2026-07-19
- **Relates to:** [docs/e2e-locality-verdict.md](../e2e-locality-verdict.md) (the evidence); ADR 007
  (sum-tree `idIndex`/`leafStart`); ADR 009 (path-copy store, now landed). Same lineage as ADR 009
  came from the M2 verdict.

## Context

The end-to-end locality milestone made tree edits O(log n) with a **bounded dirty set** (front edits:
M2's 86-second p99 → ≤ 2 chunks) and structural sharing that is **correct** (old versions verified).
But the end-to-end latency bar (p95 < 2 ms @100k, < 8 ms @1M) is still missed, and cheap history is
89% of O(N·n) — because three **secondary indexes** remained O(n), in priority order:

1. **`idIndex` / `leafStart` (dominant).** The sum-tree maps every atom → its leaf and every leaf →
   its live-start in flat maps, **rebuilt from scratch on every splice** (edit-phase p95 = 399 ms @1M
   on splices; 16 MiB allocated/edit) **and held per retained version** (7 MiB/version — the reason
   cheap history isn't O(N log n)). One index, two broken goals.
2. **Position-indexed mark insert.** Inserting a new mark op is an O(marks) array-splice into the
   sorted structure, paid on every formatting op (`toggleMark`/`turnInto`) — part of the project-phase
   O(n) residual.
3. **Dirty detection.** The projector diffs `chunkId → version` over ALL chunks each keystroke —
   O(chunks). The store already knows which leaves a path-copy edit touched; expose that as a
   changed-chunk signal so dirty detection is O(changed), not O(chunks).

## Decision (proposed)

Incrementalize all three under path-copy:

1. **`idIndex`/`leafStart`:** either (a) update only the changed leaves' entries on a path-copy edit
   and share the rest between versions (so retention is O(N log n)), or (b) **eliminate the flat map**
   and resolve id → leaf by O(log n) tree descent (the tree already carries the summaries to route by
   id). Option (b) removes the per-version memory entirely and is likely cleaner; benchmark both.
   Acceptance: edit-phase splice cost O(log n); retained-version footprint O(N log n) (re-run the
   cheap-history bench — the target this milestone missed at 89% of O(N·n)).
2. **Mark insert:** replace the O(marks) array-splice with an O(log marks) insertion (a balanced
   structure, or defer ordering to query time), so formatting ops don't pay O(marks).
3. **Dirty-detect changed-chunk signal:** the store exposes "chunks changed since version V" (path-copy
   naturally knows the touched leaves); the projector consumes it → O(changed) dirty detection.

## Consequences if adopted

- End-to-end keystroke latency becomes O(log n + change) for real — the bar this milestone set and
  missed becomes reachable (edit O(log n) + project O(change)).
- Cheap history becomes genuinely O(N log n) → unlocks undo/redo and time-travel at scale (the undo
  slice, still queued, builds on it).
- No projector/store INTERFACE break — these are internal representations behind `RunStore` and the
  projector; the differential + immutability + bounded-dirty gates carry over unchanged.

## Why not folded into the previous milestone

The end-to-end milestone's charter was the primary O(n) cost (rebuild-first cascade + the projector
floor). Fixing it revealed this secondary layer — the honest, measured next step, not a scope the
previous milestone could have targeted before the path-copy store existed. Its acceptance criteria are
drawn directly from the verdict's misses (edit p95, cheap-history footprint).

## Open questions

- idIndex option (a) incremental-map vs (b) tree-descent — pick from a memory/latency bench; (b)
  likely wins on memory (no per-version map at all) but adds O(log n) to every id resolution.
- Whether `blockAt`/`offsetOf`/`positionIdAt` (which lean on `idIndex`/`leafStart` today) stay O(log n)
  under option (b) — confirm the summary-descent already supports them (M1's design says yes).
- Ordering: idIndex first (biggest, and unblocks cheap history for the undo slice), then dirty-detect
  signal, then mark insert.
