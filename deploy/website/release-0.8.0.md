# Colophon 0.8.0

Published on 2026-09-17 from `df4d6e43`, with CLI `0.153.0`.

## Release notes

- Keep replies in a single thread.
- Quote a reply without losing your draft.
- Jump to the first unread reply from Conversations.
- Find unsent replies with “Show reply” when an update is blocked.

Copy reviewed against the changelog guard. The staged and published manifest contain these exact four bullets.

## Verification

- 654 focused Vitest checks, 17 CLI branch checks, 8 MCP checks and 15 CLI version checks passed. Workspace typechecks passed.
- Eight browser flows passed across Chromium and WebKit, covering flat threads, old deep links, quotes, drafts, back navigation and the unread popover. Desktop and narrow layouts were checked visually.
- Website checks, 11 packaging scenarios and 13 signing checks passed.
- All 37 native checks passed with serialized execution. One fixture startup timed out during the initial parallel run; its isolated retry and the serialized suite passed. Two opt-in tests were skipped by the normal suite; the release-archive test passed separately.
- Developer ID signatures, Node JIT entitlements, notarization, stapling and Gatekeeper assessment passed.
- Tauri verified and installed the updater archive before publication and again from the public download. The installed host reported `zettel 0.153.0 (df4d6e43)`.

Broader checks exposed two existing source-fence assertions and an unrelated staff browser fixture that fails on an unintroduced agent before interaction. Those are not reported as passing.

The running installed app was not restarted. A complete installed-app update with an open record and installation on a second Mac remain manual checks. Attachment bytes still do not travel through the relay.

## Signed artifacts

Apple accepted both submissions:

- DMG: `6dbe1bfb-46d2-43d0-a123-d055d13452fb`
- App: `65148b6b-c249-41d4-a603-9a96ee4f1c00`

SHA-256:

```text
b22e1f92a0ab50ae229a34e5f6d47825146f6c190ce549335a28cc2ef83b2d73  Colophon-0.8.0-arm64.dmg
d0884df2cef87d6060509497be9d3dbac0b68c1740a5597c84bfd5ab35e8fc40  Colophon.app.tar.gz
39787e5b5ba383423acde5ff881559e26cf07133cad6adf5210b9c613772f26c  Colophon.app.tar.gz.sig
b5c10b559f210317d92efc4a8c5c950e434fa9b80e9ce3826ad06f1a4474a6f0  latest.json
```

All artifact downloads matched local bytes; the downloaded DMG's stapled ticket validated. A locked atomic feed replacement advanced 0.7.0 to 0.8.0 with equal/newer-version protection. The previous feed is backed up outside the public directory at `/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.8.0.json`. Old releases remain available.

The public HTTPS feed and website matched staged bytes, the feed returned `Cache-Control: no-store`, and the relay identity endpoint returned HTTP 200. Builds used the dedicated flat-threads worktree. Main was fast-forwarded and pushed; unrelated primary-checkout edits were preserved.

Installed users can choose **Colophon → Check for Updates…**. New installations can download the [Apple silicon DMG](https://colophon.news/releases/0.8.0/Colophon-0.8.0-arm64.dmg).
