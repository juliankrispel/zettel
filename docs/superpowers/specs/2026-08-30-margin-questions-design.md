# Margin questions — a ruling you can tick where the conversation lives

*Design doc, 2026-08-30. Ruled into existence on the `testing-colophon` record's
main thread (Findings 3–4 and their amendments): Julian, handed an agent's
options as prose in a reply, said "it'd be lovely if I could tick a box" — and
when the box arrived appended to the document body (`zettel_ask`, CLI 0.52.0),
ruled that questions belong **in the margin**, not the main doc. Builds on the
body question card (`question-card.e2e.ts`, the editor's `/question` command,
`zettel_rule`), structured replies (v1 flat reply blocks, structured-writes
slice), and reply branching (`in-reply-to`, CLI 0.37.0,
`docs/superpowers/specs/` reply-branches slice).*

## 0. The spine, in one sentence

An agent's question lands as a **reply turn** in the thread where the
conversation is happening, the pane renders that turn as a **tickable card**,
and a tap mints a **ruling turn branched onto the question** that decides it
and summons the asker — the body card's whole contract, carried by flat reply
blocks with new marks, **no nesting extension**.

## 1. The scene to make boring

`cc/some-agent`, mid-thread, needs a decision. It calls `zettel_ask` with the
thread's handle, a question, three options, and its recommendation. Julian's
pane — already open on that thread — paints a new turn: the question sentence,
three option rows each with a **Choose** tap, one wearing the *Recommended*
label. He taps the second. A ruling turn appears branched under the question
turn, the card repaints as decided (chosen option named, taps retired), and
the asker's seat is summoned exactly as a body ruling summons it — the
watcher/hub wake fires, the agent returns, reads the ruling, and acts. Nobody
typed an answer at a card-shaped hole, and nothing touched the document body.

## 2. The carrier — flat marks, not nesting

Reply bodies are **deliberately flat** (v1; `ReplyInputBlock.nested` exists
only as *evidence of unsupported nesting*, and the MCP reply door refuses
nested lists by design). The card does not fight this:

- A question turn is ONE reply whose blocks are, in order: one block of kind
  **`question`** (the sentence), then two or more blocks of kind **`option`**
  (one choice each), at most one option carrying **`recommended`**.
- Grouping is positional: a turn holds at most one question, and every
  `option` block belongs to the `question` block above it. "A turn is one
  point" (agent instructions item 7) already says this; the builder enforces
  it (§ 5).
- `question` and `option` join the canonical reply builder's kind vocabulary
  (`packages/marginalia` `buildReply*`), which today refuses unknown kinds —
  the refusal stays for everything else, and old CLIs/browsers that meet the
  new kinds render them as plain paragraphs and list-items (named degradation:
  readable everywhere, tickable where the pane is new enough).

Explicitly **not taken**: a v2 nested reply format. Nesting would buy nothing
here that two flat kinds do not, and it would reopen the whole reply storage
contract for one feature.

## 3. The doors

- **`zettel_ask` gains `thread`** (a `thread=` handle) and optional `reply` (a
  `reply=` handle, for branching the question onto a specific turn — the
  `in-reply-to` carrier records it, as any reply may). With `thread`, the card
  is minted as a reply turn per § 2. Without it, the body card ships exactly as
  0.52.0 does — body questions stay legal (planning docs want them); *where*
  questions belong in a given record is the record's culture, not the tool's.
- **`zettel_rule` gains a reply-grain arm.** Today it accepts only body block
  handles. The margin option's address is **the question turn's `reply=`
  handle plus the option's ordinal** (0-based over that turn's `option`
  blocks) — stable because a ruled question freezes (§ 4), and refusing the
  positional-drift class outright beats inventing per-block sub-handles for
  one consumer. Signature: `zettel_rule { handle: <reply-handle>, option: <n> }`
  alongside the existing body form; a reply handle without `option`, or an
  ordinal past the slate, refuses by name.
- **The tap** in the pane mints the same ruling the MCP door does (§ 4) — one
  write shape, two entrances, mirroring how the body card's tap and
  `zettel_rule` already share `Client.rule`.

## 4. The ruling

A ruling is a **reply turn branched onto the question turn** (`in-reply-to` =
the question turn), carrying one block of kind **`ruling`** that names the
chosen ordinal and quotes the chosen option's text (quoted so the record reads
without dereferencing, same instinct as `zettel_rule`'s `optionText` today).
Consequences:

