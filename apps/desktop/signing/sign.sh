#!/bin/bash
# Post-build signing; no Tauri config or credentials are written by this script.
set -euo pipefail
mode='Developer ID'
adhoc=false
sidecar=''
while [[ $# -gt 0 ]]; do
  case "$1" in
    --adhoc) adhoc=true; mode=AD-HOC; shift ;;
    --sidecar) [[ $# -ge 2 ]] || exit 2; sidecar=$2; shift 2 ;;
    --*) printf '[%s] Unknown option: %s\n' "$mode" "$1" >&2; exit 2 ;;
    *) break ;;
  esac
done
receipt() { printf '[%s] %s\n' "$mode" "$*"; }
fail() { receipt "ERROR: $*" >&2; exit 1; }
run() { "$@" 2>&1 | while IFS= read -r line; do receipt "$line"; done; }
[[ $# -ge 1 && $# -le 2 ]] || fail 'Usage: sign.sh [--adhoc] [--sidecar Contents/MacOS/name] APP.app [NEW.dmg]'
[[ $(uname -s) == Darwin ]] || fail 'macOS is required.'
[[ ${CI:-false} == false || -z ${CI:-} ]] || fail "CI builds unsigned; signing runs only on Julian's machine."
script_dir=$(cd "$(dirname "$0")" && pwd)
[[ -d $1 && $1 == *.app ]] || fail "Expected a built .app directory: $1"
app=$(cd "$1" && pwd -P)
dmg=${2:-}
if [[ -n $dmg ]]; then
  [[ $dmg == *.dmg && ! -e $dmg && ! -L $dmg ]] || fail 'DMG must be a NEW .dmg output path; existing images are never overwritten.'
  dmg=$(cd "$(dirname "$dmg")" && pwd)/$(basename "$dmg")
fi
executable=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")
[[ -n $executable && $executable != */* && $executable != . && $executable != .. ]] || fail 'Invalid CFBundleExecutable.'
main="$app/Contents/MacOS/$executable"
[[ -f $main && ! -L $main && $(file -b "$main") == *Mach-O* ]] || fail "Main executable is not a regular Mach-O: $main"
if [[ -n $sidecar ]]; then
  [[ $sidecar == Contents/* && $sidecar != */../* && $sidecar != */./* ]] || fail '--sidecar must be a relative path inside Contents.'
  sidecar="$app/$sidecar"
  [[ -f $sidecar && ! -L $sidecar && $sidecar != "$main" && $(file -b "$sidecar") == *Mach-O*executable* ]] || fail 'The sidecar must name a separate Mach-O executable.'
fi

if $adhoc; then
  identity=-
  timestamp=--timestamp=none
  receipt 'Local dry run only; no Developer ID credentials, secure timestamp, or distribution trust.'
else
  # Select only valid Developer ID Application identities, never Apple Development or ad-hoc.
  identities=$(security find-identity -v -p codesigning) || fail 'Cannot search keychain for a Developer ID Application identity.'
  candidates=()
  while IFS= read -r line; do
    hash=$(printf '%s\n' "$line" | sed -nE 's/^[[:space:]]*[0-9]+\) ([A-Fa-f0-9]{40}) "(Developer ID Application: [^"]+)"$/\1/p')
    [[ -n $hash ]] || continue
    name=${line#*\"}; name=${name%\"}
    if [[ -z ${COLOPHON_SIGNING_IDENTITY:-} || $COLOPHON_SIGNING_IDENTITY == "$name" || $COLOPHON_SIGNING_IDENTITY == "$hash" ]]; then
      candidates+=("$hash")
    fi
  done <<< "$identities"
  [[ ${#candidates[@]} -gt 0 ]] || fail 'Missing Developer ID Application identity. Install the certificate and private key in the login keychain; COLOPHON_SIGNING_IDENTITY must name that identity (or use explicit --adhoc for a local dry run).'
  [[ ${#candidates[@]} -eq 1 ]] || fail 'Multiple Developer ID Application identities; set COLOPHON_SIGNING_IDENTITY to the exact name or fingerprint.'
  identity=${candidates[0]}
  timestamp=--timestamp
  receipt "Using Developer ID Application identity $identity."
fi

sign_code() {
  local path=$1 entitlements=$2
  receipt "Signing $path with $(basename "$entitlements")"
  run codesign --force --sign "$identity" --options runtime "$timestamp" --entitlements "$entitlements" "$path"
}
# Apple TN2206: nested code must be signed inside-out; --deep is for verification.
# https://developer.apple.com/library/archive/technotes/tn2206/_index.html
# find -depth visits contents before enclosing bundles and does not follow symlinks.
inventory=$(mktemp -t colophon-signing)
dmg_stage=''
trap 'rm -f "$inventory"; if [[ -n $dmg_stage ]]; then rm -rf "$dmg_stage"; fi' EXIT
find "$app/Contents" -depth -print0 > "$inventory"
while IFS= read -r -d '' path; do
  [[ $path != "$main" ]] || continue
  entitlements="$script_dir/entitlements.plist"
  if [[ -f $path && ! -L $path ]]; then
    kind=$(file -b "$path")
    [[ $kind == *Mach-O* ]] || continue
    # Tauri removes target triples when bundling externalBin. An explicit path
    # supports a renamed Node runtime without executing an untrusted artifact.
    if [[ $kind == *executable* ]]; then
      case "${path##*/}" in
        node|node-*) entitlements="$script_dir/entitlements.sidecar.plist" ;;
      esac
      [[ $path != "$sidecar" ]] || entitlements="$script_dir/entitlements.sidecar.plist"
    fi
    sign_code "$path" "$entitlements"
  elif [[ -d $path && ! -L $path ]]; then
    case "$path" in
      *.framework|*.app|*.xpc|*.appex|*.bundle) sign_code "$path" "$entitlements" ;;
    esac
  fi
done < "$inventory"
sign_code "$main" "$script_dir/entitlements.plist"
sign_code "$app" "$script_dir/entitlements.plist"
run codesign --verify --deep --strict --verbose=2 "$app"
receipt "Signature verified: $app"

# Gatekeeper ordinarily rejects Developer ID code until it has a notary ticket.
if assessment=$(spctl --assess --type execute --verbose=2 "$app" 2>&1); then
  receipt "Gatekeeper accepted: $app"
else
  status=$?
  while IFS= read -r line; do receipt "$line"; done <<< "$assessment"
  if $adhoc; then
    receipt "Gatekeeper did not accept this AD-HOC dry run (exit $status); this is not a release receipt."
  elif [[ $assessment == *'source=Unnotarized Developer ID'* ]]; then
    receipt 'Gatekeeper pending: notarization required. Run notarize.sh before distribution.'
  else
    fail "Gatekeeper assessment failed (exit $status); investigate before notarization."
  fi
fi
if [[ -n $dmg ]]; then
  # Never sign a stale image that might contain the unsigned app. The optional
  # path is a new output, built from the exact bundle just verified above.
  dmg_stage=$(mktemp -d -t colophon-dmg)
  run ditto "$app" "$dmg_stage/Colophon.app"
  ln -s /Applications "$dmg_stage/Applications"
  cp "$script_dir/dmg-layout.dsstore" "$dmg_stage/.DS_Store"
  run hdiutil create -volname Colophon -srcfolder "$dmg_stage" -format UDZO "$dmg"
  run codesign --force --sign "$identity" "$timestamp" "$dmg"
  run codesign --verify --strict --verbose=2 "$dmg"
  receipt "Signed disk image (not yet notarized): $dmg"
fi
receipt "Signing complete: $app"
