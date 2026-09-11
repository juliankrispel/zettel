# Colophon desktop (macOS development only)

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
to `zettel-dist/`. `bundle.active` remains false: the Tauri command compiles the release executable;
use dev-build for the local `.app` until the separate distribution work enables packaging.
No signing, notarisation, DMG, installation or distribution is performed here.
[Tauri sidecar reference](https://v2.tauri.app/develop/sidecar/).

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
Butler output appends to `~/Library/Logs/Colophon/butler.log`.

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
