# Butler idle-exit

**Date:** 2026-08-11
**Status:** accepted
**Scope:** `tools/butler`, `tools/zettel-cli` (spawn site + absence reporting). No model changes.

## Problem

On 2026-08-11 this machine had **38 butler processes** running. **35 were serving
directories that no longer existed.** The oldest had been up twelve days. Every
one was orphaned (`ppid 1`), and every one had been *spawned* — temp records
named `newsprint-edit-*`, from `zettel edit` runs and edit tests, mostly under
agent worktrees. The single butler that deserved to be alive was the one started
by hand: `docs/margin.zettel` on port 4321, with a living parent.

They cost ports and memory, and they make `lsof` unreadable. Nothing was
corrupted — this is a hygiene defect, not a correctness one.

## Root cause: nothing owns the lifetime

Two facts compose into a permanent leak.

**The parent only handles polite deaths.** `edit.ts` installs `SIGINT` and
`SIGTERM` handlers that kill both children. Ctrl+C works and is tested. But
**SIGKILL can never be caught**, and an agent harness tearing down a session does
not send SIGTERM first. Any impolite death skips the handler and both children
reparent to init, forever. Adding `SIGHUP` would not fix this; no enumeration of
signals can, because the uncatchable one is in the set.

**Reuse makes "orphan" and "shared" indistinguishable.** `edit.ts` says it
outright:

> A reused butler is deliberately excluded: it outlives this `zettel edit` … its
> lifetime belongs to whoever started it.

That is coherent until whoever started it dies without cleaning up. Then the
lifetime belongs to nobody, and no observer can distinguish that butler from a
legitimately shared one. Which is why they accumulated for twelve days: by the
current model, nothing was wrong.

**The lock layer is not implicated and needs no change.** `lock.ts` already
detects a dead holder with `process.kill(pid, 0)` and reclaims stale locks
silently. Stale locks self-heal. The defect is purely process lifetime.

## Two designs rejected, and why

**A parent tether** (child exits on stdin EOF, or polls `ppid`) is the reflex
fix, and it is wrong here: **the parent was never the client.** If nobody is
connected it does not matter whether the parent lives; if someone is connected it
does not matter that the parent died. Worse, a tether actively regresses reuse —
a butler tethered to A and reused by B dies when A dies, breaking B. Idle alone
covers every case a tether covers, and costs nothing at reuse.

**A daemon** solves it by adding a supervisor, then recreates the same question
one level up: who kills the daemon? It trades a leak of many short-lived
processes for one always-on process with its own lifecycle problem.

## Design

Invert the requirement. Today *termination* requires someone to remember.
Instead, make *continued existence* require an ongoing reason.

**`butler <dir> <port> [--idle-exit <secs>]`.** With the flag, the butler exits 0
once it has been idle for `<secs>`. Without it, the butler runs until killed —
**byte-identical to today's contract**. `zettel edit` always passes it.

This is not a mode a later reader must classify. It is a flag the spawn site
passes, and the kind was decided by the only party who ever knew: whoever started
it. That completes the existing doctrine's own sentence — a hand-started butler's
owner is a human who knows it exists, so it may outlive anything; a spawned
butler's owner is a process that can die by SIGKILL, so **it must own itself**.

Exit runs through `process.on("exit", () => claim.release())`, which already
exists, so the lock is released on the way out with no new code.

### Pin 1 — what "idle" means

**Idle = no connected SSE clients.** Not "no recent requests": one-shot POSTs
(`/working`, `/working/clear`) are fire-and-forget and must not extend a life.

The dangerous case is a resident agent: `zettel watch --butler` must never be
idle-exited out from under, or the mention doorbell dies silently. **Verified
before writing this:** `connectPresence` (`watch/index.ts:108`) holds
`/events?as=<seat>` open with a blocking reader loop until aborted, and
`connectButlerEvents` does the same in a reconnect loop. A resident watcher is a
real SSE client. The doorbell is safe under this definition.

That verification also removes a clause rather than adding one. In
`server.ts`, `seats.set(res, as)` runs **only after** `clients.add(res)`, so the
roster is a subset of the client set by construction: *"no clients AND empty
roster"* is logically just *"no clients"*. Carrying the roster clause would be a
redundant guard pretending to be a safety net.

**Instead of carrying it, pin it.** An invariant test asserts `seats ⊆ clients`.
If a future non-SSE presence path ever populates the roster independently, that
test fails loudly rather than letting a resident agent be quietly reaped.

