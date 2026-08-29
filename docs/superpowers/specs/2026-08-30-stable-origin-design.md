# Stable origin and the login item — rung zero

*Design doc, 2026-08-30. Authorized by Julian's tap on the always-on card in
`docs/records-and-repos.zettel` § "The front door — rung zero, then the
shells": **"Yes: login item plus stable port — rung zero, enables every
shell."** Builds on the single-server lifecycle that shipped with the butler
retirement (`tools/zettel-cli/src/serve-verb.ts`, `discovery.ts`,
`serve-control.ts`, `ensure-server.ts`) and the Kasten host (slices 1–5,
latest `docs/superpowers/specs/2026-08-29-kasten-agent-hub-design.md`).
Deliberately below the shells: the web-app manifest is the next slice, not
this one.*

## 0. The spine, in one sentence

`zettel serve` claims **one configured port** (default **9388**) so the origin
`http://127.0.0.1:9388` survives every restart; `zettel serve install` writes
a **launchd login item** — a deliberate operator act — so the host survives
every login; the **discovery file stays the referee** and the existing
single-instance machinery answers the collision fear the old port-0 comment
was written to; and **port 0 survives as an explicit flag** for tests and
deliberate multi-instance.

## 1. The conflict, resolved rather than inherited

`serve-verb.ts` (~:42) binds `127.0.0.1:0` by written conviction:

> Port 0, equally deliberately — the OS picks, the discovery file records
> where it landed, and nothing probes a range. A range is a fixed port wearing
> a costume: it collides with whatever else is on the machine, and it invites
> a second server to assume the first one's address is free.

That comment bundles three claims, and they age differently:

1. **Loopback is the access control.** Right then, right now, untouched by
   this spec. `?as=<seat>` and `POST /seat/release` are unauthenticated
   self-claims; the bind address is the security boundary. Nothing here adds a
   flag to relax it.
2. **The discovery file is the referee, not the port number.** Also still
   right — and it is precisely what makes a fixed port safe now. Nothing in
   this spec teaches any client to *assume* port 9388: every client keeps
   reading the note and completing a handshake, exactly as today. The
   configured port changes what the server *asks for*; the note keeps saying
   what it *got*.
3. **A fixed port collides and invites a second server.** This was written
   before two things existed: the single-instance refusal (a second `serve`
   already refuses with a sentence naming pid and port — the machinery shipped
   with the butler retirement) and the front-door ruling, which measured the
   costs of the ephemeral side: **no stable origin means no installable web
   app** (a dock icon is pinned to scheme/host/port and dies with the port),
   and **reader-local state fragments across dead origins** — pane widths, the
   fold, the read ledger all live in the browser per origin, so every restart
   is a browser that has forgotten your reading position. The collision fear
   was reasonable; its answer now exists in code, and the ruling supersedes
   the conviction. Superseded by a ruling is different from wrong, and the
   rewritten comment (§ 8) records that with a date.

What each side keeps: the old comment keeps its security half verbatim and its
referee half in force; the ruling gets its stable origin; and the old
comment's *mechanism* — "the OS picks" — survives as `--port 0`, an explicit
act for the two audiences that genuinely want it (tests, deliberate
multi-instance) instead of a default everyone else pays for.

## 2. The port: 9388, and where it is configured

**Default port: 9388.** Chosen, not drawn from a hat:

- It spells **ZETT** on a phone keypad (9-3-8-8) — memorable, and honestly
  arbitrary beyond that, which is what you want from a default port.
- It sits **outside every OS's ephemeral range** (macOS/BSD 49152–65535,
  Linux 32768–60999), so a transient outgoing connection can never be
  squatting on it when the host boots — the failure that makes "restart and it
  works" superstitions.
- It carries **no IANA assignment** and is not a common dev-server default
  (3000, 5173, 8000, 8080, 4200 country is exactly what to avoid), and it is
  not on Chrome's blocked-port list.

