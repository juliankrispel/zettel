# Paint decorations — render-time coloring through the mark pipeline

- **Status:** Approved for planning (Julian), 2026-07-22. DX-layer slice (brief §9.2). New branch
  `paint-decorations` off `main`.
- **Relates to:** the [DX API brief](../../devx-api-brief.md) §5 (render-time elements — "paint colors the
  document": computed marks feeding the existing mark-segment pipeline, `editor.decorate(type, text→ranges)`,
  "retokenize ≤ dirty") and §9.2 (a small early slice; syntax highlighting the headline consumer, per-author
  coloring the second); the M3.2a mark-segment pipeline (`segment.ts`'s per-offset `attributesAt` → `TextNode`
  seam-merge; `render.ts`'s `captureInline`/`wrapMarks`), the incremental `projector()`, and the
  [DX Probe 1 slice](../../dx-probe-editor-facade-verdict.md) (`@zettel/editor`, extended with `decorate`).

## Purpose

**Paint** colors the document without touching the record: render-time ranges + attrs feed the EXISTING
mark-segment pipeline, so there are **no offset-map changes and no caret work** (decorations render as inline
wrappers around text, exactly like marks — the selection machinery already climbs past wrappers). Syntax
highlighting is the headline consumer; per-author coloring is the second. `editor.decorate(blockType, tokenize)`
registers a tokenizer; it is **naturally incremental** — only blocks whose text changed are re-tokenized
(`retokenized ≤ dirty`). Composes existing machinery; the only substrate touch is threading an optional
`decorations` argument.

## Grounding (measured, not assumed)

`segment.ts:54` computes each text char's attrs via `a = attributesAt(doc, offset++)` — the single hook.
Overlaying a computed `class` attr there flows it through the SAME `attrsEqual` seam-merge → `TextNode` →
`render.ts`'s inline wrapping, and renders as a `<span class>` wrapper around the text node — which, like the
`<strong>`/`<em>`/`<a>` mark wrappers, adds NO position and leaves the offset map's text-node references
intact (the nested-selection/mark work already resolves carets through wrappers). `Attrs =
Record<string, unknown>` admits a `class` key freely; it never collides with `bold`/`italic`/`link`/`blockType`/
`parent`. mount projects via `projector()` (`p.project(doc)`), so decorations thread through
`projector.project(doc, decorations)` to reach the view.

## Scope

**In:** a `Decoration` type + `segment(doc, decorations?)` overlay + `project(doc, decorations?)` +
`projector.project(doc, decorations?)` (`@zettel/projection`); a `class`-attr → `<span class>` inner wrapper in
`render.ts` (`@zettel/view-dom`); `mount` computing decorations from a registered decorator and passing them to
the projector; `editor.decorate(blockType, tokenize)` + the per-block retokenize memo + `editor.retokenized()`
(`@zettel/editor`); a syntax-highlight demo; unit gates + a real-Chromium e2e; a verdict.

**Out (deferred, each with a reason):** **CSS Custom Highlight API** decorations (color-only, zero-DOM-mutation
ranges — brief §5's tier (a)) → later slice; this slice does the computed-marks tier (b), which handles
font-style/weight too. **Widget/ghost-text decorations** (projection-input widgets) → deferred until ghost text
is demanded (brief §5). **Per-author coloring / attribution consumers** → the attribution-exposure slice
provides the ranges; this slice provides the paint primitive. **Cross-block tokenizer state** (a tokenizer that
needs neighbors) → v1 is per-block (a code block is one block with newlines, brief §8). **`style`/other
decoration attrs** → this slice ships `class` only (extensible later). No `@zettel/model` change.

## Architecture

### A. `Decoration` + `segment` overlay (`@zettel/projection`)
- `Decoration = { readonly from: number; readonly to: number; readonly className: string }` — a half-open
  offset range `[from, to)` with a CSS class string; **computed each render, never in the doc**.
- `segment(doc, decorations?: readonly Decoration[])`: pre-sweep the decorations once into a per-offset class
  overlay (an interval sweep producing, for each covered offset, a **canonical** class string — the covering
  decorations' classes split on whitespace, deduped, **sorted**, joined by a space — so equal coverage ⇒ equal
  string ⇒ correct seam-merge and reconcile stability). At the `attributesAt` hook, merge:
  `const a = cls === undefined ? base : { ...base, class: cls }` where `base = attributesAt(doc, offset)`. A
  decoration NEVER overrides a real mark attr (it only adds `class`); the doc/`attributesAt` are untouched.
  Empty/absent decorations ⇒ byte-identical to today (backward compatible).
- `project(doc, decorations?)` forwards to `segment(doc, decorations)`.

### B. `projector.project(doc, decorations?)` (`@zettel/projection`)
Thread `decorations` through the incremental projector so the view gets them. A block's inline is recomputed
when it is dirty (existing behavior) OR when the decorations covering it changed; the projector re-segments
those blocks with their decoration overlay. The default (no decorations) path stays byte-identical and keeps
its `blockRecomputes`/reference-skip guarantees. (The incremental bookkeeping for "decorations changed for this
block" may, in the MVP, treat any non-empty decoration set as touching the blocks it overlaps — correctness
first; the retokenize-savings that matters for perf lives in the editor memo, §D, not here.)

### C. `class`-attr → `<span class>` inner wrapper (`@zettel/view-dom` `render.ts`)
Extend `captureInline`/`wrapMarks`: when a run's merged attrs carry a non-empty string `class`, wrap the text
node in an **innermost** `<span class="...">` (closest to the text; the semantic `strong`/`em`/`a` wrappers go
outside it — deterministic nesting for reconcile stability). The class string is already canonical (§A). This
adds no position; the offset map continues to record the TEXT node, and `findBlock`/`domPointToOffset` climb
past the span exactly as they climb past `<strong>` (proven by the nested-selection/mark slices). Reconcile
treats a `class` change as an inline-attr change on the block (re-`captureInline`), reference-stable otherwise.

### D. `editor.decorate(blockType, tokenize)` + incremental memo (`@zettel/editor`)
- `editor.decorate(blockType: string, tokenize: (text: string) => readonly { from: number; to: number; className: string }[])` —
  registers a tokenizer for blocks of `blockType` (offsets LOCAL to the block's text). Multiple decorators
  compose.
- On each render (in mount's `syncDom`, or an editor-owned decorate step), for each block: if its `blockType`
  has a registered tokenizer, look up the memo keyed by block id → `{ text, ranges }`; if the block's text is
  unchanged, reuse the cached `ranges` (no re-tokenize); else run `tokenize(text)` and cache
  (`retokenized++`). Map each block's LOCAL ranges to DOC offsets (block content start), collect the full
  `Decoration[]`, and pass to `projector.project(doc, decorations)`.
- `editor.retokenized(): number` — cumulative re-tokenize count; the gate asserts it rises by ≤ the number of
  blocks whose text changed (typing in one block re-tokenizes only that block).
- Requires mount (the `need()` guard). Tokenizers are pure `(text) → ranges`; no classes (brief §5).

### E. Doc-purity / no substrate change
Decorations are computed at render time and never written to the doc; `attributesAt`/the model are untouched.
The projection's tree gains a `class` attr on some TextNodes; convergence, undo, marks, and the offset map are
unchanged. The only signature change is an optional trailing `decorations` argument on
`segment`/`project`/`projector.project` (backward compatible). No `@zettel/model` change.

## Gates
- **Segment overlay (projection unit):** `project(doc, [{from,to,className:"kw"}])` puts `class:"kw"` on exactly
  the covered TextNodes; offsets outside the range are unaffected; `project(doc)` (no decorations) is
  byte-identical to before. Overlapping decorations merge into a **canonical sorted-deduped** class string;
  segments split at decoration boundaries (seam-merge respects the differing `class`).
- **Marks + decorations coexist:** a bold run that is also decorated renders `<strong><span class="kw">…` (mark
  outer, decoration inner); a decoration never clobbers `bold`/`link`.
- **Render span + offset-map invariance:** a decorated run renders a `<span class>`; the block's OffsetMap
  entry and text-node references are unchanged vs the undecorated render; a caret inside a decorated run
  resolves to the same offset (typing in a highlighted block lands the char correctly, caret stays).
- **Incremental (`retokenized ≤ dirty`):** register a tokenizer; edit ONE block's text → `retokenized()` rises
  by exactly 1 (only the edited block re-tokenized); editing a block with NO registered tokenizer's type, or a
  pure caret move, adds 0.
- **Reconcile stability:** toggling a decoration on/off re-`captureInline`s only the affected block; sibling
  blocks' elements are reference-stable; a decoration change never touches the offset map's block structure.
- **Syntax-highlight demo + Playwright e2e (real Chromium):** a code block with a simple keyword tokenizer
  renders colored `<span>`s; typing a character re-highlights (the new token colored) with `retokenized`
  rising by 1 and `escapes() === 0`; the caret stays put; a non-code block is never tokenized.

## Success criteria / verdict
`editor.decorate(blockType, tokenize)` paints render-time ranges (syntax highlighting) as `<span class>`
wrappers through the existing mark-segment pipeline — no offset-map or caret change — and re-tokenizes only
blocks whose text changed (`retokenized ≤ dirty`), proven in projection/render/editor units and a real-Chromium
e2e, with the doc untouched (decorations are computed, never recorded). The verdict confirms the
computed-marks-through-the-mark-pipeline approach, the offset-map/caret invariance, the incremental memo, and
names the deferrals (CSS Custom Highlight tier, widgets/ghost text, per-author coloring's ranges,
cross-block tokenizer state, `style` attrs).

## Deferrals
CSS Custom Highlight API (color-only) tier → later slice. Widget/ghost-text decorations → until ghost text is
demanded. Per-author coloring ranges → attribution-exposure slice. Cross-block tokenizer state → later.
`style`/non-`class` decoration attrs → later. No `@zettel/model` change.
