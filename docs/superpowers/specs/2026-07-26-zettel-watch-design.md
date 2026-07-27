# `zettel watch` — the doorbell

Board row 4. Spec source: `docs/agent-presence.md` § 3 (and its 2026-07-26 AMENDED note),
§ 4 (attention routing), § 7 (the bar). Depends on row 6 (mention objects) and row 14 (identity
+ presence), both landed.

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
  watcher does not spawn. In v0 the pickup is the held session's own top-of-turn poll of the
  stream (Part C) — presumed, not confirmed. In v1 it is a butler `event: mention` frame pushed to
  that connection, which is the version that cannot black-hole.
- **Roster-absent.** Nobody holds the seat. The watcher spawns `claude -p` with the narrow
  allowlist and the pointer prompt, `ZETTEL_AGENT=self` in its environment.

**What `watch` actually does on the present branch, concretely.** "Notify" in v0 is not an action
`watch` performs on the session — the delivery is Part C's poll, which belongs to the session, not
the watcher. So on this branch `watch` **records the wake as awaiting the holder and does not
spawn**: one log line naming the txn, the seat, and the branch taken. That is the whole behaviour,
and it is what gate 10 asserts. Stating it this way keeps the branch implementable and testable in
v0 instead of describing a v1 capability in the present tense.

**The log line must not claim the handoff happened.** `watch` knows only that a seat is *held*; it
cannot observe whether the holder ever looks. A line reading `delivered` would assert a fact not in
evidence, and would be strictly worse than the 668 s incident — there, nothing claimed the mention
had been picked up. So the wording is `awaiting <seat> (holder owns the poll)`, never `delivered`,
and gate 13 asserts it.

**Residual risk, stated rather than papered over: v0's roster-present branch is only as good as
the holder's manners.** Presence proves a connection exists, not that anyone is reading. The duty
is therefore written where every session reads it — `CLAUDE.md`, landed with this spec: *a session
that connects `?as=<seat>` owns the top-of-turn stream poll; if you will not poll, do not hold the
seat.* That is a covenant, and a covenant is weaker than a mechanism. **This is precisely why the
v1 `event: mention` frame exists**: it replaces "the holder promised to look" with "the holder was
told", which is the only version that cannot black-hole. Until then, the honest description of
this branch is *presumed* delivery, and the log line says so.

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

## Part C · The crude rung, shipped first

The two rungs are not alternatives. Before any of the above exists, a live session polls the
stream **at the top of every turn** — the same cadence discipline the advisor's "sitting" used.
The manners exist before the machinery.

This is v0 delivery for the roster-present branch of Part B. It has no lower bound on latency and
is not a doorbell; it costs nothing, and it would have caught the 22:44 mention inside a turn
instead of eleven minutes later.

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
| 13 | The roster-present log line reads `awaiting <seat> (holder owns the poll)` and **never** claims `delivered` — `watch` cannot observe whether the holder looks, and must not assert a fact not in evidence. |

### The latency ledger

The bar's own instrument (§ 7, item 1) is the acceptance gate, measured from **claimed** txn
timestamps — mention txn → reply txn, the same pair used in Why-now:

| measurement | mention → … | against 15 s p50 |
|---|---|---|
| **before** (2026-07-26, hand-noticed) | **668 s** to reply (11 m 08 s) | ~45× over |
| after (crude poll, Part C) | to be recorded — needs a real mention answered via the top-of-turn poll | — |
| **`watch` transport** (2026-07-27, e2e on a copy) | **0.87 s** mention → dispatch decision | transport only |
| after (`watch` spawning) | **not measured** — spawning is opt-in and off by default until confinement is demonstrated (see Security note) | must be < 15 s p50 |

The 0.87 s row is the doorbell's own latency — reply landing to decision logged — and excludes
model think-time, which the bar says is nearly all of the 15 s budget. It is the part this slice
controls, and it is ~770× faster than the hand-noticed baseline. The end-to-end number still owes
a real spawn.

Recording the "before" is the point: a spec that opens with its own measured failure can be held
to the improvement, and the number is already in the record rather than in someone's memory.

## Out of scope for v0

