# Conversations popover — 2026-09-16

Implemented on `codex/conversations-popover`, based on `main` at `0f1accc7`.
Design: [Colophon quiet — Conversations](https://app.paper.design/file/01M1H5JTKT3YEC5R8T89RARZ4D/2-0).

## Behavior

- The updates button opens a temporary warm-paper chooser. Opening and filtering leave the page and read state alone; choosing closes it and navigates to the response.
- Previous/Next stays above the conversation while reviewing. Its order stays stable when responses are read or new ones arrive.
- Read actions sit beside their response. One “Since your last visit” divider replaces the green current-response treatment and repeated labels. No Mark unread.
- A successful reply marks the responses it answers as read, using the document before dispatch. Other branches and later arrivals remain unread. Read markers remain private to this device; replying does not resolve the conversation.
- Sending a reply to an individual turn opens its branch and reveals the sent response above the sticky composer. Previously the reply landed correctly but remained hidden in the parent view.
- Storage denial retains session-only markers. Existing per-record/per-seat storage and cross-tab synchronization remain in use.

CLI/package version: `0.151.6`. Subsequently shipped as [Colophon 0.6.4](../deploy/website/release-0.6.4.md) at Julian's request.

## Verification

The branch-reply browser check failed before the navigation fix: the URL stayed at the parent conversation and the sent reply was absent. It passes with the fix.

- 164 focused Vitest checks: review queue, composer, conversation mount, shell mount, topbar.
- 15 CLI version/changelog checks: `node --import tsx --test tools/zettel-cli/test/version.test.ts`.
- Four Playwright checks: branch sending and the full updates flow in Chromium and WebKit. Covers no navigation on open, keyboard/outside dismissal, contextual read actions without record writes, automatic acknowledgement, visible sent replies, reload persistence, subsequent arrivals, review controls clear of the sticky header, and narrow/dark layouts.
- Newsprint TypeScript check and `git diff --check` pass.
- Inspected browser screenshots for the chooser, reading, sent reply, narrow layout and dark mode. These checks use Playwright WebKit, not the installed native app.

Focused browser command, with a config selecting Chromium and WebKit and `shell-zoom-page.e2e.ts`:

```sh
node node_modules/@playwright/test/cli.js test \
  --config=/private/tmp/conversations-popover-playwright.config.ts \
  --output=/private/tmp/conversations-popover-final \
  --timeout=30000 -g 'Reply on a turn targets|updates popover'
```

## Landing

After Julian explicitly requested shipping, the implementation (`6733292e`) and release preparation (`ea4a8682`) were fast-forwarded into `main` and pushed. Pre-existing edits in `apps/desktop/README.md`, `deploy/demo/prepare-demo.mjs`, and `docs/task-board.md` retained their exact SHA-256 hashes across the merge; nothing was stashed. The release was built from the dedicated worktree at the clean committed source.
