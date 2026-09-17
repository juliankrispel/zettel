# Public download and update feed

The website is plain HTML and SVG. `apps/desktop/release.mjs` stages the site with **only** the
Apple silicon DMG, signed updater archive, public signature and `releases/latest.json`. The same
manifest drives both the website download and the installed app's update check. Private demo
invitations, records, signing keys and credentials must never enter this directory.

Latest deployment receipt: [Colophon 0.11.0](release-0.11.0.md).

## Build on Julian's Mac

Before assigning a release version, check both `main` and the live `releases/latest.json`.
Other sessions can prepare a release concurrently. Incorporate the current main branch, choose
an unused version, and commit before building. Never replace a published version's artifacts or
point the feed back at an older version.

Before building, review the new entry in `apps/desktop/CHANGELOG.md` against the
[changelog copy guard](../../AGENTS.md#changelog-copy-guard). This is the exact text shown in the
update dialog. Before publishing, read `notes` in the staged `releases/latest.json` and confirm
it is the reviewed copy. Record that copy review in the release receipt alongside build checks.

The Apple notary profile is `colophon`. The updater key is a separate key at
`~/.tauri/colophon-updater.key`; keep a secure backup. Its public half is committed in
`apps/desktop/tauri.conf.json`. Losing the private key means existing apps cannot accept future
updates under that public key. Signing remains local, with no credentials in CI.

```sh
cd apps/desktop
COLOPHON_NOTARY_PROFILE=colophon \
TAURI_SIGNING_PRIVATE_KEY_PATH="$HOME/.tauri/colophon-updater.key" \
./dist-build.sh
```

The script prints the new `public` directory. It signs the app inside out, verifies Node's JIT
entitlements, signs and notarizes the DMG, then notarizes/staples the app itself before creating
and signing the updater archive. The release build then checks it through Tauri, installs it into
a temporary bundle and runs that bundle’s host. The public staging step independently checks the app version,
Developer ID signatures and stapled tickets. Use a new version for every published binary.

## Host on Hetzner

Import the adjacent `Caddyfile` site block into the existing web-server configuration; keep the
relay configuration intact. The current host is `root@89.167.112.36`, running the `caddy` and
`colophon-relay` containers on Docker network `colophon`. The Caddyfile is bound from
`/opt/colophon-relay/caddy/Caddyfile`.

The website uses `/config/colophon-website` inside Caddy's existing persistent `caddy-config`
volume (`/var/lib/docker/volumes/caddy-config/_data/colophon-website` on the host). This avoids
recreating the relay's HTTPS container just to add a mount. Serve only this dedicated subdirectory;
Caddy's own configuration elsewhere in the volume is not public. Recheck mounts before deployment.

In Hover, point the apex `colophon.news` A record at the server's IPv4 address. Add an AAAA record
only if that server serves this site over IPv6. Preserve relay, MX and mail authentication records.
Caddy needs ports 80 and 443 reachable to obtain and renew its certificate.

Publish in this order:

1. Upload the complete new `releases/<version>/` directory. Never overwrite a published version.
2. Check the public DMG and updater archive against the local hashes and verify the archive's
   signature through Tauri. Check both from outside the server.
3. Upload `index.html` and `mark.svg`.
4. Upload `releases/latest.json` under a temporary name, then rename it into place atomically.
   The manifest is the release switch: publish it last. Keep old version directories available.
5. Download through the website on another Mac; install, join a test record, edit and update to
   the next signed build. Verify the record, staff and bundled host after restart.

The site shows an unavailable message until it has a valid manifest. A production app checks
`https://colophon.news/releases/latest.json`; debug builds check only when asked from the menu.
The manifest is never cached; versioned binaries can be cached indefinitely.

## Launch checks still requiring a real release environment

- Server access, Hover DNS and HTTPS are verified; see the [0.6.1 deployment receipt](release-0.6.1.md).
- Rehearse a full installed app restart between two release builds with an open test record.
  Automated tests exercise real Tauri signature verification and archive replacement, but mock
  the native runtime; they do not prove Launch Services, Gatekeeper or the live relay.
- Install the DMG on a second Mac without development certificates.
- Rehearse new-user identity, folder choice, invitation and collaboration from the public build.
- [Attachment relay support](../../docs/attachment-sync.md) is deployed with Colophon 0.11.0.
  Both collaborators need the updated app to exchange attachment bytes. Relay deployment and
  rollback instructions are in [the relay runbook](../relay/README.md).
- Nik's existing 0.5.43 app needs one manual install of an updater-enabled DMG.

Checks: `node --test deploy/website/website.test.mjs`, `python3 apps/desktop/test_dist_build.py`,
`python3 apps/desktop/signing/test_signing.py`, and `cargo test --manifest-path apps/desktop/Cargo.toml`.