**Configuration lives in `$XDG_CONFIG_HOME/zettel/serve.json`**, beside
`roots.json` and `runners.json` — the port is something the **person chose**,
so it belongs in the config home, not the state dir (the same XDG line
`discovery.ts` already draws). Shape:

```json
{ "port": 9388 }
```

- **Absent file = the default.** Nobody has to create it; it exists for the
  person whose 9388 is taken (or whose machine is shared, § 4).
- **Read strict at boot, exactly like `runners.json`:** an unreadable or
  malformed `serve.json` refuses with a sentence naming the file — "Nothing
  was started." — because boot is the one moment a person is watching a
  terminal. A port that is not a positive integer ≤ 65535 (or 0, meaning
  ephemeral) refuses the same way. No tolerant re-read mid-run: the port is
  bound once.
- **`--port <n>` on `zettel serve` overrides for one run**, with `--port 0`
  meaning "the OS picks" — the old behaviour, now an explicit act.
  Precedence: flag → `serve.json` → 9388. The flag follows `zettel relay
  --port`'s existing parse-and-refuse idiom. Tests keep their in-process
  injection (`ServeVerbOpts` gains `port?: number`).
- **Nothing else reads `serve.json`.** Clients discover the server through
  the note and the handshake, never through the config — the referee does not
  move (§ 1, claim 2).

A deliberate second instance (a test harness, a scratch host) needs *both* an
ephemeral-or-distinct port *and* a distinct state home — the discovery file
remains one-name-per-state-dir, which is unchanged from today: a second
terminal `serve` was already refused before this spec, and stays governed by
the same file.

## 3. Binding: what changes when the port can be taken

Today `listen(0)` cannot fail with EADDRINUSE and the collision check happens
*after* binding, at `claimServer`. With a fixed port the bind itself becomes
the first place a collision surfaces, so the order of evidence changes and
both paths must land on the same answers:

**Path A — bind succeeds, claim taken (today's path).** Bind 9388, then
`claimServer` says taken and the standing note's origin answers the handshake.
Today this refuses; under § 5 it **adopts**. One guard, ruled during
implementation (2026-08-30): adoption requires the answered epoch to differ
from this process's own — a stale note naming the very port this invocation
just bound makes the handshake reach our own listener, and a server must
never adopt itself; epoch equality proves the note stale and falls through to
the takeover path. If the standing host answers on a
*different* port than the one just bound (an old ephemeral host still running,
or a `serve.json` edit while the old host lives), adoption still wins — one
host per person is the invariant, and the live one is the person's host — and
the receipt names the drift and the remedy: *"it is serving on port 51234, not
your configured 9388; `zettel serve --stop`, then start (or reinstall) to move
it."* Nothing kills anything.

**Path B — bind fails with EADDRINUSE.** Handshake `http://127.0.0.1:<port>`
directly (not only the note — the note may be gone while the host lives, e.g.
a wiped state dir):

- **A zettel server answers** → the adoption arm (§ 5). And because the
  completed handshake proves pid, epoch, protocol and port, the adopting
  invocation **heals an absent or disagreeing note** by writing those answered
  facts — this is "correcting a note", the same licence `replaceServer`
  already claims for provably-stale notes, and it is load-bearing:
  without it, an `ensureServer` spawn whose child adopted-and-exited would
  poll a noteless state dir for 20 s and time out on every verb. The healed
  note's pid+epoch are the live host's own, so that host's `releaseServer`
  still matches and releases it correctly. (`/.well-known/zettel` gains
  `startedAt` in § 7 so the healed note can carry the host's claim; where an
  older host omits it, the healing moment is written — a claimed timestamp,
  like every timestamp in this system.)
- **Anything else answers, or nothing does** → a genuine refusal, exit
  non-zero, naming all three coordinates: the port, who chose it
  (`serve.json`, the flag, or the default), and the doors out — *"something
  that is not a zettel server is using port 9388. Set another port in
  `<config>/serve.json`, or pass `--port 0` for a one-off ephemeral server."*
- A zettel server speaking another protocol refuses with the handshake's own
  mismatch message — the three handshake failures stay apart here as
  everywhere (ruled during implementation, 2026-08-30).

**Shared machines, named honestly.** Loopback port space is machine-global,
so on a multi-user machine the second person's `serve` meets the first
person's host at 9388. The security boundary does not move — loopback already
makes local users mutually reachable, which is the existing threat model —
but adoption must not silently open one person's browser on another person's
shelf. The design point of "one server per person" has always been a
one-person machine; on a shared one, each person sets a distinct port in
their own `serve.json`, and this limitation is stated in `serve --help`
rather than papered over with ownership heuristics.

## 4. What does *not* change

- **Loopback binding.** `127.0.0.1`, no flag to widen it. The old comment's
  security half survives verbatim (§ 8).
- **The discovery file and handshake.** Same file, same fields (plus the two
  optional additions in § 7), same referee role, same "every fact from the
  handshake, none from the note". `ensureServer`'s precedence chain
  (`--server` → `ZETTEL_SERVER` → note → spawn) is untouched.
- **`--stop`, `--status`, the stop route, note release semantics.** Unchanged
  (status gains one line, § 7).
- **The standing law.** The host never writes a record on its own. Always-on
  changes *when the host is alive*, not *what it may do*: presence is never
  recorded, reading never writes, and a host that runs for a month writes
  exactly as many transactions on its own initiative as one that runs for a
  minute — zero. Restated here so nobody reads "login item" as "background
  writer".

## 5. The adoption arm: `zettel serve` against a live host

Running `zettel serve` when the person's host is already up stops being a
dead end and becomes what the person almost certainly meant: **"put my zettel
in front of me."**

- The invocation does **not** start a second server (both § 3 paths end with
  its own listener closed or never bound), prints the standing receipt —
  the same bones as today's refusal, and the second-start gate keeps asserting
  it: *"a zettel server is already running at `http://127.0.0.1:9388` (pid
  4242), serving 12 documents."* — then **opens the browser on the live
  host's shelf URL and says so**, and **exits 0**.
