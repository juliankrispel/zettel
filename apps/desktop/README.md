# Colophon desktop (macOS)

A native Tauri v2 window and menu-bar presence carrying its own Node runtime and butler.
It probes loopback (default 9388) first and attaches to a live dev host. On confirmed absence,
it starts exactly `<bundled Node> <bundled zettel.js> serve --no-browser`. No Node or zettel
installation is needed to run the app. No seat prompt: the butler's global seat is authoritative,
and Library opens `/` bare.

**A fresh profile is row 96's receipt, not this one's.** `zettel serve` refuses with zero roots
("no folders are configured, so there is nothing to serve"), and the app never grants a folder on
its own — naming the seat and the folder is the first-run sheet (task-board row 96), which runs
before the spawn. What this slice proves is that the runtime travels: with a library configured,
no Node and no zettel on PATH, the bundled pair reaches the front door (`receipts/STATUS.md`).

Build from this checkout with Rust 1.92+, Xcode and an official standalone Node **22.22.2**:

```sh
# Default dev source: /Users/juliankrispel/.nvm/versions/node/v22.22.2/bin/node
# On another builder, set COLOPHON_NODE_SOURCE to an absolute Node 22.22.2 executable.
./apps/desktop/sidecar/build.sh
./apps/desktop/dev-build.sh
```

The result is `apps/desktop/target/Colophon.app`. Open it in Finder. The sidecar script verifies
Node's version, host architecture and system-only dylib dependencies, prints its SHA256, builds
the existing CLI dist, and copies **all** of it (including both sweeper children and hidden static
shell assets). It writes an explicit ESM package marker beside the JS. No dependency installation
or `pnpm` invocation occurs. The Node binary and generated dist are git-ignored.

Tauri CLI builds use **v2**, never the globally installed `cargo tauri` v1:

```sh
cd apps/desktop
npx @tauri-apps/cli@2 build
```

