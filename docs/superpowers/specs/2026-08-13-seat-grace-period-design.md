# Seat grace period

**Date:** 2026-08-13
**Status:** accepted
**Scope:** `tools/butler` (seat lifetime, replay anchor, idle accounting), `tools/zettel-cli`
(`watch`, and the `resume watch:` footer `answer`/`reply` print). No model changes, no record
bytes. Board row 45.

## Problem

`zettel watch --next` exits the moment it delivers a wake. The seat it held goes with it: the SSE
connection closes, `unregisterClient` drops the seat, and the roster no longer lists it. The
holder is mid-answer — it is *more* present than at any other moment — and the butler says it is
gone.

That matters because **the dispatch rule routes on the roster**
(`docs/superpowers/specs/2026-07-26-zettel-watch-design.md` Part B: roster-present → the holder
answers; roster-absent → spawn). Every `answer` a session writes opens a window in which some other
watcher can conclude the seat is unheld. Measured across one day's sessions on 2026-08-12, *every*
`answer`/`reply` opened one, and the CLI's own `resume watch:` footer teaches the pattern that
opens it.

**The roster blink is the visible half. The invisible half is worse: the window silently eats
mentions.**

`runWatch` seeds `seen` from `listTxnFiles(txnsDir)` at startup, and `connectButlerEvents` drops
any mention whose file is in `seen` with `"stale mention replay … already on disk at start;
ignoring"`. A fresh one-shot watcher also starts with `epoch = null`, so it connects without
`since` and goes straight to live. A mention txn that lands during the window is therefore on disk
by the time the next watcher starts: it is neither replayed nor woken on, and the miss is reported
as a *suppression* — it reads as correct behaviour. For the duration of the window the seat is not
merely absent from the roster, it is unreachable.

The resident form (`watch` with no `--next`) has neither hole, but nothing ever exits, so a harness
whose only wake signal is *a process finished* gets no push from it. **Holding presence and being
woken were mutually exclusive**, which is why nobody chose the better mode.

## Rejected

**`watch --exec <cmd>`** — resident, running a command per wake. Larger, and it invents a
process-spawn story this verb deliberately deleted (`watch/index.ts`: the spawn path is gone
because a spawn turns a mention into remote code execution).

**Park every seated disconnect.** No protocol change, but a closed browser tab and a finished
session both linger in the roster. The roster then lies in the direction that makes a watcher stand
down and spawn nobody — the black-hole failure `CLAUDE.md` already names, merely time-boxed.

**`POST /seat/park` at teardown.** Needs a successful round-trip at the least reliable moment in a
process's life, and fails exactly in the case rows 38/39 tell us to design for: the parent that
dies impolitely. The grace must be established while the connection is healthy.

## Design

The fix is row 39's lesson — *the decision IS the connection* — applied to seats rather than
butlers. A one-shot watcher declares, at connect time and while everything is healthy, that its
seat should survive a disconnect; the butler holds the claim for a bounded window; the returning
watcher resumes it.

### The three ways a seated connection can end

| End | What the butler does |
|---|---|
| **Severed** — process killed, socket dropped, machine asleep | Parks for the granted window |
| **Delivered-and-returning** — `--next` handed over a wake and stopped | Parks. This is the case the row exists for |
| **Leaving** — Ctrl-C, seat refused, a session that is done | **Releases.** No park; the seat is gone on the spot |

### A park is a seat the butler still owes

`tools/butler/src/clients.ts` already declares itself "THE ONE PLACE the client set and the seat
roster change together". The park map lives **there**, not beside it: a park map maintained
anywhere else would be a second roster under another name. `unregisterClient` gains the decision —
drop the seat as today, or move it into `parks`.

The file's invariant widens honestly:

> **`roster = seats ∪ parks`**, and `seats ⊆ clients` still holds.

