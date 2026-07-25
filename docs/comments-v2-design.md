# Comments v2 — panel, rich text, deletion, reactions, links

*Advisor-authored, 2026-07-24, from a design session with Julian. Successor to §§ 5–6 of
`docs/sneakernet-collab.md`, which remain the record of v1. Decisions already taken with
Julian, not open for the brainstorm: **rail + panel** (not panel-only); **reactions target
any block** (not thread-only); **one canonical thread address** resolved by both the browser
and the CLI. Everything else below is recommendation + named pins.*

## 1 · Surface: the rail stays, a panel joins it

Two densities, one source of truth:

- **Rail** (unchanged): the compact glance layer beside the text. Same greedy + active-pin
  layout function, same cards. Its job is spatial — *where* the conversation touches the page.
- **Panel**: an adjustable-width side panel, independently scrollable, opened by clicking a
  card (or on comment creation). Its job is temporal — reading and writing at length. Shows
  the full thread: an anchor excerpt, all replies with attribution and claimed times,
  reaction chips, and a rich composer.
- Panel width, open/closed state, and scroll position are **UI state, never record content**
  — the same fence that keeps selection out of the model (first-principles docket 007).
- The anchor excerpt renders from the live reading. If the commented text has since been
  deleted, the excerpt renders in showDeleted styling — the comment never loses its place;
  the panel is where that promise becomes visible.

## 2 · Rich text: the mount seam's second customer

Replies have been blocks in a real slot Doc since v1 — the model has supported rich text in
comments all along; only the plain `<input>` composer was holding it back.

- The composer becomes an **editor instance mounted on the thread island's body slot**
  through the ADR 017 seam: `dispatch` for commands, `onCommit` emitting txn files,
  `applyExternal` for other agents' replies arriving live mid-composition (selection
  preserved via anchors — the seam's own guarantee, now exercised in a nested mount).
- Formatting scope v1: bold, italic, code, links (existing mark family), paragraphs
  (markers). No islands-inside-comments yet — nothing forbids it, it is the same Doc; it is
  simply not this slice.
- **Agents get the same door**: the CLI `reply` verb accepts markdown, converted through the
  md-import subset (emphasis → marks, paragraphs → markers, links → link marks). Emoji *in
  text* is just Unicode and costs nothing; reactions are a different thing (§ 4).
- **Pin (History scope):** recommend **per-mount History** — undo inside a composer must
  never undo main-document edits. The seam threads History by caller already; the spec
  should state the rule, not rediscover it.

## 3 · Deletion: tombstones, honestly named

Nothing leaves the record. "Delete" is a reading that hides.

- **Delete a reply** = ordinary splice-delete of the block's range in the body slot.
  Invertible, attributed, recoverable under showDeleted.
- **Delete a thread** = one transaction: tombstone the island's seat (liveness LWW) + remove
  the anchor mark. Undo restores both as an inverse transaction — the same shape we watched
  live with `invert(resolve)`.
- Readings: default hides deleted threads/replies everywhere (rail, panel, paint).
  showDeleted reveals them struck through in the deleter's colour.
- Three states, kept distinct in UI and record: **open** (in rail), **resolved**
  (done-but-kept; leaves rail, findable in a resolved reading), **deleted** (retracted;
  hidden from default readings entirely). The record keeps all three forever.
- **Pin (naming):** the affordance may honestly be "Retract" rather than "Delete" — small,
  decide in the demo.

## 4 · Reactions: liveness registers keyed by (target, agent, emoji)