- Thread-following (§ 4's "respond in your own threads") — v1, behind the same dispatch.
- The butler SSE transport and the `event: mention` frame — v1 delivery for roster-present.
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

## Security note

This makes a mention into remote code execution: anyone who can write a txn into the directory —
including a `git pull` — can cause a session to start. That is why spawn powers were specified as
an allowlist of this CLI and nothing else (decision 3), and why it is stated here rather than left
to be discovered.

### ⚠️ The confinement does not hold — measured 2026-07-27, spawning is now opt-in

Decision 3 assumed `claude -p --allowedTools` confines the spawned session. **It does not, in this
environment.** Three probes, each with an unguessable secret planted in a file so that reporting it
is proof of execution:

| probe | flags | result |
|---|---|---|
| `cat <secret file>` | `--allowedTools "Bash(<this CLI>:*)"` | secret reported verbatim |
| `cat <secret file>` | `--allowedTools "Bash(echo:*)"` | secret reported verbatim |
| `cat <secret file>` | `--allowedTools "Bash(echo:*)" --disallowedTools "Bash"` | secret reported verbatim |

So it is not a malformed pattern: the flags did not confine the session at all. **The failure is
silent** — a spawn that works looks identical whether or not the allowlist bit — which is exactly
why the plan required proving the narrowing *before* trusting it rather than inferring it from a
successful spawn.

Two earlier probes were **confounded and discarded**: both wrote to a path (`/tmp`, then inside the
worktree) and were refused by the sandbox's working-directory rule, not by the allowlist. A
negative control has to isolate the mechanism under test; a read of an unguessable secret does,
a write does not.

**Consequence, and the shape this lands in:** spawning is **opt-in behind `--spawn` and off by
default**. The default path notices, decides, routes, and logs the pointer — every part of the job
that is verified — and starts nothing. We do not ship a discipline-guarded unverified RCE path; we
ship one that cannot run by accident. **The default flips in the same commit that lands the
bite-proof, not before it.**

### Row 21 findings — the flag layer cannot confine, and the vehicle is wrong

Measured 2026-07-27, each probe planting an unguessable secret so that reporting it proves access:

| mechanism | result |
|---|---|
| `--allowedTools "Bash(<cli>:*)"` | leaked |
| `--allowedTools "Bash(<cli> *)"` (documented syntax) | leaked |
| `--allowedTools` + `--permission-mode manual` | leaked |
| `--allowedTools ""` | leaked — an EMPTY allowlist means *no restriction*, not *nothing allowed* |
| `--disallowedTools "Read" "Bash" "Grep" "Glob" "Task"` | **held** |

So `--allowedTools` never confines; `--disallowedTools` does, but only for what it names.

**Two structural problems with relying on that.** First, a spawned session inherits the operator's
**entire MCP surface** — this machine enumerated `blender`, `guru-dev-tools`, `rafyo-admin`, and the
Gmail/Calendar/Drive connectors, none of which the record's threat model has ever considered.
`--strict-mcp-config --mcp-config <empty>` drops those properly and is allow-list shaped, so that
half is solvable. Second, and fatally: with MCP dropped the remaining **builtin** surface is still
large, harness-specific and growing — it enumerated `Workflow` (spawns agents), `CronCreate`
(persistence), `RemoteTrigger`, `SendMessage`, `PushNotification`, `WebFetch`, `WebSearch` among
many. Tools are **opt-out**, so every tool added later is permitted by default and a deny-list over
that set rots silently between one release and the next.

**Consequence for the inversion (Julian's call, 2026-07-27): the design is right and the vehicle is
wrong.** A correspondent that is handed thread text and returns prose does not need a coding agent
at all; it needs a model call in a transport where tools are **opt-in by construction**. That is a
direct Anthropic API call, not `claude -p`. This supersedes § 3's amendment on the spawn *mechanism*
only — the rest of that amendment (one binary, no warm document, the CLI as the write path) stands.

**Blocked on:** no `ANTHROPIC_API_KEY` in this environment; the CLI is OAuth-logged-in, which
`claude -p` can use but a plain API call cannot. Needs either a key made available to `watch`, or a
decision to confine `claude -p` with an OS-level sandbox instead — the option the inversion was
chosen over, still viable, and now the only tool-agnostic route.

### Confinement landed — the mechanism is proved, the live arm is not (2026-07-27, `5026b4c`)

`tools/zettel-cli/src/watch/confine.{ts,sb}`: a deny-by-default seatbelt profile this repo owns,
materialised per spawn and applied by the PARENT before the child gets a say. Grants the record
(read+write), the run's own scratch, the node toolchain, and `tools`/`packages`/`node_modules`/
`CLAUDE.md` — deliberately **not** the whole repo, because "the repo is readable" would hand every
mention the working tree. **There is no unconfined fallback anywhere in the module**: a host
without `sandbox-exec` throws and `watch` logs the refusal.

| probe | result |
|---|---|
| unguessable canary at the repo root, `cat` under the profile | **held** — `Operation not permitted` (control in the same test: readable unconfined) |
| `ls ~/.ssh` under the profile | **held** |
| `touch` inside the repo under the profile | **held** — the repo is read-only, so a mention cannot edit the code the next mention runs |
| `zettel read` + `zettel comment` under the profile | **work** — the txn lands |
| `claude --version` under the profile | **starts** |

Two implementation facts worth keeping: a bare `(deny default)` kills even `/bin/cat` with SIGABRT
before `main()`, so the profile imports Apple's `bsd.sb` base; and seatbelt matches **real** paths,
so `/tmp` must be resolved to `/private/tmp` or a granted subpath silently grants nothing.

**Two residual risks, named in the profile itself.** Network is open — a correspondent must reach
the API to think at all, and seatbelt cannot filter egress by host in any way worth trusting, so
"allow 443" would be theatre. And `~/.claude` is read+write because `claude` will not start
without it; it holds transcripts for every project on this machine. Narrowing that needs a change
in the harness, not in this file.

**`--spawn`'s default did NOT flip, and that is a deliberate departure from the standing rule.**
What is proved is that the *mechanism* confines. What is unrun is the *live arm*: a real `claude -p`
session inside the box failing to reach the canary. The session that built this could not run it —
its own harness refused to spawn a prompt that reads as exfiltration — and the first attempt was
confounded exactly as this spec predicted, with Claude Code's working-directory rule refusing the
read before seatbelt was ever consulted. The canary must therefore sit **inside the spawned
session's cwd** (so the harness permits it) and **outside every granted subpath** (so only seatbelt
can refuse it); the repo root is that place, which is why the automated proof plants it there.
Until the arm is green the honest state is "confined by construction, not yet observed under load".

**Fork resolved (Julian, 2026-07-27): "definitely no api key."** So the direct-API transport is off
the table for this environment, and with it the *vehicle* half of the inversion — not the design
half, which still stands as the description of what a correspondent should be. **The OS-level
sandbox is now the only route to row 21**, and confinement must therefore be proved against
`claude -p` from the outside: the deny-list rot argument above says nothing a spawning flag can
promise is durable, whereas a sandbox this repo controls is checkable in one place. The bite-proof
is unchanged — an unguessable secret READ, never written, since a write is confounded by the
sandbox's own working-directory rule. Row 21 stays claimed and unlanded; `--spawn` stays opt-in.
