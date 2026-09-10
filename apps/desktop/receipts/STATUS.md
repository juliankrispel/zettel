# Desktop verification — 2026-09-07

**The live process-count gates pass. Julian subsequently authorized merging into local main
with the remaining UI checks recorded as follow-up work. Tray-menu screenshots at rest/owed,
tray navigation, isolated anonymous SSE, and a corrected second-instance Quit capture remain pending.**

Implementation: `948b918a`; fence grants: `53c156e5` (protocol remains 5).
Live-discovered corrections: `66ac5bd3` (CLI 0.86.3, top-bar debt) and `b2f23555`
(desktop 0.1.1, native macOS Quit). The tested desktop executable matches `b2f23555`;
the dev butler bundle identifies as `66ac5bd3`. Paper board: `24S-0`.

## Integration with main

Before landing, current main's zoom-page work was merged in the feature worktree. The combined
CLI version is 0.87.1; main's 0.87.0 changelog is preserved, with the desktop fence/count changes
recorded in the new patch entry. The merged tree passed 63 browser tests, 61 focused Node tests,
CLI/Butler/Newsprint TypeScript checks, and the CLI build including the zoom-page bundle.
The Node tests were run serially after the parallel run's process-discovery test attempted to
signal an already-exited sweeper (ESRCH). No source change was needed for that test race.
Raw integration output: `merge-browser-tests.txt`, `merge-node-tests.txt`.
The previously recorded live receipts have not been re-run against the combined CLI build.

## Live ownership receipts

macOS 26.3 (25D125), arm64. Julian authorized temporary host replacement in chat.
The temporary launchd recipe preserved the original absolute Node executable and `serve
--no-browser` flags, substituted only this worktree's dev CLI entry and log destinations,
and retained the original job settings. There was no WorkingDirectory or EnvironmentVariables.
The installed CLI was not overwritten.

| Scenario | App PID | Butler PID | Result | Evidence |
|---|---:|---:|---|---|
| Corrected app attaches to running launchd | 47105 | 46503 | Exactly one serve; `ownership=attached` | `live/attached-fixed-ps.txt`, `live/attached-fixed-app.txt` |
| Attached native Cmd-Q | exited | 46503 | Same PID/epoch healthy; `stop_sent=false`; no warning | `live/attached-fixed-quit-ps.txt`, before/after identity JSON |
| Corrected app owns child, job unloaded | 39354 | 39439 | Exactly one serve; owner is the child's parent | `live/owner-fixed-cancel-ps.txt`, `live/owner-fixed-app.txt` |
| Owner Cancel | 39354 | 39439 | Both survive; warning shown once per Quit request | `live/owner-quit-confirm.jpg`, `live/owner-fixed-cancel-identity.json` |
| Owner confirmed native Cmd-Q | exited | exited | Zero serve processes; `stop_sent=true`; child reaped | `live/owner-fixed-quit-ps.txt`, `live/owner-fixed-app.txt` |
| Job loaded but idle, app becomes owner | 54695 | 54706 | Exactly one serve | `live/loaded-owner-ps.txt`, `live/loaded-owner-app.txt` |
| Loaded-job owner native Cmd-Q | exited | exited | No warning; zero serve; `stop_sent=true` | `live/loaded-owner-quit-ps.txt`, `live/loaded-owner-app.txt` |
| Two instances before native Quit correction | 9261, 12154 | 9262 | Exactly one serve; second logged Attached and opened a window | `live/second-instance-ps.txt`, `live/second-app.txt` |
| Original launchd setup restored | none | 60184 | Exactly one installed serve; cwd `/` | `live/restored-ps.txt`, `live/restoration.txt` |

Owner spawn logged exact argv, cwd `/`, and only the supplied child environment **keys**:
`HOME`, `PATH`, `TMPDIR`, `USER`. All four configured roots were readable and the identity door
reported 43 records, including the held population. No missing-environment assumption surfaced
in startup, identity, or shelf reads. Runner dispatch itself was not exercised.

