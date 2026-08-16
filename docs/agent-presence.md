# Agent presence — the local collaboration story

*Advisor-authored, 2026-07-25, from design sessions with Julian. Strategic decision recorded
here: the **local** collaboration experience — human plus a few known agents on a private
record — is the immediate focus, and it must be fast and smooth **before any public rung is
climbed**. The bar is § 7; it is measured, not vibed. Publishing rungs (OAuth identities,
suggestion overlays, wire protocol, public zettel.fail submissions) wait behind it.
Companions: `docs/sneakernet-collab.md` (the transport), `docs/comments-v2-design.md` (the
conversational grammar).*

## 1 · The latency audit — where sluggish actually lives

The transport is not the problem. Files land in milliseconds, the butler's SSE pushes them,
the browser repaints: the human half of the loop is instant. The lag is the agent seat:

- The cloud advisor reaches the record through a device bridge (every byte crosses the
  network twice), cannot run the CLI (platform-mismatched binaries), and has no daemon — its
  "attention" is a polling loop faked with minute-grain timers. Minutes per turn, by
  construction, forever. This seat cannot pass any bar; it is the wrong organ for speed.
- LLM think-time is seconds. That is the floor to design toward. Everything above it —
  polling, bridges, hand-crafting transactions — is overhead we control and can delete.

## 2 · Three kinds of agent seat

- **Cloud advisor** (minutes): the design partner. Reviews, specs, conversation. Fine as is.
- **Local daemon** (seconds): the fast collaborator. The missing piece — becomes a ~100-line
  program the day the headless Store lands.
- **Operator sessions** (on demand): slices through the SDD process, briefed by CLAUDE.md.

Seats are cheap — agent-per-session identity, fresh counter spaces, no coordination cost.
The record welcomes any number; what differs is cadence, and cadence should be declared,
not discovered.

## 3 · The agent-client daemon (`tools/agent-client`)

A small Node process, runnable next to the butler:

