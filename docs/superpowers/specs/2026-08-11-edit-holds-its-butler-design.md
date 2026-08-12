# `zettel edit` holds its own butler

**Date:** 2026-08-11
**Status:** accepted
**Scope:** `tools/zettel-cli` (`edit.ts` plus one new module). **No butler-side changes.** No model changes.
**Board row:** 39, claimed `cc/edit-holds-its-butler`.
**Parent:** [Butler idle-exit](2026-08-11-butler-idle-exit-design.md) (row 38) — this defect is that
slice's own creation, found by its whole-branch review.

## Problem

`liveButlerLock` (`tools/zettel-cli/src/edit.ts:136`) is a **PID-only** liveness check. On a hit,
`edit` never spawns — and then seconds pass before anything opens an SSE connection: the newsprint
surface is spawned, esbuild bundles the browser surface, a browser launches, the page loads, and
only then does a client reach the butler.

Row 38 gave a butler a shelf life. A live PID used to mean a durable butler; now it means a butler
that may be part-way through a 120-second countdown that nothing in this invocation has reset.

Reproduced with `--idle-exit 3`: reuse decided at t=2.6s, port dead 1.5s later, butler exit 0.
`edit` prints `(reusing running butler, pid N)` and a URL, the page never connects, and recovery is
Ctrl+C and rerun. Exposure is roughly Δ/120 of reruns, where Δ is the seconds between the lock read
and the first client — a few percent, and unpinned by any test.

**It is also the one absence in this family with no message.** The exiting butler's stderr is
relayed to its ORIGINAL spawner (`edit.ts:96`), not to the invocation that just decided to reuse it.
The reusing invocation reports success and then goes quiet.

## Root cause: the decision and the claim are two separate acts

`edit` decides *which butler it will use* at one instant, and something else establishes *a reason
for that butler to keep existing* at a later instant. Between those two instants there is a window,
and the window is where the defect lives. Any fix that keeps the two acts separate can only make the
window smaller.

## The design, in one sentence

**The reuse decision becomes the connection.**

This is the unconstructibility idiom applied to a race — not narrowed, not probed, **removed**,
because the window between choosing and holding no longer exists as a place. `edit` learns which
butler it is using by successfully holding a client against it; there is no earlier moment at which
it could have "decided" and no later moment at which the holding begins.

## Two designs rejected, and why

**A liveness probe before reuse** (TCP connect, or `GET /roster`, then proceed as today) narrows the
window from seconds to milliseconds and does not close it: the butler can still exit between the
probe and the browser's first connect. Worse than the smaller number suggests — **a narrowed race is
a race you stop being able to reproduce, which is worse than one you can.** The reproduction above
is the most valuable thing this row owns; a fix whose success criterion is "we could no longer
trigger it" spends that asset and returns a maybe.

**Butler-side: don't arm the countdown until a first client has ever connected.** Tempting, and it
resurrects the exact leak row 38 removed. The 35 orphaned butlers were `newsprint-edit-*` temp
records from `--no-browser` runs — butlers nothing ever connected to, which is precisely the set a
never-armed-until-first-client rule would exempt forever. It is also only a partial fix: a butler
whose last reader has left, reused mid-countdown, still dies.

## Design

### 1. `tools/zettel-cli/src/butler-hold.ts` — the hold

One job: hold a client against a butler, and report when it goes away.

```ts
export interface Held {
  /** Close the connection. Idempotent. */
  readonly release: () => void;
  /** Fires at most once, if the stream ends before release() was called. */
  readonly onLost: (cb: (reason: string) => void) => void;
}
export type Hold =
  | { readonly ok: true; readonly held: Held }
  | { readonly ok: false; readonly reason: string };

/** `timeoutMs` defaults to HOLD_TIMEOUT_MS; it is a parameter so G-5 can drive it, not sleep it. */
export const holdButler = (butlerUrl: string, timeoutMs?: number): Promise<Hold>;
```

Three properties carry the design, and each is a decision rather than an implementation detail:

