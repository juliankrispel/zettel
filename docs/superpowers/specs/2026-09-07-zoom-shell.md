# The zoom shell — writing and understanding, one level at a time

**Status:** ruled by advisor/claude, 2026-09-07, from the session with Julian that produced Paper boards
1GZ-0, 1ID-0, 1LB-0, 1PH-0, 1TF-0, 1VN-0, 1YZ-0 and 22W-0 in *Colophon quiet*
(`01M1H5JTKT3YEC5R8T89RARZ4D`). Those boards are the design source of truth; this document is
their prose. Numbers come from the boards' nodes, never from adjectives here.

**Supersedes** the anchored-margin design (QL-0, RG-0, the minimap register, the changes panel,
the shelf state sentences, the persistent toolbar) and the parts of
`2026-09-02-quiet-chrome-audit.md` that describe them. It does not supersede the model, the
dress law, the token registry, W9 (dismissible contract), the owed derivation
(`unansweredFor`, mention-only as of cc/thread-exit's amendment), or any rule about writes.

## 1. What Colophon is

A tool for writing **and understanding**. A person writes a document; reads it; asks a
colleague or a staff seat about a passage; gets an answer, sometimes as an edit they can
accept; comes back later and sees what moved; and controls who can act on the document.
Understanding leaves marks on the text the way notes in an annotated edition do. The UI's job is
to make those five things possible without teaching the reader the model's vocabulary.

The previous shell failed this in two ways that this design corrects. It applied the
*collaboration* frame (a thread is a task with a lifecycle: open → owed → answered → resolved) to
exchanges that were acts of understanding, so an answered question became a debt. And it put
conversation *beside* the text, which bought association at the cost of a second column that
needed folding, clustering, a register and a footer to stay legible.

## 2. The model in one sentence

**Amended by `2026-09-07-reading-sidebar-design.md`.** That design adds a persistent, collapsible
sidebar at Level 0 — navigation chrome this section's "a level shows its children and nothing
else" and §3's furniture list did not anticipate. See that document's §5 for the amendment stated
precisely; the Levels table below already reflects it at Level −1.

**A level shows its children and nothing else; you zoom to exclude.** The document is a tree
(record → block → passage → conversation → turn → replies), and the page renders one node of it
at a time. Expanding is zooming in; contracting is Escape. Nothing changes height under the
reader's eyes.

### Levels

| Level | Node | What the page shows | Board |
|---|---|---|---|
| −1 | Library | the Documents list, as a page when no record is open, as the sidebar otherwise | 1ID-0 |
| 0 | Document | the text, marks where understanding has accumulated, the top bar | 1ID-0, 1GZ-0 |
| 1 | Passage | the passage in context, "edited", and the **heads** of its conversations (skipped when there is exactly one) | 1PH-0 |
| 2 | Conversation | the passage as head, then turns, then the composer | 1PH-0, 1TF-0, 1VN-0, 1YZ-0 |
| 3+ | Branch | the turn being answered as head, then its replies | 22W-0 |

The crumb in the top bar grows by one segment per level and ends in the current node. Escape
climbs exactly one level and restores the scroll position of the level it returns to.

### Three contracted forms, none of which toggle

A child is visible from its parent in exactly one form, and that form is a door down:

- at Level 0, the **mark**: a 1px dotted underline in ink 40% (obligation 70% when a turn in it
  names you — the shipped `document.css` rule; owed is the obligation hue, never identity), and a 6px dot after the passage when there is news for you;
- at Level 1, the **head**: disc, name, when, reply count, first line, an obligation dot if it names you;
- at Level 2+, the **reply summary** under a turn: 16px faces of who replied, the count in
  identity, "last …" in faint, and the obligation dot if the branch names you.

There is no in-place expand/collapse anywhere: no cluster rows, no fold, no footer disclosure,
no "show more" on a long turn. The page is the one scroller.

## 3. Level 0 — the page

- **Top bar** (1ID-0 · 1JE-0): crumb (Library › Title), who is here now as 22px discs — the same disc vocabulary as
  speech (§5): people identity fill with paper initial, staff identity ring, you paper-soft with a
  hairline and ink initial, and **one state dot** — obligation when a turn names
  you, faint when there is only news, absent otherwise. Its sentence ("1 answer since you last
  read · 1 waiting on you") is its accessible name and tooltip, never printed. Activating it
  zooms to the first thing it counts.
- **No margin column. No minimap. No changes panel. No persistent toolbar.**
- **Marks** in the text as above. A pending suggestion is shown in place as struck old /
  underlined new (action hue on the underline), no card.
- **Selection** floats five things (1KJ-0): bold, italic, link, **Ask**, **Suggest**. Ask opens
  Level 2 on the new passage with the composer focused; the `@` menu lives there. Blocks come
  from `/` on an empty line (the block menu already landed).
- **The foot** names conversations whose passage is gone: "1 conversation whose passage is gone ›",
  a door to a Level 2 page whose head is the struck passage with who removed it and when
  (1LB-0 · 1N7-0).
- **The "new" pill** (1YZ-0 · 1ZH-0): when turns landed below the fold since you last read, one
  pill floats at the top: "↓ 2 new since you last read". It is the only floating element on any
  page, it is per device, and it goes when you reach them.

## 4. Level 1 — the passage

Passage in context (the sentence around it dimmed to faint, the passage itself on the highlight
wash), then the word **edited** beneath it when the text has changed since the first question
(second level: "Edited by archivist 3d ago. Before nik's question it read '…'"), a rule, then
one head per conversation, then a composer "Ask something else about this passage…". A passage
with one conversation skips this level.

## 5. Level 2 — the conversation

Four kinds of thing and nothing else: the passage (as at Level 1, with "edited"[^edited]),
**speech**, **a decision** when a suggestion is pending, and **the composer**.

[^edited]: **Unbuildable as written — see §10.** The model cannot detect that the passage has
    changed since the conversation began, so this word does not ship in Z2a/Z2b. Built (this
    slice): the passage as it reads *now*, with no "edited" line at all.

### Speech (1YZ-0, 1VN-0)

- **Discs**: 20px in a 32px gutter, text keeps one left edge. People are filled identity discs;
  staff seats are 1.5px identity rings; you are paper-soft with a hairline and an ink initial —
  the same disc as the top bar. One hue; the difference is shape, never a palette.
- **Names** (Inter 12.5/16, 600; ink for you, identity for others) print on **every turn**. The
  display form is the seat's first segment ("archivist"); the full seat is the title.

  **Amended 2026-09-08, ruled by Julian, after this design was seen on a real 29-reply thread.**
  As drawn, names printed once, on a speaker's first appearance in the conversation, with the
  disc afterward carrying the name only as its second level. Boards 1PH-0 and 1VN-0 both read
  fine that way, but neither draws a run longer than one or two turns. On the 29-reply thread a
  run of six consecutive agent turns left a bare disc with no name on each of its five
  continuations — five rows in a row with nothing to read, which looked like a hole punched in
  the page rather than a grouping cue. The alternative that was considered and not taken:
  collapsing continuations entirely — no disc, no name, no gap, the body grouped straight under
  the turn above, so a run reads as one block rather than as several rows. Julian ruled against
  that too, keeping every turn its own row, and settled on repeating the name instead of
  compressing the structure. So the option existed and was weighed, not missed.
- **Runs**: consecutive turns by one speaker share one disc; the name now repeats on each, but
  the run boundary still governs the three distances below.
- **Time**: day rules (a hairline with "Tuesday 2 September" / "Today") between days; within a
  day the clock time (11px faint) sits beside the name. A second turn in a run prints no time —
  it is the turn's second level.
- **Three distances** do all the grouping: 2px inside a turn, 10px between turns of one run,
  22px between speakers. Nothing else on the page is 22px.
- **Words after a turn**, one line, 11px: facts ("edited the text"), then doors ("3 replies ›"
  as the reply summary), then the owed dot if that branch names you. Decided suggestions under
  your own turn are two faint lines ("suggested wording · rejected by nik"), the diff on
  their second level.
- **Mentions** are chips: body face and size, identity ink, 10% identity wash, 5px inline
  padding, 3px radius. The same chip is the `@` menu row and the mention inside document prose.
  Mono is for handles and paths only.
- **Rich content** (list, quotation from another record with the record named in identity,
  image with mono caption, small hairline table) sits inside the turn's measure and gets no
  container beyond the 2px spine.

### The decision (1PH-0 · 1RW-0)

A pending suggestion is a small quoted diff (Literata 15/150%, struck old, underlined new) on
the 2px spine, with **Accept** as the page's only filled button and **Reject** as a text
action. Decided, it collapses to one faint line.

### The composer

"Reply…" (paper-soft, 7/11) flexed, and — only when the last turn names you — **● waiting on
you** beside it, with the reason ("nik named you 2h ago") as its second level. No Resolve.
Sending in a branch never mentions anyone by itself.

## 6. Level 3+ — a branch (22W-0)

Zoom into a reply summary and the turn being answered becomes the head of the page, in full,
with its date spelled out and the edit it made shown as the diff. One rule ("3 replies ·
Tuesday 2 September"), then the replies as ordinary turns. The composer names who you are
answering. There is no branch component: it is the conversation page rendered at a turn.

## 7. News versus debt

- **Debt** comes from the record alone: `unansweredFor`, mention-only. It is the only thing
  that may say "waiting on you" or wear the obligation hue — every owed dot, mark tint and label
  on the boards is `--obligation`; identity is for who, never for owed.
- **News** — a question of yours was answered, turns landed since you were here — needs a
  "since you last read" bookmark, which lives in the page's own memory on this device (the
  mechanism the changes panel used). Reading writes nothing to the record. News shows as the
  6px dot on a mark, the faint state dot, and the "new" pill; it clears by reading.

## 8. Staff

Staff are collaborators, distinguished by a ring instead of a fill and by nothing else. The
runner briefing gains two sentences: **answer understanding questions in three plain
sentences, no bullets, no bold, written to the passage; depth on request**; and **if you need a
person to act, mention them — a reply that doesn't name them is an answer, not an ask**.

## 9. Retired by this design

The margin lane and anchored positioning, the minimap (band, strokes, dots, ticks), cluster
rows, the footer register, the changes panel, the shelf state sentences and groups, the
persistent toolbar, the thread header row (title · seat · count · chevron · label), the card
head quote line, the owed exit row from cc/thread-exit, Resolve as a user act in the shell,
mono seat labels in turns. Retiring is a board row; hiding is not retiring.

## 10. What is not decided here

- **Branches render flat; the data is not the gap, the page is.** `Reply.inReplyTo`
  (`packages/marginalia/src/comments.ts:1107`) and `foldBranches`/`branchMembers`
  (`packages/marginalia/src/branches.ts:65` and `:100`, exported from the package index) both
  ship and are tested — a reply *to a turn* is real, persisted, foldable data today, not
  something still awaiting a model decision. What Level 2 (§5) actually does with that data is
  render a thread's replies flat, in record order, with nothing marking a reply-to-a-turn as an
  answer to that turn rather than to the thread at large. That is lossless and read-only, so it
  is not a defect by itself — but `AGENTS.md` rule 9 instructs every agent in this repository to
  reply *to a named turn*, which makes a branch reply the ordinary shape of a turn here, not an
  edge case. Still open, and still a marginalia ruling rather than a lookup: whether Level 3
  needs a new anchor target in marginalia or reuses the `conversation`-style link proposals use,
  made before Level 3 is built. Levels −1 to 2 do not depend on it.
- **"Edited" since the first question is not just undecided — it is unbuildable as things stand,
  and this is a finding, not a TODO.** `Thread.anchorText` is read off the *present* document —
  `full.slice(from, to)` against `materialize(doc)`, computed fresh on every `readThreads` call
  (`comments.ts:1226`) — so nothing durable remembers what the passage said when the first
  question was asked. `CommentProps`, the one place a thread's own state persists, carries no
  wording field at all (`island-comment/src/index.ts:76`: `scope` / `resolved` / `resolvedBy` /
  `reactions` / `proposal`, nothing else). The change cannot be *detected*, which means it cannot
  be quoted either — §10's own escape hatch from the previous draft of this document ("shows
  'edited' without the quote") is unreachable for the same reason: there is no stored fact to
  compare the present anchor against, so there is nothing to test to know whether to show even
  the bare word. Two ways out, neither built here:
  1. **A model field.** Record the anchor's wording at the thread's birth, as a new fenced
     `CommentProps` field (or a sibling written once, at mint time, never after) — durable,
     cheap to read, but a new persisted fact every future reader of the format must know about.
  2. **Reconstruction.** Keep nothing new; at read time, resolve the thread's minting txn and
     call `client.docAt()` (`client-core.ts:654`) to materialize the doc as of that count, then
     slice the same offsets `anchorText` uses today. No new persisted state, but every read pays
     a doc reconstruction, and the anchor's *offsets* still have to resolve sensibly against an
     older doc — not proven here.
  Assign this to Z2c or its own slice; Z2a/Z2b ship without "edited" (see §5's footnote).
- **Glosses** (the retired reader-facing register, first-principles 011) may be where an
  understanding exchange ends up for readers. Parked.
- **Reactions** as a zero-word acknowledgement. Held until a real case demands it.
