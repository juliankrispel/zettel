# Colophon 0.12.1

Published on 2026-09-18 from `032e6500`, with CLI `0.165.1`. `main` was **not** pushed before
publication (no push was requested for this release).

## Release notes

- Pasting a list from Google Docs or a web page no longer leaves empty bullets.
- Items you paste into a list now appear where your cursor is.
- Pressing Enter on an empty list item now ends the list at that spot instead of moving the line to the end. Numbered lists stay numbered.
- Lines pasted into a todo list become todos, and copied todos keep their check marks.
- Copying several lines from a web page now pastes them as separate lines.

Copy reviewed against the changelog guard with Jev (`jev-latest`): the first draft's bullets
scored ~0.6 on the guard; Jev chose among drafted rewrites per bullet (final bullets 0.84–0.88) and
a coverage pass surfaced two uncovered fixes (numbered lists staying numbered; line breaks from
web pages), both now covered. Chromium-only fixes are left out of the app notes because the app is
WKWebView; they are in the CLI changelog. The staged and published manifests contain these exact
five bullets.

## Relay

Not updated. Nothing relay-facing changed since 0.12.0.

## Verification

- The list fixes were found by a 105-scenario sweep of the zoom page in Chromium and WebKit with a
  real clipboard, and are pinned by `packages/view-dom/src/mount.list-edges.test.ts` (17 tests,
  each proven red without its fix) and `tools/newsprint/e2e/list-edges.e2e.ts` (7 scenes, both
  engines).
- `dist-build.sh` (run by Julian): Developer ID signing, notarization, stapling and Gatekeeper
  assessment passed for app and DMG; the updater archive verified against the shipped public key.
- Staged privately at `/root/colophon-stage-0.12.1`; every file matched its local SHA-256. Public
  downloads matched again from outside the server and the downloaded DMG's ticket validated.
- Feed switch (run by Julian): locked atomic rename, 0.12.0 → 0.12.1. The previous feed is saved at
  `/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.12.1.json`. The live
  manifest is byte-identical to the staged one, served `Cache-Control: no-store`; 0.12.0
  downloads remain.

Not done: install from the public DMG on a second Mac, and a native update-and-restart.

## Signed artifacts

```text
88f2c40b8bad7673771975f5ac04583a58d460768662673afcc1eca73652306f  Colophon-0.12.1-arm64.dmg
e4ce5fe8e07a75acb0e5f7614ced223b6766989a2ab44267fad20f879fbf0fa2  Colophon.app.tar.gz
9de5c2e6b7df12894530e4f4825038869a1ac2985e00c446387d1580d42620ce  Colophon.app.tar.gz.sig
5d16f74c471acfbb2e6d94a76f230009eb2d48a5926997d3fb5ed419cf254dfe  latest.json
```

Installed users can choose **Colophon → Check for Updates…**. New installations can download
the [Apple silicon DMG](https://colophon.news/releases/0.12.1/Colophon-0.12.1-arm64.dmg).
