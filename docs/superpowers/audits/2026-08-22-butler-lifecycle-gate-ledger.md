# G-1–G-7 Ledger — Retiring the Per-Document Butler Lifecycle (Row 73)

Every temporal-law gate from row 39's incident suite (`docs/superpowers/specs/2026-08-11-edit-holds-its-butler-design.md`, board row 39's landing report), sorted into **dies with the code** (the defect is unconstructible once the mechanism is removed — argued, not asserted) or **ports to the successor** (a named gate against `serveRoots` exists and was read, not inferred from its filename). Prior disposition recorded by the translation slice: *"G-1 dies, G-2 inverts, G-6 needs a new seam, G-7 translates"* (`docs/superpowers/plans/2026-08-13-one-window-test-translation.md:186`). This ledger re-verifies that record against the current tree, 2026-08-22.

## Verification method

- The three gate files were run green before anything moved (counts in §Verification below).
- Each claimed translation was **read at assertion level** — what the test measures, not what its name says. Findings inline per gate.

## The seven gates

| Gate | Original claim (row 39) | Disposition |
|---|---|---|
| G-1 | edit's hold keeps a reused butler alive past its idle window | **Dies.** Three mechanisms removed together: the hold (`tools/zettel-cli/src/butler-hold.ts` — zero production importers at retirement time), the PID-lock reuse decision (`tools/butler/src/lock.ts`; `liveButlerLock` had no production caller left), and the per-document idle countdown that `edit` had to outlive (`zettel serve` passes no `idleExit` — the shared server has no countdown; `serve-verb.ts` never sets it). The reuse decision IS `ensureServer`'s handshake now: `edit` learns which server it has by asking it, not by reading a lock file. The residual window — a server dying between handshake and open — is exactly G-6's translated gate. Defect unconstructible: there is no per-document process whose idle-exit a reused `edit` could race. |
| G-2 | killing `zettel edit` hands the butler back its countdown | **Inverted, rewritten from scratch** (its own header says so — the 38-stale-butlers incident "cannot recur in this shape, structurally rather than carefully"): `edit.test.ts` "killing zettel edit in flight leaves the server serving — same process, same epoch". Read at assertion level: SIGINT lands **in flight** (a pausing front parks `edit` inside its own last check, so the kill is never against a finished process), and survival is asserted as same **pid AND epoch** plus the document still served — not merely a live port that a restart could satisfy. |
| G-3 | edit's hold takes no roster seat | **Ports (translated to an absence gate):** `edit.test.ts` "zettel edit claims no seat — it never asks for one, and the roster is empty afterwards". Read at assertion level: two observables because one is blind — the COMPLETE request log through a recording front (only `/.well-known/zettel` and `/<name>/` allowed; a transient seat taken-and-dropped cannot hide from this, and the comment records a mutation that hid from the roster half alone), plus the empty roster with a seated positive control (`probe/seat`) proving the roster read can see seats at all. |
| G-4 | `decideAfterFailedHold`'s two arms: dead-pid reread → spawn naming pid+port; live-pid reread → refuse naming pid+port+reason; neither leaks a raw exception shape | **Dies with the module** (`butler-hold.ts:199`; its 4 gates in `butler-hold.test.ts:209-253` die with it). The successor's spawn/refuse decision is `ensureServer`, and its arms are gated in `ensure-server.test.ts`: a STALE discovery note falls through to spawn (`:235`), an ABSENT one likewise (`:221`), a dead `--server`/`ZETTEL_SERVER` refuses rather than falling through (`:133`, `:154`), a version-mismatched server refuses naming both protocols (`:173`), precedence is `--server` → `ZETTEL_SERVER` → discovery (`:192`), and `'how'` names the route actually taken for all four routes (`:273`). The no-raw-stack clause survives as `:306`'s refusal shape (names what was waited for and how long). |
| G-5 | the hold's I/O: a lost hold reports itself exactly once; a mute butler resolves `{ok:false}` within its timeout budget; the `unref`'d socket cannot hang the CLI | **Dies with the hold socket** — no hold exists to lose, time out, or unref; the 8 hold gates in `butler-hold.test.ts` and the `hold-unref-driver.ts` spawned driver die with the module. The one claim that outlives the socket — a mute/absent server cannot hang the CLI — ports to `ensure-server.test.ts:306` ("when nothing appears in time, the refusal names what was waited for and how long": bounded wait, named refusal). |
| G-6 | a reused butler that dies between the handshake and the banner refuses loudly — non-zero exit, no banner, no opener | **Ports (claim survives its mechanism — the "new seam" the translation slice named):** `edit.test.ts` "a server that goes away between the handshake and the open refuses, and opens NOTHING". Read at assertion level: the window is held open **by construction** (the injected `ensure` stops the server after a successful handshake); the fixture is proved first by a control run that DOES open; the refusal must name the record; zero banner lines; and the opener log is byte-compared before/after so "nothing opened" is measured, not inferred from exit status. |
| G-7 | a SIGINT during `edit`'s startup kills BOTH spawned children | **Ports (translated to a count):** `edit.test.ts` "a SIGINT during zettel edit's startup leaves no extra process behind". Read at assertion level: the old claim's subject (two children to kill) is gone — `edit` spawns no surface, and the one thing it may start is detached ON PURPOSE and meant to survive. So the gate counts `edit`'s own process group via `pgrep -g` (empty after SIGINT — anything spawned without deliberate detach would still be in it) and admits AT MOST ONE server, identified by the discovery note's pid, never "whatever is on a port". |

## Non-G test surfaces, sorted the same way

**Dies wholesale (subject is the old lifecycle itself):**

