# Reply code fences — blocked before reproduction

## Status

Incomplete. Work stayed in the dedicated `cc/reply-code-overflow` worktree. No production
CSS or renderer was changed: the requested real-layout reproduction and red-first proof
could not run under this session's sandbox. A browser startup failure is not evidence
that the regression test detects the bug.

Added `tools/newsprint/e2e/reply-code.e2e.ts`, a pending browser regression covering both
top-level and branched replies at desktop (1440px) and handset (390px) widths. It checks
preserved code text/newlines, wrapping at spaces, pane overflow, fence containment,
horizontal access to an unbroken token, and computed background/border/inner-code font
against an actual editor fence. Its fixture and assertions remain unverified because
both browser engines failed before entering the test body.

No version or changelog changes were made. The only files added are that test and this
requested receipt. The temporary Playwright configuration was removed.

## Source findings — not browser measurements

- `tools/newsprint/web/newsprint.css:1910`: the editor/composer/in-turn fence reference
  has ink tint, a left border, the address font, `pre-wrap`, and horizontal scrolling.
- `tools/newsprint/web/newsprint.css:3308`: reply fences have an accent tint and rounded
  corners, and lack explicit whitespace, fence font, and left-border rules.
- `tools/newsprint/web/pane-view.tsx:396` calls `blocksToHtml` inside `.turn-bodies`.
  `packages/marginalia/src/reply-render.ts` emits `pre.turn-body > code` for fences.
  The inner `code` element also needs a computed-font check; setting the font on `pre`
  alone does not necessarily override the browser's `code` font.
- The source ancestor chain is `#pane > #pane-body > .pane-replies > [optional .branch]
  > .turn > .turn-bodies > pre.turn-body > code`. `#pane` and `.pane-replies` use column
  flex layout. **Both `.turn` (line 3239) and `.turn-bodies` (line 3279) already have
  `min-width: 0`.** No growing ancestor was confirmed, so adding another such rule would
  be guessing.
- The existing `docked-margin.e2e.ts` wide-pane test already includes a reply fence,
  but checks that the fence scrolls, not whether its ancestors grow. Its current long
  line contains wrapping opportunities; a wrapping fix may require replacing that
  fixture with a genuinely unbroken token to preserve its scrolling assertion.

The unresolved browser questions are whether an ancestor actually grows, whether
`pre-wrap` alone addresses the reported escape, and which rules control the inner
code font. Reply padding/size should remain denser than document fences; editor and
composer appearance must remain unchanged.

## Verification

Workspace links were checked using `realpath`. Newsprint's and the CLI's `@zettel/*`
dependencies, plus marginalia's workspace dependencies, resolve into this worktree.
The root `node_modules` link points to the primary checkout for third-party packages.
No `pnpm` command was run.

| Command / check | Result |
| --- | --- |
| `npx vitest run tools/newsprint/web` | Startup failure; **0 tests executed**. Vite attempted to write its bundled config beneath the shared `node_modules/.vite-temp`, outside writable roots (`EPERM`). |
| `npx vitest run tools/newsprint/web --configLoader runner --no-cache` | **197 files: 187 passed, 10 failed. 2,258 tests: 2,210 passed, 22 failed, 26 skipped.** Duration 11.00s. |
| New Playwright regression, Chromium, one worker | **1 reported failed, 0 test bodies executed**. Chromium aborted before fixture setup: `bootstrap_check_in ... MachPortRendezvousServer ... Permission denied (1100)`. |
| Same regression, WebKit, one worker | **1 reported failed, 0 test bodies executed**. WebKit aborted at startup (`Abort trap: 6`, exit 134). |
| Available connected browser | Computer-use discovery reported no available browser connection. |
| `npx playwright test --project=newsprint tools/newsprint/e2e/reply-code.e2e.ts --list` | Collection succeeded: **1 test in 1 file**. This checks discovery only. |
| `git diff --check` | Passed. |

Both Playwright attempts used a temporary config importing the root configuration and
setting `webServer: undefined`, because the root view-dom server command invokes
`pnpm`. The newsprint harness starts its own isolated record server. The WebKit attempt
also changed the temporary project's `browserName` to `webkit`.

The Vitest failures occurred with production files unchanged. They comprise **13
browser-launch test failures**, **9 other test failures**, and an additional browser
failure in the setup of `tools/newsprint/web/.shell/zoom/motion.test.ts` (26 skipped).
Failing files:

- `tools/newsprint/web/attachment-status.browser.test.ts` — browser launch.
- `tools/newsprint/web/skip-collector.test.ts` — `onSkip` assertion.
- `tools/newsprint/web/.shell/block-menu.test.ts` — first-cell caret assertion.
- `tools/newsprint/web/.shell/css-contract.test.ts` — nine browser failures and a CSS token assertion.
- `tools/newsprint/web/.shell/desktop-host.test.ts` — one browser failure and two missing `matchMedia` errors.
- `tools/newsprint/web/.shell/find-in-page.test.ts` — browser launch.
- `tools/newsprint/web/.shell/rename-dialog.test.ts` — browser launch.
- `tools/newsprint/web/.shell/toolbar.test.ts` — CSS token assertion.
- `tools/newsprint/web/.shell/zoom/fence.test.ts` — three source-contract assertions.
- `tools/newsprint/web/.shell/zoom/motion.test.ts` — browser setup failure.

