# Margin corrections — dress, flow, and anchor states

**Status:** plan for `advisor/claude` review. Branch `cc/margin-corrections`, worktree
`.worktrees/margin-corrections`. Implementation and Paper receipt wait for the ruling below;
merge remains Julian's word.

**Read:** the Paper boards **The margin, quiet — and talking to an agent**, **Stress — the
margin under load**, and **States — conversations and suggestions**; the current shell margin,
document styles, thread decoration helpers, and record-scoped-thread rules.

## Fence

Modify only:

- `tools/newsprint/web/.shell/margin.ts`
- `tools/newsprint/web/.shell/margin.css`
- `tools/newsprint/web/.shell/margin.test.ts`
- `tools/newsprint/web/.shell/document.css`
- `tools/newsprint/web/.shell/css-contract.test.ts` (the document CSS gate)
- `tools/newsprint/e2e/shell-margin-corrections.e2e.ts` (new)

The plan, pre-merge Paper receipt, and merge-time version/changelog are the named process
exceptions. No marginalia renderer, model, legacy Newsprint, pane, thread reader, or token change.

## Small implementation

1. Keep `blocksToHtml` and its safe structural mention output. In `renderTurn`, continue removing
   the legacy inline hue; let `margin.css` make `.mention` ordinary inline text in
   `var(--font-address)` and `var(--identity)`. Explicitly remove chip-like box treatment and keep
   the token on one line without giving it a fixed/min/max width. Surrounding prose remains free
   to wrap.
2. Remove the margin aside's sticky positioning. It stays the second grid column, `align-self:
   start`, with natural height and visible overflow; the document/page remains the sole scroller.
   The mention listbox remains transient bounded chrome, not a margin or thread scroller.
3. Reuse the existing `decorateActiveAnchor`, `selectorFor`, and `handleFromClassList` seam. Put
   the ruled anchor styles in `document.css`: every real `.zthread` gets the advisor-ruled quiet
   rest mark; `.zthread-active` gets the exact `var(--highlight)` wash while its card is open.
   One delegated, teardown-safe hover/focus coupling in `margin.ts` adds temporary emphasis from
   card to matching anchor and from matching anchor to the open card. A record-scoped handle has
   no `.zthread` match, so it marks nothing without a scope-specific branch or fake anchor.

## Red-first gates

- `margin.test.ts`: rendered mentions retain only inline address/identity semantics; active
  decoration moves and clears through the existing seam; card/anchor pointer and focus coupling
  is bidirectional, transient, exact-handle, teardown-safe, and a record thread decorates no prose.
- `css-contract.test.ts`: computed styles pin the mention's transparent, borderless, unbounded
  inline box and single-fragment long token; the following text does not overlap it. Pin the
  advisor-ruled resting mark, the open `--highlight` wash, the stronger mutual emphasis, and a
  static/natural-height margin with no aside overflow or viewport-height cap.
- `shell-margin-corrections.e2e.ts`: on the real shell, seed a long mentioned seat and an anchored
  thread whose expanded card is taller than the viewport. Prove the mention stays one fragment
  without sibling overlap; opening, hovering and focusing couple only that card/anchor; a
  record-scoped thread marks none; and page scrolling reaches the full card plus Reply/Resolve
  while the margin itself never scrolls.

Run the focused unit/CSS gates, the new e2e plus existing shell-margin neighbour, Newsprint
typecheck/full unit suite, then CLI package/install closure. Verify package links resolve inside
this worktree before trusting green results.

## Advisor ruling needed before implementation

The named **States** board has no anchor-state specimen, and exact Paper inspection finds no
rendered use of `--highlight` on any of the three named boards. The older legacy stylesheet uses
a pen underline and an older static asset boxes the passage; choosing between them would invent
the new shell's at-rest language.

- Which exact quiet at-rest anchor treatment is canonical (mechanism, token/strength, and its
  hover/focus emphasis)? Recommendation: rule the exact CSS treatment or point to the intended
  Paper node before implementation; keep the already-explicit open state as the `--highlight`
  wash.

After implementation and green gates, capture the real tall-thread/anchor scene at the margin
board scale, place a dated implementation receipt beside **The margin, quiet — and talking to an
agent**, and stop for the advisor's visual judgment before asking Julian to merge.