Run `sidecar/build.sh` first for EVERY build path, plain `cargo build`/`cargo test` included:
tauri-build refuses a missing `externalBin` (`failed to run custom build command … resource path
sidecar/node-aarch64-apple-darwin doesn't exist`). On a tree where the build script's result is
already cached the same absence only prints as a warning, which is how a coordinator once wrote
the opposite of this sentence; a fresh checkout is the truth.
`externalBin` names `sidecar/node`; the source file carries the Rust host-triple suffix, and
Tauri places it beside the app executable without that suffix. Resources map `sidecar/dist/`
to `zettel-dist/`. Packaging is enabled for `app` and `dmg`. For the signed distribution path,
use the script below; a bare Tauri build does not run row 101's Node entitlement checks.
[Tauri sidecar reference](https://v2.tauri.app/develop/sidecar/).

## Build a DMG

With the same build prerequisites and the checkout's JavaScript dependencies already available:

```sh
./apps/desktop/dist-build.sh
```

This runs `sidecar/build.sh`, then `npx @tauri-apps/cli@2 build --bundles app --no-sign -- --locked`,
then row 101's `signing/sign.sh --sidecar Contents/MacOS/node APP NEW.dmg`. The final DMG is created
only after signing the app, so it carries that exact signed bundle. No global Tauri v1 or package
installation via pnpm is involved. This builds the native host architecture, not a universal app.
The bundle uses `icons/512x512.png`, generated from the existing 1028px `icons/icon.png` with
`sips -z 512 512 icons/icon.png --out icons/512x512.png` from this directory. The original fails
Tauri's ICNS conversion (`No matching IconType`); 512px is a supported non-retina size
([Tauri's conversion](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-bundler/src/bundle/macos/icon.rs)).
No other icon assets were generated; the tray icons remain separate.

The script selects Developer ID Application when available. If none exists, it announces
**AD-HOC ONLY / NOT a trusted release** and passes `--adhoc`; Apple Development is never selected.
An explicit `COLOPHON_SIGNING_IDENTITY` must be a valid Developer ID identity; bad or ambiguous
selections refuse. CI must use an unsigned build instead. With Developer ID and
`COLOPHON_NOTARY_PROFILE` configured, `signing/notarize.sh` submits, staples and verifies the DMG;
otherwise the script explicitly reports that it is not notarized. See [signing setup](signing/README.md).
It reads the signed Node entitlements with `codesign -d --entitlements :-` and requires both
`allow-jit` and `allow-unsigned-executable-memory` to remain true.

Outputs are `target/release/bundle/macos/Colophon.app` and a new directory under
`target/release/bundle/dmg/Colophon-0.4.1-<architecture>.XXXXXX/` containing `Colophon.dmg`,
`node-entitlements.plist`, and `Colophon.app.sha256` (per-file app hashes). The script prints absolute
paths and SHA-256 hashes of the app manifest and final DMG. Rebuilds leave previous DMGs intact;
the working `.app` is replaced. The image contains `Colophon.app`; copy it into Applications.
Its Node runtime lives at `Contents/MacOS/node`, and the complete CLI, sweepers and web assets at
`Contents/Resources/zettel-dist/`, with entry `zettel.js`. No updater is included; a fix is a new download.

Credential-free script checks:

```sh
python3 apps/desktop/test_dist_build.py
python3 apps/desktop/signing/test_signing.py
cd apps/desktop
cargo test --locked
```

The second-Mac receipt is still a separate live gate: download the final DMG, record its SHA-256
and the Mac's OS/architecture, mount it, copy the app to Applications, and launch normally with no
Gatekeeper override or quarantine removal. With no Node or zettel on PATH, confirm the bundled
runtime starts, the protocol handshake succeeds, and the front door and a record's shell load.
Record the actual prompts and logs (`~/Library/Logs/Colophon/butler.log`). A profile with no configured
library also needs row 96's first-run sheet; an isolated seeded library only proves packaging/runtime.
Ad-hoc builds can exercise structure and runtime locally, but cannot satisfy the Gatekeeper receipt.

The dev bundle uses the same paths as packaging: `Contents/MacOS/node` and
`Contents/Resources/zettel-dist/zettel.js`. For a bare debug executable, set
`COLOPHON_SIDECAR_DIR` to this checkout's absolute `apps/desktop/sidecar` directory.
Release builds ignore that override. There is no PATH fallback; a missing runtime or entry
refuses startup and names its path. A healthy pre-existing host can still attach without them.

Spawn cwd is `/`; child environment is only PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), HOME, USER,
TMPDIR. Account/temp values come from macOS APIs, not the app's inherited environment.
Configuration/discovery use the corresponding home defaults (`.config/zettel/serve.json` and
`.local/state/zettel/server.json`). An uncertain/unhealthy live process refuses startup.
The startup lock is in `~/Library/Application Support/app.colophon.desktop/startup.lock`.
That file stores no seat or ownership; an OS lock serializes concurrent starts.
Butler output appends to `~/Library/Logs/Colophon/butler.log`.

Closing the window leaves the tray running. Library reopens it. Owner Quit always confirms,
then signals and reaps only its still-unreaped child. An attached host is left alone.
A native applicationShouldTerminate callback routes Cmd-Q and Dock Quit into that same path;
Tauri ExitRequested alone does not cover them (https://github.com/tauri-apps/tauri/issues/13778).
Cancel changes nothing. The app neither reads a launchd recipe nor inspects its loaded state.

Tray count is the sum of `owed.count` across all shelf-state rows. It survives another reader's
presence. One coalesced refresh polls every 15 seconds and wakes from anonymous record SSE;
SSE never claims the webview's seat. The waiting row vanishes at zero or after a failed read.
Staff is deferred until its route exists. A null global seat says “No seat chosen”.

Diagnostics go to stderr: ownership, health latency, root counts, failures, and spawned argv/cwd
and **environment keys only**. Identity requests use 10 seconds. Slow responses are marked
`follow-up=serve-latency`; the app does not compensate by starting a competing host.
The shelf sweep has its own 60-second deadline because it can replay the whole library.

Checks:

```sh
cargo test --manifest-path apps/desktop/Cargo.toml
cargo build --locked --manifest-path apps/desktop/Cargo.toml
cargo clippy --manifest-path apps/desktop/Cargo.toml --all-targets -- -D warnings
cargo fmt --manifest-path apps/desktop/Cargo.toml --check
```

Tests run fake butler processes using temporary directories and ports, including two simultaneous
controllers, an adopting launcher, foreign/mismatched listeners, live-PID refusal, and the full
10-second health timeout. They do not stop a real butler or alter a live record. The fake executable
links AppKit, which itself adds `__CF_USER_TEXT_ENCODING` before the fixture runs; the test excludes
that OS-added key while asserting every environment entry passed to the child. The fake Node
wrapper records argv then execs the Rust fixture, removing its own shell-added PWD/SHLVL.

Tray source: Paper **Colophon quiet / Desktop — tray and menu**, node `24S-0`.
`icons/render.mjs` is an optional developer asset generator using the repository's existing
Playwright; its SVG/PNG outputs are checked in. The monochrome glyph uses the board's exact
paths, with transparency around the owed dot for macOS template rendering.

See `receipts/STATUS.md` for passed checks and outstanding live gates. A design board or a fake
process test is not a substitute for owned GUI captures or the second-machine fresh-Mac receipt.
When a live host occupies 9388, leave it alone. After building the dev app, an optional isolated
real-runtime gate exercises its bundled Node, front door and shell assets with a temporary HOME
and port, prints `ps` evidence, and stops/reaps only that child:

```sh
cd apps/desktop
cargo test bundled_sidecar_reaches_front_door -- --ignored --nocapture
```