Successful health reads from the final corrected app runs ranged **70–151 ms** (18 readings),
none over 2s; see `live/latency.json`. The earlier 3s timeout on PID 31742 remains a distinct
observation, not disproven by these later hosts. There is no evidence here of routinely >2s
identity reads on this dev build.

**No macOS permission prompt appeared** during attached or owner launch, including access to
the held population. No TCC permission was pre-granted, reset, or changed. Command-line
`screencapture` could not create an image from the display; native CUA window captures worked.

## Captures and UI findings

The native confirmation screenshot is committed at `live/owner-quit-confirm.jpg`. Actual attached
and owner window captures are in `private-captures/attached-fixed-window.jpg` and
`private-captures/owner-fixed-window.jpg`, kept locally and git-ignored because the front door
redirected to a private record. They show the server's shell in the native window and the corrected
37-turn top-bar count. These are still captures, not video and not tray-menu captures.

Two failures were found and fixed during live testing:

1. The top bar showed 10 waiting records while the same endpoint reported 37 owed turns.
   It now sums the independent `owed.count` across all endpoint rows, including presence-hidden
   debt, with no document-index join. An unchanged index no longer suppresses the state read.
   A failed state read now reaches the ruled unreachable tooltip instead of becoming zero.
2. Native Cmd-Q bypassed Tauri's ExitRequested handler and exited owner PID 9261, leaving child
   9262 alive. Native `applicationShouldTerminate:` now routes through the same guarded Quit
   handler as the tray, retaining the standard app menu. Cancellation, confirmed child shutdown,
   attached survival and the loaded-job exception all passed on the corrected binary.
   Upstream context: https://github.com/tauri-apps/tauri/issues/13778.

The failed two-instance Quit attempt targeted owner 9261 through CUA's bundle selection despite
selecting the second instance in the tool. It is **not** a passing second-instance Quit receipt.
The leftover child was explicitly stopped before the corrected tests; none remains. Automated
simultaneous-controller tests cover the second-attached Quit behavior, but its real UI retest is open.

The webview also displayed the existing degraded/live-updates-interrupted notice for `julian`:
another browser can already claim that record's seat. No document edits were made. The tray
uses anonymous SSE URLs, but this sitting did not isolate and prove that warning's source with
a disposable record; the live anonymous-SSE/no-collision gate remains open.

CUA cannot reach the tray item when the app window is hidden; its accessibility and screenshot
calls time out. Keyboard menu-bar navigation did not expose it. Julian was asked to open the
menu manually, but no reply arrived before restoration. Consequently these remain required:

- Actual tray menu screenshots at zero and owed, plus Library/focus and first-owed navigation.
- Disposable held-record/seat check of anonymous SSE invalidation without a seat collision.
- A second-instance Quit capture with the intended attached instance unambiguously selected.

## Automated checks

- 53 focused Node tests from the fence-grant commit: identity, handshake, shelf debt independent
  of presence, existing route behavior, butler dependency boundary, version/changelog.
- 44 browser tests after the live count correction: tooltip wiring including failure, aggregation
  across all records, presence-hidden debt, index-304 revalidation, existing shelf behavior.
- 10 Rust tests (9 substantive checks plus fake-process entrypoint), including attached/owner/none,
  simultaneous startup, replacement/adoption, exact spawn recipe, protocol/timeout refusal,
  anonymous SSE URL, navigation policy, debt aggregation and failure/zero target removal.
- CLI/Butler TypeScript checks from fence work; Newsprint TypeScript check after the count fix.
- Version/changelog test after 0.86.3; Cargo Clippy with warnings denied; formatting and dev build.
- Worktree package realpaths verified inside this worktree, not primary-checkout symlinks.

Raw logs: `fence-tests.txt`, `browser-tests.txt`, `rust-tests.txt`, `clippy.txt`, `dev-build.txt`.

