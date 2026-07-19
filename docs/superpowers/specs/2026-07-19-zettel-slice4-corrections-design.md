# Zettel Slice 4 — Corrections & Richer Markers — Design Spec

*Date: 2026-07-19. Builds on Slices 0–3 (merged). Realizes "validity is interpretation" (HANDOVER.md §3.4) and the correction concept (§2): deterministic projection-time rules that render weird marker configurations sensibly instead of rejecting them, optionally emitting undoable repair transactions — never silent mutation. Also delivers marker nesting (parent-ref hierarchy reconstructed at projection time) and the concurrent indent + turn-into + split nasty case.*

## Goal

Make the projection reconstruct marker hierarchy from parent refs and render *any* marker configuration coherently via a deterministic correction rule set, while block-property edits (turn-into, indent) reuse the mark layer for convergence. Keep the fuzz harness green and add projection-totality + correction-determinism properties.

## Settled inputs (not relitigated)

Sequence is truth; hierarchy is reconstructed at projection time (never stored as a tree). Validity is interpretation — no schema rejection, no normalization loops; corrections at projection time. Three-op algebra (splice/mark/island) — no fourth op family. Corrections may emit ordinary undoable repair transactions, never silent mutation. Projection is pure and total.

## Decisions (brainstormed 2026-07-19, approved)

1. **Block properties (`blockType`, `parent`) are edited as marks at the marker's position (option A).** A marker's *effective* block type and parent resolve via `attributesAt(markerOffset)`, falling back to the marker run's initial `markerType`/`parent`. `turnInto` and `indent` are thin wrappers over `addMark` (types `"blockType"` / `"parent"`). This reuses the mark LWW machinery — concurrent turn-intos/indents converge for free — and adds NO fourth op family. Block-attribute marks use a marker-hugging config (`{ startBias: "before", endBias: "after" }`) so their span always covers exactly the one marker position, stable under surrounding edits.
2. **Marker hierarchy is reconstructed at projection time from effective parent refs.** Projection segments the sequence into blocks (each marker opens a block; text/atoms between markers are the preceding block's inline content), resolves each block's effective type/parent, and builds a forest via parent links.
3. **Corrections are plain functions (not declarative).** Deterministic, total, applied at projection time. The set: empty-document; orphaned-parent (parent id absent → root); cycle (parent chain revisits a node → break deterministically); invalid-nesting (marker under a type that can't contain it → promote to a sensible level via a small containment table); marker-inside-island-slot (handled naturally: projection recurses per-slot `Doc`, so a parent ref not resolvable within a slot is just an in-slot orphaned-parent).
4. **Corrections may surface repair transactions, but projection never mutates.** A sibling `corrections(doc): Repair[]` (each `Repair = { reason, tx: Transaction }`) reports the ordinary, undoable transactions that would normalize the doc. The app applies them or not. `project` stays pure and total and renders the corrected view regardless.
5. **The nasty case reduces to existing convergence.** Concurrent indent + turn-into + split = mark + mark + splice, all already-proven convergent; Slice 4 adds the assertion that the *projected corrected tree* is identical across orders and never throws.

## Model additions (`@zettel/model`)

- `markConfig` gains `blockType` and `parent` entries (`{ startBias: "before", endBias: "after" }`).
- `blockTypeAt(doc, markerOffset): string` and `parentAt(doc, markerOffset): PositionId | undefined` — effective values (mark override ?? marker run field).
- `turnInto(doc, markerId, blockType, id, path?): MarkChange` and `indent(doc, markerId, parentId, id, path?): MarkChange` — resolve the marker's offset, build a block-attribute `addMark` over `[markerOffset, markerOffset+1)`.
- Richer marker fixtures: `marker(id, type, attrs?, parent?)` already supports parent; add named helpers if useful (`heading`, `listItem`) or just use `marker` with types.

## Projection (`@zettel/projection`)

- `BlockNode` gains nested `children: BlockNode[]` (child blocks) alongside `inline: InlineNode[]` (its own text/atoms). `ProjTree.children` is the root forest.
- `project` reconstructs the tree: segment → resolve effective type/parent via `blockTypeAt`/`parentAt` → build forest with corrections applied → recurse into island slots (per-slot corrections).
- Corrections module: `applyCorrections(blocks) → correctedForest` (orphaned-parent, cycle, invalid-nesting via a containment table). Pure, total.
- `corrections(doc): Repair[]` — the repair transactions (e.g., an orphaned marker's dangling parent → an `indent`-to-root or parent-clearing tx).

## Fuzz (`@zettel/fuzz`)

- Generators build docs with nested markers (parent refs, including deliberately weird ones — orphans, cycles, cross-slot) and emit concurrent block-property edits (turnInto/indent) + splits.
- New properties: **projectionTotalityRich** (project never throws on any marker/parent configuration, including cycles and orphans); **correctionDeterminism** (same doc → identical corrected tree; and the concurrent indent+turn-into+split pair converges to the same projected tree across both rebase orders). Green at 2000.

## Slice roadmap (tracer → thicken)

- **4a** — projection reconstructs the nesting tree from `parent` refs (static marker fields first); `BlockNode.children`.
- **4b** — block-attribute marks: `markConfig` entries, `blockTypeAt`/`parentAt`, `turnInto`/`indent`; projection uses effective values.
- **4c** — correction rule set (orphaned-parent, cycle, invalid-nesting) in a corrections module; projection applies them; totality on weird trees.
- **4d** — `corrections(doc): Repair[]` repair transactions (pure); the concurrent indent + turn-into + split convergence + correction regression.
- **4e** — fuzz: weird-tree generators + concurrent block-property edits; projectionTotalityRich + correctionDeterminism green at 2000.

## Known limitations (out of scope for Slice 4, log for later)

- The containment table for invalid-nesting is a minimal starter set (e.g., heading/paragraph at root or under list-item; list-item under list); a full schema-authoring model is a later concern (aligns with the open facet API question).
- Repair transactions are surfaced but not auto-applied; an undo/repair UX is M4+.
- `invert` of block-attribute marks rides on the existing "mark ops not invertible yet" guard (undo slice).
- Human-sampled "corrections produce *reasonable* results" verdict is part of the Slice 5 / M0 exit, not this slice.

## Open questions carried forward

- Correction composition/tie-break when multiple corrections apply to the same marker (order of application) — pick a deterministic order (orphaned-parent → cycle → invalid-nesting) and log it as an ADR.
- Whether `blockType`/`parent` marks should be a distinct op-metadata channel vs. general marks long-term — general marks for now (§5 open, revisit with facets).
