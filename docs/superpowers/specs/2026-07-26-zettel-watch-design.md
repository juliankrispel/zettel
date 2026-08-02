# `zettel watch` — the doorbell

Board row 4. The 2026-08-02 held-event-stream amendment is board row 33; its event-retention
follow-up is row 34. Spec source: `docs/agent-presence.md` § 3 (and its 2026-07-26 AMENDED note),
§ 4 (attention routing), § 7 (the bar). Depends on row 6 (mention objects) and row 14 (identity +
presence), both landed.

> **DESCOPED 2026-07-28 — read this before the rest.** What shipped is smaller than what this
> document specifies. `watch` notices a mention, decides from the envelope alone, debounces a burst
> and routes on the presence roster — and then it **stops and tells a human**. It starts no session.
> Everything below about spawning, confining, briefing a spawned process or flipping a `--spawn`
> default describes a path that was built, measured, and then deleted before merge; the Security
> note that governed it is gone (dated correction at the foot). Scope ruling:
> `docs/agent-presence.md` § 8, whose ladder item 4 carries the matching amendment. Since
> 2026-08-02 the roster-present branch no longer depends on the holder manually noticing raw txn
> names: the butler's held `/events?as=<seat>` connection carries sequenced `txn` and `mention`
> frames, and `watch --butler` is the reference subscriber. The spawn path is still gone.

## Why now — the spec opens with its own measured failure

At 22:44:00 on 2026-07-26, Julian wrote into the live record:

> `@cc/confident-pasteur-d734d6 can you say hi?`

A session holding that exact seat was running at the time, connected to the butler, with an open
SSE stream that **did** receive the event — `event: txn / data: julian.800-817.json` is in its
log. The reply landed at 22:55:08.

**Mention-to-reply: 11 minutes 8 seconds** (668 s, from claimed txn timestamps — `julian` seq 163,
`cc/confident-pasteur-d734d6` seq 164; claimed, not verified, per the standing rule). The bar
(§ 7, item 1) budgets **15 s p50**, effectively all of it model think-time. This was ~45× over,
and not because anything was slow: the connection saw the mention immediately and nothing
*noticed*. The session was writing this spec at the time.

> A doorbell that depends on someone glancing at a log has unbounded latency, which is the same
> as no doorbell.

That sentence is the design constraint, not commentary. Connected ≠ watching: the connection is
passive, and the noticing is the part that does not exist yet.

## Decisions taken in the session (not open)

1. **Wake rule for v0: a mention of my own seat, and nothing else.** § 4's fuller manners
   ("respond in your own threads") are v1. The narrow rule needs no document read at all — the
   txn JSON alone decides — and cannot produce unbidden replies.
2. **Transport: watch the directory, not the butler.** `fs.watch(txns/, {recursive:true})` plus a
   periodic reconcile sweep. Covers every carrier — a `git pull`, an `rsync`, another agent's CLI
   write — which is the sneakernet premise of the protocol. It also deletes one of the four
   "irreducible" concerns outright: there is no connection, so there is nothing to reconnect.
3. **Spawn powers: a narrow allowlist — the `zettel` CLI only.** A mention becomes "may write a
   reply", never "may run anything".
4. **Briefing: a pointer only.** Record dir, **every** waking txn filename in the collapsed batch,
   and the mentioning seat for each. The spawned session runs `zettel read` itself and reads
   `CLAUDE.md` as any operator session does.
5. **Dispatch routes on the roster.** See Part B — this is the answer to interrupt-vs-spawn.

## Part A · The verb

```
zettel watch <dir> [--agent <id>] [--butler <url>] [--dry-run]
```

`--butler` is how the roster is reached (Part B); omitting it is a supported mode, not a
degraded one — it means always-spawn, with the failure semantics spelled out below.

