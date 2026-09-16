#!/bin/bash
# Native-host distribution build; row 101 owns signing and the final DMG.
set -euo pipefail
cd "$(dirname "$0")"
[[ $(uname -s) == Darwin ]] || { echo 'macOS is required.' >&2; exit 1; }
[[ ${CI:-false} == false || -z ${CI:-} ]] || { echo 'CI builds unsigned; run this script locally.' >&2; exit 1; }

if [[ -n ${TAURI_SIGNING_PRIVATE_KEY_PATH:-} && -z ${COLOPHON_NOTARY_PROFILE:-} ]]; then
  echo "Updater releases require COLOPHON_NOTARY_PROFILE." >&2; exit 1
fi

./sidecar/build.sh
# Keep output paths local and build the host architecture carried by sidecar/build.sh.
export CARGO_TARGET_DIR="$PWD/target"
unset CARGO_BUILD_TARGET
# Signing here would overwrite Node's JIT entitlements. Row 101 signs inside-out below.
# Only build the app now: the DMG must contain the already signed bundle.
# The PUBLIC registry, explicitly: a machine whose npm default is a private registry (a work
# CodeArtifact, whose token expires) otherwise fails this build with npm E401 and never reaches
# Tauri. Nothing here is private, so the public registry is the honest source.
npx --registry=https://registry.npmjs.org @tauri-apps/cli@2 build --bundles app --no-sign -- --locked
app="$CARGO_TARGET_DIR/release/bundle/macos/Colophon.app"
test -x "$app/Contents/MacOS/node"
for entry in zettel.js links-sweeper-child.js state-sweeper-child.js newsprint-static/index.html newsprint-static/.shell/dist/bundle.js newsprint-static/.shell/zoom/dist/bundle.js; do
  test -f "$app/Contents/Resources/zettel-dist/$entry"
done

sign_args=(--sidecar Contents/MacOS/node)
adhoc=false
if [[ -z ${COLOPHON_SIGNING_IDENTITY:-} ]]; then
  identities=$(security find-identity -v -p codesigning)
  if ! printf '%s\n' "$identities" | grep -Eq '^[[:space:]]*[0-9]+\) [A-Fa-f0-9]{40} "Developer ID Application: [^"]+"$'; then
    adhoc=true
    sign_args+=(--adhoc)
    echo '*** AD-HOC ONLY: no Developer ID Application identity. NOT a trusted release; no notarisation. ***' >&2
  fi
fi
# sign.sh rejects an explicit invalid/ambiguous identity; never silently downgrade it.
version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")
mkdir -p "$CARGO_TARGET_DIR/release/bundle/dmg"
out=$(mktemp -d "$CARGO_TARGET_DIR/release/bundle/dmg/Colophon-${version}-$(uname -m).XXXXXX")
dmg="$out/Colophon.dmg"
./signing/sign.sh "${sign_args[@]}" "$app" "$dmg"
codesign -d --entitlements :- "$app/Contents/MacOS/node" > "$out/node-entitlements.plist"
for key in com.apple.security.cs.allow-jit com.apple.security.cs.allow-unsigned-executable-memory; do
  [[ $(/usr/libexec/PlistBuddy -c "Print :$key" "$out/node-entitlements.plist") == true ]] || {
    echo "Missing bundled Node entitlement: $key" >&2; exit 1;
  }
done
if ! $adhoc && [[ -n ${COLOPHON_NOTARY_PROFILE:-} ]]; then
  ./signing/notarize.sh "$dmg"
  if [[ -n ${TAURI_SIGNING_PRIVATE_KEY_PATH:-} ]]; then
    # The updater distributes the app itself; its ticket must travel inside the archive.
    ./signing/notarize.sh "$app"
    archive="$out/Colophon.app.tar.gz"
    COPYFILE_DISABLE=1 tar -czf "$archive" -C "$(dirname "$app")" Colophon.app
    npx --registry=https://registry.npmjs.org @tauri-apps/cli@2 signer sign --password "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}" "$archive"
    COLOPHON_RELEASE_ARCHIVE="$archive" cargo test --locked --offline release_archive_verifies_with_the_shipped_public_key -- --ignored
    node ./release.mjs "$app" "$dmg" "$archive" "$out/public"
  fi
else
  [[ -z ${TAURI_SIGNING_PRIVATE_KEY_PATH:-} ]] || { echo 'Updater releases require Developer ID signing.' >&2; exit 1; }
  echo 'NOT NOTARIZED: second-Mac Gatekeeper acceptance is still unproven.' >&2
fi
# A directory has no single file checksum: publish its per-file manifest and that manifest's hash.
(cd "$app"; find . -type f -exec shasum -a 256 {} + | LC_ALL=C sort) > "$out/Colophon.app.sha256"
printf 'App: %s\nDMG: %s\nApp file hashes: %s\nSHA-256 (manifest and final DMG):\n' "$app" "$dmg" "$out/Colophon.app.sha256"
shasum -a 256 "$out/Colophon.app.sha256" "$dmg"