- `--no-browser` (and `ZETTEL_NO_BROWSER`) suppresses the window, exactly as
  on a fresh start; the receipt then says so. Detached `ensureServer` spawns
  always pass `--no-browser`, so a lost spawn race stays invisible plumbing.
- **Exit 0 is load-bearing, not cosmetic.** The launchd unit (§ 6) keeps the
  host alive with `KeepAlive: {SuccessfulExit: false}` — restart on crash,
  stand down on clean exit. A login-item start that finds a live host (one an
  earlier verb spawned, say) adopts, exits 0, and launchd correctly stands
  down instead of entering a refusal-restart throttle loop. The old
  refuse-with-error behaviour would have made the login item fight every
  host it did not itself start.
- **Adoption's clean exit ends launchd's supervision, so the unit carries a
  heartbeat** (`StartInterval`, § 6). Without it, the common case degrades
  always-on: a verb's `ensureServer` spawns a host at 9:00, login at 9:30
  adopts and exits 0 — launchd's job ended *successfully*, and its KeepAlive
  watches only processes it is currently running — so when that adopted host
  dies at 14:00, nothing restarts it until the next login. "Always-on" would
  quietly mean "on until whichever host you happened to adopt dies," which on
  a machine where `ensureServer` spawns hosts routinely is most days. The
  heartbeat re-pokes the unit on an interval: a healthy tick adopts and exits
  in milliseconds as a **genuine no-op** (no browser — `--no-browser` is in
  the ProgramArguments — no note churn, nothing logged as trouble); a
  dead-host tick starts a fresh host. Both halves are gated (§ 10).

This is a behaviour change to a documented surface (an invocation that
errored now succeeds) — a **minor** version bump by the changelog's own test,
bundled with the rest of this slice (§ 10).

## 6. The login item: `zettel serve install` / `uninstall`

**A deliberate operator act, never a side effect.** Exactly two things write
or remove the plist: these two subcommands, run by a person. `ensureServer`
never installs; no verb installs as a bonus; the host never installs itself.

`zettel serve install` (macOS):