**Seatless.** The request is `GET /events` with **no `as=` parameter**. `handleEvents` passes
`claimsSeat ? as : null` to `registerClient` (`tools/butler/src/server.ts:328`), so a seatless
connection counts toward the client set that gates idle-exit while taking no roster seat. That is
what keeps `zettel watch`'s dispatch rule intact: the rule routes on the presence roster, so a seat
held by something that will never read is a black hole that reports success (CLAUDE.md; measured
cost 11m08s on 2026-07-26). `edit`'s hold must never become a presence. The seat in `edit`'s URL
belongs to the browser page, and continues to.

**`ok` is a receipt of being counted, not of being connected.** The promise resolves `ok` on the
`hello` **frame**, not on TCP connect and not on response headers alone. Butler writes `writeHead` →
`hello` → `": connected"` → `registerClient` in one synchronous block with no `await` between, so
receiving `hello` proves `registerClient` has run and the idle countdown has been re-assessed. A TCP
connect proves only that a socket exists — which, per `edit.test.ts`'s own note on `isListening`, is
a question with known blind spots.

**The socket is `unref`'d** — and it is worth being exact about what that does and does not buy,
because the obvious claim is wrong. It does **not** make G-2 true: G-2 SIGKILLs `edit`, and the OS
closes the process's descriptors whether or not anything was `unref`'d, so the countdown would
resume either way. What `unref` removes is a different failure: the hold can never be the reason
`edit` is still alive **after its children have exited normally**, so a forgotten `release()` cannot
hang the CLI in the foreground and strand a butler behind it. That is a hang this module would
otherwise have introduced, and it gets its own gate (see G-5's driver) rather than borrowing G-2's.

Row 38's property survives SIGKILL for the plainer reason: an uncatchable signal still closes
sockets, butler sees the close, `clientsChanged(0)` fires, and the countdown resumes. **G-2 is
therefore a property gate, not a code-branch gate** — no mutation of this codebase reds it, because
what it asserts is butler's behaviour composed with the OS's. It is proved able to fail by injecting
a fault into its *fixture* instead; the plan spells out how.

**The wait for `hello` is bounded.** A butler that accepts the TCP connection and then never speaks
— wedged mid-startup, or serving something that is not a butler on that port — must not convert this
row's silent-death-in-seconds into a silent hang forever. `holdButler` gives up after
`HOLD_TIMEOUT_MS` (5s) and returns `{ok: false, reason: "no hello frame within 5s"}`, which flows
into the same branch as a refused connection. A fix that replaces one absence with another is not a
fix.

**Why 5s is justified rather than picked.** `hello` is written synchronously with registration;
healthy latency is the local round-trip. 5s is margin over a mechanism-bounded quantity — three
orders of magnitude — not a tuning guess about a variable load, and the injectable timeout makes the
default a backstop, not a knob. This is a receipt by construction, and it is stronger than a bench
number because it cannot drift with the machine that ran it. The one case the timeout actually
serves — a process wedged mid-startup, or a non-butler squatting the port — routes into the live-pid
refusal, whose "wait for it to finish starting and try again" clause covers the honest half of that
ambiguity.

### 2. The branch after a failed hold, extracted as a pure function

```ts
export type ReuseOutcome =
  | { readonly kind: "spawn"; readonly note: string }
  | { readonly kind: "refuse"; readonly message: string };

export const decideAfterFailedHold = (
  docDir: string,
  lock: ButlerLockInfo,          // what liveButlerLock returned before we tried
  reread: ButlerLockInfo | null, // what it returns now
  reason: string,                // why the hold failed
): ReuseOutcome;
```

- **`reread === null` (the pid is dead) → `spawn`.** The butler exited in the gap. This is the row's
  own race, and it self-heals: the lock is stale or already released, `claimButlerLock` reclaims it,
  and `edit` starts its own butler after saying so.
- **`reread !== null` (the pid is alive) → `refuse`.** Something claims this record and is not
  accepting connections — a butler mid-startup (the lock is written *before* the socket binds; see
  `index.ts:65` vs `:142`), or one that is wedged. Refuse in one line naming pid, port and the
  connect error, and start nothing.

**The dead-pid branch is narrow, deliberately documented as such.** A cleanly idle-exiting butler
releases its own lock on the way out (`process.on("exit", () => claim.release())`), so `liveButlerLock`
would have returned `null` and there would have been no reuse decision at all. The branch is
reachable only when the exit lands *between* our lock read and our hold — which is exactly the race
this spec exists to close, and exactly why it needs a named outcome rather than a fallthrough.

The judgment is extracted from the I/O so the judgment can be gated: G-4 drives both its arms with
no process and no timing.

### 3. `cmdEdit` sequencing

Both paths end in a hold. **One rule: the butler `zettel edit` is using stays alive for the life of
the invocation** — there is no second case to remember, and no reader has to work out which lifetime
regime a given butler is under.

*Reused:* `liveButlerLock` → `holdButler("http://127.0.0.1:" + reused.port)` → on `ok`, proceed with the existing
`ReusedButler` shape; on failure, `decideAfterFailedHold`, then either fall through to spawn or
throw the refusal.

*Spawned:* spawn as today → `serving` resolves with the child's own bound port → `holdButler` on it.
A failure here is fatal and goes through the existing "nothing was opened" cleanup: we started this
process a moment ago and it will not talk to us.

Then, on both paths: register `onLost`, and add `release()` to the existing SIGINT/SIGTERM `kill`
handler. `release()` on a reused butler closes *our* client and nothing else — it remains the case
that this invocation never stops a butler it did not start.

### 4. Error handling — four messages where there are currently zero

| When | Where | What it says |
|---|---|---|
| Locked butler exited in the gap | stderr, then spawn | the lock named pid N on port P; it had exited before this invocation could connect; starting a fresh one |
| A live pid not accepting | throw, nothing started | a butler (pid N) claims this record on port P but is not accepting connections (reason); stop it, or wait for it to finish starting and try again |
| Hold on a just-spawned butler fails | throw, children killed | the existing "Nothing was opened" refusal, extended to this cause |
| The butler vanished mid-invocation | stderr, `edit` keeps running | the butler on port P is gone (reason); the surface is still up but cannot reach the record; the record itself is safe on disk at `<docDir>`; Ctrl+C and rerun |

On the fourth: `edit` deliberately does **not** exit. Tearing down the surface port under an open
browser tab is a larger act than the one that provoked it, and the human's Ctrl+C is one keystroke
away. Reconnect-and-respawn is rejected outright — it fights the human who just killed the butler
deliberately, and puts a respawn decision behind a timer nobody watches.

### The temporal law (Julian, 2026-08-12)

**Before anything is opened, absence refuses. After something is opened, absence says so loudly and
takes the smaller act.**

One family, two tenses. The flip condition is *has anything been opened yet* — the same fact
`edit.ts`'s existing "Nothing was opened" cleanup already keys on, which is why obeying this law is a
consultation of a flag rather than a second posture.

The law was extracted after the Task 3 review found the fourth message's posture applied at the
wrong tense. The hold's `onLost` **replays** a loss that landed before registration (correct, and
required by an earlier fix round), and `cmdEdit` registers `onLost` only after both children are up
— so a butler killed during the esbuild bundle produced this sequence: stderr says "the butler on
:4321 is gone … Ctrl+C and rerun", and then the code prints the success banner and opens a browser
onto a surface wired to that dead butler. **The terminal's last words were a URL it had already
declared dead.** That is not a softer instance of this row's defect; it is the defect with a signed
confession attached, relocated thirty lines downstream of the fix.

