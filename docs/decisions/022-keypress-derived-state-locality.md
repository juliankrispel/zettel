# ADR 022 - Keypress derived-state locality

- **Status:** Accepted 2026-08-02
- **Relates to:** [ADR 010](010-secondary-index-incrementalization.md),
  [ADR 011](011-project-phase-sublinearization.md), and
  [ADR 021](021-silence-at-a-boundary.md).

## Decision

Nothing downstream of a keypress may be O(record).

Derived read-side state is invalidated by what changed, not by the fact that a frame happened. The
allowed invalidation inputs are the data model's own change facts: `changedChunks`, transaction op
kinds, `store.lineage`/`store.prevLineage`, and mark log identity. A frame, render pass, schedule
tick, selection move, or repeated consumer call is not evidence that the whole record changed.

Any derived layer that still has a recompute-from-scratch path must name the known clients of that
path in a header comment. "No realistic op reaches here" is not an acceptable invariant; it is only
a claim waiting for undo, collaboration, or a UI pass to disprove it.

## Context

Three recent perf failures had the same shape:

- `mentionableSeats` recomputed record-wide state after ordinary typing.
- `sumtree` sent undo-shaped revive splices through a rebuild-everything fallback.
- `decorationsFor` called `readThreads` from both project and marginalia paint on each keypress.

The shared bug was not a slow helper. It was letting downstream code ask the whole record a question
because the UI scheduled work, rather than because the transaction changed the thing being derived.

## Enforcement

Perf gates for derived read-side state must spy on calls, not wall time. The test should make the
forbidden O(record) work impossible to hide behind a fast machine:

- A pure text splice in prose must not call thread readers, mention scans, or other record-wide
  derived readers.
- A transaction that changes the derived domain must recompute once per committed document version,
  even if project and paint both consume the answer.
- Mutating away the memo key or cause predicate must make the gate fail red.

This is the standing pattern for any future derived-state layer: first name the invalidation cause,
then memoize by the model identity that proves sameness, then add a spy-on-calls regression.
