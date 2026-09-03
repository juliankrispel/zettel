# Margin anchored beside its passages

**Date:** 2026-09-03

**Branch:** `cc/margin-anchored`

**Status:** plan only. Implementation is blocked on the narrow minimap fence grant below; after
this commit, stop for `advisor/claude`.

## Ruling sources

Read in order from Paper's **Colophon quiet** file:

1. **The margin — anchored, quiet**: one collapsed row sits at its passage height; owed copy is
   exactly `waiting on you`; resolved rows remain quieter; a tall neighbour pushes rows down; the
   record register stays at the top; no inner scrollbar exists.
2. **The margin — anchored, open and under load**: a card opens in place, the one-pass solve pushes
   rows below, crowded seats collapse to a truthful cluster, and cluster activation opens the
   existing filtered pane. Position is for what is here; the register is for everything.
3. **Anchors — rest, owed, open**: retain the shipped dotted underline and owed/open states;
   resolved and record-scoped threads mark no text.

The current shell already preserves the one `readThreads` and one `unansweredFor` derivation per
paint, handle-only UI state, canonical builders, one `dispatchRoot` write door, token-only styles,
and page-only scrolling. `cc/margin-corrections` has no diff ahead of `main`; its mention and
anchor corrections are already in this branch's base and need no duplicate work.

## Evidence and required fence grant

`margin.ts` currently renders both scopes as one stacked, five-row-budget register. It never reads
geometry. `minimap.ts` is the sole owner of anchor `getBoundingClientRect()` reads and the existing
animation-frame scheduler driven by editor mutation, resize, and details attributes. That pass is
local and publishes no measurements. Therefore the ruled geometry cannot be implemented inside
the stated margin-only fence without creating the explicitly forbidden second measurement pass.

Request one narrow fence expansion:

- `tools/newsprint/web/.shell/minimap.ts`: during its existing scheduled paint, publish one fresh
  frame of visible anchor/block document tops to the mounted margin before the under-four-heading
  early return; reuse those same measurements for minimap dots. Let the existing ResizeObserver
  also observe the margin host so open/closed height changes schedule the same pass. No new
  observer, scheduler, derivation, or minimap interaction.
- `tools/newsprint/web/.shell/minimap.test.ts`: gate one delivery per scheduled paint, delivery
  while the minimap itself is hidden, and no measurement for content inside closed details.

`minimap.ts` already imports the margin's cluster-opening door, so the publisher adds no new module
edge and needs no `main.ts` wiring. If this expansion is not granted, stop: no fallback
measurement loop belongs in `margin.ts`.

## Minimal implementation after approval

### One reading, two margin modes

Each margin paint still derives threads and obligation exactly once. Record-scoped threads remain
in the normal-flow `TO THIS DOCUMENT` register with compose and record rows. It is the fixed top
boundary for placement and never receives an anchored `top`.

Anchored live and resolved threads render in a relative field below/alongside that boundary. Each
row carries only handle keys. The minimap frame supplies document-space tops for the existing
decorated anchor spans; a resolved thread, whose text intentionally has no decoration, addresses
its canonical rendered block from `thread.anchor.from` and uses that block's measured top. Closed
details yield no visible target and therefore no phantom row. No row stores a rectangle between
frames.

The five-entry budget and its cross-scope slicing are removed. Ordinary anchored position replaces
curation. `show all N` remains only as the existing door into the full register/list view, and a
handle filter supplied by a cluster or minimap keeps that register form.

### One top-to-bottom solve

Use one small pure solver over rows sorted by desired top:

- begin after the record register's bottom;
- place each row at `max(desiredTop, previousBottom + gap)`;
- use the rendered holder height, so an open card naturally pushes every later row;
- set the anchored field height to the final bottom so page scroll, not overflow, reaches all
  controls; and
- discard a row with no visible measurement until the next frame restores it.

Cluster membership is decided from at-rest row seats before open-card heights participate. Threads
with one exact anchor range always cluster. Neighbouring target tops also cluster when separating
their collapsed seats would require more than the single ruled collision tolerance; lesser
collisions are pushed down. Recommend a 12px tolerance, exported beside the pure solver and pinned
at both sides of the threshold. Same-passage copy is `N threads on this passage`; a proximity
cluster uses the truthful `N threads here`. The second line is `open the pane`, extended to
`open the pane — one is waiting on you` iff any member is owed. Activation sets the existing
handle filter; it does not grow a second list or touch `minimap.ts` activation.

Opening a single thread replaces its collapsed row with the existing card at that row's solved
top. Reply and Resolve remain at its foot. Closing, replying, resolving, editor mutation, resize,
and details toggling all repaint from handles and re-enter the shared scheduled measurement. A
short token-only settle transition may move rows; `prefers-reduced-motion: reduce` removes it.

## Red-first gates

In `margin.test.ts`, add geometry fixtures with explicit measurement frames and assert:

- row top matches anchor top within the ruled tolerance;
- a tall open card pushes the next row without overlap, and closing clears that push;
- closed-details targets render no phantom row and a later measurement restores alignment;
- exact-passage and threshold collisions form one cluster with truthful count/owed copy;
- the record register's top never changes;
- one `readThreads` and one `unansweredFor` call still feed each paint;
- every open/filter/cluster/read-only gesture mints no transaction, while existing compose, Reply,
  Resolve, selection-comment, and synonym gates remain unchanged.

In `margin.css`, gate a 400px positioned field, token-only row/card states, natural page height,
no `overflow: auto|scroll` on any margin element, and reduced-motion removal. Keep the existing
shell token contract closed.

Add one dedicated `tools/newsprint/e2e/shell-margin-anchored.e2e.ts` scratch-record gate. It proves
real anchor alignment; open-card push and reversal; details collapse/restore; cluster activation;
the unmoving record register; page-scroll reachability for a card taller than the viewport; no
margin-owned scrollbar; one derivation per paint; and no transaction from read-only gestures.

## Visual, verification, and release

Before requesting merge, capture the real opt-in shell at the board scale and attach two
screenshots beside the two new Paper boards: the quiet rest scene and the open-under-load scene.
Apply the standing transposed comparison gate, review spacing/type/contrast/alignment/clipping,
and make targeted corrections only.

Verify worktree-local package links, focused margin/minimap/CSS tests, full Newsprint tests and
typecheck, the new Playwright file plus existing margin-corrections neighbour, and CLI package
closure. At Julian's merge word, read the then-current manifest, take the patch bump required for
fulfilling the ruled shell behavior, and add the same-commit changelog entry explicitly retiring
the five-entry at-rest budget. Do not merge from this worktree.

## Advisor review targets

1. Grant only the two minimap files above so one scheduled measurement authority can serve both
   minimap and margin.
2. Confirm the 12px maximum tolerated push before proximity clustering, including the distinct
   truthful copy for same-passage versus nearby-passage clusters.
3. Confirm a resolved row is positioned from its canonical rendered block top while its text stays
   undecorated, preserving the Anchors board's resolved state.

After this plan commit, stop for `advisor/claude`.
