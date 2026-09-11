# Colophon.app — own the bundled host and stay in the menu bar

Status: desktop 0.5.0 completes row 95’s takeover ruling, building on row 96’s first-run form.
See README for settings paths, bundled CLI calls and the isolated debug HOME recipe.
GUI receipts remain controller-owned; no GUI was launched here. Existing receipt files are
historical. No merge, publishing, signing, or deployment.

## Design source

Paper, **Colophon quiet**, **Desktop — tray and menu**, node **24S-0**:
https://app.paper.design/file/01M1H5JTKT3YEC5R8T89RARZ4D/1-0

One board shows the monochrome double-ring C at rest and with a separated upper-right dot,
light/dark template appearances, both menu states, and the owner-only quit sentence.
It adapts the existing `tools/newsprint/web/app/colophon.svg` mark; the small C is a path,
not a font dependency. Staff is struck on the board and omitted in the app: three rows at rest,
four with the conditional waiting row.
The status line is disabled. The version is a host-field placeholder; pinned tooltip sentences
are documented below. Native macOS rendering, rather than the board's CSS, owns the menu.
Screenshot review: typography, contrast, row alignment, spacing and artboard fit checked;
menus align under their icons; no clipping. These are designs, not app receipts.

Read: zoom-shell spec §§1/3 (currently untracked in the primary checkout),
`tools/butler/src/{serve,server,front-door,agent-supervisor,idle,protocol}.ts`,
`tools/zettel-cli/src/{serve-verb,serve-install,discovery,handshake,serve-config,shelf-state-kernel,version}.ts`,
runner-safe-cwd plan, and `docs/two-browser-liveness-risk.md`.

## Approved pins — supersede the initial stop conditions

The identity door adds the running `version` and stored global `seat` (null when unset).
Protocol accepts 5 and 6. No separate desktop seat config. Row 96 supersedes the original
no-prompt pin: after absence, the first-run form shares the existing startup lock. Open `/` bare;
the butler's front door owns redirection. Null seat: no tray count, “No seat chosen”.

Shelf state adds `owed: { count, counterpart } | null` from the same conversation reading,
independent of presence. Sum `owed.count` across ALL endpoint rows; first owed in endpoint order.
No custody join or second endpoint. The shelf band keeps its reason-based rule.

Tooltip: “N waiting on you”; “Nothing waiting on you”; “Colophon isn't reachable” on a failed
read/None. Partial root failures count readable records without extra wording. News never
reaches the tray. Assert those sentences independently in Rust and TypeScript.

Staff is omitted pending Z4. Menu: Library; conditional waiting row; disabled
`zettel <version> · serving` status; Quit. Three rows at rest, four with debt. Paper Staff rows
are struck as requested. No server route is added beyond the two additive fence grants.

Identity and stop-request timeouts are 10 seconds; receipt records measured latency and flags
routine >2s responses.
The observed 3-second timeout is retained as a finding, not discarded.

## Ownership state machine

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

## Launch environment and runner boundary

Use `Command` without a shell: `<bundled Node> <bundled zettel.js> serve --no-browser`, cwd `/`.
The Node `externalBin` is beside the running executable; Tauri's resource directory holds
`zettel-dist/`, including both sweeper scripts and the entire `newsprint-static/` tree. Missing
Node or entry refuses startup with its absolute path; never substitute a PATH executable.
Debug builds alone accept an absolute `COLOPHON_SIDECAR_DIR` pointing to a prepared checkout
`sidecar/`; this override is not passed to the child. Tests inject explicit sidecar paths.

Environment is exactly baseline PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), HOME, USER, TMPDIR;
obtain user/home/tmp from macOS account/platform APIs. Debug builds alone allow COLOPHON_HOME
to replace home consistently across the app and children; release builds compile out its lookup.
Log env keys only. Logs append to `~/Library/Logs/Colophon/butler.log`. Supervisor remains
unchanged: runner cwd is `job.wake.dir`. No desktop read of launchd configuration or job state.

