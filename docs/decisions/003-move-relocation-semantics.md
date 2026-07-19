# 003 — Relocation (move) semantics for object content

- **Status:** Proposed — decide at M0 exit; do not implement during Slice 3
- **Date:** 2026-07-19
- **Relates to:** Slice 3 design spec decision 4 ("edits into a deleted island drop"); Slice 3 spec open questions; design-review session 2026-07-19 (page-builder stress test).

## Context

The model has no relocation primitive. Moving an island (or any block) is currently expressible only as delete + reinsert — legitimate under resurrection semantics (re-inserting the same PositionIds is identity-preserving), but it interacts badly with Slice 3's apply-time drop rule: a concurrent op whose `path` routes into the island finds no island *at the old location* and becomes a no-op. That rule is **correct for deletion** ("island gone, its edits gone with it") and **lossy for relocation** ("island moved, edits into it should follow").

Two observations from the 2026-07-19 design review:

1. **Within-container reorder is already solved** wherever children are ordered id-lists (the table `rowIds`/`colIds` pattern): reorder touches the list, content edits touch slots — disjoint fields, commute by construction. This generalizes to layout containers (`childIds`). No ADR needed for that case.
2. The unsolved case is **cross-sequence relocation** (drag a card from column A to column B; move a section between pages). This is the dominant edit in move-heavy products (page builders, block editors) and cannot be composed from existing ops without the lossy-drop problem.

Additionally, `path` routing is identity-based *per nesting level* (`IslandStep.islandId` matched by `pidEquals`) but not global: an op bound to a stale path cannot find an island that has moved.

## Proposed direction (not yet decided)

- Treat `path` as a **routing hint, not a location contract**: resolve the target island by identity at apply time (global id lookup; the M1 sum-tree's ID index makes this cheap). An op routed to an island that has *moved* applies at its new location; an op routed to an island that is *deleted* still drops.
- Introduce relocation as an identity-preserving operation (either a `move` member of the island op family, or delete+reinsert-same-ids formally blessed with re-route semantics — to be decided).
- New fuzz property `moveConvergence`: concurrent (move island X) × (edit inside X) converges to "moved, with edit applied"; concurrent move × move resolves LWW by op id; concurrent move × delete resolves to deleted.

## Immediate guardrails for Slice 3b (actionable now)

- Do not foreclose identity routing: keep `IslandStep` carrying `islandId` (it does), and document in `applyOp` that path matching is a first cut of identity resolution, not a semantic commitment to literal location.
- Name the drop-on-missing-island tests for **deletion** semantics specifically (e.g. `edit into a concurrently DELETED island drops`), so relocation semantics are not accidentally pinned by test names.

## Consequences

- Undo of a move must restore the previous location (invert extension; currently invert is top-level splice-only — this joins the deferred undo slice).
- Decide only with evidence: after M0 exit, and only if a move-heavy use case (page builder / block editor) is prioritized. Until then this stays Proposed.
