# 006 — Tombstones: preserving document order across deletes for cross-agent convergence

- **Status:** Accepted
- **Date:** 2026-07-19
- **Relates to:** Slice 5 (tombstones), `packages/model/src/anchor.ts`, `packages/model/src/islands.ts`, `packages/model/src/doc.ts`, cross-agent re-anchor divergence regression.

## Context

Concurrent editing can leave an insert's anchor pointing at a position that was deleted concurrently on another agent, violating convergence: the same insert can anchor differently depending on rebase order. The confirmed divergence: base "BA" (B=b:0, A=a:0), agent x deletes b:0, agent y inserts "Y" after b:0 → one rebase order gives "AY", the other "YA".

The root cause is that when a position is deleted, its document order slot vanishes — when the anchor is rebased against the deletion, it has no reference point to converge to.

This decision supersedes the "first cut" comments in `anchor.ts` (`survivorsBefore`) and `islands.ts` (`insertOrdered`).

## Decision

**Representation:** Dead positions are retained as **dead runs in the sequence** (a `deleted` flag on runs; a partial delete splits the run so every run is uniformly live or dead), NOT as a side-set of ids. A tombstone's entire value is preserving the dead position's document order, which a bare `Set<PositionId>` cannot. Runs must remain ordered.

**Address spaces:** Two spaces govern document access:
- **Live-space** (visible): skips dead runs entirely; offset-to-run lookups only traverse live positions. Used by user-facing APIs and anchor resolution when seeking insertion points after live content.
- **Full-space** (with tombstones): includes dead runs; every run (live or dead) has a position in the sequence. Used by anchor resolution to find the exact tombstoned spot, insert placement to bind anchors, and `isDeleted` queries.

Naming convention: every function in `doc.ts` declares in its doc-comment which space(s) it consumes and returns (e.g., `positionCount(doc): number` returns LIVE-space count; `offsetOf(doc, id): number` assumes full-space input if called on a doc with tombstones).

**Garbage collection:** Safe tombstone compaction requires version-vector machinery in the sync layer ("all peers have seen this delete"). Unbounded retention is accepted for M0. Log the policy, do not implement compaction yet.

## Consequences

- `survivorsBefore(anchor, deleted, inserted)` in `anchor.ts` is deleted; re-anchoring is exact: an anchor deleted and re-inserted converges to its exact tombstoned spot, eliminating rebase-order divergence.
- Every deletion inserts a dead run into the sequence, preserving all document order invariants. User-facing functions (materialize, positionCount, etc.) skip dead runs automatically.
- Projection code must be aware of both spaces: anchor resolution reads full-space; rendering reads live-space.
- If future GC machinery becomes available, compaction must preserve all document-order properties (tombstones cannot be reordered, only deleted entirely when version-vector consensus is reached).