- Writes `~/Library/LaunchAgents/com.zettel.serve.plist`:
  - `Label`: `com.zettel.serve`.
  - `ProgramArguments`: the absolute argv `ensureServer` already uses to
    spawn a host — `process.execPath` + `spawnArgsFor(cliEntry())` +
    `serve --no-browser` — so there is **one story about how this package
    starts a copy of itself** (paths.ts's own rule), in both source and
    bundle mode.
  - `RunAtLoad: true` — the host is up after login.
  - `KeepAlive: {SuccessfulExit: false}` — a crash relaunches; a clean exit
    (an HTTP `--stop`, an adoption stand-down) stays down. `--stop` keeps
    meaning stop.
  - `StartInterval: 300` — the heartbeat that closes adoption's supervision
    hole (§ 5): KeepAlive only watches a process launchd itself is running,
    and an adoption tick's clean exit ends that job, so the death of an
    *adopted* host (one `ensureServer` spawned before login) would otherwise
    go uncaught until the next login. Every five minutes launchd re-runs the
    unit: live host → adopt, exit 0, milliseconds, no observable side effect;
    dead host → a fresh one, within the interval. Crashes of launchd's own
    host still restart instantly via KeepAlive; the interval is only the
    ceiling on recovering hosts launchd never owned.
  - `StandardOutPath`/`StandardErrorPath`: `$XDG_STATE_HOME/zettel/serve.log`
    (process facts belong in the state dir) — the first time a detached
    host's refusals are readable anywhere, which is worth having independent
    of launchd.
  - `EnvironmentVariables`: `XDG_CONFIG_HOME`/`XDG_STATE_HOME`/`XDG_DATA_HOME`
    stamped **only when set in the installing shell** — the login item serves
    the same config the installing operator was looking at, rather than
    silently switching to the defaults launchd's bare environment would give.
- Then `launchctl bootout gui/$UID/com.zettel.serve` (ignoring "not loaded")
  followed by `launchctl bootstrap gui/$UID <plist>` — the modern idiom, and
  the bootout-first makes **install idempotent and makes reinstall a
  restart** (§ 7 leans on this).
- Prints a receipt naming the plist path, the label, the port it will claim,
  and the log path.

`zettel serve uninstall`:

- `launchctl bootout gui/$UID/com.zettel.serve` (which also stops the unit's
  running host — the receipt says so), removes the plist. When nothing is
  installed: reports that and exits 0 — absence is an answer, not an error,
  same as `--status`.

Both subcommands take an injectable `launchctl` runner and LaunchAgents
directory so the gates (§ 10) can assert plist content and launchctl argv
without touching the developer's real launchd; the real-launchd pass belongs
to the acceptance runsheet (§ 11), in Julian's hands.

**systemd is the named follow-up, not this slice.** The Linux story is a
`--user` unit (`~/.config/systemd/user/zettel-serve.service`,
`Restart=on-failure`, `systemctl --user enable`) behind the same two
subcommands; it ships when a Linux machine actually runs a host, and
`install` on a non-macOS platform refuses today with a sentence saying
exactly that.

## 7. Upgrade posture: what a stale running host does — nothing, visibly

The binary-behind-checkout nag (`version.ts`) already tells a *CLI
invocation* it is stale. An always-on host adds the mirror-image question:
the binary under a *running host* moves (a reinstall, a checkout pull) and
the host keeps serving yesterday's build for weeks, because nothing restarts
it.

**Decision: the host never restarts itself.** A self-exiting host would drop
live SSE streams and held seats mid-edit on the schedule of a `git pull`, and
under `KeepAlive: {SuccessfulExit: false}` a clean self-exit would stay down
— self-restart is either disruptive or a lie. Staleness becomes *visible*
instead, and restart stays a deliberate act made cheap:

- `/.well-known/zettel` gains two fields: `build` (the `BUILD_SHA` +
  `PKG_VERSION` the host was started from — derived, so it cannot be
  forgotten) and `startedAt`. Both **optional in the handshake validator** —
  absence reads as "the host did not say", which is itself the signature of
  an older build, and no protocol bump is spent on additive fields.
- `zettel serve --status` prints the host's build beside its pid, and when
  the invoking CLI's own stamp names a different sha (compared only when both
  sides carry real shas — source-mode stamps are not comparable), one more
  line: *"the running host is build `6990951e`; this install is `33927200`.
  Restart it to serve the newer build: `zettel serve install` (installed
  hosts — reinstall is the restart) or `zettel serve --stop` and your next
  command starts a fresh one."*
