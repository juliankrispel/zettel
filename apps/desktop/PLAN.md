# Colophon.app — attach, own, and stay in the menu bar

Status: implemented; live process-count and ownership Quit gates passed. Tray-menu captures and the second-instance Quit retest remain pending; see receipts/STATUS.md.
Branch: `cc/desktop-attach`, worktree `.worktrees/desktop-attach`, base `8b6d7752`.
Date: 2026-09-07. No merge, publishing, signing, notarisation, deployment, or credentials.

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
Protocol stays 5. No desktop seat config, first-launch prompt, or prompt lock. Open `/` bare;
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
2. Under the lock read the launch recipe and discovery note; probe loopback only, with HTTP
   redirects disabled and strict payload validation. If the note is missing/stale, also inspect
   the configured port (`serve.json`, default 9388) to avoid spawning beside a noteless host.
   A valid live response wins over stale PID/epoch hints and yields Attached.
3. Timeout with a live recorded PID, an occupied foreign port, protocol mismatch, permission
   denial, or an unreadable config yields None with its specific reason; never kill or spawn
   over uncertainty. A recorded PID alone is insufficient to attach or signal.
4. Confirmed absence permits exactly one launch using the recipe. Keep the Child handle and
   poll identity/discovery with a bounded startup deadline. Matching Child PID and epoch yields
   Owner. A child that exits after adopting a host which won a launchd/CLI race yields Attached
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
external launchd/CLI races. Do not claim that those external processes share the desktop lock.

## Launch environment and runner boundary

Use `Command` without a shell. Read `~/Library/LaunchAgents/com.zettel.serve.plist` at runtime:
argv verbatim, cwd = WorkingDirectory or `/`. Missing or malformed recipe refuses startup.
Environment is exactly baseline PATH, HOME, USER, TMPDIR and plist EnvironmentVariables;
obtain user/home/tmp from macOS account/platform APIs, never the app's inherited environment.
Log env keys only. If that subset breaks the butler, stop and name its missing assumption.
Logs follow the plist. Supervisor remains unchanged: runner cwd is `job.wake.dir`.

Owner Quit checks whether `launchctl print` finds the job loaded. Loaded: stop owned child
without staff warning, since launchd may restart it. Unloaded: one confirmation with
“Staff will stop answering until Colophon runs again.” Cancel preserves both processes.
No app-side bootout/uninstall; live owner verification temporarily bootouts and restores the job.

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
| Owner | No fake; controller launches one; exact recipe receipt; ready PID matches Child; cancel survives; confirmed Quit terminates/reaps it |
| None | Missing recipe, startup exit, malformed reply, timeout with live PID, foreign listener and protocol mismatch report reasons; no foreign signal, duplicate or false Owner |
| Two instances | Barrier-start two controllers sharing app-data; total one spawn; second attaches; attached Quit preserves owner |
| External race / replacement | Child adopts an external winner or exits and is replaced; replacement remains attached and never gets an owner stop |
| Tray | Wire fixture includes here/owed/unknown; count, first target, zero-row removal, stale failures and anonymous SSE are checked |
| Seat/navigation | Host-derived seat/null; escaped seat/name URLs; same-origin and external/new-window policy; no privileged commands exposed to served content |

Run `cargo test`, formatting/checks and a Tauri dev build from this worktree. If any JS workspace
package is used, verify its realpath resolves inside this worktree before trusting a result.
Implementation receipts live in `receipts/`; the live process-count gates remain required.

On Julian's machine after advisor clearance, save short captures and raw receipts under
`apps/desktop/receipts/`, recording exact commit/build, OS, timestamp and scenario:

1. Launch with launchd running: before/after `ps` enumeration of all actual zettel serve
   processes proves exactly one, same PID/epoch; show webview; attached Quit leaves it alive.
2. Temporarily bootout the launchd job while keeping its plist, then launch app: one app-owned
   host with exact argv/cwd/environment checks; second instance opens another window without
   spawning; quitting that attached instance does not stop it. Capture owner confirmation and
   cancellation, then confirmed Quit, zero remaining host, released discovery and child reaped.
3. Tray screenshots at rest and owed, using a disposable held record/seat; anonymous tray SSE
   must not create a 423 seat collision. Real gates must not be represented by the design board.
   Do not create test debt on a live document or delete immutable transactions to clean up.
4. Record every macOS prompt that appears (or explicitly none): held-directory TCC in
   particular, and any prompts from the unchanged runner cwd. Never silently pre-grant access.
   Keep the existing browser “not removed” alarm unobscured; no cross-seat delete experiments.
5. Restore the original launchd state and report the final process count. Scrub credentials and
   private content from captures without falsifying process/permission evidence.

## Delivery

Advisor approved bb2a39a2 with the pins above. Implement fence grants first, then the desktop.
Report implementation hash and receipts. No merge; both live process-count receipts are the gate.
