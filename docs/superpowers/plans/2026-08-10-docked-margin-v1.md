# Docked Margin v1 — implementation plan

**Goal:** Turn Newsprint's visually modal thread drawer into a bounded dock that reflows the
document and rail on wide screens, retains an overlay on smaller screens, and gives replies a
readable, attribution-led conversation measure.

**Architecture:** `pane-shell.ts` owns one open/closed page-layout state and one shared effective
width. The existing `mountConversation` paint is registered as the only layout refresh seam, so a
CSS reflow remeasures rail anchors without inventing another editor subscription. The record,
thread reading, pane content renderer, and editor mount remain unchanged.

**Spec:** `docs/superpowers/specs/2026-08-10-docked-margin-v1-design.md`

## Working constraints

- Work only in `/Users/juliankrispel/projects/zettel/.worktrees/docked-margin-v1` on
  `codex/docked-margin-v1`.
- Do not edit `docs/margin.zettel` transaction files directly. This slice consumes its settled
  decisions; it does not need to write that record.
- Keep declared agent identity out of scope. Do not infer identity from a slash, prefix, or known
  seat-name list.
- Keep open/width state reader-local. No transaction or Reading API change belongs in this slice.
- Preserve the one editor mount and the one conversation paint cadence.
- The in-turn editor and composer are mounted editors too. Every new layout repaint must preserve
  their node identity, content, and caret, not only the document editor.
- Coordination with `claude/selection-direction`: this slice and that branch may both reach
  `tools/newsprint/web/main.ts`. Whichever merges second rebases onto the first and runs the first
  branch's focused gates before its own handoff. Do not resolve a clean textual merge as proof that
  the two render/composition seams compose.
- Add tests red-first for each behavior change. Stage explicit paths only; never `git add .` or
  `git add -A`.

## Files

**Modified**

| File | Responsibility |
|---|---|
| `tools/newsprint/web/index.html` | Remove scrim and modal-dialog semantics. |
| `tools/newsprint/web/pane-shell.ts` | Open state, shared bounded width, focus restoration, and layout-change notification. |
| `tools/newsprint/web/pane-shell.test.ts` | Shell state, width, focus, and Escape contracts. |
| `tools/newsprint/web/boot.ts` | Register the existing conversation paint as a layout refresh. |
| `tools/newsprint/web/marginalia-visible.test.ts` | Prove a registered layout refresh remeasures anchors without a document change. |
| `tools/newsprint/web/main.ts` | Connect/coalesce shell and viewport layout changes to the registered refresh. |
| `tools/newsprint/web/pane.ts` | Leave open/closed chrome ownership to the shell. |
| `tools/newsprint/web/pane.test.ts` | Pin content rendering independently of shell state. |
| `tools/newsprint/web/newsprint.css` | Dock/overlay layout, shared width bounds, compact rail state, 42ch measure, byline hierarchy. |
| `tools/newsprint/web/chrome-layering.test.ts` | Keep the masthead-over-pane assertion after scrim removal. |
| `tools/newsprint/e2e/conversation.e2e.ts` | Replace the obsolete “scrim blocks editor” assumption with live-editor behavior. |

**Created**

| File | Responsibility |
|---|---|
| `tools/newsprint/e2e/docked-margin.e2e.ts` | Wide dock, reflow geometry, resizing, focus, narrow overlay, and screenshot evidence. |

## Task 1: Make the shell honestly non-modal

**Files:** `index.html`, `pane-shell.ts`, `pane-shell.test.ts`, `pane.ts`, `pane.test.ts`,
`chrome-layering.test.ts`.

- [ ] Rewrite the shell tests first:
  - construction unhides the pane but leaves it closed and `aria-hidden=true`;
  - opening toggles `#pane.is-open` and `body.is-margin-open`, with no scrim element/argument;
  - opening preserves the currently focused outside element;
  - closing while focus is outside leaves focus untouched;
  - closing while focus is inside restores `restoreFocus()` (including a rebuilt opener);
  - Escape requests close, a prevented Escape does not, and Tab is never trapped.
- [ ] Run the focused tests and record the expected failures against the current scrim/focus
  behavior.
- [ ] Remove `#pane-scrim`, `role="dialog"`, and `aria-modal` from `index.html`; keep the labelled
  `<aside>` and Close button.
- [ ] Remove `scrimEl` from `createPaneShell`. Make the shell the sole owner of `is-open`,
  `is-margin-open`, and `aria-hidden`.
- [ ] Change focus restoration to occur only when the closing focus is within the pane. Do not
  focus the pane on open.
- [ ] Remove the duplicate class/ARIA writes from `renderPane`; it should render or clear content,
  while the shell exposes or conceals the surface.
