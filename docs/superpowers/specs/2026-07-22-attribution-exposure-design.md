# Attribution exposure — thin readers over the address-is-the-byline

- **Status:** Approved for planning (Julian), 2026-07-22. DX-layer slice (brief §6/§9.3). New branch
  `attribution-exposure` off `main`. **`showDeleted` is queued directly behind this** (it consumes these
  readers — `authorOf` + `deleterOf`).
- **Relates to:** the [DX API brief](../../devx-api-brief.md) §6 ("attribution in userland — exposure, not
  construction: the address is the byline") and §9.3; the [unified-id-clock slice](../../unified-id-clock-verdict.md)
  (one Lamport-style monotonic counter per agent — counters are sparse/jumping, NOT dense); ADR 006 (the
  liveness register — `livenessId` attributes deletes); ADR 012 (undo/LWW semantics — mark provenance under a
  tie); the [paint-decorations slice](../../paint-decorations-verdict.md) (per-author coloring consumes
  `authorship`). Probe 2 / `@zettel/react` remain held.

## Purpose

Every position has a permanent name whose `agent` field IS its author — so attribution is a **field read, not a
lookup, and it cannot drift** (renaming is forbidden). This slice EXPOSES that as thin readers over existing
structure (no new machinery): who authored a position (alive or dead), the authorship map of a range (RLE run
boundaries are authorship boundaries by construction), who applied a mark (who bolded ≠ who wrote), who deleted
a position (off the liveness register), and what an agent added since a watermark. The visible payoff:
per-author coloring on the just-shipped paint layer.

## Grounding (measured, not assumed)

`PositionId = {agent, counter}` (`ids.ts`); `positionIdAt(doc, offset)` addresses LIVE space, `offsetOf`/
`isDeleted` address FULL space — a tombstone keeps its `PositionId`, so `authorOf(id) = id.agent` answers dead
or alive. Each run carries `livenessId?: PositionId` — the LWW identity of the op that last flipped its
liveness (ADR 006); when a run is `deleted`, `livenessId.agent` is the **deleter** (absent on a
freshly-inserted, never-deleted atom). `attributesAt` folds marks LWW by `pidCompare(op.id, …)` (agent, then
counter) — the winning op's `id.agent` is the mark's author; `MarkOpId = PositionId`. Counters come from the
unified id clock (Lamport-seeded): per agent they are monotonic but **sparse** — an agent's counters can jump.

## Scope

**In (`@zettel/model`):** five readers — `authorOf`, `authorship`, `markAuthorOf`, `addedSince`, `deleterOf` —
with unit tests, the Pin-2 authorship⇔authorOf differential (a fast-check property in `@zettel/fuzz` over the
multi-agent corpus), the Pin-3 lost-LWW-tie mark-provenance characterization, and the Pin-4 jumping-counter
window test. **In (`@zettel/view-dom` demo + e2e):** a per-author-coloring decorator (`authorship(doc)` →
per-agent `class` decorations through the paint layer) + a small real-Chromium e2e. No model behavior change —
only additive pure readers.

**Out (deferred, each with a reason):** **`showDeleted` projection** → the next slice (consumes `authorOf`/
`deleterOf`). **A `@zettel/editor` userland wrapper** (`editor.authorOf`/`authorship`) → thin; the model readers
are the deliverable, wrap later if a userland ergonomic is wanted. **Paste / op-meta provenance nuances** (brief
§6 caveats: retyping makes it yours; paste mints new ids; agent-id→human is the app's trust boundary) →
doc-level, not code. **Margin badges / attribution UI** → app-level. No `@zettel/model` behavior change.

## Architecture (the five readers, all pure `@zettel/model`)

### A. `authorOf(id: PositionId): AgentId`
`= id.agent`. The named, drift-proof byline. Works on a tombstoned id (the id carries its author regardless of
liveness). For a live offset, compose `authorOf(positionIdAt(doc, offset))`.

### B. `authorship(doc: Doc, from: number, to: number): readonly { from: number; to: number; agent: AgentId }[]`
A **run-boundary walk** over live-space `[from, to)`: iterate live runs, take each run's author (`text` →
`startId.agent`; marker/island/inline-object → `id.agent`), and emit a segment per MAXIMAL contiguous
same-agent span (coalescing adjacent same-agent runs; splitting at agent changes). Half-open, clamped to
`[from, to)`. RLE run boundaries are authorship boundaries by construction, so this is exact and O(runs).

### C. `markAuthorOf(doc: Doc, offset: number, markType: string): AgentId | undefined`
Replicate `attributesAt`'s LWW winner for `markType` at `offset` (the IDENTICAL fold: half-open `[s,e)` via
`resolveAnchor`, winner by `pidCompare(op.id, cur.id) > 0`), and return the winning op's `id.agent` — but only
when the winner's `action === "add"` (an active mark); `undefined` if no op covers, or the winner is a
`remove`. Under a lost LWW tie, the `pidCompare`-max op is the winner and its author is reported (ADR 012).