The "keep running" ruling does not merely fail to cover that case — it **inverts** there. It weighed
tearing down an open tab against the provocation, and that weighing only exists because something is
open. Before the banner the ledger is empty, so refusing costs nothing.

**Therefore:** if a loss has landed at any point before the banner, `edit` prints the loss, prints
**no** success banner, opens **no** browser, kills the surface, and exits non-zero. Gated — see G-6.

### The pattern this exposed, named so it can be checked for

**A fix that closes a window can reopen it downstream of its own success path.** The check is
mechanical: re-run the row's founding reproduction against every point where the fixed code declares
victory. Applied here, that means replaying G-1's repro at each seam where `edit` prints something
hopeful — not only at the seam the fix was written for.

**A pre-existing silence, fixed here and counted.** `edit.ts:103` reports a child exit only when the
code is non-zero, and an idle-exit is `exit 0` — so today a *spawned* butler idle-exiting under a
running `edit` prints nothing at all, on the same terminal that is still showing its URL. The fourth
message covers both paths and closes that silence too. It is [ADR
021](../../decisions/021-silence-at-a-boundary.md) discharge riding along at zero marginal cost, and
it is named here so it is counted rather than absorbed.

## Gates

Five. **G-2 and G-3 exist to stop the fix from passing for the wrong reason** — one asks whether the
butler still dies when it should, the other whether the hold stayed anonymous.

