# New shell slice 3b — minimap plan

**Status:** plan for `advisor/claude`; implementation has not started. Branch
`cc/shell-minimap`, worktree `.worktrees/shell-minimap`. Stop here for the advisor, and do not
merge without Julian's explicit word.

**Sources:** the Paper "Colophon quiet" board **The minimap, from scratch**, kickoff §3b,
`2026-09-02-quiet-chrome-audit.md` row 22/W1/W8, and the shell currently on `main` at
`3a630e02`.

## Cut

Replace the shell's visible native scrollbar with one always-collapsed proportional rail. The
legacy route keeps its native scrollbar and existing contents view unchanged. The rail exists only
when the rendered document has at least four visible headings; below that threshold it is hidden
and the native scrollbar returns.

Create `tools/newsprint/web/.shell/minimap.ts` and `.shell/minimap.css`. `main.ts` gains one mount
line after `bootShell` succeeds. `index.html` supplies the hidden row-22 host and links the new
stylesheet; the CLI pack copies it. No setting, open state, compact/expanded variant, or persisted
mode is added.

`minimap.css` consumes existing `tokens.css` roles only: no color, radius, face, or agent-specific
hue is minted. Its Paper dimensions are 44px for the map lane, 26/18/10px heading strokes, 6px
conversation dots, 10×8px merged clusters, a 3px far-edge new-ink tick, and a 300px raised hover
panel. Dimensions may be literal; all color, face and radius declarations must be `var(...)` or a
mix of ruled tokens.

## One geometry

The page remains the scroller. While the minimap is visible, CSS conceals only its native scrollbar;
the DOM is not moved into a second scrolling container.

One scheduled measurement pass reads `documentElement.scrollHeight`, `innerHeight`, `scrollY`, and
the rendered target rectangles. Every rail position is the target's document-space top divided by
the same scroll height. The viewport band uses the same scale:

- height = viewport height / document height × rail height;
- top = scroll position / document height × rail height, clamped so the band stays inside the rail;
- drag maps the band's pointer delta back through that scale and calls the native `scrollTo`;
- scroll updates only the band and ARIA values; editor mutation/resize remeasures marks in one
  animation frame.

Collapsed `details` descendants have no rendered rectangle and therefore leave one empty gap. No
hidden heading, thread, or new-ink mark is fabricated inside the fold.

## Three ink layers, exactly

1. **Heading strokes.** Reuse `contentsEntries` for title/level and its existing `data-z` heading
   identity; do not build a second outline reading. Stroke activation scrolls to and focuses the
   real heading.
2. **Conversation dots.** Read open anchored threads through `readThreads`/the existing thread
   selectors. Deduplicate multi-element anchor decorations by handle. Orange is used only when the
   canonical turn reading says the reply is owed by this reader; every other dot uses muted ink.
   Adjacent dots whose 6px glyphs would overlap merge into one rounded cluster target carrying the
   member handles. The merge is a small exported pure function with one direct test.
3. **New-ink ticks.** Reuse `openAttentionReadLedger`, `createChangesLedger`, `createChangesView`,
   `markOwnArrivalRead`, and `createVisibleReadTracker`. The minimap does not derive another
   watermark or write to the record. First visit baselines existing files; later unseen files are
   resolved to their live body blocks through the existing changes reading. The reader's own files
   are acknowledged immediately. Other files retire only after their real block satisfies the
   existing readable-visibility dwell. Tick labels reuse `formatClaimedTime`; an absent writer time
   stays explicitly unclaimed.

The hover panel is pointer/focus transient. It is positioned over the document, never in layout;
while present, only the editor text dims. It groups the hovered mark and nearby marks under their
nearest heading, using the document face for headings and the talk face for thread/change rows.
Leaving the rail and panel, or moving focus outside both, removes it. There is no pin, disclosure,
toggle, or remembered state.

## Accessibility and gestures

