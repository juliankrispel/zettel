# First public Mac release — 0.6.1

Built on Julian's Apple silicon Mac on 2026-09-16 from `d997eab6`.
The app includes zettel CLI 0.151.3 and the native updater.

## Signing and release checks

Apple accepted both submissions, and stapling and Gatekeeper assessment passed:

- DMG: `69d9d692-34c8-4055-9482-46c16d1af34c`
- App: `472bf1e9-99fb-42d3-b784-18712889b8b4`

SHA-256 of the final files:

```text
ea504744bab1f0a8b4303392fac3050e9f67dbdd97ff2e105ffc850c4ecde892  Colophon-0.6.1-arm64.dmg
8102778f1a17986a4f4c71f3c14df62b056c3d9fda6210cf2eb579115ae51b9f  Colophon.app.tar.gz
0ab621c55349aa250a5298ad96e853ee068315336fd4564d319946736bc8c078  Colophon.app.tar.gz.sig
```

The build verified the final archive with the public key embedded in the app, installed it
through Tauri into a temporary bundle, and successfully ran its bundled host. Native tests also
exercise archive replacement and rejection of tampered downloads. The web checks cover pending
uploads, replies and departure vetoes. These checks do not constitute a native GUI restart or
second-Mac installation rehearsal.

## Hosting

Hetzner: `89.167.112.36`. Julian updated Hover's `@` and `*` A records to this address.
The existing Caddy container now serves the website and redirects `www` to the apex over HTTPS.
The relay site retains its original proxy configuration, including `flush_interval -1`.
After Caddy's graceful reload, the apex returned HTTPS 200, `www` returned 301 to the apex,
and the relay still returned 200.

The previous Caddy configuration is saved on the server at
`/opt/colophon-relay/caddy/Caddyfile.before-website-20260916`.
The public files live in the dedicated directory described in [publishing](README.md).
No signing keys, credentials or demo records are uploaded.

Both release files were downloaded over public HTTPS and matched the hashes above. The downloaded
updater archive also passed Tauri verification and installation into a temporary bundle; its host
reported `zettel 0.151.3 (d997eab6)`. All 34 native checks passed, with the separate release-archive
check also passing. The versioned download returns `Cache-Control: public, max-age=31536000, immutable`.

Published `releases/latest.json` last, by atomic rename. It advertises 0.6.1 and has SHA-256
`89d8e5c9ca202e2c4736bd07e8286eab6ff57d744a627bced6f0a444b9ad5dac`.
The public manifest and homepage match local files; the manifest returns `Cache-Control: no-store`.

## Remaining launch checks

- Rehearse an installed app updating and restarting with an open test record.
- Install from the public DMG on a second Mac, then check first-run setup, invitations and editing.
- Resolve or scope attachment transfer: file cards sync, but file contents do not yet travel
  through the relay.
- Nik's 0.5.43 installation needs one manual DMG install to gain the updater.
