# Renudge — you cannot wake a sleeping session, so tell it when it wakes

*Design doc, 2026-08-30, **rewritten** the same evening after research killed its
first premise. Founded on the first margin-question card ever ticked
(`testing-colophon`, ruling turn `reply=579.anVsaWFu`): "Both, layered: link when
a session is registered, summon when none is." Then corrected twice by the
operator — first that the target is **chat sessions** (ChatGPT, Claude cowork)
reached through a **hosted MCP**, which have no watch mechanism at all; then by
a research spike ([ChatGPT](../../research/2026-08-30-mcp-push-chatgpt.md),
[Claude](../../research/2026-08-30-mcp-push-claude.md)) that settled whether such
a session can be pushed to. It cannot. This document is
what survives that finding.*

## 0. The spine, in one sentence

**No server can make a chat session speak** — so renudge is three honest things
instead of one dishonest one: the **door** tells a session what is owed to it the
moment it next acts, a **link** takes the human to a session that has to be
spoken to, and the **hub** spawns a fresh agent when the work must happen with
nobody present.

## 1. The finding that shaped this (evidence, not assumption)

Both surfaces were researched against primary sources on 2026-08-30:

- **The MCP spec (revision 2026-07-28) deprecated `sampling`** — the one genuine
  server→model channel — and permits push only while a client holds an open
  stream. No revision has ever had a mechanism to wake a disconnected client.
- **ChatGPT** tears its MCP session down per tool call (~1s lifetime), holds no
  connection between turns, declares neither sampling nor elicitation, and its
  one working async path (event-triggered Tasks) is hard-scoped to OpenAI's own
  connectors. There is no socket to push down when nobody is typing.
- **Claude.ai and Claude Desktop** declare neither sampling nor elicitation.
  Claude Code adds elicitation but mid-call only — which presupposes a human
  already started something.
- **The decisive detail**: Claude Code's client *receives* server notifications
  while idle and **never injects them into the model's context**. The bytes
  arrive; nobody reads them. Delivery is not attention — the same law this
  project met in a held seat that never polled, and in a runner that remembered
  *acted* instead of *answered*.
- **Both vendors' async paths spawn a NEW session** (OpenAI Tasks, Claude Code
  Routines). Neither wakes an existing one. The industry converged from both
  directions on the same answer: **you can spawn, you cannot wake.**

Design consequences, binding on everything below: no push arm, no delivery
tiers, no sampling, and **no affordance may imply that a session has been made
to answer**.

## 2. The door carries the work — the only channel that exists

When a seat acts through the MCP door — any tool that names its acting seat —
and that seat has unanswered mentions in that record, the tool's response
carries a notice. Today's read tools (`zettel_read`, `zettel_find`,
`zettel_list_records`, `zettel_export_record`) take no acting-seat argument, so
none of them can carry a notice yet — the door is ready for a read tool that
names one, but no such tool exists today:

```
⚠ 2 unanswered in testing-colophon — julian, "can you look at §3?" (reply=…)
```

- **Derived, never stored.** The notice is computed from the record with the
  same machinery `read --unanswered` already trusts. No new state, no flags to
  clear, no queue to drift from the truth. The record remains the queue.
- **Only when something is owed.** A response with nothing pending says nothing.
  Silence carrying no information is the correct default, and a connector that
  natters gets muted — which would cost the mechanism its only channel at
  exactly the moment something finally *is* owed.

  **This is not the silence ADR 021 forbids, and the two must not be confused.**
  [ADR 021, "silence at a boundary"](../../decisions/021-silence-at-a-boundary.md)
  governs silence *about acts*: something happened — a write, a skip, a
  failure — and a boundary that says nothing about it hides a fact its caller
  needed. A receipt is owed there because an act occurred. The notice channel is
  the opposite case: **nothing happened, and nothing is owed.** A notification
  in the absence of a debt is not a receipt; it is noise wearing a mechanism's
  clothes. The two rules point the same way — say exactly what is true, no more
  — and only look opposed because one governs events and the other governs their
  absence.

  The pull side keeps completeness underneath: `read --unanswered` remains the
  law that nothing can be lost to the quiet. The door's notice is a courtesy on
  top of a queue that was always readable, never a substitute for it.
- **It informs; it does not command.** The notice states what is owed and where.
  Whether the session acts is the session's business, and a briefed agent acts.
- **It names one, and claims nothing about which.** An early draft said
  *newest*, which the mechanism cannot support: selection is by the record's own
  order (never claimed time), and anchor order is not recency — a thread
  anchored low in a document can be older than one anchored high. No
  cross-thread causal signal survives into the materialized Doc, and inventing
  one for a courtesy notice would put a second definition of "owed" beside
  `read --unanswered`, which is the precise reader and the completeness law. So
  the count says how many, one is quoted as an example, the pick is
  **deterministic** for a given doc and seat, and no ranking is asserted.
