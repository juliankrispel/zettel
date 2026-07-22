# Paint decorations verdict — render-time coloring through the mark pipeline

- **Status:** Written for human sign-off (Julian) — the paint-decorations exit deliverable (Task 6).
- **Date:** 2026-07-22.
- **Scope:** `@zettel/projection` (`Decoration` + `segment`/`project`/`projector.project` class overlay),
  `@zettel/view-dom` (`class` → `<span class>` render + mount `opts.decorations` threading), `@zettel/editor`
  (`decorate`/`retokenized` + per-block memo), a syntax-highlight demo + e2e. Measured: **574 unit tests passed
  (6 skipped); 33 Playwright scenarios in real Chromium**; `tsc -b` clean.
- **Basis:** DX brief §5/§9.2 — "paint colors the document" via computed marks through the existing
  mark-segment pipeline. **No `@zettel/model` change**; the only substrate touch is an optional trailing
  `decorations` argument.

## What shipped

- **`Decoration = { from, to, className }`** — a computed offset range, never in the doc. It overlays a
  **canonical** (sorted/deduped) `class` attr at `segment`'s per-offset `attributesAt` hook, so it flows
  through the SAME seam-merge → `TextNode` pipeline as real marks. Purely additive (never clobbers
  `bold`/`italic`/`link`); the doc and `attributesAt` are untouched.
- **`segment`/`project`/`projector.project` gain an optional trailing `decorations`** (backward-compatible:
  absent/empty ⇒ byte-identical output). The incremental `projector.project` applies decorations as a
  **post-pass over an untouched `projectBase`**, so the no-decorations path keeps every reference-skip /
  `blockRecomputes` guarantee verbatim; a per-block deco-signature cache makes decorated blocks
  **reference-stable when their decoration coverage is unchanged** (the anti-churn guarantee — reconcile does
  not re-render the doc every keystroke), and undecorated blocks return the base node itself.
- **render**: a non-empty `class` attr wraps the text node in an **innermost `<span class>`** (semantic
  `<strong>`/`<em>`/`<a>` marks stay outside it). The OffsetMap still records the **text node** — decorations
  add no positions, so the offset map and carets are untouched (typing in a highlighted block lands correctly,
  caret stays; reconcile treats the span as a generic wrapper it harvests the text node from).
- **`editor.decorate(blockType, tokenize)` + `editor.retokenized()`** — a tokenizer runs per block; a per-block
  memo keyed by the block's (stable) marker id re-tokenizes **only blocks whose text changed**
  (`retokenized ≤ dirty`). mount threads the computed `Decoration[]` into both `p.project` sites.
- **Syntax highlighting** demonstrated end to end: a keyword tokenizer colors `<span class="tok-kw">` in real
  Chromium; a single-char edit re-tokenizes exactly the edited block; caret stays; `escapes() === 0`.

## The invariants that matter

- **No offset-map / caret change** — decorations render like inline marks (wrappers the selection machinery
  already climbs past); proven by the render offset-map-invariance test (records the same text node) and the
  e2e (typed char lands, caret stays, escapes 0).
- **Backward compatibility** — no-decorations output is byte-identical, structurally guaranteed (the empty-deco
  short-circuit returns the base tree by reference; `applyDecorations` is never entered).
- **`retokenized ≤ dirty`** — the incremental gate lives in the editor memo (single `syncDom` per edit → the
  provider runs once → exactly one block's text differs → +1), independent of the projector.

## Findings named

1. **Task 2 (crux) — LOW parity nuance, fixed.** The projector's decoration post-pass re-expands a
   seam-merged run using the run's first-char attrs, so for a contrived mark config with differing attr
   **key-order** across offsets, the tree is **content-identical (`attrsEqual`)** but not byte-JSON-identical.
   This is **render-harmless** (view-dom reconcile and render key on `attrsEqual`/specific keys, never JSON key
   order). The achieved guarantee is therefore **content/`attrsEqual` parity** with pure `project` — exactly
   what the view consumes — pinned honestly by an attr-key-order fixture (commit `5f21ea6`); byte-JSON parity
   holds in the common single-op-per-type case. No other-than-key-order divergence exists.
2. **Task-review findings: none blocking.** Byte-identity of the no-deco path (Task 1), the reference-stability
   cache (Task 2, opus), the offset-map invariance (Task 3), and the `retokenized ≤ dirty` memo (Task 4, with
   `contentStart` recomputed fresh so cache-hit blocks still get correct offsets after upstream edits) were all
   traced and verified. `editor.escapes()` was added as a thin test/debug accessor (adjudicated reasonable). The
   e2e assertions are non-vacuous (span text === keyword; exact retokenize delta; caret + escapes).

## Deferrals (each with a cause)

- **Islands / inline-objects inside a decorated block** — the editor's `walkBlocks` concatenates only text, so a
  block containing an island would drift local→doc offsets. v1 decorates plain-text blocks only (brief §8's code
  block is one block with newlines). → later slice; documented boundary.
- **CSS Custom Highlight API** (color-only, zero-DOM-mutation ranges — brief §5 tier a) → later slice; this ships
  the computed-marks tier (b), which also handles font-style/weight.
- **Widget / ghost-text decorations** → until ghost text is demanded (brief §5).
- **Per-author coloring ranges** → the attribution-exposure slice provides the ranges; this slice is the paint
  primitive.
- **Cross-block tokenizer state** → v1 is per-block. **`style`/non-`class` decoration attrs** → later
  (extensible). The projector's `sig` recompute is O(offsets) per decorated project (the tokenize savings, not
  the segmentation, is what the memo optimizes — brief-permitted).

## Bottom line

`editor.decorate(blockType, tokenize)` paints render-time ranges (syntax highlighting) as `<span class>`
wrappers through the existing mark-segment pipeline — no offset-map or caret change, the doc untouched — and
re-tokenizes only blocks whose text changed. It composes the existing engine with an optional `decorations`
argument (the no-deco path byte-identical, decorated blocks reference-stable when unchanged), proven across 574
unit tests and 33 real-Chromium scenarios. Paint is the second render-time-elements mechanism the brief named,
landed as computed marks — the document colored without being changed.
