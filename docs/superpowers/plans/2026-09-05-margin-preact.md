# Margin view layer to Preact — behavior-identical rewrite

**Status:** plan only; awaiting `advisor/claude`. No product code, test, release, Paper, or merge
change belongs in this commit.

**Branch:** `cc/margin-preact`  
**Worktree:** `.worktrees/margin-preact`  
**Base verified:** `2c8e7a5d` (`main` and `cc/dismissible-contract` point at the same commit).
Implementation must restart this base check after approval and stop if `main` has moved without the
dismissible contract.

## Why this rewrite exists

The margin currently rebuilds its own DOM on every `paint()`. Focus, caret, scroll, open grant UI,
and authored drafts therefore need explicit snapshot, retention, and restoration machinery; the
shared dismissal helper needs a focus callback because the opener is synchronously destroyed and
recreated. Preact's keyed VDOM makes durable thread, turn, form, and row handles durable DOM
identity too. Reconciliation should preserve nodes across renders, making focus, caret, scroll, and
live drafts structural properties instead of repair work.

This is a rewrite with no behavior change. A person using the margin must not be able to distinguish
the Preact version from `2c8e7a5d` except through lower work counts.

## Read contract

Read in full before drafting this plan:

- current `.shell/margin.ts` (1,561 lines on the verified base) and `margin.test.ts` (1,134 lines);
- Paper file **Colophon quiet**: **The margin — anchored, quiet** (QL-0), **The margin — anchored,
  open and under load** (RG-0), and **Granting — at the moment of need**;
- W9, **One dismissible contract**, including amended clause (c) for authored prose;
- `editor-mount-contract.ts`; and
- `floating-toolbar.tsx`, the existing Preact shell that remains outside the editor mount.

The boards bind the visible result: one page scroller, record register first, rows seated beside
their passages, in-place cards and clusters that push later rows, unchanged quiet dress, and the
exact signed-record grant promises and confirmation. W9 binds one-layer dismissal, opener focus,
presentation reset, authored-draft survival, and lane containment.

## Hard boundary

1. Preact renders only into the existing `aside#margin`. No Preact root, portal, VNode, or component
   is mounted in `editorHost` or any descendant.
2. `paintSuggestionDoors` and every `data-z-card-part` suggestion card inside the editor tree stay
   imperative and byte-untouched. Anchor decorations, active/owed classes, washes, caret activation,
   and the document side remain owned by the existing imperative adapter.
3. The minimap's published `MarginAnchorFrame` remains the sole authority for document anchor
   geometry. The margin may measure its own field and keyed row/card heights for collision solving;
   it must not introduce a document-side measurement or scheduler.
4. All writes continue through the one local `dispatch()` wrapper over `editor.dispatchRoot`.
   Preact callbacks receive operations or existing controller actions, never a second write door.
5. UI state continues to store handles, strings, sets, and maps—not `Thread` or `Reply` objects.
   Every paint derives a fresh reading from `editor.doc`.

## Fence

Product changes are limited to:

- `tools/newsprint/web/.shell/margin.ts` — public adapter, derivation, imperative editor boundary,
  write door, frame consumption, and Preact mount/unmount;
- `tools/newsprint/web/.shell/margin/view.tsx` — one new file containing the margin VDOM;
- `tools/newsprint/web/.shell/margin.css` — only selectors made mechanically necessary by identical
  markup/state output;
- `tools/newsprint/web/.shell/margin.test.ts` — only the characterization exceptions below; and
- the existing owned margin browser files: `shell-margin.e2e.ts`,
  `shell-margin-corrections.e2e.ts`, `shell-margin-in-place.e2e.ts`,
  `shell-mention-menu.e2e.ts`, and `shell-anchor-activation.e2e.ts`, again only when an assertion
  names imperative reconstruction rather than behavior.

`web/build.mjs` needs no edit: `.shell/main.ts` remains the entry and esbuild follows the new TSX
import, as it already does for `floating-toolbar.tsx`.

Nothing else moves: no boot, shelf, minimap, Changes, staff, toolbar, editor, model, marginalia,
transaction, server, dependency, or package change. Preact is already installed. Do not create a
component hierarchy in advance; one `view.tsx` is enough unless the implementation itself proves a
second file smaller.

