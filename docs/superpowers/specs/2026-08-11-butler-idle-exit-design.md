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

The bare butler's contract is **preserved**, not endorsed: whether anyone
actually works that way is unconfirmed, and nothing in this design depends on the
answer. The justification is the design's own logic above, which stands either
way. If a future slice invests in the bare path (auth, discovery), that is when
the usage question gets answered with evidence rather than recollection.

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

### Pin 3 — the absence must name its cause and its escape

Idle-exit creates a **new** way for a butler to be absent, so the absence path
must be honest before it gets more traffic.

**Correction to an earlier draft of this spec, which overclaimed.** It said a
vanished butler fails *silently* and that an agent "believes it summoned someone
and did not". That is wrong, and task-board **row 19** ("A brand-new agent seat
cannot be summoned from the CLI", DONE, `e99844b`) is why: it already closed the
silent half, on exactly this defect, with exactly this reasoning —

> an `@token` that did not mint was indistinguishable from one that did, which is
> exactly how the defect hid.

Row 19 added the stderr warning *and* made every write report what it actually
summoned, read back through `mentionedSeats` — the `summoned(...)` helper in
`index.ts`. Measured behaviour today, `--butler` pointed at a dead port, naming a
seat that has never written:

```
zettel: roster unavailable within 100ms at http://127.0.0.1:51667 — minting from record authors only
replied to 9.YWR2aXNvci9jbGF1ZGU as advisor/claude
```

The warning fires and the ` · summoned` suffix is correctly absent. **This slice
inherits a working mechanism and must not claim otherwise.**

What genuinely remains is narrower, and idle-exit makes it the common case rather
than the rare one:

1. **The message misattributes the cause.** *"unavailable within 100ms"* frames
   absence as *slowness*. A connection to a dead port is refused near-instantly —
   it never approached the budget. An agent reading that line reasonably concludes
   "slow, maybe retry", when the truth is "nothing is listening there". Under
   idle-exit, "nothing is listening" stops being the unusual case.
2. **It names no escape.** Nothing tells the caller how to get a butler back.
3. **What was lost is signalled by an absence.** The missing ` · summoned` suffix
   is the real evidence that `@cc/newcomer` did not mint. Absence-as-signal is
   weaker than a statement, and weakest exactly where the reader is an agent
   scanning output.

So the change is to distinguish *refused* from *slow*, and to name the escape:

```
zettel: no butler at http://127.0.0.1:51667 (connection refused) — it may have
zettel: idle-exited. Restart with `zettel edit <dir>`, or `zettel butler <dir>
zettel: <port>` for one that outlives the session. The reply WAS written; the
zettel: @mention for a not-yet-authored seat was NOT minted.
```

The deliberate part of row 19's ruling stands untouched: a dead butler costs a
mention, not the reply. Only the reporting changes. R-2 standard — the caller is
usually an agent, which can retry correctly if told and cannot if not.

**This ships with idle-exit, not after it.** Arming a new way to vanish while the
absence message still blames slowness would make a misleading diagnosis common.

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

**PAID, 2026-08-11.** N = 120 seconds. The measured disconnect-to-reconnect gap is
**bounded at ≤14ms** — the method's poll-quantization floor (`POLL_MS = 10`) — not a
resolved physical reading. Across all 6 runs performed for this task (3 pre-fix + 3
post-fix, 30 reloads total), worst-of-5 readings were 12, 14, 12, 11, 12, 12 ms; the
single worst reading observed anywhere was **14ms**. The honest statement is that the
butler never observed more than ~14ms without a client, and probably far less. N=120s
is roughly 8,571× that bound. The measurement is kept as a gate rather than discarded:
`tools/newsprint/e2e/reconnect-gap.e2e.ts` fails if the gap ever exceeds 15 s, which is
still an enormous margin below N.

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
- **Pin 3's escape names one command, not two — deviation from this spec's own draft text.**
  The message drafted above offers `zettel butler <dir> <port>` "for one that outlives the
  session". No such verb exists: `zettel --help` lists 20 verbs and `butler` is not among them,
  and `tools/zettel-cli/package.json` publishes exactly one bin (`zettel`) with the butler as an
  internal bundled entry (`paths.ts:40`). Shipping a message naming an unrunnable command would
  be a new instance of the class this pin exists to close, so the implemented message names
  `zettel edit <dir>` alone. **If a long-lived butler should be reachable from the published
  CLI, that is a `zettel edit --keep-butler` (or `--butler-idle-exit 0`) slice** — named here so
  the absence is a decision rather than an oversight.