### Pin 2 — the timer arms at readiness, not at spawn

This dissolves the grace-period question rather than tuning it. Cold `tsx`
compilation and the esbuild bundle happen *before* the server can accept anyone,
so counting from "listening and serving" gives **one N** for both first spawn and
steady state — no separate initial grace, no second constant to get wrong.

If the browser never arrives because the launch failed, the butler still exits N
after readiness. That is the correct outcome for exactly that failure.

### Pin 3 — the absence must refuse, not substitute

Idle-exit creates a **new** way for a butler to be absent, and today's absence
path is silent. Verified current behaviour against a dead butler:

- `postWorking` swallows the error deliberately ("a dead butler must not block a
  real answer") — `index.ts:138`.
- `mintableSeats` waits 100 ms, prints one stderr line, and **substitutes record
  authors for the live roster** — `index.ts:282`.

So `zettel answer --butler <dead-url>` **succeeds**, and an `@newcomer` mention
for a seat that has never written silently becomes plain text. The agent believes
it summoned someone and did not. That is `docs/first-principles.md`'s house law
inverted: absence substituted instead of refusing.

The deliberate part stays — the write must not sit behind presence. What changes
is the reporting, and only for a butler that was **named and is gone**, which is
a different fact from no butler configured:

```
zettel: no butler at http://127.0.0.1:51667 — it may have idle-exited.
zettel: restart with `zettel edit <dir>`, or `zettel butler <dir> <port>` for a
zettel: butler that outlives the session. The reply was written; the @mention
zettel: for a not-yet-authored seat was NOT minted.
```

R-2 standard: the refused caller is usually an agent, which can retry correctly
if told and cannot if not. **This ships with idle-exit, not after it** — turning
on a new way to vanish while absence still substitutes would make a silent
failure more frequent.

### Pin 4 — N ships with a receipt and a gate

N is not a taste. The one property that matters: **N must exceed the worst honest
reconnect gap by a wide margin**, or a butler dies mid-refresh.

Measured constants in the tree today:

| Client | Reconnect gap | Receipt |
|---|---|---|
| `zettel watch` | 1000 ms fixed backoff | `watch/index.ts:206` |
| Browser | `EventSource` implementation default (~3 s Chromium) | `main.ts:919` |
| Butler heartbeat | 15 000 ms | `server.ts:231` |

**Owed before N lands:** a measured page-refresh disconnect→reconnect gap on the
real newsprint surface, including bundle parse. The table above is the floor, not
the answer — a slow reload is the realistic worst case and it is not in it.

**Gate:** a test that disconnects the only SSE client and reconnects inside the
margin, asserting the butler is still alive and serving. Red-first — with
idle-exit armed at a deliberately tiny N, the same test must kill the butler, so
the gate is proven to be able to fail.

Proposed starting point pending the measurement: **N = 120 s**, ~40× the
browser's default retry and 8× the heartbeat.

## Doctrine

Same shape as the multi-beat replies slice and the empty-doc invariant: **do not
enumerate the ways the bad state arrives — remove the assumption that lets it
exist.** The assumption here is that someone will remember to kill the butler.
Signal handlers enumerate; idle-exit removes.

## Acceptance walk

1. `zettel edit <dir>`, close the browser, wait N → butler exits 0, lock released,
   port free.
2. `zettel edit <dir>`, `kill -9` the parent, browser still open → butler
   **survives** (a client is connected); close the browser, wait N → it exits.
3. `zettel butler <dir> <port>` by hand, no client, wait 2N → still running.
4. `zettel watch --butler <url>` resident with no browser, wait 2N → butler still
   running, doorbell still wakes.
5. Disconnect and reconnect a single browser client inside the margin → butler
   survives.
6. `zettel answer --butler <url>` against an idle-exited butler → the reply is
   written, and the refusal names the restart and the un-minted mention.

## Follow-ups

- **Reap on `zettel edit` startup?** A future `edit` could reclaim butlers whose
  record directory no longer exists — 35 of the 38 observed. Deferred: idle-exit
  prevents the population from forming, and a reaper for a leak that can no longer
  occur is a mechanism with no subject.
- **Idle-exit for the surface server** (`newsprint-server.ts`) is out of scope
  here; it holds no clients set and leaked alongside the butler. Same shape,
  separate slice.
