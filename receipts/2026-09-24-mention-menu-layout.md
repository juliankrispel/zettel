# Reply composer mention-menu layout

Status: **unreproduced and unfixed**. Browser launch is blocked by the sandbox. Production code is unchanged, respecting the requirement to reproduce the reporter's failure before changing it. The new browser tests are executable but unproven; their launch failures are not a red reproduction of the bug.

Worktree: `/Users/juliankrispel/projects/zettel/.worktrees/mention-menu-layout`.
Branch: `cc/mention-menu-layout`, starting at `f289d4d0`. Stayed in this worktree; no merge or version/changelog change.

## Findings before implementation

- `composer.ts:228–258` measures the caret and menu, then subtracts the composer's rectangle to produce absolute offsets. `.mention-menu` is an absolute child of the sticky `#pane-composer`. Source inspection does not support a wrong containing block; browser measurements are still needed.
- `composer.ts:237–252` chooses placement and maximum height against `window.innerHeight`. `newsprint.css:2744–2767` makes `#pane` a smaller clipping scroll container. The pane's visible bounds are not considered. This is a plausible clipping path, not a measured explanation of the reporter's bottom-composer disappearance.
- `mention-menu.ts:46–57` already chooses the roomier side when neither fits. `mention-menu.test.ts` explicitly tests it. The proposed missing-fallback hypothesis is ruled out at that helper.
- The menu refreshes on keyup, pointerup, and external mention refresh, but has no scroll/resize listener. An open menu can retain geometry measured before those changes. The neighboring floating toolbar already listens for captured scroll, resize, and `LAYOUT_CHANGE_EVENT`; the separate zoom menu also offers reference patterns. No production change was made on this inference.

## Added coverage and its limits

Added `tools/newsprint/e2e/mention-menu-layout.e2e.ts`: **6 tests** using the real `createComposer`, editor, and shipped CSS. Cases cover top, middle, bottom, an already-scrolled pane, a short pane where neither direction fits the roster, and shrinking the viewport while the menu is open.

Checks measure menu/pane/caret bounds, require the selected row to pass `elementFromPoint` hit testing, click an option, and require keyboard selection of the last option in the constrained menu. Geometry is attached as JSON when assertions can execute. There are no CSS-text assertions or mocked rectangles.

This is controlled component coverage: `#pane-body` uses a fixed spacer instead of production's expanding flex item to put the composer at top/middle, and the short-pane case uses synthetic insets. It does not prove the full production scene reproduces. The scrolled case scrolls before opening the menu; it does not test a scroll occurring while the menu is open. The resize case does exercise a change after opening.

## Validation

Workspace resolution was checked with `realpath tools/newsprint/node_modules/@zettel/*` and `realpath packages/*/node_modules/@zettel/*`: workspace packages resolve into this worktree. Root `node_modules` points to the primary's external dependencies; no package installation or `pnpm` verb was run.

| Command | Exact outcome |
| --- | --- |
| `npx vitest run tools/newsprint/web` | **0 tests executed**: startup failed with `EPERM` writing `node_modules/.vite-temp/vitest.config.ts.timestamp-…mjs` through the root dependency symlink. |
| `npx vitest run tools/newsprint/web --configLoader runner` | **197 files: 187 passed, 10 failed. 2,260 tests: 2,212 passed, 22 failed, 26 skipped.** Duration 13.75s. |
| Focused Vitest command below | **5 files, 54 tests passed; 0 failed, 0 skipped.** Duration 1.61s. |
| `npx playwright test --project=newsprint tools/newsprint/e2e/mention-menu-layout.e2e.ts --workers=1` | **6 tests reported failed, 0 passed**; all fail at Chromium launch before a test body or geometry assertion executes. The earlier five-case version also failed at launch in all 5 cases. |
| `npx tsc --noEmit -p tools/newsprint/tsconfig.e2e.json` | **8 existing errors**, all in `packages/view-dom/src/render.ts:536–549`, from the DOM/projection `ChildNode` type collision. No errors reported in the new test. |

