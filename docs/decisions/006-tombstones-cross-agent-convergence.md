# 006 — Tombstones: preserving document order across deletes for cross-agent convergence

- **Status:** Accepted
- **Date:** 2026-07-19
- **Relates to:** Slice 5 (tombstones), `packages/model/src/anchor.ts`, `packages/model/src/ops.ts`, `packages/model/src/islands.ts`, `packages/model/src/doc.ts`, cross-agent re-anchor divergence regression.

## Context

Concurrent editing can leave an insert's anchor pointing at a position that was deleted concurrently on another agent, violating convergence: the same insert can anchor differently depending on rebase order. The confirmed divergence: base "BA" (B=b:0, A=a:0), agent x deletes b:0, agent y inserts "Y" after b:0 → one rebase order gives "AY", the other "YA".

The root cause is that when a position is deleted, its document order slot vanishes — when the anchor is rebased against the deletion, it has no reference point to converge to.

This decision supersedes the "first cut" comments in TWO places that both re-anchor by counting survivors: `anchor.ts`'s `survivorsBefore(doc, ref)` AND `ops.ts`'s separate `survivorsBefore(atoms, ref)` (the latter, reached via `applyOp`'s collapse-index path, is the one that actually produces the "AY" divergence during insert placement). Both are deleted in the tombstone fix. Also supersedes `islands.ts`'s `insertOrdered` cross-agent fallback.

## Decision

**Representation:** Dead positions are retained as **dead runs in the sequence** (a `deleted` flag on runs; a partial delete splits the run so every run is uniformly live or dead), NOT as a side-set of ids. A tombstone's entire value is preserving the dead position's document order, which a bare `Set<PositionId>` cannot. Runs must remain ordered.

**Address spaces:** Two spaces govern document access:
- **Live-space** (visible): skips dead runs entirely; offset-to-run lookups only traverse live positions. Used by user-facing APIs and anchor resolution when seeking insertion points after live content.
- **Full-space** (with tombstones): includes dead runs; every run (live or dead) has a position in the sequence. Used by anchor resolution to find the exact tombstoned spot, insert placement to bind anchors, and `isDeleted` queries.

Naming convention: every function in `doc.ts` declares in its doc-comment which space it **consumes** and which it **returns** — separately, because the one function that straddles both spaces (`offsetOf`) is the main new bug surface:
- `positionCount(doc): number` → returns a LIVE-space count.
- `positionIdAt(doc, offset)` → **consumes** a LIVE offset (skips tombstones), returns the id there.
- `offsetOf(doc, id)` → **scans FULL-space** (walks tombstoned runs too, so any id resolves) but **returns a LIVE-space offset**: the id's own live offset if live, or the collapse-point live count (live positions before it) if the id is dead. This live return value is what `resolveAnchor` uses directly as the anchor's live offset — do not treat `offsetOf`'s return as full-space.
- `materialize(doc)` → LIVE-space rendering. `isDeleted(doc, id)` → FULL-space predicate.

**Garbage collection:** Safe tombstone compaction requires version-vector machinery in the sync layer ("all peers have seen this delete"). Unbounded retention is accepted for M0. Log the policy, do not implement compaction yet.

## Consequences

- Both `survivorsBefore(doc, ref)` in `anchor.ts` and `survivorsBefore(atoms, ref)` in `ops.ts` are deleted; re-anchoring is exact: an insert whose anchor was concurrently deleted binds to the retained tombstone's exact spot, eliminating rebase-order divergence.
- Every deletion inserts a dead run into the sequence, preserving all document order invariants. User-facing functions (materialize, positionCount, etc.) skip dead runs automatically.
- Projection code must be aware of both spaces: anchor resolution reads full-space; rendering reads live-space.
- If future GC machinery becomes available, compaction must preserve all document-order properties (tombstones cannot be reordered, only deleted entirely when version-vector consensus is reached).