- **Reinstall is the restart.** § 6's bootout-then-bootstrap means re-running
  `zettel serve install` after an upgrade bounces the unit *and* re-resolves
  the absolute node/entry paths in the plist — the same act that fixes a
  moved binary fixes a moved node (nvm upgrades change `process.execPath`),
  one remedy for the whole class. For hosts nobody installed, `--stop` +
  the next verb's spawn is the restart, as today.

## 8. The comment rewrite — recording the reconciliation

The serve-verb block comment (currently lines 36–49) is rewritten, not
deleted; the conviction was reasonable and is superseded by a ruling, which
is different from being wrong. Draft:

```
// ONE SERVER PER PERSON, STARTED ON PURPOSE -- by a hand at a terminal, or by
// the login item that a hand installed (`zettel serve install`). There is no
// second, private way to start one, because two ways to start a server is two
// answers to "is one already running".
//
// LOOPBACK IS THE ACCESS CONTROL, and it is the ONLY access control. `?as=<seat>`
// and `POST /seat/release` are unauthenticated SELF-CLAIMS -- anyone who can
// reach the port can hold any seat and drop anyone else's. Binding 127.0.0.1 is
// therefore not a default to be relaxed by a flag: it is the security boundary.
//
// THE PORT IS CONFIGURED, DEFAULT 9388 (serve.json; --port overrides; --port 0
// keeps the old "OS picks" behaviour for tests and deliberate second instances).
// Until 2026-08-30 this bound port 0 by conviction: "a fixed port is a costume;
// it collides and invites a second server." Half of that conviction stands --
// the DISCOVERY FILE, not the number, is still the referee, and no client ever
// assumes 9388 -- but the collision fear is answered in code (the single-
// instance check refuses/adopts with a sentence naming pid and port), and the
// front-door ruling (docs/records-and-repos.zettel, "rung zero") measured what
// ephemeral ports cost: no installable web app, and reader-local state (pane
// widths, the fold, read ledgers) fragmenting across dead origins on every
// restart. A stable origin is the ruling; the old comment was reasonable and is
// superseded, which is different from being wrong.
```

