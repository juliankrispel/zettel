# Local macOS signing and notarisation

CI builds **unsigned artifacts**. Signing and notarisation run **only on Julian's
machine**. Never put certificates, private keys, passwords, or notary credentials
in the repository or CI. Both scripts refuse when `CI` is set to a value other
than empty or `false`. They do not change any keychain settings.

## One-time setup (Julian)

1. Use Xcode's account/certificate management or Apple's Developer portal to
   create a **Developer ID Application** certificate. Keep its private key on
   this Mac. In Keychain Access, import the issued certificate into **login**;
   check that it expands to show its matching private key under My Certificates.
   An **Apple Development** certificate cannot replace Developer ID Application.
2. Confirm it appears in `security find-identity -v -p codesigning`. If more than
   one is available, select an exact certificate name or fingerprint:

   ```sh
   export COLOPHON_SIGNING_IDENTITY='Developer ID Application: YOUR NAME (TEAMID)'
   ```

   Without the variable, `sign.sh` selects the sole valid Developer ID Application
   identity. Zero matches, ambiguous matches, and non-Developer-ID selections
   refuse before signing; there is no automatic ad-hoc fallback.
3. With Xcode command-line tools installed, store a local notary profile:

   ```sh
   xcrun notarytool store-credentials colophon-notary \
     --keychain "$HOME/Library/Keychains/login.keychain-db"
   export COLOPHON_NOTARY_PROFILE=colophon-notary
   ```

   Answer the interactive prompts for Apple ID, team ID and an app-specific
   password. The password is entered at the secure prompt, never as an argument,
   environment variable or repository file. Do **not** use `--sync`: the profile
   stays on this machine. The unlocked login keychain must be in the user's
   default keychain search list when running `notarize.sh`.

## Sign and distribute

From the repository root, with a built release `.app` supplied by the bundling
step, use one of these sequences. The scripts work after the build; no
`tauri.conf.json` signing settings or Tauri credential environment variables are
needed. Packaging a release app is rows 95/102, separate from these scripts.

For a stapled app distributed as a ZIP:

```sh
app='/absolute/path/to/Colophon.app'
./apps/desktop/signing/sign.sh "$app"
./apps/desktop/signing/notarize.sh "$app"
ditto -c -k --keepParent "$app" /absolute/path/to/Colophon-notarized.zip
```

For a disk image:

```sh
app='/absolute/path/to/Colophon.app'
dmg='/absolute/path/to/Colophon.dmg'
./apps/desktop/signing/sign.sh "$app" "$dmg"
./apps/desktop/signing/notarize.sh "$dmg"
```

The optional DMG argument is a **new output path**, not an existing image to
modify. The script creates a basic UDZO image from the freshly signed app, then
signs the image with the same identity. It refuses existing paths. This prevents
signing an image containing a stale, unsigned copy. Release DMG presentation and
Tauri bundler integration remain row 102. Disk images have a signature and secure
timestamp; executable runtime options and entitlements apply to code inside them.

Signing verifies the app with `codesign --verify --deep --strict --verbose=2`
and runs `spctl --assess --type execute`. Before notarisation, an explicit
`source=Unnotarized Developer ID` rejection is reported as **pending**, with exit
0 so the next step can run; any other Developer ID assessment failure exits
nonzero. Signing success alone is not distribution approval.

Notarisation first verifies a Developer ID Application signature (so ad-hoc and
development signatures cannot be uploaded), submits with `notarytool --wait`,
requires `Accepted`, then staples, validates and runs Gatekeeper assessment.
Apps are uploaded in a temporary ZIP; the ticket is stapled to the original app,
so create the distribution ZIP **afterwards**. DMGs are uploaded and stapled
directly. Apple issues tickets for nested code as well as the container. Never
re-sign or modify code after notarising it. A notarisation failure prints the
submission response; inspect its id with:

```sh
xcrun notarytool log SUBMISSION_ID --keychain-profile "$COLOPHON_NOTARY_PROFILE"
```

## Entitlements and the Node sidecar

- `entitlements.plist` is an empty dictionary. The Rust Tauri host uses system
  WKWebView and does not embed V8. Hardened runtime is enabled by `codesign
  --options runtime`; no App Sandbox or runtime exceptions are added to the host.
- `entitlements.sidecar.plist` permits JIT and unsigned executable memory for
  Node/V8's memory allocation paths across Node builds and Mac architectures.
  Node's upstream set includes both. Its debugging, DYLD and page-protection
  exceptions are deliberately omitted.
- Library validation stays enabled. Every bundled Mach-O, including `.node`
  native modules and framework libraries, is re-signed with the same identity.
  Loading external unsigned native add-ons is outside this distribution contract.
  If row 95 introduces such a dependency, verify its signing requirements before
  release rather than granting that exception to the whole app.

`sign.sh` walks inside-out without following symlinks, signs nested bundles and
frameworks, then the main executable, then the app. It never signs with `--deep`.
Node executables named `node` or `node-*` get the sidecar plist. If row 95 uses a
different name, select its exact path relative to the app:

```sh
./apps/desktop/signing/sign.sh --sidecar Contents/MacOS/colophon-node "$app"
```

Inspect the **actual row 95 binary**, its version and its signed entitlements on
each shipped architecture; this branch's dev app has no bundled Node yet.

Sources (also cited in the plists): [Tauri webview architecture](https://v2.tauri.app/reference/webview-versions/),
[Node's macOS entitlements](https://github.com/nodejs/node/blob/v22.x/tools/osx-entitlements.plist),
[V8 allocation implementation](https://github.com/nodejs/node/blob/v22.x/deps/v8/src/base/platform/platform-posix.cc),
[Apple JIT entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.allow-jit),
[unsigned executable memory](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.allow-unsigned-executable-memory),
[library validation](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.disable-library-validation),
[inside-out signing](https://developer.apple.com/library/archive/technotes/tn2206/_index.html),
[notarisation prerequisites](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution),
and [custom notarisation workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow).

## Credential-free checks

The DMG contains the signed `Colophon.app`, an `/Applications` shortcut, and the checked-in
`dmg-layout.dsstore` Finder layout. The saved layout opens a compact icon view with Colophon on
the left and Applications on the right; builds do not need to automate Finder. To change it,
run `generate-dmg-layout.py` in a temporary Python environment with `ds-store==1.3.3` installed,
then inspect a newly built image in Finder. The generator is only an asset-development tool.

```sh
python3 apps/desktop/signing/test_signing.py
./apps/desktop/dev-build.sh
./apps/desktop/signing/sign.sh --adhoc apps/desktop/target/Colophon.app
codesign --verify --deep --strict --verbose=2 apps/desktop/target/Colophon.app
codesign -d --entitlements :- apps/desktop/target/Colophon.app
```

Ad-hoc mode never searches for or uses a certificate, omits the secure timestamp,
and labels every script receipt `[AD-HOC]`. It still enables hardened runtime and
verifies signatures. Gatekeeper rejection or assessment errors are recorded but
do not fail this local structural check. Neither ad-hoc signing nor mocked tests
prove Developer ID signing, notarisation or downloaded-app acceptance.

The release receipt belongs to Julian: download the final artifact on a **second
Mac**, open/install it normally with no Gatekeeper override or quarantine removal,
and verify the app and bundled Node reach the front door. Keep the download URL,
artifact SHA-256, OS/architecture, timestamp and actual prompts with that receipt.
See [the dry-run receipt](../receipts/signing-dryrun.txt) for this branch's limits.
