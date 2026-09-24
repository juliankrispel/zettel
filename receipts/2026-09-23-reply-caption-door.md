# Reply caption door — 2026-09-23

Implemented on `cc/reply-caption-door`, entirely in the assigned worktree.

## Change

- `reply-editor.ts` mounts the existing `createFigureCaptionDoors` controller on each reply editor host, refreshes after initial mount and every local commit, and unsubscribes on destroy. This covers the composer and in-turn editor, including pasted images and restored drafts.
- `newsprint.css` shares the existing empty-caption, intent, and door rules between surfaces. Reply figures gain relative positioning so the door overlays their image. Caption typography, placeholder, and focus styles also cover the two reply hosts; existing editor selectors and declarations remain for those styles.
- `figure-caption.test.ts` adds two cases using real reply editors. Both assert a collapsed initial caption, an invisible overlay door, explicit opening/focus, and collapse on blur. `reply-image.test.ts` now checks a pasted image receives a door after the initial scan has already finished.

Mounting detail: `comments-root.tsx` renders the thread index, while `#pane` hosts saved turns. Saved turns omit empty captions. The editable surfaces share `createReplyEditor`; their local commits do not reach the main editor's repaint callback. Mounting there covers the actual affected lifecycle without changing `main.ts` or adding a second document subscription.

The controller itself and caption storage/serialization are unchanged. No nodes are added outside figures. No version, CLI changelog, core package, or unrelated source changes. Beyond the specifically requested door CSS, the CSS change includes reply figure positioning and the existing caption typography/placeholder/focus styles needed to match the editor after opening.

## Verification

All 13 requested test files were read before editing. Verified with `realpath` that all 65 workspace package links under Newsprint and the packages resolve inside this worktree, despite the shared root `node_modules` symlink.

The exact requested command, `npx vitest run tools/newsprint/web`, failed before collecting tests: Vite could not write `node_modules/.vite-temp/vitest.config.ts.timestamp-….mjs` through the shared symlink (`EPERM`). No package manager or dependency changes were made. Subsequent runs used the same installed runner with `--configLoader native --cache=false` to avoid that write.

| Run | Files | Tests | Exit |
| --- | --- | --- | --- |
| Before implementation, with regression tests | 185 passed, 12 failed (197 total) | 2209 passed, 25 failed, 26 skipped (2260 total) | 1 |
| After implementation, full Newsprint web suite | 187 passed, 10 failed (197 total) | 2212 passed, 22 failed, 26 skipped (2260 total) | 1 |
| Final focused run, all 13 requested files | 13 passed | 134 passed, no failures or skips | 0 |

Red proof: both new reply-surface cases reported `expected 'block' to be 'none'` and a missing door. The pasted-image assertion found zero doors instead of one. All three passed after the implementation. The final focused run additionally waits for the initial frame before pasting, so initial decoration cannot mask a missing commit refresh.

Commands after the startup failure:

```sh
npx vitest run tools/newsprint/web --configLoader native --cache=false
npx vitest run tools/newsprint/web/{figure-caption,reply-image,reply-doc,comments-root,image-ingest,image-zoom,image-zoom-style,writes,record-session-symmetry,keyboard-navigation,pane-buttons,attribution,question-card-time}.test.ts --configLoader native --cache=false --reporter=verbose
```

Focused counts: figure-caption 5; reply-image 7; reply-doc 5; comments-root 19; image-ingest 6; image-zoom 4; image-zoom-style 2; writes 26; record-session-symmetry 11; keyboard-navigation 9; pane-buttons 12; attribution 25; question-card-time 3.

The full suite is **not green**. Every remaining failure also occurred before implementation:

- 13 tests could not launch browsers: attachment-status.browser (1), .shell/css-contract (9), .shell/desktop-host (1), .shell/find-in-page (1), and .shell/rename-dialog (1). Browser processes closed during startup; logs include permission errors. These browser checks were not completed.
- .shell/zoom/motion failed its browser-launch setup; all 26 tests were skipped.
- 9 other failures remain: skip-collector (1, missing skip count); .shell/block-menu (1, caret assertion); .shell/css-contract (1, token-only CSS assertion); .shell/desktop-host (2, missing `matchMedia`); .shell/toolbar (1, radius assertion); .shell/zoom/fence (3, source wiring assertions).

`git diff --check` passed. Read-only review found no concrete issues. No visual browser verification or additional typecheck was run. Transient logs are `/tmp/reply-caption-door-red.log`, `/tmp/reply-caption-door-green.log`, and `/tmp/reply-caption-door-focused.log`.

## Commit

Git accepted explicit staging of the four changed Newsprint files and this receipt. The commit uses the message `fix(newsprint): extend caption doors to reply editors`. Work remains on `cc/reply-caption-door`; no merge or push was requested or performed.