Also rewritten: the `index.ts` dispatch comment ("`zettel serve` takes NO
arguments — not a port, not a document"), which becomes false three times
over (`install`, `uninstall`, `--port`).

## 9. Surface summary

| Invocation | Behaviour |
| --- | --- |
| `zettel serve` | Claims the configured port (default 9388); against a live host, adopts: receipt + browser window + exit 0 |
| `zettel serve --port <n>` | One-run port override; `--port 0` = ephemeral (the old behaviour, now explicit) |
| `zettel serve install` | Writes + bootstraps the launchd login item; idempotent; reinstall = restart. macOS only this slice |
| `zettel serve uninstall` | Boots out + removes the login item; idempotent; absence reports and exits 0 |
| `zettel serve --status` | As today, plus the host's build/startedAt and the stale-host nag |
| `serve.json` | `{ "port": <n> }` in the config home; absent = 9388; strict at boot |

CLI: **minor** bump (new subcommands, new flag, a documented invocation whose
outcome changes), candidate 0.49.0, changelog entry in the same commit — per
the version-and-changelog law.

## 10. Gates

1. **Port stable across restarts, discovery agreeing.** Start (temp config +
   state dirs, fixed port) → note the origin → stop → start again → same
   origin, and the discovery file's port equals the bound port both times.
   Asserted on the *note read back*, not on what was requested.
2. **Second-start receipt.** With a live host: a second `cmdServe` on the
   same state dir starts no second server (no new listener, note unchanged —
   pid+epoch identical before/after), and the receipt names origin and pid.
   Both § 3 paths gated: claim-taken (distinct ports) and EADDRINUSE (same
   port), including the note-healing case (wipe the note, second start,
   assert the note is restored with the live host's pid+epoch).
3. **Adoption arm.** The second start's injected `openBrowser` receives the
   live host's shelf URL exactly once; with `noBrowser`, never; the verb
   resolves (exit 0 path) rather than throwing.
4. **Install/uninstall idempotent, plist asserted.** With injected
   LaunchAgents dir + launchctl runner: install writes the plist (content
   asserted — label, ProgramArguments incl. absolute entry, RunAtLoad,
   KeepAlive shape, StartInterval, log paths, XDG stamping present iff set in
   env) and issues bootout+bootstrap argv; install twice converges to the
   same plist; uninstall issues bootout + removes; uninstall twice reports
   and exits 0.
4a. **Adopted-host death is recovered by the heartbeat.** With the unit
   installed and a *non-launchd* host live (spawned the way `ensureServer`
   spawns), kill that host and assert a heartbeat tick restores service —
   simulated at the verb level (a fresh `serve` invocation with the unit's
   exact argv starts a host where the dead one stood), with the real
   five-minute wall-clock pass living in the runsheet (§ 11), not in CI.
4b. **The healthy tick is a genuine no-op.** A `serve` invocation with the
   unit's argv against a live host: exits 0, opens no browser, leaves the
   note byte-identical (pid+epoch unchanged), and logs nothing above its
   adoption receipt — a five-minute heartbeat must never become five-minute
   noise.
5. **Reader-local state survives a restart** — the motivating claim, gated:
   a Playwright test (newsprint e2e harness) against a fixed-port host writes
   a localStorage key at the origin, restarts the host (same config/state),
   reloads, and asserts the same origin still holds the key.
6. **serve.json refusals.** Malformed file, non-integer port, out-of-range
   port: each refuses at boot naming the file; "Nothing was started."

Every gate proven red-first per house practice; gate 2's receipt is asserted
against the sentence the code prints, with the mechanism grep the
prose-claims rule demands.

## 11. Acceptance runsheet — survives logout and login (Julian's hands)

Handed over, never declared held by an agent:

1. Reinstall the CLI (the current install is 53 commits behind), then
   `zettel serve install` — receipt names the plist, port 9388, and the log
   path.
2. `zettel serve --status` — host up at `http://127.0.0.1:9388`, build stamp
   matches the fresh install.
3. Open the shelf, drag a pane width / fold something / read something.
4. Log out of macOS; log back in. **No terminal.**
5. `zettel serve --status` — same origin, fresh pid, `startedAt` after the
   login.
6. Reopen `http://127.0.0.1:9388` — pane widths, fold, and read ledger as
   left in step 3.
7. `zettel serve` in a terminal — adoption receipt, browser opens, exit 0.
8. The heartbeat, on the wall clock: `kill <pid>` from step 5's status (the
   one deliberate exception to signals-only-what-you-spawned — it is your
   host, under your login, for this test), wait out one `StartInterval`, and
   `--status` shows a fresh pid at the same origin with no hand on a
   terminal.
9. Optional teardown check: `zettel serve uninstall`, log out/in, `--status`
   reports no server.

The always-on card is marked held only when this sheet has run under
Julian's login, not before.

## 12. Out of scope, named

- **The web-app manifest and shells** — the front-door card's own slice,
  immediately after this one; rung zero is its dependency, not its home.
- **systemd** — named follow-up (§ 6), refused with a sentence until then.
- **Sync, identity, dispatch, the runner** — untouched. Rows 87–90 (open
  Kasten follow-ups) do not intersect this slice: none touches binding,
  discovery, or lifecycle.
- **Widening the bind address** — refused on principle, not deferred (§ 4).
- **Presence, or any host-initiated write** — the standing law (§ 4) is
  restated, not revisited.