## Restoration

The original plist was restored **byte-for-byte** (SHA256 in `live/restoration.txt`) and loaded.
The installed CLI is unchanged and lacks the new identity fields, so opening this desktop against
that restored old host will refuse until the fence-grant CLI is deliberately installed later.
All dev apps and their owned children are stopped. Final installed host PID: 60184.

The pre-existing source-test host PID 99371 (`thread-exit`, ephemeral port 64749), stopped along
with the production host for the exact-one-process gates, was **not restarted**: its owning
session's temporary environment was not available to reconstruct. The restored setup is the
original production launchd recipe; it does not claim to resurrect that separate test session.

No merge, signing/notarisation, publication, deployment, credential storage, or live-record edits.


# Row 95 — bundled butler, 2026-09-10

**The bundled runtime reaches the front door with a preconfigured library.** The butler exits 1
with “no folders are configured, so there is nothing to serve” when the profile has no roots, and
the app never grants a folder on its own: the coordinator ruled (2026-09-10) that the truly fresh
profile is row 96's receipt — the first-run sheet writes the seat and the folder BEFORE the spawn —
and that row 95 owns the runtime travelling. The real-bundle gate therefore seeds an empty library
into its isolated home's `roots.json` the way that sheet will, births one record through the
BUNDLED CLI, and reads both the front door and that record's served shell bundle from the child.

Prepared against `25ae2f80` on `codex/butler-sidecar`, macOS 26.3 (25D125), aarch64.
Desktop version 0.2.0. The implementing session could not write the worktree's Git index (it
lives under the primary checkout's `.git/worktrees/`), so the coordinator committed the prepared
tree verbatim as `feat(desktop): carry Node and the butler as a bundled sidecar (0.2.0)` and
then seeded the real-bundle gate as described above.

Node source: `/Users/juliankrispel/.nvm/versions/node/v22.22.2/bin/node`, copied after version,
architecture and system-dylib checks. SHA256:
`5c899797c4eb8f1db5563eea56538342ddb3e9276ee1b04a5a1f0f1023d2b011`.
All generated CLI/assets and Node binaries stay ignored. Workspace package realpaths used by
the CLI build were checked inside this worktree. No tracked CLI or Newsprint files changed.

| Command (desktop cwd unless stated) | Result |
|---|---|
| `cargo test --manifest-path apps/desktop/Cargo.toml sidecar -- --nocapture` (root, before implementation) | 0 pass, 1 fail: missing runtime error did not name its path |
| `cargo test --manifest-path apps/desktop/Cargo.toml spawned_argv_is_the_bundled_pair -- --nocapture` (root, before implementation) | 0 pass, 1 fail: old fixture argv, not bundled pair |
| `./apps/desktop/sidecar/build.sh` (root) | 1 successful build; complete dist and host runtime copied |
| `cargo test --manifest-path apps/desktop/Cargo.toml` (root, first migration run) | 11 pass, 1 fail: fake shell added SHLVL |
| Same command (second migration run) | 11 pass, 1 fail, 1 ignored: unsetting SHLVL still left shell-added value |
| `cargo test` (final) | **12 pass, 0 fail, 1 ignored**, including all previous ownership gates |
| `cargo build --locked` | 1 pass, 0 fail |
| `cargo clippy --all-targets -- -D warnings` | 1 pass, 0 fail; 0 warnings |
| `cargo fmt --check` | 1 pass, 0 fail |
| `./apps/desktop/dev-build.sh` (root) | 1 pass, 0 fail; includes `cargo build --locked` |
| `cargo test bundled_sidecar_reaches_front_door -- --ignored --nocapture` (as prepared, empty profile) | **0 pass, 1 fail**: bundled process exits before readiness with no configured roots |
| Same gate after seeding `roots.json` + one record via the bundled CLI (coordinator, same day) | **1 pass, 0 fail**: child is `Contents/MacOS/node Contents/Resources/zettel-dist/zettel.js serve --no-browser` (ps, pid + ppid); front door HTTP 200; `/probe/dist/bundle.js` HTTP 200; child reaped |
| `git diff --check` (root) | Pass; no whitespace errors |
| Cross-check with row 101 (coordinator): `signing/sign.sh --adhoc target/Colophon.app` from `codex/signing`, then the seeded real-bundle gate against the SIGNED app | sign: verified, `node` carries `allow-jit` + `allow-unsigned-executable-memory`; gate **1 pass, 0 fail** — the bundled Node runs under the hardened runtime with those entitlements |
| `cargo build --locked` with `sidecar/node-*` absent (coordinator probe) | Misleading: in this worktree the cached build-script result let the build finish with only a warning. On the primary after the merge, `cargo test` FAILED: `failed to run custom build command … resource path sidecar/node-aarch64-apple-darwin doesn't exist`. Every build path needs `sidecar/build.sh` first; README corrected |

