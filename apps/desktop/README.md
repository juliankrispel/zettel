# Colophon desktop (macOS)

A native Tauri v2 window and menu-bar presence carrying its own Node runtime and butler.
It starts exactly `<bundled Node> <bundled zettel.js> serve --no-browser`; no Node or zettel
installation is needed. Library opens `/` bare.

Colophon always serves its bundled runtime. Under the startup lock it validates the existing
zettel identity; confirmed absence first runs the settings decision and, when needed, the native
first-run form, then probes again. A live host bypasses that form. Before spawning, Colophon asks
any verified existing host to stop with one `POST /.well-known/zettel/stop`, checks its PID/epoch
acknowledgement, and waits up to ten seconds for a refused connection on that port. A failed stop
or unreleased port shows a native explanation naming the holder’s PID and version and leaves
Colophon in the tray without attaching or retrying; a non-zettel listener is refused untouched.
Only a ready, retained child earns `Owner`; `Attached` is removed, including after a startup race
or later replacement. Another app instance serializes the same takeover, so the previous owner
loses its child and becomes unavailable on refresh. Closing the window keeps the tray resident;
Quit confirms while its child is running, then signals and reaps only that child, never a PID from
discovery. The launchd five-minute heartbeat adopts the app’s host and exits successfully; its
crash-only KeepAlive does not fight the app. After app Quit, a later heartbeat can start a CLI host.

Open a record, then choose **Rename Current Record…** in Colophon's menu-bar menu. The native
sheet shows the number of records linking to it before moving its `.zettel` folder. Those literal
links and old addresses break; no prose is rewritten and no alias is kept. Only signed app-held
records use this door; file-root and unsigned records explicitly refuse it. Pending edits and
unsent reply drafts must be settled first. The app stops its owned host (including staff sessions),
moves the folder without replacing any existing entry, and restarts at the same origin. The new
address comes from the refreshed shelf; reading positions and the last-record selection follow it.
Stored per-record seats expire with the old path, as for any move; the global seat remains available.
Existing sync bindings retain their identity, relay and invitations while their directory follows
the move. An unreadable binding refuses before moving anything.

After confirmed host absence, first run means a missing global seat or an empty roots list.
Under the startup lock, one native AppKit form asks for a name and a folder, with `NSOpenPanel` for folder selection.
It preserves an existing seat/root; otherwise the folder defaults to
`~/.local/share/zettel/held`, matching the butler's `defaultHeldRoot`. Choosing another folder
adds it to the library; new app-created records still live in the app-held root.

There is no JSON settings-status CLI verb. The app reads `~/.config/zettel/identity.json`
(the global seat, **not** record overrides in `seats.json`) and `roots.json`, matching
`readGlobalSeat` and `readRootsChecked`. Corrupt roots refuse startup. On Continue it runs:

```text
<bundled node> <bundled zettel.js> seat --global -- <name>
<bundled node> <bundled zettel.js> roots add -- <absolute folder>
<bundled node> <bundled zettel.js> serve --no-browser
```

The `--` keeps a typed name from being interpreted as a flag. All three use absolute executable
and entry paths, cleared environment, and cwd `/`. The CLI owns validation and settings writes.
The form displays CLI refusals verbatim and keeps the answers for correction. If the second
write fails, previous config bytes are restored so a later Cancel leaves no changed settings.
Cancel (including native Quit during the form) exits before spawn. No new crates or web IPC.

For a controller's isolated GUI receipt, build the dev app, then run its debug executable:

```sh
first_run_home=$(mktemp -d)
mkdir -p "$first_run_home/.config/zettel"
# Isolate the receipt from the owner's default-port host; ask serve for a free port.
printf '{"port":0}\n' > "$first_run_home/.config/zettel/serve.json"
COLOPHON_HOME="$first_run_home" apps/desktop/target/Colophon.app/Contents/MacOS/Colophon
```

`COLOPHON_HOME` must be absolute. Its lookup is compiled only with `#[cfg(debug_assertions)]`;
release builds use the macOS account home. It changes config, discovery, logs, startup lock,
app-held default and child HOME together, and is never passed through as a child environment key.
The GUI receipt must check layout, keyboard/folder selection, refusal/correction, Cancel/Quit,
front-door arrival, and a second launch without prompting. Automated tests do not prove those.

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
The bundle uses `icons/512x512.png`. Run `node apps/desktop/icons/render.mjs` from the repo root
when the shared `tools/newsprint/web/app/colophon.svg` changes; it generates the 1024px app image,
512px bundle image, multi-resolution ICNS for the dev app, and both monochrome tray states.