Logs for this sitting: `/tmp/reply-code-red.log`, `/tmp/reply-code-webkit-red.log`,
`/tmp/reply-code-vitest.log`, `/tmp/reply-code-vitest-runner.log`. These temporary logs
are not committed. No broad Playwright suite or post-fix checks were run; there is no fix yet.

## Relevant existing tests found and read

The search began with `turn-bodies`, `blocksToHtml`, and `pre` across the requested web
tests and e2e directory. Relevant sections were read before adding the regression.

| File | Relevant coverage |
| --- | --- |
| `tools/newsprint/web/composer.test.ts` | Shared fence typography and whitespace on editable surfaces. |
| `tools/newsprint/web/input-rules-wiring.test.ts` | Fence conversion, literal contents, feature restrictions. |
| `tools/newsprint/web/skip-collector.test.ts` | First-paint code highlighting. |
| `tools/newsprint/web/pane.test.ts` | Saved second-reply block rendering. |
| `tools/newsprint/web/three-panes.test.ts` | Reply density and talk font. |
| `tools/newsprint/web/surfaces.test.ts` | Reply code-block capability. |
| `tools/newsprint/web/reply-branches-pane.test.ts` | Root and branched turn ancestry. |
| `tools/newsprint/web/file-ingest.test.ts` | Shared reply HTML renderer. |
| `tools/newsprint/web/pane-question-card.test.ts` | Reply renderer options and question/ruling presentation. |
| `tools/newsprint/web/reply-doc.test.ts` | Reply blocks in the editable reply document. |
| `tools/newsprint/e2e/docked-margin.e2e.ts` | Existing reply fence scrolling and pane geometry. |
| `tools/newsprint/e2e/vocabulary.e2e.ts` | Document fence newlines, conversion, and highlighting. |
| `tools/newsprint/e2e/shell-zoom-page.e2e.ts` | Reply/document fences across send and reload. |
| `tools/newsprint/e2e/reply-headings-images.e2e.ts` | Saved reply blocks on legacy and zoom surfaces. |
| `tools/newsprint/e2e/file-elements.e2e.ts` | Rendered attachment blocks in replies. |
| `tools/newsprint/e2e/margin-question.e2e.ts` | Reply HTML rendered in a real pane. |
| `tools/newsprint/e2e/conversation.e2e.ts` | Composer whitespace and sending replies. |
| `tools/newsprint/e2e/pane-geometry.e2e.ts` | Actual pane sizing and document-space reservation. |
| `packages/marginalia/src/reply-render.test.ts` | Fence HTML, escaped language/text, ignored inline marks. |
| `packages/marginalia/src/blocks-to-html-question.test.ts` | Shared reply HTML rendering. |
| `packages/marginalia/src/edit-reply.test.ts` | Code kind/language preservation through editing. |
| `packages/marginalia/src/reply-boundary.test.ts` | Code kind/language at reply boundaries. |

Search hits merely mentioning “pre-…” or command-display `<pre>` were not treated as
reply-fence coverage. The zoom `fence.test.ts` failures above concern architectural
boundaries, not rendered code fences.

## Remaining work

Run the new browser regression in an environment that permits browser startup, inspect
the live ancestor widths, and prove a relevant assertion red. Then apply the measured
containment/style fix, preserve reply density, verify editor/composer appearance,
adjust the old scrolling fixture only if necessary, and run the focused tests again.

The pending regression and the initial receipt were committed with explicit paths on
`cc/reply-code-overflow` as `64baecbf` (`test: prepare reply fence layout regression and
record browser blocker`). A subsequent attempt to include the collection result and
commit status was refused: Git could not create the worktree's `index.lock`
(`Operation not permitted`). Those final receipt updates remain uncommitted. The
branch was not merged.

## Follow-up by cc/colophon-roadmap (2026-09-23)

The Playwright blocker was environmental, not real: both browsers launch fine outside the codex
sandbox. Ran the prepared regression and it reproduced the bug on the first try.

**Fixed** (`28f05787`) in `.turn-bodies pre`: the reply fence now carries `white-space: pre-wrap`,
`var(--font-address)`, the ink tint and the left rule, matching `#editor pre` while keeping reply
density. A `.turn-bodies pre code` rule makes the interior inherit the face — without it the
`code` child fell through to the UA's bare `monospace`, which is what the font assertion caught.

Measured before/after at 390px, same probe, only the CSS differing:

| | fence white-space | fence rect | fence scrollWidth |
|---|---|---|---|
| before | `pre` | 358 | 2117 |
| after | `pre-wrap` | 358 | 1978 |

Spaced code now wraps; the unbroken 240-char token still scrolls rather than being clipped.

**A SECOND, UNRELATED BUG is why the test is still red.** The surviving failure is
`paneOverflow <= 1` (received 16 at 390px). That is not the fence. A DOM probe found an
**unclassed `display:flex` div 422px wide inside a 390px pane**, plus `.pane-stack-actions`
(client 90, scroll 115) and several `.pane-tooltip-root` spans overflowing internally. Verified
against the pre-fix CSS: baseline reports the **identical** `pane client=390 scroll=406` and the
identical 422px div, so it predates this branch entirely.

Do not weaken the assertion to get green — it found a real defect. The pane-width item should be
split out and fixed on its own.
