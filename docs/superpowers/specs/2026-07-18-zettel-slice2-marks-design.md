# Zettel Slice 2 — Marks — Design Spec

*Date: 2026-07-18. Builds on the M0 tracer bullet (Slices 0–1, merged). Realizes the mark layer from HANDOVER.md §2/§3.9 ("marks are Peritext-shaped in storage — anchored ops, expansion behavior — read as resolved attributes via `attributesAt(pos)`"). Also discharges the ADR 002 debt (activate `bias`) and the M0 final-review debt (upgrade `anchorStability` to a correctness oracle).*

## Goal

Add rich-text formatting as an anchored, CRDT-convergent mark layer beside the sequence, without making runs the source of truth for formatting. Keep the fuzz harness green and add a mark-resolution convergence property.

## Settled inputs (not relitigated)

Sequence is truth; marks are anchored ops, not run state. Peritext-shaped storage. Offsets ephemeral, anchors durable. Headless core, zero runtime deps in `@zettel/model`.

## Decisions (brainstormed 2026-07-18, approved)

1. **Marks are a separate anchored op-log on the document**, not stored on runs. `Doc` gains `markOps: readonly MarkOp[]`. `TextRun.attrs` is no longer the source of truth for formatting (kept as a field for now, always `EMPTY_ATTRS`; formatting is resolved from `markOps`).
2. **Conflict resolution is last-writer-wins by a total order on `MarkOpId`.** For a given `type` at a given position, the op with the greatest `MarkOpId = (agent, counter)` whose span covers the position wins; `add` sets the value, `remove` clears it. Deterministic total order ⇒ order-independent resolution ⇒ convergence at read time.
3. **Expansion behavior IS anchor bias.** A mark's endpoints are `(positionId, bias)` anchors. Whether newly-inserted text at a boundary inherits the mark falls out of how the endpoint anchors re-resolve after a splice — which requires `resolveAnchor` to honor `bias` (the ADR 002 activation). Per-type policy lives in `markConfig[type] = { startBias, endBias }`.
4. **One Lamport clock per agent** serves both positions and mark ops. `MarkOpId` shares `PositionId`'s `(agent, counter)` shape and is drawn from the same `Allocator`. No parallel id system; matches Peritext/Automerge.
5. **Mark ops rebase for free.** Endpoints are position-stable anchors, so a `mark` op is unchanged by a concurrent `splice` (`rebase(markOp, over) = markOp`). Concurrent mark-over-mark commutes because resolution is a fold over the total-ordered op set at *read* time — nothing to rewrite at rebase time. Convergence lives entirely in `attributesAt`.

## Model additions (`@zettel/model`)

- `MarkOpId = PositionId` (structural), ordered by `pidCompare`.
- `MarkAction = "add" | "remove"`.
- `interface MarkOp { id: MarkOpId; type: string; action: MarkAction; start: Anchor; end: Anchor; value?: unknown }` — span is `[start, end)`.
- `interface Doc { readonly runs: readonly Run[]; readonly markOps: readonly MarkOp[] }` — `doc(...)` fixture defaults `markOps` to `[]`; all existing code updated to carry `markOps` through.
- New op: `interface MarkChange { op: "mark"; markOp: MarkOp }`; `Op = Splice | MarkChange`. `applyOp` for `MarkChange` appends the op to `markOps`; `splice` leaves `markOps` untouched (anchors re-resolve at read time).
- `attributesAt(doc: Doc, offset: number): Attrs` — resolve LWW marks covering the position at `offset`. For each `type`, among ops of that type whose resolved `[startOffset, endOffset)` covers `offset`, take the max-`MarkOpId`; `add`→include `value`, `remove`→omit.
- Authoring helpers: `addMark(doc, from, to, type, value?)` and `removeMark(doc, from, to, type)` build a `MarkChange` whose endpoint anchors use `markConfig[type]` biases; `markConfig` is a small typed table with a default (`startBias: "before"`, `endBias: "after"` — expanding, bold-like) overridable per type.

## Bias activation (discharges ADR 002)

- `resolveAnchor` and `anchorAt` honor `bias`: `"before"` binds to the position at `offset`, `"after"` to the position at `offset - 1` (current behavior). New tests distinguish the two, including behavior after an insert at the anchor point (the expansion case).
- Mark endpoint anchors carry the type's configured bias, so an insert at a boundary is included or excluded deterministically.

## Projection (`@zettel/projection`)

- `project` splits each text run at mark boundaries and tags each resulting text node with the `Attrs` from `attributesAt`. Still pure, still total.

## Fuzz (`@zettel/fuzz`)

- Generators emit `addMark`/`removeMark` ops (a small set of types, boolean + valued) interleaved with splices.
- New property **markConvergence**: `attributesAt(pos)` agrees at every position across both rebase orders.
- Upgrade **anchorStability** from a consistency check to an **oracle-based correctness** check (single-agent expected offset), parametrized over both biases.

## Slice roadmap (tracer → thicken)

- **2a** — bias activation in `anchorAt`/`resolveAnchor` + tests (foundation for expansion).
- **2b** — `MarkOpId`, `MarkOp`, `Doc.markOps`, `MarkChange` op + `applyOp`, `doc()` fixture default; carry `markOps` through `apply`/`splice`.
- **2c** — `attributesAt` LWW resolution + `addMark`/`removeMark` + `markConfig` expansion.
- **2d** — `rebase` for `MarkChange` (identity) + splice-preserves-markOps + unit convergence tests (concurrent add/remove same type; add + splice at boundary).
- **2e** — projection styled segments.
- **2f** — fuzz: mark generators + `markConvergence` + `anchorStability` oracle upgrade.

## Non-goals for Slice 2

Islands/inline objects (Slice 3), full correction set (Slice 4), incremental projection (M2), grapheme APIs, the 100k fuzz exit (Slice 5). Mark expansion is bias-driven only; no per-op survival lattice (LWW only).

## Open questions carried forward

- Whether valued marks (e.g. link href) need interval splitting semantics beyond LWW when spans partially overlap — revisit if fuzz surfaces it.
- `markConfig` authoring model (inline table vs facet) — aligns with the still-open facet API question; keep a plain table at Slice 2.