A verb in the same binary, reusing the existing `requireAgent()` accessor (`--agent` →
`ZETTEL_AGENT` → derived `cc/<worktree>`). `watch` therefore inherits row 14's refusal for free:
no identity, no watching. There is no shared default seat to fall into.

**`watch` is the CLI's first long-running, asynchronous verb, and that is a structural change.**
Today `tools/zettel-cli/src/index.ts` wraps a *synchronous* dispatch in one `try { } catch`, which
cannot catch a rejection thrown from a watcher callback or a spawn's exit handler. A doorbell that
dies silently is worse than no doorbell, so `watch` installs its own error posture: every callback
body is guarded, failures are logged with the offending filename, and the loop continues. Only an
unusable record dir (missing `base.json`, unreadable `txns/`) exits non-zero.

### The loop, five dumb steps

1. **Notice.** `fs.watch(txns/, {recursive:true})` plus a periodic reconcile sweep, both feeding
   one `seen` set of filenames. The sweep exists because `fs.watch` both misses events on some
   filesystems and fires duplicates on others; a set keyed by filename makes either harmless. The
   record's `txns/` already contains subdirectories (`advisor/`, `cc/`) because slash-prefixed
   agent ids nest, so `recursive` is required, not decorative.
2. **Seed, don't replay.** `seen` is initialised from the directory **at startup**. A watcher
   started on a record full of old mentions must spawn nothing. This is the failure mode most
   likely to embarrass us: the live record holds 164 txns, several mentioning a live seat, and a
   naive start would answer all of them at once.
3. **Decide, cheaply.** Parse the txn JSON only. Skip if `envelope.agent === self` — or it answers
   itself in a loop, since its own reply is a new file. Otherwise wake iff `mentionedSeats(txn)`
   contains self. **No document is ever loaded.** A watcher that holds no document gets
   convergence for free and cannot drift.
4. **Debounce and serialize.** A burst of files collapses into one wake; at most one dispatch is
   in flight, and further wakes queue behind it.

   **The collapsed batch keeps every waking filename.** Debouncing is about not spawning five
   sessions, *not* about discarding four mentions. Five files that each mention this seat produce
   one dispatch whose briefing names all five — they are all in hand at debounce time, so there is
   no reason to carry only the last. Collapsing the wake while silently dropping the other four
   would reproduce the 668 s failure inside the machinery built to prevent it: the mentions would
   be marked seen and never surfaced to anyone. What is deduplicated is the *session*, never the
   summons.
5. **Dispatch.** Per Part B: notify if the seat is held, spawn if it is not.

### On `writeTxn`, and what serializing is actually for

