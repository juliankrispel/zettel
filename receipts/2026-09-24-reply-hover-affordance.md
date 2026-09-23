# Reply hover affordances

Branch: `cc/reply-hover-affordance`, kept in its dedicated worktree. Base: `f289d4d0`.

## Target and decision

The reported region is the current shell's `article.zoom-turn[data-read="false"]`.
`tools/newsprint/web/.shell/zoom/conversation/view.ts:132` put a relative-time native
tooltip on the entire article; `.shell/zoom.css:2490` gave unread articles a pointer.
`review-queue.ts` makes clicking that region acknowledge it as read and supports Enter/Space.

The suggested starting points in `pane-view.tsx` are the classic pane's `IconButton`
(`title={label}` at line 55) and `TextControl` (line 300). Its `TurnView` has neither
the article tooltip nor the unread pointer. Those files were therefore left alone.

- Removed the article-wide native tooltip. The article now has the accessible name
  `Reply by <full seat>`; its author, body, and controls remain readable descendants.
- Kept time information visible using the existing timestamp beside the author on every
  reply, including continuations. Those continuations previously exposed their time only
  through the article tooltip. Missing timestamps say `time unclaimed`; branch heads retain
  their spelled-out dates. This intentionally replaces the old continuation-clock suppression
  so removing the tooltip does not discard information.
- Chose `cursor: default` for the unread reading region. A click acknowledges reading;
  the region is still prose, so a hand across its whole surface overstates its role as an
  action. Actual Reply/branch buttons keep their pointer cursors. Read behavior, keyboard
  focusability, selection handling, and focus outlines are unchanged.

No general reply styling changed: spacing, typography, colors, and animation stay as they
were. The existing timestamp's own relative-time `title` remains scoped to the timestamp;
author, mention, working-state, and classic-pane control titles remain unchanged. This fixes
the broad reply hover target without turning the task into a tooltip migration.

I inspected `.pane-tooltip-root`: it wraps classic-pane icon buttons, uses inline-flex and
the classic stylesheet, and already supplies those buttons with controlled hover/focus
tooltips. The current reply is a grid article in a separate shell. Reusing that wrapper would
couple the layouts, while a new region tooltip would retain unnecessary hover noise. Visible
time metadata needs neither wrapper nor new tooltip code.

No version or changelog edits. No merge or push.

## Test audit

Searched `tools/newsprint/web/*.test.ts` and `tools/newsprint/e2e/` for title, cursor,
and accessible-name assertions, then included hidden `.shell` tests after finding the real
renderer. These are the relevant files found:

| File | Existing coverage / action |
| --- | --- |
| `tools/newsprint/web/.shell/zoom/conversation/view.test.ts` | Pinned continuation article title and timestamp title; changed article expectation, preserved timestamp information, and added author-name and unclaimed-time checks. |
| `tools/newsprint/web/.shell/zoom/conversation/mount.test.ts` | Pinned continuation title at levels 2 and 3; now checks visible time, no article title, and author name. |
| `tools/newsprint/e2e/shell-zoom-page.e2e.ts` | Pinned continuation title; updated to visible time and browser-computed accessible name at both levels. Its pre-existing cursor assertion concerns the state-dot button, not replies. |
| `tools/newsprint/web/.shell/zoom/review-queue.test.ts` | Click-to-read, Tab/Enter/Space, read state, nested controls, and text-selection exclusion. Unchanged. |
| `tools/newsprint/web/pane.test.ts` | Classic lifecycle/locate titles and Edit/Retract/Save/Cancel names. Unchanged. |
| `tools/newsprint/web/reply-branches-pane.test.ts` | Dangling-reference title, Reply and target-navigation names. Unchanged. |
| `tools/newsprint/web/pane-question-card.test.ts` | Edit/Retract names. Unchanged. |
| `tools/newsprint/web/composer.test.ts` | Reply name and shortcut title. Unchanged. |
| `tools/newsprint/web/comments-root.test.ts` | Thread-summary names, not individual reply regions. Unchanged. |
| `tools/newsprint/e2e/docked-margin.e2e.ts` | Selects Edit reply by accessible label. Unchanged. |
| `tools/newsprint/e2e/shell-margin-in-place.e2e.ts` | Reply to this conversation label. Unchanged. |
| `tools/newsprint/e2e/record-thread.e2e.ts` | Thread-summary name. Unchanged. |

Other cursor-search matches were `tools/newsprint/web/floating-toolbar.test.ts`,
`tools/newsprint/web/image-zoom-style.test.ts`, and `tools/newsprint/e2e/links.e2e.ts`;
none pins the reply-region cursor. No existing assertion pinned that region's accessible name.

The cursor choice is aesthetic. No CSS-text assertion was added: it would repeat the chosen
value without proving that it feels appropriate. Browser rendering and cursor appearance
remain unverified here.

## Verification

Before trusting tests, checked all 81 workspace package links with `realpath`: all resolve
inside this worktree. The root `node_modules` symlink initially caused Vite's temporary-config
write to fail against the primary checkout. Replaced that ignored symlink with a local directory
of dependency symlinks so caches stay inside this worktree; no dependencies were installed.

1. **Red before implementation:**
   `npx vitest run tools/newsprint/web/.shell/zoom/conversation/view.test.ts -t 'reply regions have no native tooltip|reply without a claimed time'`
   failed twice: the article still had `title`, and an undated continuation had no visible time.
2. **Focused green:**
   `npx vitest run tools/newsprint/web/.shell/zoom/conversation/view.test.ts tools/newsprint/web/.shell/zoom/conversation/mount.test.ts tools/newsprint/web/.shell/zoom/review-queue.test.ts`
   passed all **92 tests in 3 files**.
3. Ran the required **`npx vitest run tools/newsprint/web`**. To distinguish existing failures,
   repeated the full suite with JSON reporting against both the unchanged base and the final
   change, restoring all edited files after the baseline run. Results across 197 files:
   **baseline 2,212 passed / 22 failed / 26 skipped; changed 2,213 passed / 22 failed / 26 skipped**.
   The failed-test sets match exactly; there are no new failures.
4. Attempted the updated browser test with `npx playwright test`, selecting only its
   `walk 6: visible reply times` case and the `newsprint` project. A temporary config disabled
   the unrelated shared demo web server, whose command invokes the prohibited package manager;
   this case builds its renderer and uses `page.setContent`, so needs no server. Chromium
   failed before the test body: `bootstrap_check_in ... Permission denied (1100)`.
   The temporary config was removed. **E2E, screenshots, computed accessible names, and visual
   layout are unproven**, not passing.
5. `git diff --check` passed. No `pnpm` command was run.

The 22 baseline failures comprise **13 browser-launch failures** and **9 existing assertions**.
The latter are in `skip-collector.test.ts` (one), `.shell/block-menu.test.ts` (one),
`.shell/css-contract.test.ts` (one), `.shell/desktop-host.test.ts` (two),
`.shell/toolbar.test.ts` (one), and `.shell/zoom/fence.test.ts` (three).
The blocked browser cases are in `attachment-status.browser.test.ts`,
`.shell/css-contract.test.ts`, `.shell/desktop-host.test.ts`, `.shell/find-in-page.test.ts`,
and `.shell/rename-dialog.test.ts`, all under `tools/newsprint/web/`.

Machine-readable comparisons and logs are in `/private/tmp/reply-hover-{baseline,after}.{json,log}`;
the attempted browser run's artifacts are in `/private/tmp/reply-hover-playwright-results/`.
