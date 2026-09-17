# Colophon 0.7.0 — invitations inside the app

Published on 2026-09-17 from `22f1ccca`, with CLI `0.152.0`.

- Open a record’s **⋯ → People…**, name someone and copy an invitation.
- Opening the link in Colophon asks **Open as [name]**; a first launch uses that name and the default folder.
- Reopening uses the existing record and preserves other records’ names. Interrupted join claims can be retried; revoked or already-claimed invitations refuse before creating an unreadable copy on another Mac.

## Verification

[Implementation receipt](../../receipts/2026-09-17-invitation-flow.md): 140 focused protocol/host checks, 37 native checks, CLI/newsprint typechecks, People clipboard checks in Chromium and WebKit, conversation-popover checks, and file attachment/reload checks passed. An isolated native cold launch joined a sealed record and accepted typing. The receipt names the remaining warm-open visual/native clipboard checks and one unrelated legacy browser fixture failure.

Release checks: the website test, 11 packaging scenarios and 13 signing checks passed. The packaged app contains the `colophon` URL scheme. Developer ID signatures, Node JIT entitlements, notarization tickets and Gatekeeper acceptance passed. The updater archive passed Tauri signature verification and temporary installation, both before publication and after downloading from the public site. The downloaded archive’s installed host reported `zettel 0.152.0 (22f1ccca)`.

The running installed app was not restarted. A second-Mac installation and a complete installed-app update with an open record remain separate manual checks. Recipients currently need Colophon installed; the website invitation bridge is deferred. Attachment bytes do not yet travel through the relay.

## Signed artifacts

Both Apple submissions were accepted; stapling and verification passed:

- DMG: `9f8f1bd7-5127-4867-9ba1-7d75ca2d184d`
- App: `d621433d-487d-4641-b09c-d1953230a631`

SHA-256:

```text
a4e4584a77eab1efd3b3ec56082e325460946a88c26797b71dcb966796dbb348  Colophon-0.7.0-arm64.dmg
27461fc5c943c17432845536bb5a7277ed1cdc327bc1b44b29cbb4378c690c73  Colophon.app.tar.gz
c7be2eb7bb998f35b924c76f5e75889a6938b31e6d7398430649f7b2e8cfabe6  Colophon.app.tar.gz.sig
ef931bc71dc7fa16d1bed3676901d614f976112cc0374c52ff61c408502837de  latest.json
```

All three artifact downloads matched the local hashes. A locked atomic feed replacement then advanced 0.6.4 to 0.7.0, with equal/newer-version protection. The previous feed is backed up outside the public directory at `/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.7.0.json`. Old releases remain available.

The public HTTPS feed matched the staged manifest byte for byte and returned `Cache-Control: no-store`. The relay identity endpoint returned HTTP 200. Main was fast-forwarded and pushed; existing primary-checkout edits were preserved byte for byte. Builds used the dedicated invitation worktree.

Installed users can choose **Colophon → Check for Updates…**. New installations can download the [Apple silicon DMG](https://colophon.news/releases/0.7.0/Colophon-0.7.0-arm64.dmg).
