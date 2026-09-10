#!/bin/bash
set -euo pipefail
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
[[ $# -eq 1 ]] || fail 'Usage: notarize.sh APP.app|IMAGE.dmg'
[[ $(uname -s) == Darwin ]] || fail 'macOS is required.'
[[ ${CI:-false} == false || -z ${CI:-} ]] || fail "CI builds unsigned; notarization runs only on Julian's machine."
[[ -n ${COLOPHON_NOTARY_PROFILE:-} ]] || fail 'Set COLOPHON_NOTARY_PROFILE to the local notarytool keychain profile (see signing/README.md).'
[[ -e $1 ]] || fail "Artifact not found: $1"
artifact=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
case "$artifact" in
  *.app) [[ -d $artifact ]] || fail 'Expected an app directory.' ;;
  *.dmg) [[ -f $artifact ]] || fail 'Expected a disk image file.' ;;
  *) fail 'Expected a signed .app or .dmg; ZIPs cannot be stapled.' ;;
esac
# Developer ID Application certificate OID; reject ad-hoc/development signatures
# before uploading anything. The notary service also checks nested signatures.
codesign --verify --deep --strict --verbose=2 \
  -R='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$artifact"
temporary=$(mktemp -d -t colophon-notary)
trap 'rm -rf "$temporary"' EXIT
upload=$artifact
if [[ $artifact == *.app ]]; then
  upload="$temporary/Colophon.zip"
  ditto -c -k --keepParent "$artifact" "$upload"
fi
# Credentials stay in the login keychain; no password argument, env, or file.
# https://developer.apple.com/documentation/security/customizing-the-notarization-workflow
submit_status=0
xcrun notarytool submit "$upload" --keychain-profile "$COLOPHON_NOTARY_PROFILE" \
  --wait --output-format plist > "$temporary/result.plist" || submit_status=$?
cat "$temporary/result.plist"
[[ $submit_status -eq 0 ]] || fail "notarytool submit failed (exit $submit_status); no ticket was stapled."
status=$(/usr/libexec/PlistBuddy -c 'Print :status' "$temporary/result.plist")
[[ $status == Accepted ]] || fail "Notarization status: $status. Use the submission id above with notarytool log; no ticket was stapled."
xcrun stapler staple "$artifact"
xcrun stapler validate "$artifact"
codesign --verify --deep --strict --verbose=2 "$artifact"
if [[ $artifact == *.app ]]; then
  spctl --assess --type execute --verbose=2 "$artifact"
else
  spctl --assess --type open --context context:primary-signature --verbose=2 "$artifact"
fi
printf 'Notarized, stapled, validated and assessed: %s\n' "$artifact"