- [ ] Replace `chrome-layering.test.ts`'s masthead > scrim > pane ladder with the remaining binding
  claim: masthead z-index is above pane z-index.
- [ ] Re-run:

  ```bash
  pnpm vitest run tools/newsprint/web/pane-shell.test.ts tools/newsprint/web/pane.test.ts tools/newsprint/web/chrome-layering.test.ts
  ```

## Task 2: Bound one shared pane width

**Files:** `pane-shell.ts`, `pane-shell.test.ts`, `newsprint.css`.

- [ ] Add red tests around a 16px root size:
  - default has no inline override and resolves from CSS to 22rem;
  - a saved `920px` is clamped to 24rem before application;
  - a saved or dragged undersize value is clamped to 20rem;
  - an ordinary drag inside the range is retained and stored;
  - the width custom property is written to `body`, where the pane and page reservation inherit
    the same value;
  - storage failure leaves resizing usable.
- [ ] Add the same oversize-saved-width case at a non-16px root (for example 20px) and assert the
  resulting pixel clamp follows 20rem/24rem at that live size. This is the discriminator against a
  hard-coded 16px conversion on Newsprint's viewport-scaled root.
- [ ] Replace the 92%-of-viewport clamp with root-font-aware 20rem/24rem bounds plus the viewport
  hard bound. Keep the stored value in pixels for compatibility with the existing key.
- [ ] Define on the page:

  ```css
  --pane-width: 22rem;
  --pane-effective-width: clamp(20rem, var(--pane-width), 24rem);
  ```

  Use `--pane-effective-width` for both `#pane` width and wide-layout reservation.
- [ ] Keep the resize handle on non-handset widths; keep it hidden at 759px and below.
- [ ] Notify `onLayoutChange` only when open state or effective drag width changes. Do not make
  storage itself an event source.
- [ ] Re-run `pane-shell.test.ts`.

## Task 3: Dock the pane and give rail reflow one legal door

**Files:** `boot.ts`, `marginalia-visible.test.ts`, `main.ts`, `newsprint.css`.

- [ ] Add a failing assembly test that captures a `refreshLayout` callback from
  `mountConversation`, changes the editor host's measured anchor rectangles without changing the
  `Doc`, invokes the callback, and observes a new rail-card top. This proves layout changes can
  reuse the exact paint path that document changes use.
- [ ] Add `registerLayoutRefresh?: (refresh: () => void) => void` to `mountConversation` and hand
  it the existing closure-local `paint`. Do not add a second `editor.subscribe`.
- [ ] In `main.ts`, keep the registered callback in module state. Add one requestAnimationFrame
  scheduler shared by pane open/close, pane drag, and window resize. Multiple requests before the
  frame fires coalesce to one refresh.
- [ ] Implement the wide CSS contract at `min-width: 72rem`:
  - `body.is-margin-open` reserves `--pane-effective-width` on the right;
  - `#pane` occupies that same width below the masthead;
  - `#rail` switches to its compact 6rem left-gutter treatment while open;
  - the document measure naturally centers in the remaining body content box.
- [ ] Below 72rem, do not reserve body width. Preserve the bounded right overlay; preserve the
  existing full-width handset rule.
- [ ] Remove every scrim selector and comment. Keep the pane's slide/visibility transition, but do
  not animate the page's width: the scheduled remeasure must observe final geometry in one frame,
  not chase an in-progress wrapping transition.
- [ ] Run:

  ```bash
  pnpm vitest run tools/newsprint/web/marginalia-visible.test.ts tools/newsprint/web/pane-shell.test.ts
  pnpm --dir tools/newsprint build
  ```

## Task 4: Establish the conversation hierarchy

**Files:** `newsprint.css`; existing `pane.test.ts` only if a missing structural pin is exposed.

- [ ] Cap `.pane-head`, `.pane-replies`, and `#pane-composer` at `min(100%, 42ch)` and center them
  within the pane. Confirm nested lists and blockquotes inherit that bound and `pre` scrolls rather
  than widening it.
- [ ] Tune the existing structural elements rather than adding avatars or bubbles:
  - byline about `.76rem`, semibold, normal opacity, with clear space before prose;
  - reply prose about `.94rem` with roughly `1.6` leading in the inherited document family;
  - a consistent hairline and vertical gap between turns.
- [ ] Keep all seats on the same typographic rule. Add a comment at the byline rule that agent
  italics wait for declared seat kind and name-shape selectors are forbidden.
- [ ] Ensure composer text and an in-place reply editor use the same measure and do not regress the
  existing shared block vocabulary styles.
- [ ] Run the pane, composer, and turn-editor unit tests plus the Newsprint build.

## Task 5: Prove the real layout in Chromium

