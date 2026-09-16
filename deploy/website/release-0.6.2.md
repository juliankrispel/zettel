# Colophon 0.6.2 — caret block menu

Published on 2026-09-16 from main commit `fe09419c`, including zettel CLI 0.151.4.
The caret-following plus and Attach file action reuse the existing block menu; Cmd/Ctrl+Shift+U opens the file picker. Upload status replaces the permanent row in Colophon document and reply editors.

## Verification

- 173 focused UI unit tests; four Chromium/WebKit attachment scenarios; Newsprint typecheck; 15 CLI version checks passed.
- 34 native tests passed (two opt-in tests excluded from the ordinary run); packaging orchestration's 11 scenarios, signing's 13 tests, and the website test passed.
- The opt-in final archive test passed twice: the signed local archive and the archive downloaded over public HTTPS. Both used Tauri's shipped public key and installed into a temporary bundle, then ran the bundled host. The host reports `zettel 0.151.4 (fe09419c)`.
- Developer ID signatures, stapled tickets and Gatekeeper assessments passed. DMG notarization: `60239fbd-859a-4817-9347-1d0289a8e9fb`; app notarization: `c319483b-db3d-4966-a6f1-b9c99fe9c737`.
- Stapling the cached build-path app failed with error 73. A fresh `ditto` copy stapled and validated successfully, retaining CDHash `54297108ebc9242f5e80b83cf00efddbea4e15e3`. The updater archive was created from that verified copy without re-signing the app.

## Public artifacts

```text
a09d1bc0d92ce619bf7dea2fe4faab0ae3bcaf10e5c7c648bac7c2299f9106ae  Colophon-0.6.2-arm64.dmg
efe03174b69a4b2035ac3823612b94054b2fe8fe54239f0a67ef46c6bb99b768  Colophon.app.tar.gz
2e24fec01e9cc59d263f5cc4748ccdc8d166118412fe26c6ce54ccbdcd38a8dc  Colophon.app.tar.gz.sig
682fb395331930771c0510e0e910bcdf30f9f4b276f00894088f4315bf134402  latest.json
```

Files are at `https://colophon.news/releases/0.6.2/`. Public downloads match the local artifacts byte for byte. The homepage and mark already matched staging, so needed no replacement. The manifest at `https://colophon.news/releases/latest.json` was switched last by atomic rename, guarded against concurrent feed changes; public HTTPS verification confirms version 0.6.2 and `Cache-Control: no-store`. Older releases remain available.

This release does not constitute a second-Mac GUI update/restart rehearsal. No installed app was replaced or restarted. Existing attachment-relay limitations from the 0.6.1 receipt are unchanged.

## Subsequent release

A parallel release subsequently published [0.6.3](release-0.6.3.md), which includes this attachment menu. The live feed was verified at 0.6.3; 0.6.2 remains available as a versioned download.