### D. `addedSince(doc: Doc, agent: AgentId, watermark: number): readonly PositionId[]`
FULL-space (a position is "added" when it was inserted, whether or not later tombstoned): every run's position
ids with `id.agent === agent && id.counter >= watermark`, in document order. A text run of length n expands to
its n position ids (`startId.counter + i`); markers/islands/inline-objects are one id. **Counters are sparse**
— never assume a dense `[watermark, max]` range; filter by the actual ids present.

### E. `deleterOf(doc: Doc, id: PositionId): AgentId | undefined`
The agent who tombstoned `id`, off the liveness register: find the run owning `id`; if `deleted` and it carries
a `livenessId`, return `livenessId.agent`; otherwise `undefined` (a live position, a never-deleted atom, or a
foreign id). This is the "in the deleter's colour" input `showDeleted` will consume.

## Gates (the four pins are explicit)
- **Basics:** `authorOf({agent:"x",counter:7})` === "x"; `authorship` of a single-author doc is one segment
  spanning the range; `markAuthorOf` on an unmarked offset is `undefined`; `addedSince` with a watermark above
  all counters is empty; `deleterOf` of a live position is `undefined`.
- **PIN 1 — `authorOf` on a tombstoned position:** insert text by agent A, delete it (agent B), then
  `authorOf(<the tombstoned id>)` still === "A" (the DEAD still answer with their AUTHOR — the setup for
  `showDeleted`). Correspondingly `deleterOf(<that id>)` === "B".
- **PIN 2 — `authorship`⇔`authorOf` differential (fast-check, `@zettel/fuzz`):** over a multi-agent corpus
  (build a doc from concurrent edits by ≥2 agents so runs from different authors interleave), for every doc:
  the segments of `authorship(doc, 0, positionCount(doc))` must exactly reconstruct `authorOf(positionIdAt(doc,
  off))` for EVERY live offset `off` — i.e. the range walk agrees with per-position authorship, ESPECIALLY
  across run boundaries (no off-by-one at a boundary, no dropped/merged segment). Also assert segments are
  contiguous, non-overlapping, cover `[0, count)`, and never have two adjacent same-agent segments (maximality).
- **PIN 3 — mark provenance under a lost LWW tie (characterization):** two `add` mark ops of the SAME `type`
  over overlapping ranges with DIFFERENT `MarkOpId`s (one loses the LWW tie to the `pidCompare`-max). At an
  offset both cover, `markAuthorOf` reports the author of the SURVIVING (max-id) op — pinned as ADR-012
  semantics (not the losing op's author, not undefined). Include a case where the two ops have the same agent
  (counter breaks it) and different agents (agent breaks it, per `pidCompare`).
- **PIN 4 — counter-window against the unified (jumping) id clock:** an agent whose position counters JUMP
  (e.g. 0, 1, then 50, 51 after interleaving with another agent's ops via the shared Lamport clock — NOT a
  dense 0..N range). `addedSince(doc, agent, watermark)` returns exactly the agent's ids with counter ≥
  watermark, correctly including the post-jump ids and excluding pre-watermark ones — proving the filter is on
  actual ids, not an assumed-dense range.
- **Per-author-coloring demo + e2e (real Chromium):** a decorator maps `authorship(doc)` → per-agent `class`
  decorations; text authored by different agents renders in different-colored `<span>`s; typing as one agent
  colors the new text in that agent's color; `escapes() === 0`.

## Success criteria / verdict
Attribution is exposed as five thin, drift-proof readers over the existing structure — `authorOf` (alive or
dead), `authorship` (RLE-boundary range walk, differential-proven against per-position `authorOf`),
`markAuthorOf` (LWW winner, tie characterized per ADR 012), `addedSince` (unified-clock window, jumping-counter
proven), `deleterOf` (liveness register) — with a per-author-coloring demo landing on the paint layer. The
verdict confirms the address-is-the-byline invariant (no lookup, no drift), the four pinned behaviors, and that
`showDeleted` next consumes `authorOf`/`deleterOf`; and names the deferrals.

## Deferrals
`showDeleted` projection → next slice. `@zettel/editor` wrapper → later. Paste/op-meta provenance, agent-id→human
trust boundary → doc-level. Attribution UI (badges) → app-level. No `@zettel/model` behavior change.