**G-1 — the row's repro, red-first.** Hand-started butler with `--idle-exit 2` on a temp record;
`zettel edit --no-browser` against it; at 3× the idle window assert the butler is still alive *and*
that `edit` printed `reusing running butler`. Without the hold this is red at ~2s. Mirrors the
existing `a resident zettel watch --butler keeps a butler alive past its idle window`
(`edit.test.ts:497`), which is the same gate for the same mechanism from the other client.

**G-2 — the fix is not a leak, and the butler dies for the right reason.** `kill -9` the `edit`
process (call that instant t0 — the socket drops with it); the butler's countdown resumes and it
exits 0. **The exit must land no earlier than a full idle window after t0.** Without that clause the
gate goes green if killing `edit` somehow crashes the butler instantly — a different defect wearing
this gate's colour. The assertion is therefore two-sided: not still alive at t0 + window + margin,
and not dead before t0 + window.

**G-3 — the hold takes no seat.** With `edit` running and holding, `/roster` lists nothing for
`edit` itself. **With a positive control in the same fixture**: a second connection that *does* pass
`?as=` appears in that same roster read. Without the control the gate is structurally blind — an
empty roster is what a broken roster endpoint returns too, and a gate that cannot tell "nobody
claimed a seat" from "this API shows nothing" is asserting nothing. It pins the CLAUDE.md presence
constraint against a future refactor that "helpfully" adds `?as=` to the hold.

**G-4 — `decideAfterFailedHold`'s arms, as a unit.** Dead-pid → spawn with a note naming pid and
port; live-pid → refuse naming pid, port and reason; and the refusal message never leaks a raw
exception shape. No processes, no timing, no sleeps.

**G-5 — a lost hold reports itself, a mute butler is not a hang, and the hold does not hang the
CLI.** The third clause is the `unref` gate: a driver process that takes a hold and then simply
returns must exit on its own. If the socket were ref'd it would never exit, so "this process exited
by itself" *is* the assertion. Against an in-process stub
HTTP server: (a) serve an SSE stream and then close it — `onLost` fires exactly **once** with a
reason, and does not fire after `release()`; (b) accept the connection and never write a byte —
`holdButler` resolves `{ok: false}` within the timeout budget rather than hanging, with the reason
naming the missing `hello`. The stub's timeout budget is injected, not slept through.

> **G-5's plumbing note, cited both ways.** The stub must be driven with async `spawn`, never
> `execFileSync`/`spawnSync`: a synchronous child spawn parks the parent's event loop — the loop
> hosting the stub — for the child's entire lifetime, so the stub never receives the request and the
> symptom is a clean, lying timeout while raw TCP still "connects". This is not a hypothesis. It was
> **observed** during row 38, deterministically, 3/3, in `tools/zettel-cli/test/roster-absence.test.ts`,
> and switching that one spawn to async `spawn` fixed it outright — see
> [`docs/cli-roster-flake-finding.md`](../../cli-roster-flake-finding.md) § Addendum, 2026-08-11.
> Note what that addendum actually settles, because the two halves are easy to merge by mistake: the
> mechanism is **confirmed**, and it is **refuted as the cause of that file's flake** (whose harness
> already uses `execFileAsync`; the real cause there is a `Date.now() - started < 750` wall-clock
> assertion losing under load, 8/8 on both arms under 40 busy loops on 16 cores). G-5 therefore
> designs around a known mechanism rather than confirming one. If it recurs here anyway, that is a
> **second independent instance** worth appending to the finding — not a graduation, which already
> happened.

