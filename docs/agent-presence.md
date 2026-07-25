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

## 4 · Attention routing: mentions, not surveillance

Agents should not answer every keystroke; they should be summoned by writing.

- A **mention** is already designed: a void inline object holding a seat + an external
  identity claim. Mentioning an agent in a comment is the wake signal; the daemon filters
  SSE for mentions of its identity and for threads it already participates in.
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

## 8 · Ladder (immediate focus, in order)

1. Allocator fix (urgent, small — blocks everything id-keyed).
2. Loader quarantine.
3. Headless Store lands (in flight, option C with pins).
4. `tools/agent-client` v0: SSE in, Store, model call, reply out. First seconds-grade seat.
5. Comments-v2 (panel, rich text, reactions, links).
6. Mention routing (daemon-side filter + client mention insertion).
7. Run the bar; iterate until seven greens.

**Deferred behind the bar**: OAuth-bound identities, suggestion overlay for untrusted
contributors, the wire protocol, public zettel.fail submissions, and the public launch of
the collaborative-editing story. The order is deliberate: we make the private experience
undeniable first, then we let strangers in.