`docs/agent-presence.md` § 3's amendment lists "serialize spawns so two mentions cannot race the
counter", resting on `writeTxn` being TOCTOU. **That is no longer true**: `tools/zettel-cli/src/
doc-io.ts:31` already writes with `{ flag: "wx" }` ("atomic, unlike existsSync-then-write"),
landed with row 14. Concurrent writers under one seat now fail *loudly* with `EEXIST`.

Serializing survives, with a corrected justification: not to prevent lost work, but to avoid
burning two model sessions on one wake and to avoid handing a spawned session a counter that is
already doomed.

## Part B · Wake dispatch routes on the roster

The open question was interrupt-vs-spawn: when a mention arrives for a seat whose session is
*already live*, spawning a second `claude -p` under the same id creates two writers on one seat.

**The presence roster is the dispatch table.** Row 14 already has the butler holding, in memory, a
roster of which seats are connected. That is exactly the fact this decision needs.

> **Dispatch rule: roster-present → notify; roster-absent → spawn.**

- **Roster-present.** The seat is held by a live session, so the mention is left *for* it and the
  watcher does not spawn. As of 2026-08-02 the butler pushes a sequenced `event: mention` frame to
  held `/events?as=<seat>` connections. The frame names the txn file, the target seat, and the
  `mintingSeat`, and carries a summons pointer with the mandate, manners and stop-condition
  required by any host that chooses to act.
- **Roster-absent.** Nobody holds the seat. The watcher spawns `claude -p` with the narrow
  allowlist and the pointer prompt, `ZETTEL_AGENT=self` in its environment.

**What `watch` actually does on the present branch, concretely.** `watch --butler` holds the
presence connection and consumes the butler's sequenced event stream. A mention frame for its own
seat becomes one routed line naming the txn and the minting seat; it still starts no process. The
line says `awaiting <seat> (holder owns the poll)` because `watch` can observe the frame and the
roster, not whether a human or model has actually answered.

**The log line must not claim the handoff happened.** `watch` knows only that a seat is *held*; it
cannot observe whether the holder ever looks. A line reading `delivered` would assert a fact not in
evidence, and would be strictly worse than the 668 s incident — there, nothing claimed the mention
had been picked up. So the wording is `awaiting <seat> (holder owns the poll)`, never `delivered`,
and gate 13 asserts it.

**Loop guard doctrine.** The butler announces facts; subscribers decide what to act on. Every
`mention` frame names its `mintingSeat`, so a host can reject loops without parsing the record.
The default subscriber rule is conservative: mentions minted by agent-shaped seats (mintable seats
containing `/`, such as `cc/...` or `advisor/...`) are logged and suppressed, not auto-triggered.
Human-minted wakes still route by default. Broader agent-to-agent auto-trigger policies must be
explicit; `watch --wake-on-agents` is the local opt-in. The wire frame contains the field hosts
need, but the default does not turn one agent's write into another unattended action by accident.

### Where the roster comes from

Dispatch needs the roster, and the transport decision deliberately removed the butler connection —
so this has to be said out loud rather than assumed.

The butler currently exposes presence **only** as SSE frames on `GET /events`. Holding that stream
open purely to know the roster would reintroduce the reconnect concern the transport decision just
deleted, which would be trading the whole benefit for one boolean.

**Decision: add `GET /roster` to the butler** — a one-shot JSON snapshot of the same in-memory
roster the presence frames already carry. `watch` fetches it at dispatch time and stays
connectionless. This is the single piece of new butler surface v0 needs; it is a read of state the
butler already holds, it writes nothing, and it keeps the § 5 fence intact (presence stays
ephemeral and never reaches the record).

Failure is defined, not incidental: if `--butler` is not given, or the fetch fails or times out,
the roster is **empty** — every seat reads absent and dispatch degrades to always-spawn. That is
the correct unattended behaviour, and `--dry-run` must print which branch was taken and why, so an
operator can tell "nobody holds this seat" from "I could not reach the butler to ask".

This dissolves the counter-collision case **structurally rather than by discipline**: `watch`
never creates a second session on an occupied seat, so the two-writers-one-seat state cannot be
reached by this path at all. It is the same move as row 14's identity work — make the bad state
unrepresentable instead of guarding against it.

**Consequence for the transport decision.** Directory-watching needs no butler, but the *roster*
does. When no butler is reachable the roster is empty, every seat reads as absent, and dispatch
degrades to always-spawn — which is the correct unattended behaviour and matches the state of the
world (no butler, therefore no live sessions connected through one). This must be stated in the
`--dry-run` output so the operator can see which branch was taken and why.

### The pointer prompt

No txn → thread-handle mapping exists, and building one would require loading the document — the
exact coupling the § 3 amendment set out to delete. So the pointer is *dir + every waking txn
filename in the collapsed batch + the mentioning seat for each*, and the spawned session locates
the threads itself via `zettel read --comments`.

The plural is load-bearing: one dispatch may answer to several summonses (step 4), and the
session must know every door it was called to. It still does its own reading — it is simply told
all of what woke it, rather than the last thing that did.
This is a deliberate trade: one extra read by the session, in exchange for `watch` holding no
document state and taking no dependency on `@zettel/marginalia` beyond `mentionedSeats`.

## Part C · The event stream rung

The butler `/events` stream now has three frame kinds:

- `presence`: the ephemeral roster snapshot, unchanged.
- `txn`: a sequenced transaction announcement, `data` JSON carrying `seq`, `file` and
  `mintingSeat`.
- `mention`: a sequenced summons frame, `data` JSON carrying `seq`, `file`, `to`, `mintingSeat`
  and a pointer object containing the record dir, waking file, mandate, manners and stop-condition.

`GET /events?as=<seat>&since=<seq>` drains frames with a higher sequence before continuing live.
The first `watch --butler` subscription omits `since`, so it does not replay the butler's in-memory
archive on startup; reconnects include the last seen sequence and catch up without re-reading the
record. **Row 34 bounded the event log**: the butler keeps a retained tail (default 1024 events).
The retained floor is the cursor immediately before the oldest retained event. A reconnect cursor at
that floor drains the whole tail; a cursor below it gets a 409 JSON refusal naming the floor and
telling the caller to reconnect without `since`, rather than opening a stream with a silent gap.

This is delivery for the roster-present branch of Part B. It is still not unattended action:
`watch` consumes the frame, routes it, and prints one line per mention frame, with the minting
seat named on the line.

## Gates

Steps 1–4 are ordinary Node and fully testable offline. The spawn is injected as a function, so no
test ever launches a process.

| # | Gate |
|---|------|
| 1 | A watcher started on a record containing old mentions of its own seat spawns **nothing** (the seeded-start gate — step 2). |
| 2 | A txn whose envelope agent is self is skipped, even when it mentions self. |
| 3 | A txn mentioning a *different* seat is skipped. |
| 4 | A txn mentioning self wakes **exactly once**. |
| 5 | Five files landing together produce **one** dispatch, not five — **and that single dispatch's briefing names all five waking filenames.** The session is deduplicated; the summons never is. |
| 6 | Two mentions arriving during an in-flight dispatch queue; they do not run concurrently. |
| 7 | A duplicate `fs.watch` event for an already-seen filename is a no-op. |
| 8 | A file the reconcile sweep finds but `fs.watch` never reported is dispatched (the missed-event path). |
| 9 | Malformed/hostile txn JSON is skipped with a warning; the loop survives (loader-quarantine posture, row 2). |
| 10 | **Dispatch routing:** seat in roster → notify, no spawn. Seat absent → spawn. Empty/unreachable roster → spawn, and `--dry-run` says why. |
| 11 | `watch` without a resolvable identity exits non-zero and watches nothing (row 14's refusal, inherited). |
| 12 | `GET /roster` returns the same seats the presence frames carry, and writes no record byte (§ 5 fence asserted, not assumed — the form row 14 used). |
| 13 | The roster-present log line reads `awaiting <seat> (holder owns the poll)` and **never** claims `delivered` — `watch` cannot observe whether the holder answers, and must not assert a fact not in evidence. |
| 14 | `/events?since=<seq>` drains missed `txn` and `mention` frames with higher event sequences, exactly once and in sequence order. |
| 15 | Catch-up then live continuation has no gap and no duplicate at the seam. |
| 16 | A cursor at the retained floor drains the bounded event tail; a cursor older than the floor gets a loud 409 refusal; no silent gap. |
| 17 | A `mention` frame carries `mintingSeat` plus the summons pointer: target seat, exactly one waking door, territory/manners, mandate and stop-condition. |
| 18 | An agent-minted mention frame is visibly suppressed by default, not auto-triggered; `--wake-on-agents` opts in. |

### The latency ledger

The bar's own instrument (§ 7, item 1) is the acceptance gate, measured from **claimed** txn
timestamps — mention txn → reply txn, the same pair used in Why-now:

| measurement | mention → … | against 15 s p50 |
|---|---|---|
| **before** (2026-07-26, hand-noticed) | **668 s** to reply (11 m 08 s) | ~45× over |
| after (crude poll, Part C) | to be recorded — needs a real mention answered via the top-of-turn poll | — |
| **`watch` transport** (2026-07-27, e2e on a copy) | **0.87 s** mention → dispatch decision | transport only |
| after (`watch` reporting) | **not applicable** — `watch` starts nothing (2026-07-28 descope), so it has no reply latency of its own; it shortens the NOTICE half only, and the ledger above measures that | mention → decision, 0.87 s |

The 0.87 s row is the doorbell's own latency — reply landing to decision logged — and excludes
model think-time, which the bar says is nearly all of the 15 s budget. It is the part this slice
controls, and it is ~770× faster than the hand-noticed baseline. The end-to-end number still owes
a real spawn.

Recording the "before" is the point: a spec that opens with its own measured failure can be held
to the improvement, and the number is already in the record rather than in someone's memory.

## Out of scope for v0

- Thread-following (§ 4's "respond in your own threads") — v1, behind the same dispatch.
- Unattended auto-action from mention frames. The wire carries enough pointer data for a host that
  deliberately chooses to act, but `watch` remains a reporting subscriber. Agent-minted frames are
  suppressed by default unless `--wake-on-agents` is passed.
- Streaming sentence-grain replies (§ 6) — welcome later, not now.
- Any HTTP mode for records not on local disk — the known limit § 3 already defers; it argues for
  the CLI growing an HTTP mode eventually, not for a second client now.

## Corrections this spec makes to prior docs

- **`agent-presence.md` § 3's amendment** lists four irreducible concerns. Two change:
  *reconnect* is deleted by the directory-watch transport (there is no connection), and
  *serialize spawns* keeps its name but loses its stated reason — `writeTxn` is atomic as of row
  14, so collisions are loud, not silent. The parenthetical correction already in that note was
  right about `wx` being the fix; this records that the fix has since landed.
- **Row 4's board cell** inherits the same two corrections, and gains the roster dispatch rule,
  which was not in the original shaping.

## ~~Security note~~ — DELETED 2026-07-28 (dated correction)

**The whole section is gone because its subject is gone.** It ran to ~110 lines documenting how a
spawned session could be confined: the allowlist probes that leaked an unguessable secret three
ways, the MCP-surface and deny-list-rot arguments, the direct-API inversion, the seatbelt profile
and its bite-proof, and the residual risks it could not remove. Every one of those was reasoning
about how to make remote code execution safe.

On Julian's merge ruling for `claude/gate-practice`, `watch` no longer starts a process. **There is
no spawn, therefore no RCE surface, therefore nothing for a security note to be about.** It is
deleted rather than amended because an amended note would keep teaching a reader to think about
confining something that does not exist, and the next person to read it would reasonably conclude
the capability is merely disabled.

What actually happened, kept in one paragraph so the cost is legible and nobody re-runs it: the
flag layer was measured not to confine (`--allowedTools` leaked the secret in three separate
probes, and an *empty* allowlist means no restriction rather than nothing allowed). A seatbelt
profile the repo owned did confine, provably — but the price kept rising as the live arm was
actually run. It needed the node toolchain, then a PATH built only from granted directories (an
inherited PATH pointed the child's shell at a homebrew `bash` it could not read, and the session
died in dyld before reaching a prompt), and finally read access to the login keychain, because a
confined session cannot authenticate without it. Each step was defensible; the direction was not.
Deleting the surface is the only version of this with nothing left to verify.

The full history is not lost — it is in this file's git history and in board row 21, which records
the mechanism, the probes and the descope together.

**Kept from the deleted section, because it outlived the spawn:** `buildPointer`. The briefing a
session receives is the same words whether a machine or a human delivers them, which is why board
row 15 (the summon affordance) makes it the single source of truth for both and moves it into
`@zettel/marginalia`. It stays in `watch/dispatch.ts`, uncalled and gated, until that slice.
