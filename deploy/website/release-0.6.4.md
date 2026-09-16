# Colophon 0.6.4 — conversations on the page

Published on 2026-09-16 from `ea4a8682`, with CLI `0.151.6`.

- A warm-paper popover replaces the persistent conversations sidebar.
- Choosing an update closes the chooser and opens its response; Previous/Next remains available while reading.
- Successful replies acknowledge the responses they answer and reveal the sent reply, including replies in branches. Other branches and later arrivals stay unread.
- Quiet read controls belong to each response. One “Since your last visit” divider replaces green highlights and repeated labels.

## Verification

[Implementation receipt](../../receipts/2026-09-16-conversations-popover.md): 164 focused unit checks, 15 CLI version/changelog checks, four Chromium/WebKit browser checks, and the Newsprint typecheck passed. Narrow and dark layouts were visually inspected.

Release checks: website test, 11 packaging scenarios, and 13 signing checks passed. The build verified the Developer ID signatures, Node JIT entitlements, notarization tickets, and Gatekeeper acceptance. The signed updater archive passed Tauri verification and temporary installation both locally and after downloading it from the public site. The downloaded archive's installed host reported `zettel 0.151.6 (ea4a8682)`.

This release did not restart the user's running app. A full installed-app GUI restart with an open record and a second-Mac rehearsal remain separate checks; the temporary installation test does not prove those.

## Signed artifacts

Apple accepted both submissions; stapling and verification passed:

- DMG: `79f3a4b2-19dd-4313-9983-1e63f8e994ee`
- App: `8b14a0df-0b96-4c04-a9d9-fd7ba5b31d9c`

SHA-256:

```text
afcabb04e8a1b4edd9124c439ae1288a1dac988a97ce8b359bfd6195b2405460  Colophon-0.6.4-arm64.dmg
da2adab4e39cf1edf84a445f5fba9c35fb12bd90f7e34b9223e7cc9555736745  Colophon.app.tar.gz
1c9631157911f041b5012dfc854fe35b9255b02b89dc2aaf990be364fa93d0f1  Colophon.app.tar.gz.sig
ed8638a93b6289f2d5a949297a3d5ed78546bcb687181f90973ef8a2e49dbd5a  latest.json
```

All three public artifact downloads matched these local hashes. Only after those checks did a locked, atomic feed replacement advance 0.6.3 to 0.6.4, refusing an equal or newer live version. The previous feed is backed up outside the public directory at `/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.6.4.json`.

The HTTPS feed returned 200 with `Cache-Control: no-store` and matched the staged manifest byte for byte. The relay HTTPS endpoint still returned 200. Existing release directories remain available.

The release commit is on local and remote `main`. Existing primary-checkout edits were preserved byte for byte; builds used the dedicated feature worktree.

Installed users can choose **Colophon → Check for Updates…**. New installations can download the [Apple silicon DMG](https://colophon.news/releases/0.6.4/Colophon-0.6.4-arm64.dmg).