Owner Quit always confirms with “Staff will stop answering until Colophon runs again.”
Cancel preserves both processes; confirmation SIGTERMs and reaps only the retained Child.
A fresh Mac establishes absence, completes first-run setup and spawns.

## Implementation

Standalone Tauri v2 Rust crate in `apps/desktop/`; no frontend framework or TS unless needed.
One ordinary webview, native template tray, standard app menu, no remote IPC privileges.
Navigation keeps the butler origin in-app and opens external HTTP(S) links in the default browser,
including new-window requests. Unsupported schemes refuse. No custom webview UI.

Poll identity and shelf state every 15s with one coalesced refresh in flight; refresh on tray
opening and anonymous per-record SSE invalidation. SSE omits `as` and never claims a seat.
Reconcile record subscriptions from shelf state, with reconnect/backoff; no debt derivation in SSE.
Failed reads remove stale counts and use the ruled failure sentence. No background respawn loop.

All desktop files/lockfile/dev docs/receipts stay in apps/desktop. The two fence grants touch
identity/version wiring, kernel/route and their tests, with CLI patch 0.86.2 and changelog.
The browser waiting-sentence formatter/test and existing top-bar tooltip obey the explicit
“test on each side” ruling; no zoom implementation or shelf-band change is included.

## Runnable gates to leave behind

Rust tests use a fake butler **process**, temporary config/state dirs and an explicit argv/env/cwd
receipt; not a mocked enum-only test. A test mode in the test executable can run a tiny loopback
server with `std::net`, leaving no production fake-host switch. No tests touch Julian's records.

| Gate | Required assertion |
|---|---|
| Takeover | Prestart fake; POST stop exactly once; wait for port release; spawn bundled child; old host exits without a signal |
| Failed takeover | Refused, mismatched or unanswered stop, or port held for ten seconds: name holder PID/version, no spawn or signal |
| Owner | No fake; controller launches one; exact bundled-pair argv and baseline env/cwd receipt; ready PID matches Child; cancel survives; confirmed Quit terminates/reaps it |
| None | Missing sidecar, startup exit, malformed reply, timeout with live PID, foreign listener and protocol mismatch report reasons; no foreign signal, duplicate or false Owner |
| Two instances | Start two controllers sharing app-data; second takes over after the lock; only its child remains; first never adopts or stops it |
| External race / replacement | Child adopts an external winner or exits and is replaced; refuse ownership/display, never stop the replacement on Quit |
| Tray | Wire fixture includes here/owed/unknown; count, first target, zero-row removal, stale failures and anonymous SSE are checked |
| Seat/navigation | Host-derived seat/null; escaped seat/name URLs; same-origin and external/new-window policy; no privileged commands exposed to served content |

Run `cargo test`, formatting/checks and a Tauri dev build from this worktree. If any JS workspace
package is used, verify its realpath resolves inside this worktree before trusting a result.
Implementation receipts live in `receipts/`; the live process-count gates remain required.

Live receipts for this slice:

1. Check `lsof -nP -iTCP:9388 -sTCP:LISTEN`. Never stop a live user host to make a receipt.
   If occupied, use isolated Rust startup gates and explicitly defer the owned GUI receipt.
2. Build the sidecar then the dev app (README). With no host, launch the app and record `ps`:
   one child using `Contents/MacOS/node` and `Contents/Resources/zettel-dist/zettel.js`.
   Verify front door, owner confirmation/cancellation, SIGTERM/reaping, and second-instance takeover.
   In an isolated profile also prestart a host and verify takeover serves the bundled build; an
   uncooperative holder must produce the native PID/version explanation and leave an unavailable tray.
3. On a second Mac with no Node or zettel on PATH, open the prepared app and reach the front door.
   The coordinator/owner runs this receipt; a local isolated HOME is not a fresh-Mac receipt.
4. Keep the pending tray rest/owed, anonymous-SSE and second-instance UI checks from 2026-09-07.
   Record macOS prompts honestly; do not pre-grant TCC or create test debt on live records.

## Delivery

Report implementation hashes, exact check counts and outstanding live receipts. The coordinator
merges. Signing, notarisation, DMG and enabling bundling belong to rows 101/102.