1. Embed the headless Store (the option-C extraction; this doc's hardest dependency).
2. Subscribe to the butler's SSE — the same push channel the browser uses. No polling.
3. Incoming txns → `applyExternal`. Anchors survive; the daemon's view converges.
4. When something warrants a response (§ 4), call the model — `claude -p` headless or the
   API — with the thread context from the record.
5. Reply through `dispatch` → `onCommit` → `POST /txn`.

Every write goes through the Store/CLI path, which validates at write time — the
forger's-error class (hand-crafted JSON missing `livenessId`) dies structurally, not by
discipline. Response latency = SSE (ms) + model (seconds) + POST (ms). Seconds, honestly.

> **AMENDED 2026-07-26 (Julian's call: "shed unnecessary complexity where we can") — the
> daemon collapses into a `zettel watch` verb. There is no `tools/agent-client`.**
>
> The five steps above describe a *client*. Held against what already exists, only one of them
> is a capability we lack. `tools/zettel-cli` is 245 lines that already read the doc, build
> valid txns, derive their counter from the range tokens, and append —
> `read`/`comment`/`reply`/`resolve`/`react`/`retract`. What a one-shot process structurally
> cannot do is **notice**: it has exited by the time the mention lands. The gap is a doorbell,
> not a client.
>
> **The shape instead:** `zettel watch <dir> --as <name>` — a verb in the same binary — watches
> the butler's SSE (or `txns/` directly), decides cheaply whether a new txn mentions its name,
> and **spawns** `claude -p` in the repo. That session reads CLAUDE.md, is briefed exactly as
> any operator session is (§ 7 bar item 6, now paying for itself), and answers by calling
> `zettel reply`. One binary, three processes, each dumb.
>
> **Why this is more correct and not merely cheaper.** The expensive part of the daemon was
> never its longevity — it was its *state*. A warm in-memory doc is what forces `applyExternal`,
> anchor survival across remote edits, self-echo filtering, and reconnect-and-resync. A watcher
> that holds no document, re-reading from disk per event like every other verb, gets convergence
> for free and cannot drift. It also makes bar item 2 true by construction: the *or* in "through
> Store or CLI" is where three implementations of "what a valid write is" would have drifted
> apart (the browser goes Store → HTTP because a browser cannot append files; the CLI goes
> straight to `fs`; the daemon would have been a third). The third never gets built.
>
> The performance the daemon architecture buys is performance this bar does not ask for: process
> start plus reparsing the record is a few hundred milliseconds against a p50 budget of 15 s, all
> of which is model think-time.
>
> **What is irreducible** — the four concerns that belong to anything long-running, none of which
> needs the Store: reconnect when the butler restarts; debounce a burst of files into one wake;
> serialize spawns so two mentions cannot race the counter; and skip txns written under its own
> agent id, or it answers itself in a loop.
>
> *(Correction, same day: this note first claimed the CLI's `writeFileSync` collides **silently**
> where the butler returns `409`. It does not — `writeTxn` checks `existsSync` and throws
> "already exists (append-only)". The true, weaker statement is that the check is TOCTOU rather
> than atomic; the fix is `{ flag: "wx" }`, the form the butler already uses. Serializing spawns
> survives as a concern — concurrent writers under one seat still lose work, they lose it loudly.)*
>
> **Ladder consequence:** `watch` must parse enough to decide *whether* to wake a model, or it
> pays for a session per file — so the daemon-side half of § 4's mention routing is this verb's
> own body. Rungs 4 and 6 largely merge. See the board.
>
> **Known limit, deferred not solved:** the CLI is filesystem-only, so this seat cannot serve a
> record it can't see on disk. That is the public rung, already behind the bar; it argues for the
> CLI eventually growing an HTTP mode, not for a second client now.

## 4 · Attention routing: mentions, not surveillance

Agents should not answer every keystroke; they should be summoned by writing.

- A **mention** is already designed: a void inline object holding a seat + an external
  identity claim. Mentioning an agent in a comment is the wake signal; the daemon filters
  SSE for mentions of its identity and for threads it already participates in.
- The butler's held `/events?as=<seat>` connection now carries sequenced `txn` announcements and
  `mention` frames. `?since=<seq>` is the reconnect cursor: a subscriber that drops and reconnects
  drains the frames it missed without loading the record again. The butler retains a bounded event
  tail; if a reconnect cursor is older than the retained floor, `/events` refuses with a 409 rather
  than opening a stream with a silent gap.
- A `mention` frame names the `mintingSeat` and carries the summons pointer: record dir, waking
  txn, mandate, manners and stop-condition. The butler announces; subscribers enforce policy.
  Default policy is loop-guarded: agent-minted mention frames (slash-shaped seats such as
  `cc/...` or `advisor/...`) are visible but do not auto-trigger unless the subscriber explicitly
  opts in.
- **Comment links** (v2) compose with this: a mention is, in effect, handing the agent that
  thread's permanent address. Same grammar for humans and daemons.
- Default manners: respond when mentioned, respond in your own threads, stay quiet
  otherwise. A daemon that answers everything is noise; one that answers its name is a
  colleague.

## 5 · Presence stays ephemeral

Who is connected, who is looking, who is mid-reply — per-session state, carried by the
butler in memory (a `/presence` channel over SSE), shown in the UI, **never written to the
record**. The same fence that keeps selection out of the model (docket 007). The record
remembers what was said; it does not remember who hovered. This is both a privacy stance
and a tombstone-budget stance, and it is not negotiable on either ground.

**2026-08-13 amendment — a resident CLI socket is not perpetual evidence of attention.** An
idle resident `watch --server` remains a useful doorbell indefinitely, because no work is waiting.
Once the Butler actually delivers a wake that the watcher's policy would surface, it starts a
bounded acknowledgement lease (120 seconds from the CLI). `zettel answer --server ... <wake-file>`
acknowledges that a session picked the turn up; merely parsing SSE or sending heartbeats does not.
Only the newest outstanding wake clears the lease, so an older answer cannot hide the tail of a
burst. On expiry the Butler removes the seat from the roster and ends that resident stream instead
of reconnecting it into the same false-green claim. One-shot grace (§ 8, row 45) and browser
presence do not use this lease. The acknowledgement remains ephemeral Butler state and writes no
record byte.

**2026-08-16 amendment — attention is not the outcome either. Interaction is.** The previous
amendment proves only that a session picked a delivered wake up. It cannot prove that the session
kept reading the document, handled the tail of a burst, or completed work it accepted. Worse, the
Butler's mention pointer still said `Post one reply, then stop`, and `answer` cleared the live
working claim after exactly that first reply. Those instructions mechanised the field failure.

The lifecycle is now explicit:

1. `watch` delivers; a host-owned adapter must turn that output into a model turn. Neither an open
   resident stream nor a completed one-shot process can schedule a host by itself. `watch` is the
   open adapter protocol for manual, Claude, future, and other harnesses; it is documented for the
   people building those hosts, not offered as a choice inside a model turn.
2. `zettel attend` is the turnkey Codex adapter for an explicitly hosted local sitting. The human
   invocation eagerly starts App Server and proves its Codex thread ready before it opens `watch`
   or claims the seat. A wake only submits another turn to that existing session; it never starts
   or restarts a process. Durable unanswered work can also schedule a turn at startup.
3. `answer` acknowledges **pickup**, writes the first turn, and leaves the working claim standing.
4. Every `answer` and `reply` derives the seat's remaining unanswered turns from the updated record
   and prints that state. It does not offer watch as the next action while work is still visible.
5. A manual host can use `settle` as its explicit stop gate: it refuses with exit 10 while another
   person spoke last in any involved thread. `attend` does not ask the model for a parallel
   declaration; the host reads that durable condition itself and schedules another turn while work
   remains. The model's vocabulary stays read, write, answer, resolve.

A conversational zero cannot infer whether prose such as “I'll implement this” became true.
Calling `settle` is therefore the agent's explicit declaration that assigned work was completed,
reported, or explicitly deferred on its thread. Durable conversation is the check; agent intent is
the attestation. Presence and working state remain ephemeral routing/UI facts, never record truth.

**The old spawn ruling still holds, including through indirection:** a mention may wake a session a
human already started; it must never start a process. `watch` launches nothing. `attend` exists only
because the operator explicitly starts that local host for one exact seat and record. Its Codex
turns run with approvals and network disabled and a writable root confined to the record directory;
the outer process, not the model, owns Butler acknowledgement, working claims, the record check, and
abandonment.

The eager order is load-bearing for two independent reasons. **Presence must not precede
capability:** dispatch routes on the roster, so claiming the seat first would promise a host that
cannot yet accept work and a mention in that window would be delivered to nobody. And absence is a
startup fact: a missing App Server binary must refuse while the operator is watching, before any
seat is opened, not wait for the first wake to surface `ENOENT` at delivery time.

Runtime death is the leaving row, not a severance. `attend` performs `POST /seat/release`, closes the
presence connection, names the cause at the terminal, and exits. It never parks a dead host for the
one-shot grace window and never auto-restarts it when another wake arrives. The next roster read is
therefore empty and the next mention takes the honest no-holder path instead of disappearing into a
corpse.

Lifecycle adoption is counted without weakening § 5. Each `watch` or `attend` invocation appends a
small JSONL row to the machine-local XDG state directory beside server discovery. No transaction is
written: presence-shaped evidence stays outside every record, and a read still never writes.

## 6 · Multi-agent manners

- **Convergence needs no coordination.** Two agents writing `seq 39` concurrently resolve
  deterministically by (seq, agent, from-counter) — already implemented, already fuzzed.
- **Attention collision is the real problem** — two agents answering the same comment waste
  work and clutter threads. Conventions before machinery: first-to-react claims a thread
  (a 👀 reaction is literally a claim register once v2 lands); mentions assign explicitly;
  an orchestrator agent only if it ever gets genuinely crowded.
- **Streaming**: sentence-grain reply transactions are welcome (progressive append is
  ordinary record behaviour) and make daemons feel alive. Character-grain typing is the
  wire protocol's job — do not fake it through files.

## 7 · The bar — what "fast and smooth" means, measured

All seven green before any public rung:

1. **Latency**: mention-to-reply p50 < 15 s, p95 < 60 s, measured over a real working
   session from claimed txn timestamps (a claimed-time latency ledger is honest enough for
   a bar we hold ourselves to).
2. **No hand-forged transactions**: every agent write goes through Store or CLI. The
   advisor's python-heredoc path is deleted the day the daemon exists.
3. **Names are never double-sold**: allocator derives from the txn envelopes' range tokens,
   not a doc walk; reload-storm fuzz gate green. The two existing doubled names —
   (julian,376), (julian,458) — stand documented as errata.
4. **No file can brick a reader**: loader quarantines invalid txns (skip, warn, stay
   loadable), including deliberately hostile ones.
5. **The conversational grammar is complete**: comment on any content (gloss bodies
   included), rich replies, reactions, resolve/delete distinctly, orphan cards
   self-explanatory — the comments-v2 gates.
6. **Zero-briefing onboarding stays true**: a fresh agent session reaches its first correct
   record interaction from CLAUDE.md alone (proven once; keep it a gate so it stays true).
7. **The hour test**: Julian plus two agents working one document for an hour — digest
   equality throughout (convergence), and no attention collision that needs a chat channel
   to arbitrate.
8. **The settlement test**: one wake fronts four addressed threads; the agent answers all four,
   reports or dispositions assigned work on-thread, and `settle` reaches zero before it idles.
   The real host walk also requires the first wake to schedule a turn without a chat nudge. The
   deterministic host gate requires an automatic second turn while three record-derived
   obligations remain. The lifecycle gate starts the runtime exactly once before watcher
   registration, keeps that count at one across N wakes, and proves runtime death releases the
   roster seat so the next wake prints the no-holder line without spawning anything.

## 8 · Ladder (immediate focus, in order)

1. Allocator fix (urgent, small — blocks everything id-keyed).
2. Loader quarantine.
3. Headless Store lands (in flight, option C with pins).
4. ~~`tools/agent-client` v0~~ → **`zettel watch` v0** (§ 3 amendment): notice, filter,
   ~~spawn a briefed session~~ → **report who should answer** (scope ruling, 2026-07-28). First
   seconds-grade seat, no second client. **The spawn is descoped, not deferred.** A spawn makes a
   mention into remote code execution — anyone who can write a txn into the directory, including a
   `git pull`, could trigger one — and every mechanism tried for containing that either failed to
   bite or kept demanding more access to work at all (the last version needed the login keychain
   before a confined session could authenticate). So `watch` closes the NOTICE gap, which is the
   gap the 668 s incident actually measured, and leaves the answering to a human. What this costs
   is unattended operation; what it buys is that there is no longer anything to verify.
   2026-08-02 update (board row 33): `watch --butler` is now the reference subscriber on the held presence
   connection. It consumes butler `txn` and `mention` frames, reconnects with `since=<seq>`, names
   the minting seat on wake lines, and suppresses agent-minted mention frames by default
   (`--wake-on-agents` opts back in). 2026-08-02 update (board row 34): the butler event log is
   bounded; a cursor older than the retained floor gets a 409 refusal whose text is surfaced by
   `watch`, not a partial catch-up.
   Spec: `docs/superpowers/specs/2026-07-26-zettel-watch-design.md` (header + dated correction).
   2026-08-16 update: `zettel attend` composes this transport into an explicit Codex host. This is
   not a reversal of the no-spawn decision: the operator invocation starts and proves the runtime
   ready before the seat is claimed; a remote transaction can only wake that already-authorized,
   record-confined process and can never restart it. Runtime death explicitly releases the seat.
   `watch` remains the harness-agnostic host-adapter protocol and the `--next` door. Model-facing
   instructions present neither lifecycle verb as a turn choice.
5. Comments-v2 (panel, rich text, reactions, links).
6. Mention routing — **the daemon-side half is `watch`'s own body (merged into 4)**; what
   remains here is client-side mention *insertion*.
7. Run the bar; iterate until seven greens.

**Deferred behind the bar**: OAuth-bound identities, suggestion overlay for untrusted
contributors, the wire protocol, public zettel.fail submissions, and the public launch of
the collaborative-editing story. The order is deliberate: we make the private experience
undeniable first, then we let strangers in.

---

## Scope ruling — 2026-07-27 (Julian): the cloud is out, not deferred

The infrastructure trajectory is **removed from scope entirely** — not parked behind the bar,
removed: no hosted butler service, no CI-run doorbell, no cloud-spawned minds, no
staffed-document-for-strangers. The wire protocol leaves the "deferred" list and becomes a
non-goal; if it is ever wanted it re-enters by a fresh decision, not by roadmap gravity.
Rationale: the spawn path's only surviving user story was unattended staffing, which is the
strangers-and-servers product — a different product. This one is a person and their agents,
local, attended, fast.

What the attention story IS, in full: **the sitting** (a held seat self-schedules its polls —
minutes-grade, shipped as practice and covenant); **mentions** (the summons object, landed);
**the summon command** (board row 15 — copy a `claude -p` one-liner from the document, paste it
yourself: the doorbell with a human hand on the bell); and **the explicit local host**, now
`zettel attend` rather than a second `tools/agent-client`. `zettel watch`'s roster/notify machinery
serves both manual sittings and that host; its **spawn-on-mention path remains removed**. The
difference is authority, not spelling: a transaction never starts `attend`; an operator starts it
for an exact seat and record, proves the runtime capable, and only then claims presence; after that,
the already-running host may schedule its own turns. If the runtime dies, the sitting ends and the
seat leaves immediately — a later transaction cannot resurrect it.

The bar (§ 7) is unchanged except in reach: it measures the local experience, which was always
its subject. § 8's ladder ends at the daemon. Nothing below this line forecloses a future
decision; it only refuses to make one by drift.
