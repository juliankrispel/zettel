# Colophon 0.10.0

Published on 2026-09-17 from `edac5578`, with CLI `0.158.0`.
The release commit was merged and pushed to main before publication.

## Release notes

- Agents can write formatted text and collapsibles using Colophon blocks.
- Agents can edit words and formatting within a passage.
- Move local records to the Mac’s Trash from the ⋯ menu.
- Copy details stay tucked under “Local copies”; unrelated records no longer appear as copies.
- The shelf starts closed unless you choose to keep it open.
- The loading artwork keeps moving during longer waits.

Copy reviewed against the changelog guard. The staged and published manifests contain
these exact six bullets.

## Verification

- Structured editing passed 324 checks before integration; the merged MCP code passed
  another 134 checks and all four TypeScript projects.
- Website checks, 11 packaging scenarios, 13 signing checks and the CLI version checks passed.
- All 39 native checks passed with serialized execution; two opt-in checks were excluded.
- Developer ID signing, Node JIT entitlements, both notarizations, stapling and Gatekeeper assessment passed.
- Tauri verified and installed the updater archive in a temporary bundle before publication
  and again from the completed public download. The installed host reported
  `zettel 0.158.0 (edac5578)`.
- Public DMG, archive and signature hashes matched the local artifacts. The downloaded DMG's
  stapled ticket validated. The live manifest and website matched staged bytes, the feed
  returned `Cache-Control: no-store`, and the relay identity endpoint remained available.

The first native check ran before the worktree's sidecar existed; the complete rerun passed
after the build created it. Sandbox-blocked website and ticket checks passed outside the sandbox.
The running app was not restarted and no live record was changed. Updating an open installed
app and installation on a second Mac remain manual checks. Attachment bytes still do not
travel through the relay.

## Signed artifacts

Apple accepted both submissions:

- DMG: `b618445e-284d-4021-bda5-90a35a73bb58`
- App: `1128156e-32a9-4fb0-adab-5a0ec0c29fe1`

SHA-256:

```text
a420f24711858fb3e80124296aeb2ca2c38dda03637bcee0cc99e0dc579f39e3  Colophon-0.10.0-arm64.dmg
f68efe3141134c81f32cad8f7216b9a60ad07d79849e923d23bbc00e506e3fbb  Colophon.app.tar.gz
559733773e50cbea7b5458f25ba7335abd08e20e30b5904d60831a895e38a84e  Colophon.app.tar.gz.sig
47f9eb2a3fa82f85d12a73db3915a56c2ad6de9c28398ba1b2a566d89c353c2d  latest.json
```

Artifacts were uploaded to a fresh staging directory, checked on the server, and made public
before the feed switch. A locked atomic replacement advanced the feed from 0.9.0 to 0.10.0,
refusing an equal or newer version. The previous feed is saved outside the public directory at
`/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.10.0.json`.
Old releases remain available. Unrelated primary-checkout edits were preserved.

Installed users can choose **Colophon → Check for Updates…**. New installations can download
the [Apple silicon DMG](https://colophon.news/releases/0.10.0/Colophon-0.10.0-arm64.dmg).
