#!/bin/sh
set -eu
cd "$(dirname "$0")"
cargo build --locked
bundle=target/Colophon.app
mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
# Remove before copying. `cp` over an existing file rewrites it in place, and macOS kills a signed
# binary whose file was rewritten under it (exit 137, SIGKILL) -- measured on 2026-09-10, when a
# rebuild with the app running left a bundled Node that could no longer start a host.
rm -f "$bundle/Contents/MacOS/Colophon" "$bundle/Contents/MacOS/node"
cp target/debug/colophon-desktop "$bundle/Contents/MacOS/Colophon"
cp target/debug/node "$bundle/Contents/MacOS/node"
rm -rf "$bundle/Contents/Resources/zettel-dist"
cp -R sidecar/dist "$bundle/Contents/Resources/zettel-dist"
cp icons/icon.icns "$bundle/Contents/Resources/icon.icns"
cat > "$bundle/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Colophon</string>
<key>CFBundleDisplayName</key><string>Colophon</string>
<key>CFBundleIdentifier</key><string>app.colophon.desktop</string>
<key>CFBundleExecutable</key><string>Colophon</string>
<key>CFBundleIconFile</key><string>icon.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
/usr/bin/plutil -insert CFBundleShortVersionString -string "$(/usr/bin/plutil -extract version raw -o - tauri.conf.json)" "$bundle/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Merge Info.plist' "$bundle/Contents/Info.plist"
printf 'Dev app: %s/%s\n' "$PWD" "$bundle"
