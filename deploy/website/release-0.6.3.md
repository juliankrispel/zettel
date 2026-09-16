# Colophon 0.6.3 — conversation review

Built from `a5fb3f0f` on 2026-09-16, with CLI 0.151.5. Includes the attachment-menu changes
prepared as 0.6.2 on `main`, plus the compact conversation sidebar and drag-install DMG layout.

## Reading flow

- The closable sidebar stays open when the reader clicks into the conversation or composer.
- Responses share a conversation heading. The selected response is identified in both the queue
  and the conversation; only its full version in the conversation is the reading surface.
- Mark read does not navigate. Previous/Next browse separately; Undo and Mark unread restore
  private read state. Awaiting reply remains independent of those markers.
- On narrower windows, the queue becomes a bounded bottom panel to leave the reading column usable.

The regression test first failed because a conversation click dismissed the old queue. The final
test covers selection, marking read, branches, Undo, dismissal, persistence, and unchanged record
transactions. It checks the selected response's bounds below the pinned passage and within the
viewport. Both Chromium and WebKit pass, including narrow and dark appearances.

[Desktop preview](../../receipts/2026-09-16-reading-sidebar/desktop.png) ·
[Narrow dark preview](../../receipts/2026-09-16-reading-sidebar/narrow-dark.png)

## Verification

- 45 review-queue and conversation mount checks passed.
- After integrating the attachment change, 84 review-queue, upload, block-menu and shortcut checks passed.
- Shell typecheck and 15 CLI version/changelog checks passed.
- 13 signing checks and 11 packaging orchestration scenarios passed.
- Opened the test DMG through Finder: its saved icon view contains Colophon then Applications.
  The shortcut resolves to `/Applications`, the saved layout matches the asset, and the app's
  deep signature verification passes. Temporary inspection volumes were ejected.

The automated release-archive check verifies the signed update, installs into a temporary app,
and runs its bundled host. A full installed-app GUI restart with an open record remains a separate
rehearsal; the archive check does not claim to cover that.

## Signed artifacts

Apple accepted and stapling/Gatekeeper verification passed for both submissions:

- DMG: `13dca345-ab8e-47de-ae9a-52e11ea7e7f1`
- App: `635d6e5e-5803-4411-b805-6a4c0f194332`

```text
d85981dbdea8e398148e7d2b67f2975b793db16c7f4594809db93920c001aefb  Colophon-0.6.3-arm64.dmg
7be4e2bf46eee7496ad7520578b9909c92ad67184d7a40facbf04209cb7bbbdd  Colophon.app.tar.gz
0fda470f450c8d5a052f392a262f90ae376c833850890c89ec1b06824ba128cb  Colophon.app.tar.gz.sig
d6380d3aa2e984aae2d5e2d58aed55c938a40323e12b8ad6445a6c7a3af4a38d  latest.json
```

## Publication

Published to [colophon.news](https://colophon.news) on 2026-09-16. Downloads of all three
versioned artifacts matched the local hashes above. The public updater archive passed Tauri's
signature verification and temporary installation check; its bundled host reported
`zettel 0.151.5 (a5fb3f0f)`.

After those checks, the live feed was atomically replaced from 0.6.2 to 0.6.3, with a guard
against replacing an equal or newer release. The previous feed is backed up outside the public
directory at `/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.6.3.json`.

The HTTPS feed returned 200 with `Cache-Control: no-store` and matched the staged manifest
byte for byte. The relay's HTTPS endpoint still returned 200 after publication.

Installed users can choose **Colophon → Check for Updates…**. New installations can download
the [Apple silicon DMG](https://colophon.news/releases/0.6.3/Colophon-0.6.3-arm64.dmg).