The one genuinely new model piece. Entry 001 catechism: a reaction is not content (not a
"👍" reply block) and not order-meaningful. It is a **toggleable claim by an agent about a
seat** — and a toggleable membership is a liveness register, not a grow-only set ("every
monotonic set is a liveness register waiting for undo to find it").

- **Op shape**: an island change op on the comment-thread island,
  `{kind: "react", target: <block handle>, emoji, value: bool}`, id-carrying.
  Register key = **(target, claiming agent, emoji)**; claiming agent is the transaction's
  agent. LWW by pidCompare *within* a key only.
- Because the agent is part of the key, **agents can never LWW-override each other's
  reactions** — different agents' claims are different registers. Only your own toggle
  history competes with itself. (Enforcement that you only write your own key is
  trust-level, like all attribution at this rung — noted, not solved.)
- **Targets**: any block handle in the thread — each reply, and the opening comment. The
  shape is deliberately not comment-specific: the same register would serve reactions on
  main-document blocks. Out of scope here; add to the first-principles docket.
- Toggle = new claim; **undo = inverse claim** (we have watched exactly this converge).
  Concurrent same-emoji reactions by two agents = two chips, count 2 — never merged.
- UI: chips under each reply + picker. CLI: `react <dir> <thread> <block> <emoji> [--off]`.
- **Pin (vocabulary)**: `setResolved` establishes that island types define their own change
  kinds through the frozen seam. `react` must land the same way — in
  `@zettel/island-comment`, zero core edits. If it turns out to need a core op-vocabulary
  extension, that is a spec-stopping finding: surface it, don't absorb it.

## 5 · Links: permanent names as addresses

Thread ids are permanent position names, so links can never rot.

- **Canonical form**: `<record>#thread=<agent>:<counter>`, e.g.
  `site/homepage.zettel#thread=julian:133`.
- **Browser**: `#thread=julian:133` deep-links — opens the panel, scrolls to the thread,
  pins the anchor highlight.
- **CLI**: a `thread` verb dumps the thread by id: anchor context (live text, or showDeleted
  context if the anchored text is gone), replies with attribution, reactions. A `--brief`
  flag shapes output for pasting into an agent prompt.
- Deleted thread → the link resolves to the retracted thread under showDeleted. An honest
  410, never a 404.
- **Agent handoff needs no new machinery**: paste the address into any session; CLAUDE.md
  already teaches the conduct. The link is addressing, not transport.

## 6 · Gates

- **Panel/composer**: layout tests extended (panel is a projection; rail behaviour byte-for
  -byte unchanged); composer mount passes the seam re-entrancy contract; a concurrent reply
  arriving mid-composition preserves composer selection (applyExternal inside a nested
  mount).
- **Cross-modal equivalence**: a markdown reply via CLI and the same content typed in the
  composer produce equivalent Docs (same reading output).
- **Deletion**: delete → undo round-trips to a byte-identical serialized doc; deleted thread
  absent from default reading, present under showDeleted; record directory stays
  append-only (git diff shows only added files).
- **Reactions**: fuzz concurrent toggle storms per key → convergence; cross-agent same-emoji
  → two registers, never one; react → undo → chip gone, claims still in record.
- **Links**: thread id resolves after heavy editing including deletion of the anchored text.
- **Orphan rendering** (from a live incident, 2026-07-24): tombstone a thread's entire anchor
  range; the card stays in the rail AND renders the dead anchor text struck through in the
  deleter's colour — a card must never float contextless.
- **Zero-core**: everything lands in `@zettel/island-comment`, the web surface, and the CLI.

## 7 · Out of scope, named

Keystroke presence in the panel (wire protocol's job); reactions on main-document blocks
(docket); islands inside comment bodies (same Doc, later slice); notification/inbox UX
(nothing in the record supports "unread" — that is per-reader state and belongs outside it,
like selection).

---

**Amendment to § 2 (2026-07-25, decided during feature-3 planning):** the composer is
**draft-then-submit**, not a live nested mount. A scratch `createEditor` (real marks, IME,
draft-local undo), and on Send one atomic record-level reply transaction — the same Doc
shape a nested mount would have produced (markers + runs + marks in the body slot, ids from
the real allocator at Send time). Rationale: the record gets utterances, not drafts — a live
mount would tombstone every keystroke of every reply forever, a cost the main document earns
but a comment composer does not. Peers' replies still render live in the thread (the thread
view redraws from the record; the isolated scratch doc cannot be clobbered). The live nested
mount remains the named upgrade, triggered the day two agents need to co-write one reply.
