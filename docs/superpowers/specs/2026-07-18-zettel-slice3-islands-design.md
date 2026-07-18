# Zettel Slice 3 — Islands — Design Spec

*Date: 2026-07-18. Builds on Slices 0–2 (merged). Realizes object content from HANDOVER.md §2/§3: islands (`{id, type, props, slots}`, recursive — each slot a full sequence), inline objects (zero-width atom, no slots), and the third op family (`island`). Delivers the handover's headline island demand: the concurrent add-row / delete-column table acid test at the model level.*

## Goal

Add object content (tables, figures, embeds, mentions, math) as atoms in the sequence, with recursively-editable slots, without breaking the settled architecture. Islands are the only seams in the address space. Keep the fuzz harness green and add convergence properties for nested edits and table structural ops.

## Settled inputs (not relitigated)

Sequence is truth; projection is pure. Continuous text, islands are the only seams (no global flattened address space across islands). Three-op algebra (`splice`/`mark`/`island`). Offsets ephemeral, anchors durable. Headless core, zero runtime deps in `@zettel/model`.

## Decisions (brainstormed 2026-07-18, approved)

1. **Two new atoms in the `Run` union**, each occupying exactly one position (like a marker):
   - `IslandRun = { kind: "island", id, islandType, props, slots }` — recursive object content.
   - `InlineObjectRun = { kind: "inline-object", id, objectType, props }` — zero-slot atom (mention, math).
   Because they are single-position atoms, all of Slices 1–2 (splice, marks, anchors, projection) work *around* them unchanged.
2. **A slot is a full nested `Doc`.** `slots: Readonly<Record<SlotId, Doc>>` — recursively `{ runs, markOps }`, and may itself contain islands. Every sequence, at any depth, has identical internal addressing.
3. **Path-scoped ops (option A).** An edit inside a slot names its target sequence via `path: Path`, where `Path = readonly IslandStep[]` and `IslandStep = { islandId: PositionId; slotId: SlotId }` (empty path = top-level sequence). `applyOp` walks the path to the target slot's `Doc`, applies the op there, and rebuilds the spine. **Path lives on the op (routing), NOT on the anchor** — once routed, marks are stored in the target `Doc.markOps` and resolved locally; anchors stay `(ref, bias)`. This reuses the entire splice/mark/anchor algebra inside slots.
4. **Edits into a deleted island drop.** If a concurrent op deletes an island, an op whose path routes into it finds no island at apply time and becomes a no-op. Both rebase orders converge to "island gone, its slot edits gone with it" — so `rebase` needs no rewrite for this case; apply-time drop suffices.
5. **Ops on different paths commute.** `rebase` transforms two ops only when they target the *same* path (then existing splice-over-splice / mark-passthrough applies). Different paths (different sequences or different slots) are independent — no transformation.
6. **Table island = ordered id-lists + sparse cell map.** `props: { rowIds: PositionId[]; colIds: PositionId[] }`; cells live in `slots` keyed by `\`${rowId}|${colId}\``, **absent = empty `Doc`**. The `island` op family: `addRow`/`removeRow`/`addColumn`/`removeColumn`. Structural ops touch only `rowIds`/`colIds` (add = insert-after-with-id-tiebreak, remove = filter). Reachable cells = `rowIds × colIds`. Concurrent add-row + delete-column touch *different* id-lists ⇒ commute trivially; two concurrent add-rows (same list) tiebreak by id (same discipline as splice inserts). This makes the acid test converge by construction.

## Model additions (`@zettel/model`)

