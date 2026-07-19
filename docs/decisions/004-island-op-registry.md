# 004 — Island op registry (typed islandType → structural op set)

- **Status:** Proposed — the spec's own waiting condition is now met; prototype after Slice 3, freeze with the facet API
- **Date:** 2026-07-19
- **Relates to:** Slice 3 design spec open question ("whether islands need a typed schema registry (islandType → structural op set) vs. the ad-hoc table handling — revisit when a second island type lands"); HANDOVER §5 facet API open question.

## Context

Slice 3c hardcodes the structural op vocabulary to one island type (`TableChange`: add/remove row/column). The spec deferred a general registry until "a second island type lands." The 2026-07-19 design review produced two concrete second data points, both designed on paper without new convergence machinery:

1. **Merged cells (colspan/rowspan) on the table type**: `merges: [{id, anchor, rows: PositionId[], cols: PositionId[]}]` in props; `mergeCells`/`unmergeCells` ops; covered cells listed by id (so concurrent row/col removal composes by id-filtering, like `deleteIds`); overlapping merges resolve LWW by op id; degenerate configurations (deleted anchor, non-rectangular cover) handled by deterministic projection-time corrections; unmerge restores hidden slot content for free (sparse map is never pruned).
2. **Layout containers (page builder)**: `stack`/`grid` islands with `props: {childIds: PositionId[], per-child layout props}` and slots keyed by child id; reorder/resize as structural ops on props; reorder × content-edit commute by field-disjointness (the rowIds pattern generalized).

Both reuse exactly three disciplines — ordered id-lists, identified op values with LWW tiebreak, corrections for weird merge outcomes — and both need to extend the island op vocabulary, which today they cannot.

## Proposed shape (not yet decided)

An islandType registry, roughly `defineIslandType(type, { ops, corrections, project })`, where:

- each structural op **declares which props fields it touches**, so commutation is by construction (disjoint fields commute; same-field conflicts resolve LWW by op id) and `rebase` stays fully generic — no per-type rebase code, ever;
- correction rules are deterministic, total, projection-time (per the settled corrections model);
- this API is the facet question (§5.10) in miniature: prototype the registry against table + one second type (spans or a stack container) end-to-end **before** freezing any facet surface syntax, per the handover's guidance to prototype against a real extension first.

## Consequences

- `IslandChange` becomes generic over registered op sets; the `TableChange` union is the first registrant, not a special case.
- Fuzz gains per-type structural generators driven by registry metadata (which fields an op touches ⇒ which convergence properties apply).
- Registry design decisions feed directly into (and should not pre-empt) the broader facet/extension API.