Focused command:

```sh
npx vitest run tools/newsprint/web/composer.test.ts tools/newsprint/web/composer-layout.test.ts tools/newsprint/web/mention-menu.test.ts tools/newsprint/web/mention-brief.test.ts tools/newsprint/web/keypress-replay.test.ts --configLoader runner --reporter verbose
```

Its counts are `composer.test.ts` 33, `composer-layout.test.ts` 4, `mention-menu.test.ts` 11, `mention-brief.test.ts` 5, and `keypress-replay.test.ts` 1.

Chromium reports:

```text
FATAL:base/apple/mach_port_rendezvous_mac.cc:159
bootstrap_check_in org.chromium.Chromium.MachPortRendezvousServer.…: Permission denied (1100)
```

The full Vitest failures are baseline results with production and existing tests untouched. Thirteen individual tests and one entire suite fail on browser launch; nine individual tests fail assertions or setup:

| File under `tools/newsprint/web/` | Failure count and kind |
| --- | --- |
| `.shell/zoom/motion.test.ts` | 1 suite fails before collection at browser launch. |
| `attachment-status.browser.test.ts` | 1 browser launch failure. |
| `skip-collector.test.ts` | 1 assertion: skip count is undefined instead of 1. |
| `.shell/block-menu.test.ts` | 1 assertion: caret offset is 2 instead of 1. |
| `.shell/css-contract.test.ts` | 9 browser launch failures, 1 CSS-token assertion failure. |
| `.shell/desktop-host.test.ts` | 1 browser launch failure, 2 setup failures (`matchMedia is not a function`). |
| `.shell/find-in-page.test.ts` | 1 browser launch failure. |
| `.shell/rename-dialog.test.ts` | 1 browser launch failure. |
| `.shell/toolbar.test.ts` | 1 CSS-radius assertion failure. |
| `.shell/zoom/fence.test.ts` | 3 source-contract assertion failures (toolbar imports, suggestion builder, working-state forwarding). |

## Test inventory

Searched the named suites, all `tools/newsprint/e2e/`, and hidden `web/.shell/` files. The list below distinguishes the classic composer from other mention surfaces so their coverage is not mistaken for proof of this bug.

Classic composer and nearby layout/integration tests:

- `tools/newsprint/web/composer.test.ts` — mention chips, matching, Enter picking without sending; jsdom.
- `tools/newsprint/web/mention-menu.test.ts` — seat sources, filtering, ranking, and all three placement branches.
- `tools/newsprint/web/mention-brief.test.ts` — unknown-name briefs and copy feedback.
- `tools/newsprint/web/composer-layout.test.ts` — height bounds and caret scrolling calculations.
- `tools/newsprint/web/keypress-replay.test.ts` — mention refresh during repaint without history replay.
- `tools/newsprint/web/composer-doors.test.ts` — shared composer capabilities; no picker geometry.
- `tools/newsprint/web/turn-editor.test.ts` — related editor/composer behavior; no picker geometry.
- `tools/newsprint/e2e/conversation.e2e.ts` — three classic mention cases: live watcher, disconnected working seat, absent author. The first measures a 0–8px caret/menu gap, but does not vary pane position or scrolling.
- `tools/newsprint/e2e/mention-menu-layout.e2e.ts` — new, unproven tests described above.

Separate margin/zoom picker, composer, and presentation tests:

- `tools/newsprint/web/.shell/margin.test.ts`
- `tools/newsprint/web/.shell/zoom/conversation/mentions.test.ts`
- `tools/newsprint/web/.shell/zoom/conversation/composer.test.ts`
- `tools/newsprint/web/.shell/zoom/conversation/compose.test.ts`
- `tools/newsprint/web/.shell/zoom/conversation/hire.test.ts`
- `tools/newsprint/web/.shell/zoom/conversation/known-seats.test.ts`
- `tools/newsprint/web/.shell/zoom/conversation/view.test.ts`
- `tools/newsprint/web/.shell/css-contract.test.ts`
- `tools/newsprint/web/.shell/zoom/polish.test.ts`
- `tools/newsprint/web/.shell/zoom/fence.test.ts`
- `tools/newsprint/e2e/shell-mention-menu.e2e.ts`
- `tools/newsprint/e2e/shell-margin-in-place.e2e.ts`
- `tools/newsprint/e2e/shell-zoom-page.e2e.ts`
- `tools/newsprint/e2e/mention-hire.e2e.ts`

These cover independent picker implementations, mention rendering, grants/hiring, and dismissal. `shell-zoom-page.e2e.ts` provides the existing hit-test and constrained-menu keyboard patterns used here. The architecture fence explicitly separates the zoom composer from the classic composer.

Broader mention semantics, activity, rendering, and obligation test hits:

- `tools/newsprint/web/writes.test.ts`
- `tools/newsprint/web/reply-doc.test.ts`
- `tools/newsprint/web/pane.test.ts`
- `tools/newsprint/web/marginalia-invisible.test.ts`
- `tools/newsprint/web/pane-shell.test.ts`
- `tools/newsprint/web/record-tools.test.ts`
- `tools/newsprint/web/attention.test.ts`
- `tools/newsprint/web/attention-panel.test.ts`
- `tools/newsprint/web/agent-work.test.ts`
- `tools/newsprint/web/changes.test.ts`
- `tools/newsprint/web/changes-wiring.test.ts`
- `tools/newsprint/web/pane-buttons.test.ts`
- `tools/newsprint/web/question-tap.test.ts`
- `tools/newsprint/web/shelf-state-agreement.test.ts`
- `tools/newsprint/web/record-session-symmetry.test.ts`
- `tools/newsprint/web/reply-branches-pane.test.ts`
- `tools/newsprint/web/.shell/boot.test.ts`
- `tools/newsprint/web/.shell/zoom/page.test.ts`
- `tools/newsprint/web/.shell/zoom/passage.test.ts`
- `tools/newsprint/web/.shell/zoom/passage-page.test.ts`
- `tools/newsprint/web/.shell/zoom/conversation/mount.test.ts`
- `tools/newsprint/e2e/changes-pane.e2e.ts`
- `tools/newsprint/e2e/record-thread.e2e.ts`
- `tools/newsprint/e2e/margin-question.e2e.ts`
- `tools/newsprint/e2e/question-card.e2e.ts`
- `tools/newsprint/e2e/shell-margin-corrections.e2e.ts`
- `tools/newsprint/e2e/surface.e2e.ts`

Incidental search hits: `tools/newsprint/web/margin-tap.test.ts` and `tools/newsprint/web/door-provenance.test.ts` supply empty mention callbacks; `tools/newsprint/web/store-is-the-materializer.test.ts` uses “mentions” in prose. Additional geometry fixtures read: `tools/newsprint/e2e/image-sizing.e2e.ts` (real bundled component pattern) and `tools/newsprint/e2e/pane-overflow.e2e.ts` (existing expected failure for horizontal pane overflow).

## Files changed and next step

Only this requested receipt and the new e2e file were added. The new test filename was not specified in the brief; no other implementation, configuration, package manifest, or changelog was changed.

Run the Playwright command above outside the sandbox, inspect its geometry attachments, and confirm the reported production scene before implementing. The exact browser failure is not yet known, and a successful fix is not claimed. On a cold machine, the shared Playwright config's existing `webServer` command invokes `pnpm`; to honor the no-`pnpm` constraint, start `npx esbuild --servedir=packages/view-dom/demo --serve=127.0.0.1:5599` first and leave it running. During this session that server was already answering, so Playwright reused it without invoking the configured startup command.
