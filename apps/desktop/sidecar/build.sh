#!/bin/sh
# Development source: an official Node 22.22.2 installation, copied without PATH lookup.
set -eu
cd "$(dirname "$0")/.."
node_source=${COLOPHON_NODE_SOURCE:-/Users/juliankrispel/.nvm/versions/node/v22.22.2/bin/node}
case "$node_source" in
  /*) ;;
  *) echo "COLOPHON_NODE_SOURCE must name an absolute Node 22.22.2 binary" >&2; exit 1 ;;
esac
[ "$("$node_source" --version)" = v22.22.2 ] || { echo "Node 22.22.2 required: $node_source" >&2; exit 1; }
triple=$(rustc -vV | sed -n 's/^host: //p')
case "$triple:$("$node_source" -p process.arch)" in
  aarch64-apple-darwin:arm64|x86_64-apple-darwin:x64) ;;
  *) echo "Node architecture must match this macOS Rust host: $triple" >&2; exit 1 ;;
esac
# Refuse a runtime linked to a package manager's libraries: those won't travel with the app.
if otool -L "$node_source" | tail -n +2 | awk '{print $1}' | grep -Ev '^(/usr/lib/|/System/Library/)' ; then
  echo "Node has non-system dylibs; use the official standalone Node distribution" >&2
  exit 1
fi
"$node_source" ../../tools/zettel-cli/build.mjs
rm -rf sidecar/dist
cp -R ../../tools/zettel-cli/dist sidecar/dist
cp "$node_source" "sidecar/node-$triple"
chmod +x "sidecar/node-$triple"
# ESM stays explicit even outside the CLI package (and with Node's detection disabled).
printf '{"type":"module"}\n' > sidecar/dist/package.json
for entry in zettel.js links-sweeper-child.js state-sweeper-child.js newsprint-static/index.html newsprint-static/.shell/dist/bundle.js; do
  test -f "sidecar/dist/$entry"
done
shasum -a 256 "sidecar/node-$triple"
printf 'Sidecar ready: %s/sidecar/node-%s + sidecar/dist/\n' "$PWD" "$triple"