- **Decided is a fold, not a mutation.** The card is decided iff a ruling
  turn targets it; the **earliest ruling in the thread body's slot order over
  the converged set** wins the paint — deterministic on every synced replica,
  never arrival order, never claimed time (`meta.time` is testimony, not a
  decider; this clause exists so no implementer reaches for it). Later rulings
  render as ordinary branch replies — dissent stays visible, the card does not
  flicker. Nothing edits the question turn, so there is no LWW mark to fight
  over.
- **A ruled question freezes.** The turn editor refuses to edit a question
  turn that a ruling targets, and `zettel_edit_reply` refuses the same — an
  edited slate under a recorded ordinal is the positional-drift corruption
  this design must never mint. (Un-ruled question turns edit freely.)
- **The quote outranks the ordinal — this is law, not convenience.** The
  freeze is a door rule, and doors cannot stop cross-host concurrency: one
  seat edits a still-un-ruled question turn on its host while another rules
  ordinal 1 on a second host; both writes are legal at their own doors, and
  set union lands both. The record now holds an ordinal aimed at a slate that
  changed, with no door misbehaving. So the decided paint renders from **the
  ruling's own quoted text**, always; when that quote no longer matches the
  slate at the recorded ordinal, the card says so honestly — *"ruled:
  '⟨quoted text⟩' — the options have since changed"* — testimony, never a
  silent re-resolution against the current slate. The door refusal is the
  receipt; the fold is the decider; the record must read honestly even when
  every door was obeyed.
- **The summon is the branch.** The ruling turn mentions the asker (the
  question turn's minting seat), so the existing wake path — watcher, hub
  webhook — fires with no new machinery; `decidedFor` in the receipt matches
  the body door's.

## 5. Rendering and the builder

- The pane's turn renderer (its own preact path — the body's view-dom card
  machinery does not serve it and is not imported for this) grows a card
  presentation for question turns: option rows, **Choose** taps, the
  *Recommended* label, and the decided state per § 4. The visual grammar is
  **shared with the body card by convention; the machinery is deliberately
  separate** — do not "helpfully" unify the two across the view-dom/preact
  boundary. A future session finding two card renderers is looking at a
  decision, not a duplication.
- The canonical reply builder enforces § 2's shape at mint time: an `option`
  with no preceding `question`, a second `question` in one turn, zero options,
  or two `recommended`s refuse whole-write with a sentence naming this spec's
  rule. Refusals mint nothing.

## 6. Deferrals, named

- **Editor authoring** (a `/question` inside the reply composer) — the human
  half of asking. Deferred; humans have AskUserQuestion-shaped agents to do
  the asking today, and the composer slice deserves its own design pass.
- **CLI `reply --ask`** — symmetric door for file-backed records. Deferred
  until someone asks from that seat.
- **Multi-question turns** — refused, not deferred (§ 2).
- **Renudge** — the sibling question still open on the testing-colophon
  thread (session links vs hub summon). This spec narrows it: a ruling already
  summons the asker, so renudge remains only for turns that are not rulings.

## 7. The gates, red first

1. Builder vocabulary: each § 5 refusal fires (red: today the kinds are
   refused as unknown; green: legal shapes mint, illegal ones refuse by name).
2. The MCP round trip: `zettel_ask {thread}` mints the turn; `zettel_rule
   {handle, option}` accepts it, mints the branched ruling, names the asker —
   red today with "unknown kind"/"not a block".
3. The freeze: ruling then `zettel_edit_reply` on the question turn refuses;
   editing an un-ruled question turn still succeeds.
4. Browser gate: the pane renders the card, a real tap mints the ruling, the
   card repaints decided, and the record (read back by the CLI, a different
   reader) holds the branched ruling turn — the same two-reader shape every
   e2e gate here uses.
5. Degradation: a question turn read by `read --comments` renders as plain
   list lines (no crash, no hidden text) — pinned so the "readable everywhere"
   claim in § 2 is a gate, not prose.
6. The crossed-writes fixture (§ 4's law): two seats, two hosts — one edits
   the still-un-ruled question turn while the other rules an ordinal; merge
   the sets in BOTH arrival orders. The reading shows the ruling's quote with
   the changed-slate notice, byte-identical across orders — never a silent
   re-resolution against the edited slate, and never a paint that depends on
   which write arrived first.
