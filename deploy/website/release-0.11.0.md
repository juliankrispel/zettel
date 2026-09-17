# Colophon 0.11.0

Published on 2026-09-17 from `e277be62`, with CLI `0.160.0`.
The release commit was merged and pushed to main before publication.

## Release notes

- Files and images now sync in shared documents and replies.
- Interrupted file transfers retry automatically.
- Find text on the page with Command–F.
- Confirm moving a record to Trash without leaving the app.

Copy reviewed against the changelog guard. The staged and published manifests contain
these exact four bullets.

## Relay

Updated `relay.colophon.news` from CLI 0.136.7 to `0.160.0 (e277be62)` before enabling the app
update. The image is `colophon-relay:0.160.0-e277be62`. The existing `colophon-mailboxes`
volume remains mounted at `/data`; every pre-existing file passed its saved SHA-256 check.
The private backup and stopped rollback container are documented in [the relay runbook](../relay/README.md).

Two isolated clients passed synthetic clear and sealed record checks against both an isolated
candidate and the production HTTPS relay: document images and files, reply images and files,
a 2 MiB payload, an empty file, interrupted upload followed by retry, and a peer catching up
after being offline. Downloaded bytes matched their originals. Sealed packets did not expose
the original file path or plaintext payload. These used temporary identities and records,
not collaborators' documents. Synthetic production mailboxes remain in the append-only relay.

## Verification

- Attachment implementation: 120 checks, all four TypeScript projects and the CLI build passed.
  Merge verification added 29 passing checks, including Find and Trash integration.
- Website check, 11 packaging scenarios, 13 signing checks and 40 native checks passed.
- Developer ID signing, Node JIT entitlements, both notarizations, stapling and Gatekeeper checks passed.
- Tauri verified and installed the signed archive into a temporary bundle before publication
  and again from the public download. Its bundled host reported `zettel 0.160.0 (e277be62)`.
- Public DMG, updater archive and signature hashes matched local artifacts. The downloaded
  DMG's stapled ticket validated. The live website and manifest matched staged bytes; the
  feed returned `Cache-Control: no-store` and the relay identity endpoint stayed available.

The candidate's first smoke run used an incorrect field in its synthetic reply-image fixture;
the corrected fixture passed against both candidate and production. Sandbox-blocked packaging
and runtime checks were rerun with the required permissions.

The production relay check used two isolated clients on one Mac. A second physical Mac and
an open installed app's native update/restart remain manual checks. The running app was not
restarted. Both collaborators need the new app for attachment sync.

## Signed artifacts

Apple accepted both submissions:

- DMG: `75eba908-ad84-4ceb-af3d-d84989a353c3`
- App: `091cc554-835f-4bdb-85c4-826f5d32af6d`

SHA-256:

```text
e35f931430b034c928b3494a13757f725f4c21c6a6486b19af81bd6486176e24  Colophon-0.11.0-arm64.dmg
e33d87936b111364ad30f02b2cf63020b0b0df75a82c38fe48196f390258f608  Colophon.app.tar.gz
65b493d7d31e496fd846aa85882d99e7379b7d4b8a04e0d4525cc1c6394c08dd  Colophon.app.tar.gz.sig
9540112bdcb76d3e1c97251f767cf6be878f9bb7fb7dc45ddde4df4be9368b2a  latest.json
```

Artifacts were staged privately, checked on the server, published under a new version directory,
then downloaded and verified before the feed switch. A locked atomic replacement advanced
0.10.0 to 0.11.0, refusing an equal or newer version. The previous feed is saved outside the
public directory at `/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.11.0.json`.
Old downloads remain available. Unrelated primary-checkout edits were preserved.

Installed users can choose **Colophon → Check for Updates…**. New installations can download
the [Apple silicon DMG](https://colophon.news/releases/0.11.0/Colophon-0.11.0-arm64.dmg).
