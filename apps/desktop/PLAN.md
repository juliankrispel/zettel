# Colophon.app — attach, own, and stay in the menu bar

Status: desktop 0.4.0 adds the native first-run form (row 96) before the bundled butler spawn.
A live host still attaches directly. See README for the settings paths, exact bundled CLI calls,
and isolated debug HOME recipe. GUI receipts remain controller-owned; no GUI was launched here.
The older receipts below remain historical. No merge, publishing, signing, or deployment.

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

Attach timeout is 10 seconds; receipt records measured latency and flags routine >2s responses.
The observed 3-second timeout is retained as a finding, not discarded.

## Ownership state machine

Three durable runtime cases, never inferred from a persisted "owner" flag:

| Case | Evidence | Launch/window | Quit |
|---|---|---|---|
| `Attached { origin, pid, epoch }` | Successful identity request to a pre-existing host | Open the one webview; zero spawns | Exit app; zero stop requests or signals; no confirm |
| `Owner { child, origin, pid, epoch }` | This instance spawned a still-unreaped Child; handshake PID equals Child ID and discovery epoch matches | Open the one webview after ready | One confirm; cancel leaves both alive; confirm SIGTERM to that Child, await/reap it, then exit |
| `None { reason }` | No verified usable host; includes initial/probing and failed startup | Spawn only after absence is established; otherwise native error + tray with no owed claim | Exit; no server stop and no confirm |

Transitions:

1. Serialize desktop discovery/startup using an OS advisory lock in the standard app-data dir.
   Hold it only through discovery/startup; a second instance waits, then repeats discovery.
   Do not use Tauri's single-instance plugin: the requirement explicitly permits two instances.
2. Under the lock probe the configured loopback port first (`serve.json`, default 9388), then
   any different port in the discovery note, with HTTP redirects disabled and strict payload
   validation. This also finds a noteless dev host.
   A valid live response wins over stale PID/epoch hints and yields Attached.
3. Timeout with a live recorded PID, an occupied foreign port, protocol mismatch, permission
   denial, or an unreadable config yields None with its specific reason; never kill or spawn
   over uncertainty. A recorded PID alone is insufficient to attach or signal.
4. Confirmed absence reads global identity and roots; a missing seat or empty roots opens the
   native first-run form. Cancel exits; successful CLI writes continue. Probe once more after
   the form in case an external CLI host appeared while it was open.
   Configured absence permits exactly one launch of the bundled Node and zettel entry. Keep the Child handle and
   poll identity/discovery with a bounded startup deadline. Matching Child PID and epoch yields
   Owner. A child that exits after adopting a host which won an external CLI race yields Attached
   after a fresh identity request. Never infer ownership merely because spawn returned.
5. Startup failure cleans up only the child this instance created and yields None. Keep no
   ownership claim across an app restart. A surviving orphan is Attached on the next launch.
6. Child exit or a verified replacement epoch clears ownership. A transient health failure
   makes displayed availability unknown but does not grant new ownership or trigger a spawn.
   While attached, loss of contact enters None and discovery retries read-only. A new user
   launch can perform the guarded absence/start sequence; no automatic respawn loop.
7. Every normal exit path (tray Quit, app-menu Quit, Cmd-Q) converges on one guarded handler.
   Window close hides the window and leaves the tray resident. Never call global `serve --stop`
   or the unconditioned HTTP stop door: either could stop a replacement/attached host.
   Before signalling, check the retained Child is still live/unreaped; wait for graceful exit.
   If shutdown fails, retain the app and report the failure rather than claim staff stopped.

Two Colophon instances therefore produce two windows, one Owner at most, and one serving
butler. No transfer of ownership: quitting the owner may disconnect the attached instance.
The startup lock coordinates desktop instances; the existing serve bind/adoption path handles
external CLI races. Do not claim that those external processes share the desktop lock.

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
Attached is still valid for a pre-existing dev butler; a fresh Mac establishes absence and spawns.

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
| Attached | Prestart fake; launch controller; zero spawn calls; Quit leaves fake health/PID alive |
| Owner | No fake; controller launches one; exact bundled-pair argv and baseline env/cwd receipt; ready PID matches Child; cancel survives; confirmed Quit terminates/reaps it |
| None | Missing sidecar, startup exit, malformed reply, timeout with live PID, foreign listener and protocol mismatch report reasons; no foreign signal, duplicate or false Owner |
| Two instances | Barrier-start two controllers sharing app-data; total one spawn; second attaches; attached Quit preserves owner |
| External race / replacement | Child adopts an external winner or exits and is replaced; replacement remains attached and never gets an owner stop |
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
   Verify front door, owner confirmation/cancellation, SIGTERM/reaping, and attached second Quit.
3. On a second Mac with no Node or zettel on PATH, open the prepared app and reach the front door.
   The coordinator/owner runs this receipt; a local isolated HOME is not a fresh-Mac receipt.
4. Keep the pending tray rest/owed, anonymous-SSE and second-instance UI checks from 2026-09-07.
   Record macOS prompts honestly; do not pre-grant TCC or create test debt on live records.

## Delivery

Report implementation hashes, exact check counts and outstanding live receipts. The coordinator
merges. Signing, notarisation, DMG and enabling bundling belong to rows 101/102.