The rail itself is focusable and carries `role="scrollbar"`, `aria-orientation="vertical"`,
`aria-controls="document-region"`, and live min/max/now/text values in document scroll pixels.
Arrow keys move by a line step, Page Up/Down by one viewport, and Home/End reach the bounds. Pointer
drag uses capture so leaving the narrow band cannot lose the gesture. Mark targets are real buttons
with labels naming the heading, thread, cluster count, or changed passage.

Add the visible minimap to the existing F6 region list immediately before the document. Hidden
under-four-heading state contributes no stop. Focus rings use the action token and reduced motion
turns smooth navigation off.

## Red-first gates

### Task 1 — module behavior

Create `.shell/minimap.test.ts` with injected page metrics and a real jsdom editor fixture:

- zero through three visible headings: host hidden and native scrollbar available; four: the
  inverse;
- headings, threads, empty stretches, and the viewport band share one proportional scale;
- two non-overlapping dots stay two targets, overlapping dots become one cluster, and no fourth
  ink-layer kind is renderable;
- scroll, band drag, arrows, pages, Home and End clamp correctly and keep ARIA values current;
- hover/focus is transient, panel geometry does not change document geometry, and dimming clears;
- a reader's own transaction never produces a tick; an unread peer transaction does; the existing
  dwell retires it through the browser-local ledger without adding a transaction;
- collapsed details descendants produce no marks.

### Task 2 — static and CSS contract

Extend `.shell/static-shell.test.ts`, `.shell/css-contract.test.ts`, and keyboard-navigation tests:

- row 22 is the only new audit row; its host is initially hidden and owns the required scrollbar
  name/value attributes;
- `minimap.css` is linked after tokens and included in the closed color/radius/face contract;
- the three layer selectors consume only ink, muted ink, obligation, paper-raised, hairline, action,
  and the existing radius/face tokens;
- native scrollbar suppression is conditional on the visible-minimap body class;
- F6 includes the visible rail and skips the hidden rail.

Add `minimap.css` to the CLI static-copy list, bump the CLI patch version, and add the matching
changelog entry in the final code commit: this is a visible fulfillment of already-ruled row 22,
not a new CLI meaning.

### Task 3 — real browser and Paper receipt

Extend the shell Playwright gate with a record containing at least four heading levels/sections,
two separated threads, a deliberately crowded thread cluster, a collapsed details block, and one
peer edit after the reader baseline. Prove:

- the shell route has no visible native scrollbar while the legacy route still does;
- band height/top and representative marks match measured document fractions;
- dragging the band scrolls, keyboard values track the same position, and heading/tick activation
  reaches the real target;
- the crowded dots are one cluster, the peer edit is one far-edge tick, and own ink is absent;
- hover panel overlays a dimmed editor without changing the document or rail rectangles;
- shrinking the fixture to three headings restores the native scrollbar and removes the F6 stop.

Before asking to merge, run the live shell against the same fixture, take a 1300×820 screenshot,
and place it as a dated implementation artboard immediately beside **The minimap, from scratch**
in the Paper file. Review spacing, typography, contrast, alignment, and clipping there; make only
targeted fixes, then finish the Paper edit.

Run focused minimap/static/CSS/keyboard tests, full Newsprint, typecheck, CLI package/version gates,
and the browser gate from worktree-local packages. Report counted results to the advisor. Stop for
Julian's explicit merge word.

## Advisor rulings needed before code

- **Cluster activation while slice 3c's margin does not yet exist:** recommendation — open the
  transient panel at that cluster and expose its individual thread targets; when the margin lands,
  replace that handler with its filtered-pane door. Do not add a dead event or a placeholder pane.
- **Third-layer ownership:** recommendation — mount the existing browser-local read/changes
  derivation here because a three-layer minimap is this slice's acceptance criterion; slice 3e must
  consume the same ledger/module state when it adds the Changes surface, never open a second one.