- `type Props = Readonly<Record<string, unknown>>`; `type SlotId = string`.
- `IslandRun`, `InlineObjectRun` added to `Run`; `runLength` = 1 for both; `doc.ts` generalized so all id-based single-position atoms (marker, island, inline-object) share one code path in `positionIdAt`/`offsetOf`; `materialize` renders islands/inline-objects as `"￼"` (OBJECT REPLACEMENT CHARACTER).
- Fixtures: `island(id, type, props, slots)`, `inlineObject(id, type, props)`.
- `type IslandStep = { islandId: PositionId; slotId: SlotId }`; `type Path = readonly IslandStep[]`.
- Every op gains `readonly path?: Path` (undefined ⇒ top-level). `applyOp` routes by path (recursive walk; missing island ⇒ op dropped). `spliceAt`/`addMark`/`removeMark` gain an optional trailing `path` argument (default `[]`).
- `rebase`: same-path ops transform as today; different-path ops pass through unchanged.
- `island` op family: `interface IslandChange { op: "island"; path?: Path; islandId: PositionId; change: TableChange }`; `TableChange` = `addRow`/`removeRow`/`addColumn`/`removeColumn` (each carries the new/target `PositionId` and, for adds, an `after: PositionId | "start"` for ordered insertion). Table helpers: `tableIsland(...)`, `addRow`/`removeRow`/`addColumn`/`removeColumn` builders; `cellAt(island, rowId, colId): Doc` (empty default); `tableCells(island): { rowId, colId, doc }[]` (reachable cells).

## Projection (`@zettel/projection`)

- `project` renders an `IslandRun` as an `IslandNode { kind, id, islandType, props, slots: Record<SlotId, ProjTree> }` (each slot recursively projected), and an `InlineObjectRun` as an `InlineObjectNode`. Table islands project their reachable cells (`rowIds × colIds`) as a grid of projected cell trees. Still pure, still total — never throws on any island/slot configuration.

## Fuzz (`@zettel/fuzz`)

- Generators can build base docs containing an island with editable slots, and emit path-scoped splice/mark ops into slots plus `island` structural ops on a table.
- New properties: **nestedConvergence** (concurrent ops into the same slot, into different slots, and edit-into-deleted-island converge — via a deep materialize that includes slot content); **tableConvergence** (concurrent structural ops converge — reachable cells `rowIds × colIds` agree across both rebase orders). Projection-totality extended to islands. Green at 2000 iterations.

## Slice roadmap (tracer → thicken)

- **3a** — `IslandRun` + `InlineObjectRun` atoms; `doc.ts` atom generalization; fixtures; `materialize` sentinel; projection renders islands/inline-objects (recursively projecting slots); projection totality with islands. Splice/marks/anchors verified unaffected by island atoms.
- **3b** — path on ops; `applyOp` routes into slots (missing-island drop); `rebase` different-path independence; `spliceAt`/`addMark`/`removeMark` path args; unit convergence: same-slot, different-slot, edit-into-deleted-island.
- **3c** — table island model (ordered id-lists + sparse cells) + `island` op family (add/remove row/column) + `cellAt`/`tableCells`; the concurrent add-row/delete-column convergence regression.
- **3d** — fuzz: island-aware generators + `nestedConvergence` + `tableConvergence` + projection totality over islands, green at 2000.

## Known limitations (out of scope for Slice 3, log for later)

- `invert`/`compose` remain **top-level splice-only**; inverting a path-scoped or `island` op is deferred (undo slice). Add an `op.op`/`path` guard if undo is extended.
- Cross-agent re-anchoring first cut (unchanged from M0) still applies within each sequence.
- Selection-envelopment law, focus traversal, and slot-as-nested-surface coordination are UI concerns (M4) — Slice 3 is model-only.
- Cell garbage from removed rows/cols is left unreachable (not pruned) — a compaction concern, not correctness.

## Open questions carried forward

- Cell-map key encoding and whether islands need a typed schema registry (islandType → structural op set) vs. the ad-hoc table handling here — revisit when a second island type (figure/embed) lands.
- Whether ordered id-lists (rowIds/colIds) should themselves be full sequences (to get mark/splice-grade convergence machinery) or stay plain arrays with an insert-tiebreak — plain arrays for Slice 3.