- **Bounded, and shaped as quoted speech.** The notice carries record content —
  prose written by another member — into a model's context automatically,
  through a channel that reads as ambient system information rather than as
  document text the agent chose to open. Members are inside the trust boundary,
  so this is an amplification to bound rather than a vulnerability to close, and
  it is bounded two ways. **The snippet caps at 120 characters, ellipsized**: a
  mention is unbounded prose, and nine paragraphs must not ride every response
  until somebody answers. The cut is on a **code-point boundary** and the
  excerpt carries **no newline** — a cap that splits a character produces a lone
  surrogate that serializes as malformed JSON, and a notice riding every
  response is the last place to emit one. And **the attribution shape is deliberate, not
  decoration** — `julian, "…"` presents the text as *quoted speech from a named
  member*, which is data-shaped rather than instruction-shaped. Nobody
  may later "simplify" the notice into unattributed text: the attribution is
  what keeps a member's words legible as a member's words.
- **This needs no hosted MCP and no vendor cooperation.** It works today over
  loopback for Claude Code, and it is *already waiting* the day a ChatGPT
  connector first reaches a hosted zettel — which is the whole reason it is the
  first thing built rather than the last.

This does not wake a sleeping session. Nothing can. It makes the next thing the
session does — however trivial, whatever its human typed — the moment it
discovers the work itself, instead of the moment its human remembers to explain.

## 3. The registry — where a session lives, written by the door

- **Where:** `sessions.json` in the state directory beside `server.json`.
  Machine-local; transport never enters a Doc. Shipped (`sessions-state.ts`),
  readable (`zettel sessions`).
- **The writer is the MCP door, and only the door.** A seat that writes through
  MCP reveals its client identity as a side effect; that is the one moment the
  host can learn where a session lives. `zettel watch --session` was the first
  attempt and was **cut**: a flag can only serve sessions that run a CLI — the
  population the harness already addresses by name — while the sessions this
  registry exists for run no CLI and could never have used it. Two writers to
  one registry with different provenance was the second reason.
- **The row grows with its writer, not before it.** Today `{seat, url, at}`;
  what the door will actually know (client kind, MCP session identity) lands in
  the same commit as the door that writes it. A shape designed ahead of its
  writer is speculation.

## 4. The link, and the hub

- **The link** takes the human to a session that must be spoken to. It is not a
  fallback for a failed push; it is the honest primary affordance for every
  chat client, because §1 says there is nothing better.
- **The hub** (shipped) spawns a fresh agent for work that must proceed with
  nobody present. That is not "nudging the session" — it is hiring a stranger
  who reads the record — and naming it precisely is the difference between a
  user who understands what happened and one who wonders why the answer has no
  memory of the conversation.
- **The runner correction** (shipped this slice): a re-sent wake after its spawn
  exited without answering now spawns again, where the old size-bounded
  `acted` map suppressed it forever. Acted is not answered; the record decides.

## 5. The surface, and its vocabulary

The seat chip offers what is actually available for that seat's kind — a link
when a session is registered, a spawn when a runner answers, nothing when
neither. **The receipt says what happened and never more**: `rang cc/foo` for a
spawn, and for the door-carried notice, nothing at all — because nothing was
sent anywhere. No affordance says *notified*, *reached*, or *answered*. §1 is
why: a word that implies attention where only delivery occurred is the exact
lie this design exists to avoid telling.

Appearance is a gate, not a style note: the margin card shipped styleless
because no gate looked at it, and this slice looks.

## 6. Deferrals, named

- **Push, in every form** — deferred to the vendors, not to us. Re-open only on
  evidence that some surface both holds a connection while idle *and* injects
  what arrives into the model's context. The spec deprecating sampling makes
  this a bad bet, not a near-term wait.
- **The hosted MCP itself** — a slice of its own (exposure, auth, per-user
  record scoping), and a precondition for ChatGPT and cowork reaching a record
  at all. §2 is deliberately built to need nothing from it.
- **Cross-machine registries**, **nudge cooldowns**, **liveness detection** —
  unchanged deferrals; no evidence yet that any is needed.

## 7. The gates, red first

1. The door notice fires exactly when something is owed to the acting seat, and
   is silent otherwise — proven both ways, with the owed case asserting the
   record-derived count and the named turn's author, without asserting which
   owed turn is named (no ranking is claimed — see §2).
2. The notice never mutates the record: a tool call that carries one writes the
   same txns as the same call without one (assert byte-identical txn sets).
3. Answering the mention makes the notice stop, with no state cleared anywhere —
   proving it is derived rather than a queue that can drift.
4. The registry's window: `zettel sessions` prints rows, warns on bad ones, and
   says `no sessions registered.` when empty (**shipped**).
5. The runner's post-death respawn (**shipped**, gate green).
6. Chip vocabulary: the literal receipt strings are asserted; `notified`,
   `reached`, and `answered` appear nowhere in the surface.