## Rewrite shape

### 1. Keep the seam imperative

Keep `withShellMargin`, `mountMargin`, the exported `LiveMargin` doors, editor subscription,
staff/claim readers, anchor listeners, `paintSuggestionDoors`, and teardown in `margin.ts`. Keep the
public filename so every caller and test import stays unchanged.

Replace only `marginHost.replaceChildren(...)` and the element-building view functions with
`render(<MarginView ... />, marginHost)`. Teardown calls `render(null, marginHost)` before the
existing listener/style cleanup. Add an invariant gate that `editorHost` never becomes a Preact
render target and no VDOM-created node appears beneath it.

### 2. Derive once, pass a read-only view

One controller pass performs exactly one direct `readThreads(editor.doc)` and exactly one
`unansweredFor(editor.doc, editor.agent)`, then derives proposal parents, versions, owed handles,
record/anchored/footer partitions, clusters, attribution, and working claims. Pass those fresh
values plus existing handle-based state and callbacks to the view. Geometry-only frame updates call
the existing solver path and invoke neither reader.

Do not add a store, context provider, reducer, memo service, class component, or copied domain
model. The controller's existing plain state is sufficient.

### 3. Key every identity-bearing node

Use only durable record names as keys:

- thread row/card: `thread.handle`;
- turn: `reply.handle`, with the existing opening fallback based on the thread handle;
- cluster: sorted member handles;
- reply form: `reply:${thread.handle}`;
- compose form: one stable `compose` key; and
- history disclosure and proposal mount: their current motion keys/handles.

Preserve the current elements, tag names, class names, data attributes, ARIA, ordering, text, and
motion keys. `blocksToHtml` remains the trusted rich-text projection via `dangerouslySetInnerHTML`;
the existing removal of legacy inline mention hue remains explicit. Existing imperative suggestion
rendering in a margin card may attach beneath a keyed Preact-owned mount element, but it must not
be duplicated and must clean up when its handle leaves.

### 4. Delete only reconstruction workarounds

The open compose textarea, open reply textarea, card, grant confirmation, and mention input survive
unrelated renders because their keys survive. Delete `retainedGrantForm`, `grantFocus`, post-paint
caret restoration for already-mounted inputs, and any node copying whose only purpose was surviving
`replaceChildren`.

Keep W9's page-memory draft values and chosen-mention ranges: closing a composer deliberately
unmounts its textarea, so reopening still needs `composeDraft`, `composeMentions`, `replyDrafts`, and
`replyMentions`. Successful send clears them; refusal does not; destroy/navigation clears them with
the component/controller lifetime. The mention/grant cancel snapshot remains only where it records
the user's pre-decision value and selection, not as a paint workaround.

Keep `bindDismissible`. Where a keyed opener now persists, its focus callback may use a ref; the
helper's callback contract and W9 behavior do not change. Escape still consumes mention, then
composer, then nothing beyond the margin; Cancel and light-dismiss return to the same opener.

### 5. Preserve positioning and motion

Keep `clusterMarginRows`, `solveMarginRows`, the existing motion timings/easing, and the single
frame-driven `positionMarginAnchors` door. After Preact commits a structural height change, solve
once from the last published frame; do not add `ResizeObserver`, requestAnimationFrame loops,
per-row effects, or editor measurements. Stable motion keys continue to supply before/after boxes
for the existing FLIP animation.

## Characterization honesty gate

Run the current unit and browser characterization unchanged first. The default expectation is
**zero edits to `margin.test.ts` and zero edits to existing e2e assertions**: the public import,
markup, behavior, focus, writes, and geometry doors remain stable.

The only admissible assertion edits are these two categories, reported individually in the final
receipt with literal before/after text:

1. an assertion that says the margin removes/rebuilds its own node, restated as the same visible
   identity/focus/draft behavior under keyed reconciliation; or
2. a source-shape assertion requiring the dismissal helper's focus callback, restated as the same
   focus-return behavior using a persistent ref.

No such edit is planned. If any other existing assertion needs to change, stop: it is a behavior
regression, not rewrite fallout. New tests may only expose the new structural guarantee (stable
keyed node identity and no VDOM under `editorHost`) without weakening an old expectation.

The gates retain all current invariants:

- one direct `readThreads` and one `unansweredFor` per controller paint; geometry reads neither;
- handles, never reader objects, in UI state;
- reading, opening, dismissal, clustering, frame updates, and working ink write nothing;
- one `dispatchRoot` door; mentions remain structural tokens, not typed-string inference;
- the page remains the only scroller;
- minimap frame, nested-details seating, anchor association, cluster collision/reflow, and motion
  behavior remain identical;
- W9 in full, especially authored text/mentions surviving dismiss, refusal, working updates, and
  peer repaint because the live node persists rather than because paint copied it; and
- the exact grant-before-mention/counter-observation/refusal contract.

## Before/after measurement

Capture the baseline at verified base `2c8e7a5d` before product edits, then rerun the identical
probe at the final implementation commit. Use the serve-snappy browser method: real Chromium,
1440×1000, a temporary copy of `docs/margin.zettel`, visible page, margin-bearing record open,
counters reset after layout settles, one ordinary document-editor keystroke with its POST
intercepted and answered `201`, then sample after two animation frames. Do not write to the live
record.

Record both raw samples and medians in the merge-time changelog entry:

| Measure | Exact method | Acceptance |
|---|---|---|
| Margin controller/render passes per keystroke | temporary counter around controller derivation and Preact root render | no regression |
| Browser Paint/Layout events per keystroke | Chromium trace over the same one-key window | Paint count improves; Layout/Paint do not regress |
| `readThreads` / `unansweredFor` calls | temporary spies/counters around the two imported readers | exactly one each per controller pass |
| Bundle bytes | clean `pnpm --filter @zettel-tools/newsprint build`; raw `.shell/dist/bundle.js` bytes, plus gzip as a secondary reading | no regression from baseline |
| Anchored re-solve cost | same populated frame and open long card; 100 warm `positionMarginAnchors(frame)` calls in-page, report median and p95 | neither median nor p95 regresses |

Temporary instrumentation does not ship. If variance obscures a result, increase repetitions under
the same fixture; do not loosen the gate or add production telemetry.

## Verification and delivery

Before trusting any result, verify `realpath` for every tested workspace package resolves inside
`.worktrees/margin-preact`, not the primary checkout. Then run:

1. unchanged `margin.test.ts` and adjacent `suggestions.test.ts`;
2. the five owned margin/mention/anchor browser files named in the fence;
3. the full `.shell` unit suite, Newsprint typecheck/build, and `git diff --check`; and
4. the before/after performance probe above.

Broaden only for a new failure. Do not edit a neighboring owner to make the rewrite green.

Before requesting merge, capture literal real-shell PNGs at the same scale and fixture beside all
three source boards in **Colophon quiet**: quiet/anchored, open/under-load, and grant-at-need. Keep
the source boards untouched. Compare before/after screenshots for pixels, spacing, typography,
contrast, clipping, scroll position, focus, open draft, and exact copy; list the three receipt
names and source PNG paths.

Julian alone authorizes merge. On that word, use a **patch** version because help/API behavior has
not changed, add the changelog entry with the complete measurement table and test/screenshot
receipt, then merge locally according to the repository rules.

## Advisor blocker — current base contradicts the new boundary

The verified base's `positionAnchoredRows` directly measures a visible closed `<summary>` with
`getBoundingClientRect()`. The unchanged test **“closed nested details seat at the outer visible
summary and re-seat without rebuilding drafts”** requires that measurement: its supplied frame has
no block rows and deliberately expects 40px, 140px, and 240px as nested details open. The earlier
margin-in-place receipt records why: the real summary has no block handle and the minimap omits the
closed details container from `frame.blocks`.

Therefore these three instructions cannot all hold simultaneously:

1. `margin.test.ts` and the e2e behavior remain unchanged;
2. the margin consumes the frame and never measures the document; and
3. `minimap.ts` is outside the fence.

Implementation pauses here for `advisor/claude`. The advisor must either rule the existing
closed-summary fallback a grandfathered exception (preserve fence and behavior, but qualify
“never measures”), or grant the smallest frame-producer change in `minimap.ts` so it publishes the
visible summary seat (preserve behavior and literal boundary, but widen the fence). Dropping or
weakening nested-details seating is not an option.