The script selects Developer ID Application when available. If none exists, it announces
**AD-HOC ONLY / NOT a trusted release** and passes `--adhoc`; Apple Development is never selected.
An explicit `COLOPHON_SIGNING_IDENTITY` must be a valid Developer ID identity; bad or ambiguous
selections refuse. CI must use an unsigned build instead. With Developer ID and
`COLOPHON_NOTARY_PROFILE` configured, `signing/notarize.sh` submits, staples and verifies the DMG;
otherwise the script explicitly reports that it is not notarized. See [signing setup](signing/README.md).
It reads the signed Node entitlements with `codesign -d --entitlements :-` and requires both
`allow-jit` and `allow-unsigned-executable-memory` to remain true.

Outputs are `target/release/bundle/macos/Colophon.app` and a new directory under
`target/release/bundle/dmg/Colophon-<version>-<architecture>.XXXXXX/` containing `Colophon.dmg`,
`node-entitlements.plist`, and `Colophon.app.sha256` (per-file app hashes). The script prints absolute
paths and SHA-256 hashes of the app manifest and final DMG. Rebuilds leave previous DMGs intact;
the working `.app` is replaced. The image contains `Colophon.app`; copy it into Applications.
Its Node runtime lives at `Contents/MacOS/node`, and the complete CLI, sweepers and web assets at
`Contents/Resources/zettel-dist/`, with entry `zettel.js`. Public releases also carry the native updater;
see [release publishing](../../deploy/website/README.md) for signing and publishing its archive.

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
refuses startup and names its path, before asking any pre-existing host to stop.

Spawn cwd is `/`; child environment is only PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), HOME, USER,
TMPDIR. Account/temp values come from macOS APIs, with the debug-only HOME override described above.
Configuration/discovery use the corresponding home defaults (`.config/zettel/serve.json` and
`.local/state/zettel/server.json`). An uncertain/unhealthy live process refuses startup.
The startup lock is in `~/Library/Application Support/app.colophon.desktop/startup.lock`.
That file stores no seat or ownership; an OS lock serializes concurrent starts.
Butler output appends to `~/Library/Logs/Colophon/butler.log`. **That is the app host's only
log — `~/.local/state/zettel/serve.log` belongs to the `zettel serve` CLI and holds a plausible
but different story** (it records the CLI's own start attempts, including ones that merely
adopted the running app). A rehearsal on 2026-09-13 read the wrong one and nearly filed
"dispatch never ran" as a finding; the app's log showed dispatch running every time.

**Running a SECOND host on this Mac needs all three XDG homes isolated, not just the data one.**
The discovery note lives at `$XDG_STATE_HOME/zettel/server.json` (`discovery.ts`), so a second
`zettel serve` given only `XDG_DATA_HOME` and `XDG_CONFIG_HOME` reads the app's note and adopts
the running host instead of starting — `--port`, including `--port 0`, does not prevent it. Set
`XDG_STATE_HOME` too. A failed attempt also writes its own note naming the adopted pid, so clear
that file before retrying. This only matters when two hosts share one machine; two machines each
run one host and never meet it.

Library reopens the window. A native applicationShouldTerminate callback routes Cmd-Q and
Dock Quit into the same owner-confirmation path;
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

Tests run fake butler processes using temporary directories and ports, including serialized
takeover by two controllers, delayed release after one POST, ignored/refused/hung stop requests, an adopting
launcher, foreign/mismatched listeners, live-PID refusal, and the full 10-second health timeout.
They do not stop a real butler or alter a live record. The fake executable
links AppKit, which itself adds `__CF_USER_TEXT_ENCODING` before the fixture runs; the test excludes
that OS-added key while asserting every environment entry passed to the child. The fake Node
wrapper records argv then execs the Rust fixture, removing its own shell-added PWD/SHLVL.

Tray source: Paper **Colophon quiet / Desktop — tray and menu**, node `24S-0`.
`icons/render.mjs` is an optional developer asset generator using the repository's existing
Playwright; its SVG/PNG outputs are checked in. The monochrome glyph reuses the shared SVG paths, with
transparency around the owed dot for macOS template rendering.

See `receipts/STATUS.md` for passed checks and outstanding live gates. A design board or a fake
process test is not a substitute for owned GUI captures or the second-machine fresh-Mac receipt.
When a live host occupies 9388, leave it alone. After building the dev app, an optional isolated
real-runtime gate exercises its bundled Node, front door and shell assets with a temporary HOME
and port, prints `ps` evidence, and stops/reaps only that child:

```sh
cd apps/desktop
cargo test bundled_sidecar_reaches_front_door -- --ignored --nocapture
```

## App updates and public downloads

Colophon 0.6.0 uses Tauri's native updater. Production builds check at startup; the application
menu also offers **Check for Updates…**. Downloaded archives must verify against the committed
public key before installation. The record departure gate drains edits and vetoes unsent replies
and uploads before the owned host stops. Restart preserves the host port and starts the bundled
server from the updated app. Updates do not grant any new API permissions to the reading page.

Build and publishing instructions, key location, website hosting and the launch checklist are in
[deploy/website/README.md](../../deploy/website/README.md).
