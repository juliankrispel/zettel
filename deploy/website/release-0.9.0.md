# Colophon 0.9.0

Published on 2026-09-17 from `342cc03a`, with CLI `0.156.0`.
Both `codex/duplicate-record-guard` and `codex/mcp-append-placement` were merged into main,
alongside the People and mention-hiring changes already on main. Main was pushed before publication.

## Release notes

- Click the avatars to open People without leaving your document.
- Hire an agent from the @ menu or connect a session you already use.
- Agents can insert headings, lists and formatted text above or below a passage.
- Copies of the same record are labelled on your shelf.
- Exports refuse locations that would add a second copy to your shelf.

Copy reviewed against the changelog guard. The staged and published manifests contain these
exact five bullets.

## Verification

- Focused CLI/MCP, custody, shelf, sync, host, version, waiting and hiring tests passed on the merged tree.
- 165 focused frontend checks passed. CLI and shell typechecks passed; workspace packages resolved inside the integration worktree.
- Website checks, 11 packaging scenarios and 13 signing checks passed.
- All 37 native checks passed with serialized execution; two opt-in checks were excluded from that run.
- Developer ID signing, Node JIT entitlements, notarization, stapling and Gatekeeper assessment passed.
- Tauri verified and installed the updater archive in a temporary bundle before publication and again from the completed public download. The installed host reported `zettel 0.156.0 (342cc03a)`.
- Public DMG, archive and signature hashes matched the local artifacts. The downloaded DMG's stapled ticket validated.
- The live manifest and website matched staged bytes; the feed returned `Cache-Control: no-store`. The relay identity endpoint remained available.

An initial public-file check ran before the downloads had finished. It was discarded; verification
was repeated successfully after both downloads completed. The running app was not restarted,
and no live record was changed. Updating an open installed app and installation on a second Mac
remain manual checks. Attachment bytes still do not travel through the relay.

## Signed artifacts

Apple accepted both submissions:

- DMG: `685361b6-3bde-4218-9b54-406fcb4d6770`
- App: `b7d69968-60b4-40c4-913a-edec095761c1`

SHA-256:

```text
c849c66b8b5f67f732ee08cdf1fa70c4291f80f41b18fcaceb709e834f7baba5  Colophon-0.9.0-arm64.dmg
b1b3c41d6f9c5c93c57c7e773626d2c2348442fbd9c4ed58ac40167a76f13298  Colophon.app.tar.gz
20fee1f6b0711907b5762c7e827e1d92147810f6c5ee2b602532f74dae4e4b8b  Colophon.app.tar.gz.sig
a52939a4cb5db4d13541f010c47bfcf728e455dc0676ef645b26ebb673ae504f  latest.json
```

Artifacts were uploaded into a fresh staging directory, checked on the server, and made public
before the feed switch. A locked atomic replacement advanced the feed from 0.8.0 to 0.9.0,
refusing an equal or newer version. The old feed is saved outside the public directory at
`/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.9.0.json`.
Old releases remain available. Unrelated primary-checkout edits were preserved.

Installed users can choose **Colophon → Check for Updates…**. New installations can download
the [Apple silicon DMG](https://colophon.news/releases/0.9.0/Colophon-0.9.0-arm64.dmg).
