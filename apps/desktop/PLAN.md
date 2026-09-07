# Colophon.app — attach, own, and stay in the menu bar

Status: plan only; stop for advisor/claude before implementation.
Branch: `cc/desktop-attach`, worktree `.worktrees/desktop-attach`, base `8b6d7752`.
Date: 2026-09-07. No merge, publishing, signing, notarisation, deployment, or credentials.

## Design source

Paper, **Colophon quiet**, **Desktop — tray and menu**, node **24S-0**:
https://app.paper.design/file/01M1H5JTKT3YEC5R8T89RARZ4D/1-0

One board shows the monochrome double-ring C at rest and with a separated upper-right dot,
light/dark template appearances, both menu states, and the owner-only quit sentence.
It adapts the existing `tools/newsprint/web/app/colophon.svg` mark; the small C is a path,
not a font dependency. Four rows at rest; five with the conditional waiting row.
The status line is disabled. The `0.85.x` version and tooltip are labelled illustrative,
pending the facts below. Native macOS rendering, rather than the board's CSS, owns the menu.
Screenshot review: typography, contrast, row alignment, spacing and artboard fit checked;
menus align under their icons; no clipping. These are designs, not app receipts.

Read: zoom-shell spec §§1/3 (currently untracked in the primary checkout),
`tools/butler/src/{serve,server,front-door,agent-supervisor,idle,protocol}.ts`,
`tools/zettel-cli/src/{serve-verb,serve-install,discovery,handshake,serve-config,shelf-state-kernel,version}.ts`,
runner-safe-cwd plan, and `docs/two-browser-liveness-risk.md`.

## Existing contracts and stop conditions

1. Discovery is `$XDG_STATE_HOME/zettel/server.json`, otherwise
   `~/.local/state/zettel/server.json`. Its protocol/port/PID/epoch are hints.
   `GET /.well-known/zettel` reports protocol (currently 5), PID, epoch, roots, documents,
   root failures, and optional build SHA/start time. It is the existing health/identity door.
   It rescans roots before answering, so a timeout is not proof that no process exists.
2. The installed `~/Library/LaunchAgents/com.zettel.serve.plist` says:
   `/Users/juliankrispel/.nvm/versions/node/v22.22.2/bin/node`
   `/Users/juliankrispel/.nvm/versions/node/v22.22.2/lib/node_modules/zettel/dist/zettel.js`
   `serve --no-browser`. No WorkingDirectory or EnvironmentVariables keys; cwd is `/`.
   Read the actual plist at runtime; do not bake these machine paths into the executable.
   Preserve its argv exactly, including any future configured flags; never resolve another
   `zettel` on the desktop process's PATH. Missing/invalid plist is a named setup failure.
3. `launchctl print gui/501/com.zettel.serve` reported PID 31742, running, matching the
   discovery note and `ps` argv. A permitted loopback health request timed out after 3 seconds.
   This is an inconclusive live probe, not a successful attach receipt. Nothing was stopped.
4. **Missing status fact:** the handshake has no semver. Installed `--version` can describe
   the binary on disk, which may have changed since an attached host started. It cannot prove
   the attached host's semver. Do not print an invented `0.85.x` (base CLI is already 0.86.1).
   Stop for the requested ruling; no desktop-side route addition.
5. **Missing page contract:** there is no `/staff` page on this base; only
   `/.well-known/zettel/staff` JSON. `/staff` otherwise enters the document namespace.
   Wait for the owning slice to supply it; no desktop substitute UI or route.
6. **Seat mismatch at `/`:** `front-door.ts` ignores its query seat, redirects with a stored
   CLI seat, and uses the server's stored seat for empty-library birth. Native navigation can
   preserve app seat on subsequent URLs but cannot fix that birth body without changing page
   behaviour. Require the front door to honour `?as=` before this slice can meet the full gate.
   Do not patch record data, CLI seat config, or the webview's form/DOM from desktop.
7. **Missing tooltip facts:** `/.shelf/state` has no answers-since-read count or shared top-bar
   sentence. The zoom top bar is not implemented on this base. No invented read watermark or
   second owed derivation. Advisor must settle the common sentence/source, including zero,
   unavailable and partial/unknown states, before the exact tooltip requirement can pass.
8. `shelfStateFor` gives `here` precedence over `owed`. The tray must consume that result,
   even when this hides a debt on an occupied record. This is existing behaviour, not a tray fix.

These are gates on implementation, not permission to extend `tools/` or `packages/`.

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
   Lock the first-launch config prompt as well so two launches do not overwrite two choices.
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

Use `Command` directly, no shell and no shell profile. Cwd is plist WorkingDirectory or `/`.
Apply the plist EnvironmentVariables exactly, including XDG overrides used for discovery,
config and held-root lookup; use launchd's baseline PATH `/usr/bin:/bin:/usr/sbin:/sbin` and
the user's launchd environment, not the terminal/Codex environment. Logs follow the plist's
StandardOutPath/StandardErrorPath. Do not copy environment values into repository receipts.