| File | Tests | Subject that becomes unconstructible |
|---|---|---|
| `tools/butler/test/lock.test.ts` | 9 | the lock primitive (`claimButlerLock`/`readButlerLock`/`liveButlerLock`/`butlerLockPath`) |
| `tools/butler/test/single-instance.test.ts` | 3 | two launchers racing one document's lock, end-to-end through `src/index.ts` |
| `tools/butler/test/name-prefix.test.ts` | 6 | the single-name `/<name>` router — the exact "transitional duplication" `serve.ts` named; the successor split (longest-first against the shelf) is gated by `many-documents.test.ts` (13) |
| `tools/zettel-cli/test/butler-hold.test.ts` | 12 | the hold protocol + `decideAfterFailedHold` (G-4/G-5 rows above) |
| `tools/zettel-cli/test/hold-unref-driver.ts` | (driver) | the unref proof's spawned half |
| `tools/butler/test/idle-exit.test.ts`, launcher half | 3 | `--idle-exit` argv parsing, exit-0-with-reason, and lock-release-on-exit of `src/index.ts`'s startup sequence |

**Ports (subject survives; `createButler` was only its harness):**

| File | Tests | Ported onto |
|---|---|---|
| `tools/butler/test/butler.test.ts` | 34 | `serveOne` (serveRoots over a one-record root; the base-less-record 404 now comes from the shelf never naming the dir — same status, new reason, comment updated) |
| `tools/butler/test/parks.test.ts` | 15 | `serveOne` (incl. the `idleExit` arming case) |
| `tools/butler/test/roster.test.ts` | 13 | `serveOne` |
| `tools/butler/test/seat-grammar.test.ts` | 5 | `serveOne` |
| `tools/butler/test/branch-routing.test.ts` | 6 | `serveOne` |
| `tools/butler/test/idle-exit.test.ts`, countdown half | 9 | `serverFor(dir, { idleExit })` — `serveRoots` arms the same `idleWatch` (8 idleWatch unit gates also stay) |
| `tools/zettel-cli/test/watch-resume.test.ts` / `watch-leave` / `watch-butler-restart` | 4+2+1 | `serveOne` as the watch transport (restart case re-listens on the recorded port) |
| `tools/collab-proto/test/gates.test.ts` | 3 | `serveOne` |
| `tools/newsprint/e2e/surface.e2e.ts` `reviveAt` | 1 gate's helper | `revive-roots.ts` — serveRoots on the SAME chosen port (a thing `zettel serve` deliberately cannot do), because the gate's subject is the PAGE's recovery to a new process at the old address |

**New:** `tools/butler/test/retired-lifecycle.test.ts` (4) — the structural gate: no launcher/lock file, no `createButler` in `server.ts`, no butler `bin`/`start`, no CLI bundle/entry/hold. Written and run RED against the pre-deletion tree; green only once the deletion lands.

## Findings frozen, not fixed (per the wave's standing law)

- **`ServeOptions.idleExit` has no production caller after this slice.** `zettel serve` never passes it; only the ported countdown gates arm it. Candidate for a future retirement row — not this one, because removing an option of the SUCCESSOR is a second decision, not part of retiring the predecessor.

## Discovered during the ports (recorded, not papered over)

- **The OPTIONS-preflight claim died with `createButler`.** Its 204 answer was `createButler`'s own top-router special case (`server.ts:1213`, now gone); `serveRoots` never had one, and no browser ever issues the preflight — the one cross-origin consumer (the collab-proto playground) sends CORS-simple requests only (string-body POST, no custom headers). The response-CORS-headers half of the claim survives via shared `createRecord` and stays gated in `butler.test.ts` ("responses carry permissive CORS").
- **A decorative assertion, live since birth:** the launcher gate "a spawned butler with --idle-exit exits 0…" asserted `assert.match(stderr, /idle/i)` — satisfied for its whole life by the FIXTURE PATH (`butler-idle-…`) interpolated into the exit message, never by the message's why-clause. Exposed by the fixture rename; fixed to match the real clause (`/nobody has been connected/`) for its remaining life on this branch, then deleted with the launcher.
- **Left standing on purpose:** `tools/newsprint/e2e/changes-pane.e2e.ts:194` names `tools/butler/src/index.ts` inside a past-tense incident narrative ("back when there were two of them"); history may name the dead, and rewording it would falsify a measurement report.

## Verification (measured, worktree `.worktrees/retire-butler-lifecycle`)

Baselines at merge base `ee15080e`: butler **177/177**, zettel-cli **1085/1085**, collab-proto **162/162**, newsprint `surface.e2e.ts` **9/9**. (Newsprint must be run from the repo root — `--project=newsprint` resolves only against the root `playwright.config.ts`; from `tools/newsprint` playwright finds no config and collects ZERO tests while exiting 0.)

After the retirement:

- butler: **160/160** = 177 − 9 (`lock.test.ts`) − 3 (`single-instance.test.ts`) − 6 (`name-prefix.test.ts`) − 3 (idle-exit launcher half) + 4 (`retired-lifecycle.test.ts`, run RED first: all four arms failed against the pre-deletion tree, each naming the artifact it found).
- zettel-cli: **1073/1073** = 1085 − 12 (`butler-hold.test.ts`); `paths.test.ts` kept all 5 tests with the `butlerEntry` assertions replaced by `linksSweeperEntry` in the cwd pin. CLI is 0.38.0 with a changelog entry (minor: the tarball loses `dist/butler.js`, a shipped entrypoint).
- collab-proto: **162/162**, unchanged.
- newsprint `surface.e2e.ts`: **9/9**, revival gates healing through `revive-roots.ts`.
- typecheck: butler and zettel-cli `tsc --noEmit` both clean, run per package with real exit codes (not through a pipe).