Raw outputs: `row95/`. The optional test uses the actual dev `.app`'s Node/JS pair, cwd `/`,
only HOME/PATH/TMPDIR/USER, a temporary home and an isolated port. It does not create a record.
Its startup log names `Contents/MacOS/node` and `Contents/Resources/zettel-dist/zettel.js`.
As prepared this proved invocation only; the seeded run proves the front door and the served
shell bundle from the bundled child, and is not GUI readiness. The child exited and was reaped.
The fixture-only SHLVL defect was fixed by removing shell-added PWD/SHLVL via `env` before exec.

**Live GUI receipts, 2026-09-10 (coordinator, Julian at the keyboard), built app from main `d0c92416`,
macOS 26.3 arm64.** Raw logs: `row95/live-*.txt`.

| Scenario | Result |
|---|---|
| Launch beside the detached dev server (pid 37271) | `ownership=attached`, zero spawns, window opened |
| Dev server stopped by hand; relaunch | `ownership=owner`; child = `Contents/MacOS/node … Resources/zettel-dist/zettel.js serve --no-browser`, cwd `/`, env keys HOME PATH TMPDIR USER; identity 43 records / 4 roots; front door 200 (first hit after spawn exceeded 3 s while the 43-record listing warmed; 106 ms after) |
| App killed by **SIGTERM** | Exited at once, no dialog, child survived as an orphan on 9388. A signal is not one of the three guarded quit paths; the orphan is Attached on the next launch, which is the ruled behaviour, and staff keep answering through it |
| Relaunch over the orphan | `ownership=attached`; quitting that instance left the orphan alive |
| Orphan stopped by hand; relaunch; **Cmd-Q by Julian, confirmed** | `quit stop_sent=true`; child reaped; nothing listening on 9388 |

Seen twice in the window: the shell's "Live updates interrupted / another tab may already be using
this seat" banner — a browser tab holding seat `julian` on the same record reclaims it first after
each server restart, and the app's webview is refused with 423. Not a desktop defect; the one-seat
rule at work. The window shows the pre-flip shell (margin, waiting pill) because `view=zoom` is
not the default until row 99.

Live port check found Julian's host PID **37271** on 9388 before and after; it was not stopped.
No app GUI launch/owned GUI receipt was attempted against that live library. Per the brief,
spawn verification used the isolated Rust controller instead. `ps` was denied by the implementing
session's sandbox; the coordinator's seeded run of the real-bundle gate captured the child's `ps`
line (see the table).

Not run: second-machine fresh-Mac receipt, Tauri CLI v2 packaging, signing/notarisation/DMG,
new tray screenshots or owner/second-instance GUI Quit receipts. Existing 2026-09-07 receipts
remain historical; the loaded-launchd owner warning exception is superseded by unconditional
owner confirmation. The second Mac and GUI checks belong to coordinator/owner follow-up.
`bundle.active` stays false; only `externalBin` and the dist resource map were added.