A park holds: the seat name, the `since` timestamp (so a resuming holder's age does not reset), the
**watermark** — the highest event seq the butler wrote to that connection — and the expiry timer.

Grace is requested on the connection that will need it: `/events?as=<seat>&grace=<ms>`.
`handleEvents` remembers the granted value on the connection, so a severance the client never saw
coming is covered by a fact the butler already holds. **No `grace`, no park**: browsers and
resident watchers behave byte-for-byte as they do today.

`MAX_GRACE_MS = 300_000` is a butler constant; the door grants `min(requested, MAX_GRACE_MS)` and
`hello` echoes the granted value. Without the ceiling, one buggy caller sending `grace=86400000`
both voids the retention arithmetic below and — since parks now count as reasons to exist — pins
the butler alive for a day. The event-retention comment cites the constant, so "1024 retained
events against a park of at most 300s" is checkable rather than asserted.

### Resume, and whose word anchors the drain

A claim arriving for a parked seat **is the holder returning** — the seat name is the only identity
the butler has. `handleEvents`'s 423 already says "already claimed by a **live** connection", and a
park has no live connection, so the claim is admitted: the timer is cancelled, `since` restored,
and the event log drained.

**The drain anchor is the reader's word, not the sender's.** A send-side watermark measures what
left the butler, not what the watcher heard — and a write into a dying socket succeeds into the
kernel buffer and evaporates, so the events most likely to be lost are exactly the ones just before
the disconnect. Only the reader knows what it read.

The returning process is a *new* process, so the reader's word has to survive a process boundary.
It travels the one channel that provably does: the output the agent already copies by hand.
`watch --next` prints a **resume token**, `<epoch>.<seq>`: the client's own last-processed seq, stamped with the butler epoch it
belongs to. `zettel watch --resume <token>` sends both. `--next --json` carries the same token in
its JSON for scripted harnesses.

**Amendment 1 (2026-08-13, forced by `1b227da` landing on main mid-plan): the token is carried as
`resume`, never as `seq`.** That commit gave the wake JSON a `seq` field holding the transaction's
**Lamport** seq, for `read --since`. The resume token's number is the **butler event-stream** seq —
a different counter, as `connectButlerEvents` now says in as many words ("mixing them would hand a
reader a cursor that means nothing to `read --since`"). Two counters in one JSON object under one
word is the drift that comment exists to prevent, so the token is an **opaque string** under its
own key, and no consumer is invited to do arithmetic on it.

**Amendment 2 (same date, and it deletes machinery rather than adding it): `--resume` is CLI sugar
over the query parameters that already exist.** `/events` already takes `since=` **and** `epoch=`,
and already resolves `clientEpoch !== epoch` to `sinceSeq = null`. So `--resume <epoch>.<seq>`
expands to `since=<seq>&epoch=<epoch>` and **three of the four rows of the anchor table fall out of
shipped code**: row 1 is an honoured `since`, rows 3 and 4 are the existing null-out. Only row 2 —
the butler's watermark when the client has no word — is new. A second grammar for "where do I
resume" would be exactly the drift `seat-grammar.ts`'s header warns about, bought for nothing.

**Amendment 4 (same date, correcting this spec's own earlier sentence): the `resume watch:` footer
does not carry the token, and must not pretend to.** `answer` and `reply` are *different
processes* that never held the stream, so they have no client word to embed — a footer claiming
otherwise would be printing the butler's guess in the client's voice. The footer therefore stays
as it is, and a return through it lands on **row 2**: no token, park standing, drain anchored on
the watermark and `hello` saying so. That is precisely the row's purpose, and it means the common
agent path is covered without the agent threading anything. `watch --next --json` still carries
the exact token under `resume` for a harness that can thread it, which is the only path where the
reader's own word is available to be threaded.

**Amendment 5 (2026-08-13, from the final whole-branch review: row 4 of the table above does not
describe the code, and the code is the better answer).** `handleEvents` resolves the anchor as
"the client's `since` if there is one, otherwise the park's watermark if there is a park" — and an
epoch mismatch reaches it as a `sinceSeq` of `null`, indistinguishable from a caller that sent no
token at all. So a token minted under butler B1 and presented to butler B2 that has a **standing
park** for that seat is anchored on **B2's own watermark**, not cold-started as row 4 says. The
outcome is safe, and the reasoning that made row 4 look mandatory does not apply to it: the danger
named under "the key is the anchor, not the resume" is an UNBOUNDED drain — suppression lifted
with nothing to bound what replays — and a watermark is a bound. It is also necessarily B2's own
word about this seat, because parks die with the process that holds them: a park can only exist if
this seat connected to THIS butler since it started. The genuinely anchorless case — epoch differs
AND no park — still cold-starts exactly as row 4 requires, and gate 4b-restart is that case.
Written down rather than legislated away: the table is amended to the code, and the code is
unchanged.

**Amendment 3, consequent: an anchor below the retained floor REFUSES rather than substitutes.**
This reverses the earlier ruling that the drain starts at the floor, and it is the better answer:
`/events` already 409s a `since` below `retainedEventFloor` with both numbers in the body
("reconnect without since to avoid a silent gap"), the CLI already handles that status, and
refusal is the house law (*absence refuses; it never substitutes*). A drain silently starting
somewhere the caller did not ask for is a substitution wearing a report. On 409 the CLI falls back
to a cold start and **says so**; suppression does not lift, because there is no anchor.

Anchor precedence, exhaustively:

| Claim | Anchor | What `hello` says |
|---|---|---|
| Token present, epoch matches — **park or no park** | The client's seq | anchored on the client's word |
| Token absent, park exists | The park's watermark | anchored on the butler's guess |
| Token absent, no park | **None — cold start** | nothing to resume |
| Token present, **epoch differs** | **None — cold start** | the token names an epoch this butler has never seen |

*Row 4 as WRITTEN was never built — see Amendment 5.*

**Ruled: row 1 does not depend on a park.** The event log is *epoch*-scoped, not park-scoped, so a
same-epoch token is meaningful whether or not a park is still standing — a park that expired, or a
seat that never asked for grace, changes nothing about the butler's ability to serve the reader's
own word. **The drain must not be keyed on the park's existence**; an implementer who does so
narrows this row without noticing, and the sole visible symptom is a doorbell that fails to ring.
The park's job is to preserve the roster entry and `since`, not to gatekeep the drain.

One consequence, stated so it is not mistaken for a defect: on the no-park path **`since` does not
survive** — the park was what held it, so a holder returning after expiry is a new roster entry
with a new age. Only the drain is preserved.

The last row is not a fallback to the watermark, and this is the correction that matters: an epoch
mismatch means the butler *restarted*. Parks live in butler memory and so does the event log; both
died with the old process. There is no park to resume, no watermark to fall back to, and nothing to
drain. It resolves to a cold start, and must be built as one.

### The rule that makes redelivery wake anyone

Without this, everything above is theatre. `runWatch` seeds `seen` from disk and drops any mention
already on disk. Every gap mention is on disk by the time the next process starts, so the archive
rule eats exactly the frames the park went to the trouble of retaining.

> **A butler-supplied drain anchor outranks the disk seed.** When `hello` reports an *anchored*
> drain, archive suppression does not apply to that connection.

The disk seed is only ever a proxy for "what this seat has already heard", correct at a cold start
and strictly worse than a watermark whenever one exists.

**The key is the anchor, not the resume.** Suppression lifts only when the drain is anchored —
client's word or same-epoch watermark — and **never** on an epoch mismatch. Keying it on "hello
reports a resume" would let a restarted butler lift suppression with no drain bound, replaying
every on-disk mention as a wake.

**Why the lift cannot double-wake, said once here because a later reader will fear it:** the drain
window is `(anchor, head]`. Everything at or below the anchor is by definition what the seat
already heard, and it is never sent. Nothing the seat has already answered can replay, so lifting
the disk-seed suppression cannot resurrect the archive — it can only deliver the unheard tail.

### The goodbye path

`POST /seat/release {seat}` is the third ending. It is written so ordering cannot bite: it expires
any existing park **and** sets a "leaving" mark consulted at disconnect, so it produces the same
outcome whether it lands before or after the socket closes.

**The mark is scoped to the connection currently holding the seat.** An unscoped one-shot mark
outlives its occasion: release lands, the socket does not close (a duplicate release, a script
firing early, a stop path that then does not stop), the mark sits there — and an hour later a
genuine severance of that same connection, the exact case parks exist for, is silently converted
into a release. The mark is consumed only by *that* connection's unregister, and a new claim on the
seat clears it.

**Scoping alone does not close that case, so the mark also expires.** The hour-later severance is
the *same* connection, so binding the mark to the holding connection still lets it fire. The mark
therefore carries `RELEASE_MARK_TTL_MS = 5_000` — the order of a release round-trip, per the
ruling's own phrasing — and a disconnect past that TTL parks normally. Both halves are needed:
scoping stops the mark reaching a *different* connection, the TTL stops it reaching a *later*
severance of the same one.

`runWatch` releases on its stop paths; only the `onNext` delivery path stops without one. The
release is best-effort with a short timeout: if it fails, the connection falls through to a park,
which is the correct fallback, because "I could not say goodbye" is a severance.

Like `?as=` itself, `POST /seat/release` is an **unauthenticated self-claim** — the butler stores
and acts on whatever the caller says. That is the existing presence contract (server.ts § presence
seats), stated here so the networked rung inherits the fact rather than the assumption.

### Idle accounting

`idle.clientsChanged(clients.size)` becomes a count of **reasons to exist** — clients plus parks —
and the method is renamed to say so. `idle.ts`'s doctrine is that continued existence requires an
ongoing reason, and a promise to hold a seat is one. The rename is not cosmetic: a method called
`clientsChanged` receiving clients-plus-parks is the quiet lie that costs a later reader an
afternoon. Without this, a 120s park and a 120s idle countdown start together and race, and the
butler can exit out from under a seat it promised to hold.

### Expiry is a discard, not a receipt

On expiry the butler drops the seat, the watermark and the timer, tells idle, and broadcasts
presence. It **acknowledges nothing**: no event is marked delivered anywhere, so events between the
anchor and expiry remain unread by construction. It logs the one thing it uniquely knows at that
moment:

```
park for <seat> expired with <n> mention(s) unread since seq <w>
```

### Two calls made without asking

**The roster does not distinguish parked from live.** Not blinking is the entire point, and a
`parked: true` field is an attractive nuisance: the consumer that branches on it is the blink,
reinvented. The distinction stays server-internal.

**An anchor older than the retained event floor is not silently substituted — either kind.** A
client's token can fall below the floor exactly as a watermark can, so the rule is written for the
anchor, not for the watermark. Per Amendment 3 above it **refuses**: the existing 409 carries both
numbers, the CLI reports a cold start, and suppression stays in force. Retention is 1024 events
against a park of at most 300s, so this is vanishingly rare — which is precisely why it must not be
silent.

Selection state is still cleared at disconnect (a parked watcher has no selection); `working`
claims are seat-keyed and untouched.

## What this does not fix

**The hole is confined to returns that arrive without a usable anchor** — a return with neither a
same-epoch token nor a park to guess from (per Amendment 5, an epoch mismatch alone is not that
case; the absence of a park as well is). Such a return resolves to a cold start, where the
pre-existing archive rule still declines to wake on on-disk mentions, so mentions that arrived
unheard get no doorbell and the human path (`zettel read <dir> --comments`) is how they surface.
That rule is older than this row and this slice does not change it.

**One more thing had to be true for that sentence to be true, and it was not until the final
review found it.** `--next` used to hand the wake to its printer and stop the watcher afterwards.
The printer loads the record and reads threads before its first `await` — seconds of blocked event
loop on a large record — with the SSE socket still open, and a write into a peer that has not
closed does not throw: every event published during that print was therefore counted by the
watermark the butler samples at close as HEARD, and fell outside `(watermark, head]` for ever. An
anchored, token-less return — the common path — never heard about them, which is the same silent
miss this row exists to abolish, moved one step later. `runWatch` now **stops before it prints**,
so the watermark is a snapshot taken before the blocking work. The residual window is one event
loop turn wide: an event written into the socket in the instant between the wake frame and the
abort is still counted as heard, and only a client token (`--resume`) — the reader's own word —
excludes it. That is the same reason the drain anchor is the reader's word wherever one exists.

Expiry alone does **not** put a return in that set: a holder coming back after its park expired,
carrying a same-epoch token, is anchored on its own word and gets its doorbell (anchor table, row
1). **Named, not fixed** — and smaller than it first appeared.

## Gates

Red-first on every gate. Mutation checks are measured **at gate granularity**, not suite
granularity — a neighbouring test absorbing the failure is how a decorative gate hides.

1. **The roster never blinks.** A seated connection with grace closes; every `presence` frame and
   every `/roster` read across the window contains the seat; after N, none do.
2. **Resume is admitted, not 423'd**, and — *on the park-resume path* — `since` survives, so the
   holder's age does not reset. (After an expiry there is no park to carry it; the age resets by
   design, and gate 4(c) covers that path's drain.)
3. **End-to-end, the gate this row exists for:** a real butler and a real `zettel watch --next`; a
   mention lands during the park; the returning watcher **wakes on it** despite the file being on
   disk.
4. **The claimant's word beats the guess.** (a) A token whose seq is *older* than the butler's
   watermark drains from the token. (b) **Epoch mismatch is constructed, not asserted by fiat:**
   restart the butler, present the now-stale token, and assert the cold-start behaviour —
   suppression stays in force, no drain, `hello` names the unknown epoch. A gate that passes
   against a state the system cannot reach is green paint. (c) **The drain is not keyed on the
   park:** let the park *expire*, then resume with a same-epoch token — the gap mention still wakes
   the watcher, and the roster entry is new (no `since` carried). This is the arm that catches an
   implementer who gates the drain on a live park.
5. **Leaving does not park.** Release before close and release after close both leave the roster
   empty immediately; and — the stale-mark arm — release fired, connection stays up, later
   severance **still parks**.
6. **No grace, no change.** Behaviour byte-identical to today.
7. **Parks defer idle-exit**, and the butler exits after the park expires.
8. **Clamp and echo.** A `grace` above the ceiling is granted the ceiling, and `hello` says so.
9. **Pin 4, rewritten rather than retired.** `tools/butler/test/clients.test.ts`'s invariant test
   asserts `roster = seats ∪ parks`, keeping a negative arm: a seat in neither set never appears in
   `rosterJson`. Widening an invariant makes the old assertion vacuous the moment parks exist; a
   green gate whose claim quietly narrowed is the counted-red lesson in reverse.

Mutation checks: delete the watermark-outranks-disk-seed rule → gate 3 red. Make release park
anyway → gate 5 red. Count only clients in idle → gate 7 red. Key the drain on a live park →
gate 4(c) red.

## Files

- `tools/butler/src/clients.ts` — the park map, the widened invariant, the leaving mark
- `tools/butler/src/server.ts` — `grace=` at the door, clamp and echo, anchored drain on resume,
  `POST /seat/release`, expiry log line
- `tools/butler/src/idle.ts` — reasons-to-exist rename
- `tools/zettel-cli/src/watch/index.ts` — declare grace on the one-shot form, release on stop
  paths, the resume token, suppression lift on an anchored drain
- `tools/zettel-cli/src/index.ts` — `--resume` flag, and the token under `resume` in
  `--next --json` (the `resume watch:` footer is unchanged — Amendment 4)