**Files:** create `docked-margin.e2e.ts`; modify `conversation.e2e.ts`.

- [ ] Build one live-record fixture with wrapping document prose and at least three replies from
  two seats.
- [ ] Wide gate at 1440×1000:
  - open the thread and assert `body.is-margin-open`;
  - assert `#pane-scrim` has count zero;
  - assert the rendered pane width is within the 20–24rem computed bounds;
  - assert pane, `.measure`, and compact rail rectangles do not overlap;
  - assert the pane's left edge equals the reserved page edge within one pixel;
  - click and type in `#editor` while the thread remains open, proving there is no pointer shield.
- [ ] Reflow gate: choose an anchor whose wrapping changes when the dock opens. Assert its rail card
  follows the post-open anchor top, drag the pane, assert again, close, and assert against the
  expanded-document geometry. Prove the fixture changed geometry before trusting the alignment
  assertion.
- [ ] Focus gate: open through the shell with focus outside and assert no forced transfer; enter the
  pane and close, then assert the rebuilt rail card receives focus. Retain the Escape/nested-Escape
  unit gates for exact event semantics.
- [ ] Narrow gate at 390×844: assert `#pane` fills the viewport, body right padding is zero, rail/doc
  remain underneath the overlay, and `#pane-resize` is hidden.
- [ ] Typography gate: assert the conversation containers' rendered width does not exceed their
  computed 42ch cap and a long `pre` scrolls internally.
- [ ] Extend the existing soft-assertion mid-edit gate with a sixth trigger mode. Start with both a
  non-empty composer draft and an open in-turn reply editor, record each editor host/text node and
  caret, then:
  - drag-resize while docked;
  - cross below 72rem into overlay;
  - cross back above 72rem into dock.

  After every transition, soft-assert both node identities are still connected and identical,
  both drafts are unchanged, and both carets retain node+offset. This is one stateful scene, not
  three weaker fresh-mount tests.
- [ ] Gate the floating toolbar in the same real dock geometry that triggered the unresolved B
  report:
  - select real text in the pane composer while docked and compare the toolbar rectangle to the
    real selection rectangle within a small stated tolerance;
  - drag-resize the pane and assert the toolbar either repositions to the new selection rectangle
    or dismisses. A visible toolbar at its old coordinates is a failure.

  Prove the resize moved the selection rectangle before trusting the second assertion. Keep the
  toolbar shell under `document.body`; do not “fix” the test by moving it back under transformed
  `#pane`.
- [ ] Update the refused-write scene in `conversation.e2e.ts`: it currently closes the pane because
  the scrim blocks the editor. Keep the draft open, edit the document directly beside the dock,
  return to the draft, and complete the same refusal/retry assertions.
- [ ] Attach three full-page screenshots to the Playwright result:
  - 1440×1000 docked scene;
  - the same scene with a temporary grayscale filter (no avatars are present);
  - 390×844 full-width overlay.

  Inspect the first two before calling the typography done: document readable beside pane; bylines
  and spacing alone separate the voices.
- [ ] Run:

  ```bash
  pnpm exec playwright test tools/newsprint/e2e/docked-margin.e2e.ts tools/newsprint/e2e/conversation.e2e.ts --project=newsprint
  ```

## Task 6: Final verification and handoff

- [ ] Run focused and full gates:

  ```bash
  pnpm --dir tools/newsprint test
  pnpm --dir tools/newsprint build
  pnpm typecheck
  pnpm exec playwright test --project=newsprint
  git diff --check
  ```

- [ ] Inspect at least the docked and grayscale screenshots at original size. Record any deliberate
  numeric adjustment from 22rem/42ch in the implementation commit and update the spec constants so
  code and prose agree.
- [ ] Verify `git status --short` contains only this slice's explicit files plus any normal,
  independently authored `.zettel` transaction records. Do not sweep record files into a code
  commit.
- [ ] Re-read current `main` and `claude/selection-direction`. If the selection-direction work
  merged first, rebase this branch and run its focused selection-direction and echo-loop gates
  before the Docked Margin focused/full gates. If this branch is first, leave the same requirement
  in the handoff for the selection-direction operator.
- [ ] Harvest the shipped decision back into `docs/margin.zettel` using the Zettel CLI only, under
  a fresh seat for this implementation session. Add body prose (not only a thread reply) stating:
  “Docked Margin v1 landed in `<commit>`: desktop dock/reflow, bounded pane and reply measure, and
  attribution-led bylines. Agent italics remain open until declared seat identity lands.” Read the
  document back to verify the note, report completion on any wake thread if one exists, and commit
  the new record transactions separately as `records: docs/margin.zettel (+N txns)`.
- [ ] Commit the planning documents separately from implementation code if they have not already
  been committed. Use explicit paths.