**Review dependency:** the plist describes overrides, not launchd's whole effective environment.
`launchctl print` also showed inherited/default and launchd-owned values. An implementation must
establish how to obtain the user-session baseline without inheriting terminal variables or
fabricating launchd service identity. Exact environment equivalence is not proved by this plan;
if it cannot be reproduced, stop and name the difference rather than silently approximate it.

Do not change the supervisor. Its existing single spawn seam sets `cwd: job.wake.dir` for cold,
resumed and queued runners. The desktop host's `/` cwd must never replace that directory.
Observe TCC in the real owner launch; terminal success is not proof of app TCC behaviour.

Launchd uses crash-only KeepAlive and StartInterval=300. If still loaded, it can restart a host
after owner Quit. The app will not bootout/uninstall the job as a side effect. The exact warning
“Staff will stop answering until Colophon runs again.” therefore needs an advisor ruling for
the loaded-but-currently-stopped launchd case. For the owner dev gate, bootout temporarily,
retain the plist, and restore the original launchd state afterwards.

## Window and tray implementation after clearance

Everything lives under `apps/desktop/`: standalone Tauri v2 Rust crate/config/lockfile,
small entry point plus ownership and tray modules, local dev instructions/changelog, template
assets, and tests. No root workspace integration or changes to tools/packages. The explicit
scope restriction takes precedence over the general CLI bump rule; desktop has its own version.
No frontend framework, bundled editor, custom chrome, second webview, or remote IPC grants.
Minimal TS only if platform bridging actually needs it; native Rust is preferred here.

- Native first-launch text prompt asks for the app seat, validates the existing seat grammar,
  and atomically persists only that choice in Tauri's standard app-data directory. Cancel exits
  without spawning. No reading a seat from a record; no automatic human-seat substitution.
- Open `http://127.0.0.1:<verified-port>/?as=<encoded-seat>`. Native navigation/new-window
  handlers keep same-origin pages in the one webview and carry the configured seat. External
  HTTP(S) links go to the default browser, including target=_blank; deny file/javascript and
  unsupported schemes. Keep served content unprivileged. No knowledge of a zoom shell.
- Use Tauri native tray/menu and a transparent monochrome template icon, with a second mask
  containing the same glyph plus dot. Accessible tooltip exactly follows the ruled sentence.
- Fetch `/.shelf/state?as=<seat>` at startup, every 15 seconds, on menu opening, and after wakes;
  one in-flight refresh, coalesced requests. Validate the wire shape. Failed/unknown reads do
  not become a confident zero; mark unavailable/stale pending the tooltip ruling.
- Interpret “held records” literally: join by shelf name with
  `GET /.well-known/zettel/records`, keeping `custody === "held"`. Both file and held records
  are present on the state endpoint. Do not read the held directory to derive debt.
- Filter `reason.rule === "owed"`; proposed N is the sum of those rows' `reason.count`
  (turns waiting, matching top-bar language), and the first owed record is first in endpoint
  order. If the desired N instead counts records like the existing shelf band, rule it explicitly.
- No global shelf SSE exists. Existing `/<encoded-record-name>/events` supports anonymous
  subscribers: omit `as`, so tray observation neither claims the seat nor collides with the
  webview. Subscribe to held-record streams, reconcile subscriptions on polls, and coalesce
  txn/roster wakes into a shelf refetch. SSE is an invalidation hint, never a debt calculation.
  Reconnect with backoff; periodic polling covers missing events and newly held records.
- Native menu order: Library; N waiting on you (absent at zero); Staff; disabled version/status;
  Quit Colophon. Library focuses/navigates `/`, owed opens the first owed record with each name
  segment URL-encoded, Staff navigates `/staff`. Standard app menu only beyond the tray.

Tauri API sources checked for this plan:
[native tray](https://v2.tauri.app/learn/system-tray/),
[native menus](https://v2.tauri.app/learn/window-menu/),
[webview navigation hooks](https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindowBuilder.html).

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
| Tray | Wire fixture includes held/file, here/owed/unknown; count, first target, zero-row removal, stale failures and anonymous SSE are checked |
| Seat/navigation | First-launch cancel/persistence; escaped seat/name URLs; same-origin and external/new-window policy; no privileged commands exposed to served content |

Run `cargo test`, formatting/checks and a Tauri dev build from this worktree. If any JS workspace
package is used, verify its realpath resolves inside this worktree before trusting a result.
No tests have run yet: this commit contains a plan only.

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

## Advisor/claude handoff

- How should the missing host semver, shared tooltip and `/staff`/front-door contracts be supplied?
  - **Recommended:** land the owning service/page contracts separately, then resume this slice.
  - Explicitly revise the desktop requirements to the facts already exposed.
- What counts as N, and which records participate?
  - **Recommended:** sum owed turn counts across custody-held records, as described above.
  - Count owed held records, matching the current shelf band's unit.
  - Include all served records instead of custody-held records.
- What is the acceptable exact launchd environment and Quit contract while its heartbeat is loaded?
  - **Recommended:** establish an authoritative environment recipe and rule the warning before implementation.
  - Explicitly permit a defined environment subset and qualify the warning for independent restart sources.

Report this plan's commit hash and board node, then pause. No implementation or merge until the ruling.
