# Caret block menu and file attachments

Implemented on `codex/attachment-menu`, based on `b6e5df2e` (CLI 0.151.4).

- Reuses `attachBlockMenu`, its 600 ms caret pause, slash entry, filtering, and existing block commands.
- Colophon documents and reply editors offer Attach file through the plus menu and Cmd/Ctrl+Shift+U. The same upload, insertion, undo, and departure guard remain in use.
- Uses the existing document/reply feature sets. Tables and questions are not offered; replies omit Details.
- The plus sits below the caret in Colophon because the conversation door occupies the space above it. The legacy menu keeps its existing position.
- Upload status appears only during uploads or on failure. The standalone attachment button remains only in the older document shells, which already own their block menus.
- Escape dismisses the menu and restores the typing caret without navigating; hidden, inactive, read-only and composing editors do not reveal the plus.

## Verification

- 173 focused unit tests passed: block menu, file ingestion, shortcuts, zoom composer, zoom mount.
- Four browser scenarios passed: Chromium and Playwright WebKit × Colophon and legacy. Each uploads/downloads in a record and reply, verifies undo and reload. Colophon also exercises the plus, Heading 2 conversion and Escape; replies upload through the shortcut.
- Newsprint typecheck and 15 CLI version/changelog checks passed; workspace dependency realpath resolves inside this worktree.
- The architecture fence suite has 12 passes and two pre-existing source assertions failing: exact toolbar import spelling and the retired Suggest action. Both assertions target unchanged `select.ts`/fence source, not this change.
- Browser tests used the existing `file-elements.e2e.ts` with an isolated runner (no shared demo webServer), temporary records and ephemeral host ports. Standard runner: `node node_modules/@playwright/test/cli.js test --project=newsprint file-elements.e2e.ts` (that file runs both engines itself).
- Playwright WebKit is an engine check, not a signed desktop build receipt.

## Screenshots

[Collapsed caret plus](2026-09-16-attachment-menu/caret.png) · [Open menu](2026-09-16-attachment-menu/menu.png)

## Delivery

Landed on main at `fe09419c` after Julian explicitly requested merging and publishing. The three pre-existing tracked edits in the primary checkout were preserved and restored. Shipped as signed, notarized Colophon 0.6.2 through the update channel; see the [release receipt](../deploy/website/release-0.6.2.md). No installed app was restarted and the earlier typing diagnostics remain inactive.
