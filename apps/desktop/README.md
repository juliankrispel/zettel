# Colophon desktop (macOS development only)

A native Tauri v2 window and menu-bar presence for the existing butler. The app reads
`~/Library/LaunchAgents/com.zettel.serve.plist`; it never installs or edits that job.
The running butler must include this branch's identity and shelf-debt fence grants.
No seat prompt: the butler's global seat is authoritative, and Library opens `/` bare.

Build from this checkout with Rust 1.92+ and Xcode:

```sh
./apps/desktop/dev-build.sh
```

The result is `apps/desktop/target/Colophon.app`. Open it in Finder. This script only builds
and assembles a local dev bundle: no signing, notarisation, installation, distribution or CI.
It uses `cargo build --locked`; the system WebKit webview loads whatever the butler serves.
No TS bridge, frontend bundle, special webview UI, or remote Tauri capabilities are needed.

The app attaches before considering a spawn. On confirmed absence, it starts exactly the
plist's argv with its cwd (default `/`) and the pinned environment subset: PATH, HOME, USER,
TMPDIR, then plist EnvironmentVariables. Account/temp values come from macOS, not the app's
inherited environment. Missing recipe or an uncertain/unhealthy live process refuses startup.
The startup lock is in `~/Library/Application Support/app.colophon.desktop/startup.lock`.
That file stores no seat or ownership; an OS lock serializes concurrent starts.

Closing the window leaves the tray running. Library reopens it. Quit only signals an owned,
still-unreaped child. An attached host is left alone. Owner Quit confirms only while the
launchd job is unloaded; loaded launchd may independently restart a stopped host.
A native applicationShouldTerminate callback routes Cmd-Q and Dock Quit into that same path;
Tauri ExitRequested alone does not cover them (https://github.com/tauri-apps/tauri/issues/13778). Cancel changes
nothing. The app never takes over, uninstalls or bootouts the launch agent.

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
cargo test --locked --manifest-path apps/desktop/Cargo.toml
cargo clippy --manifest-path apps/desktop/Cargo.toml --all-targets -- -D warnings
cargo fmt --manifest-path apps/desktop/Cargo.toml --check
```

Tests run fake butler processes using temporary directories and ports, including two simultaneous
controllers, an adopting launcher, foreign/mismatched listeners, live-PID refusal, and the full
10-second health timeout. They do not stop a real butler or alter a live record. The fake executable
links AppKit, which itself adds `__CF_USER_TEXT_ENCODING` before the fixture runs; the test excludes
that OS-added key while asserting every environment entry passed to the child.

Tray source: Paper **Colophon quiet / Desktop — tray and menu**, node `24S-0`.
`icons/render.mjs` is an optional developer asset generator using the repository's existing
Playwright; its SVG/PNG outputs are checked in. The monochrome glyph uses the board's exact
paths, with transparency around the owed dot for macOS template rendering.

See `receipts/STATUS.md` for passed checks and outstanding live gates. A design board or a fake
process test is not a substitute for the required launchd/owner captures and process counts.