**G-6 — a loss during startup refuses, and opens nothing.** Kill the reused butler inside the window
between a successful hold and the success banner. `edit` must exit **non-zero**, print **no** success
banner, spawn **no** opener, and name the loss on stderr with the rerun instruction. Red-first
against the pre-ruling ordering, which prints the banner today. This is G-1's founding repro replayed
at the next seam where the fixed code declares victory — the named pattern above, made executable.

## Out of scope, stated

- **Butler-side changes of any kind.** The defect and the fix are both client-side. `idle.ts`,
  `clients.ts` and `handleEvents` are read, not edited.
- **`handleEvents`'s 18 positional parameters** (`tools/butler/src/server.ts:294`), where
  transposing two same-typed positionals fails silently. Named by row 39 as "smaller and not this
  row's subject", and it stays that way: this slice does not touch that file, and folding in a large
  mechanical signature change would make the whole-branch review read two unrelated things. It wants
  its own row.
- **Reconnect / respawn on a lost hold.** Rejected above, on its merits.
- **Row 37 follow-up (c)'s deterministic butler stub.** G-5's stub may turn out reusable for it.
  That is a note, not a dependency, and this spec promises nothing about it.

## Acceptance

The reproduction from the row, re-run: butler by hand with a short `--idle-exit`, `zettel edit`
against the same record, and the page loads and stays connected — no Ctrl+C, no rerun. Plus G-1
through G-5 green, with G-1 and G-2 each demonstrated red before the fix and each shown to fail for
the reason it names.

## Follow-ups (2026-08-12)

Recorded by Task 5's verification pass. None of these block this slice; none were fixed here.

- **`handleEvents`'s 18 positional parameters** (`tools/butler/src/server.ts:294`), where
  transposing two same-typed positionals fails silently. Untouched by this slice — `idle.ts`,
  `clients.ts` and `handleEvents` were read, never edited, per this spec's "Out of scope" section.
  Pre-existing, and named again here so it is not lost between the spec's own out-of-scope note
  and whatever picks it up. Wants its own row.

- **Whether `test/butler-hold.test.ts`'s in-process stub HTTP server is reusable for row 37
  follow-up (c)** — `watch --next --json`'s `reply` field has no butler-free door to test through
  today. A note, not a promise: the stub (async `spawn`-driven, never `execFileSync`/`spawnSync`,
  per G-5's plumbing note) proved itself against a real SSE `/events` stream in this slice, which
  is adjacent to but not the same surface `--next --json`'s reply path would need. Whoever picks
  up row 37 (c) should look at it before building a new stub from scratch, not assume it fits
  unexamined.

- **A second, previously unreported test flake, observed but not chased to ground.**
  `help-examples.test.ts`'s `"example: zettel edit brings up butler + surface, and SIGINT stops
  both"` — a file this slice does not modify, but one that exercises `edit.ts`'s SIGINT/kill path,
  which this slice does modify (`held.release()` was added to the shared `kill()` handler this
  test's teardown drives). Task 5's two-arm verification (branch vs. a clean `main`-ancestor
  worktree, on a machine sustaining a load average of 10–19 with 55–60 concurrent unrelated `node`
  processes throughout) observed this test fail twice in seven branch runs (once in a five-run
  full-suite sample, once in a two-run isolated sample) and zero times in six comparable
  merge-base runs (five full-suite, one isolated). That is not enough runs to call it a regression
  — Fisher's exact test on 2/7 vs. 0/6 does not clear significance — and it is also not enough to
  call it pre-existing-and-unrelated the way `reply-mentions.test.ts`'s flake was independently
  confirmed to be (1/5 on a clean merge-base, 3/5 on the branch, present on both arms). Unlike that
  confirmed case, this one was never observed on the merge-base arm at all in this sampling. It is
  recorded here rather than either dismissed or treated as proven: G-2 and G-6 already gate the
  same SIGINT-then-kill mechanics this example exercises, from the unit level, with a two-sided
  timing assertion and fault-injection proof each — so if this is real, it is very likely a timing
  margin issue in `help-examples.test.ts`'s own 10s port-release window under heavy machine load,
  not a new defect in `edit.ts`'s shutdown logic. Worth a few more runs on a quieter machine before
  ruling either way; not investigated further here because doing so would mean fixing or
  dismissing a finding rather than reporting it, and Task 5's brief is verification only.
