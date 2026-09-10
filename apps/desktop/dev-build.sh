#!/bin/sh
set -eu
cd "$(dirname "$0")"
cargo build --locked
bundle=target/Colophon.app
mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
cp target/debug/colophon-desktop "$bundle/Contents/MacOS/Colophon"
cp target/debug/node "$bundle/Contents/MacOS/node"
rm -rf "$bundle/Contents/Resources/zettel-dist"
cp -R sidecar/dist "$bundle/Contents/Resources/zettel-dist"
cp icons/icon.png "$bundle/Contents/Resources/icon.png"
cat > "$bundle/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Colophon</string>
<key>CFBundleDisplayName</key><string>Colophon</string>
<key>CFBundleIdentifier</key><string>app.colophon.desktop</string>
<key>CFBundleExecutable</key><string>Colophon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.2.1</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
printf 'Dev app: %s/%s\n' "$PWD" "$bundle"
