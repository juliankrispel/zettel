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

## Single-level threads — 2026-09-17 amendment

The September 16 **Single-level threads** page in [Colophon quiet](https://app.paper.design/file/01M1H5JTKT3YEC5R8T89RARZ4D/3-0)
supersedes the deeper branch navigation below. A conversation has top-level turns and one flat
reply thread per turn. The parent becomes the head in the same reading column; members have
no further reply-count doors. Reply on a member adds a removable reference above the same
composer. Changing or removing that reference keeps the draft. Back and Escape return to the
conversation and its remembered position.

The shared `foldBranches` reading is authoritative for editor, CLI and MCP. `inReplyTo` names
the exact message answered, not a nesting level: all descendants belong to its first-level
branch. Keep those references, including in existing records; no transaction migration is needed.
CLI `reply=<handle>` and MCP `replyTo` retain the specific reference while joining that flat branch.

**Update review amendment (2026-09-17, row 164).** The state dot opens the first unread reply
in its full conversation. A floating **Update n of m · Next** line steps through individual
replies in record order and disappears on reaching the last. The sequence stays fixed while
new replies arrive. Earlier turns sit above a **New since you last read** divider in softer ink.
Navigation never marks a reply read. Scrolling past a reply after seeing its beginning, explicit
Mark read, and successful replies acknowledge it privately on this device. Exact reply-reference
navigation briefly highlights the referenced turn; catch-up navigation does not.

**Live arrivals (2026-09-18).** Eligible peer replies arriving below the open conversation's viewport
share this slot as **↓ N new replies**. The active review sequence takes precedence and stays frozen.
Clicking reveals the first arrival, preserving the draft; reaching arrivals clears the local notice,
not their read markers. Replies already in view, your own replies, and replies in another conversation
do not raise this notice. The slot keeps its space throughout the conversation so arrivals cannot shift it.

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

**A level shows its children and nothing else; you zoom to exclude.** The document is a tree
(record → block → passage → conversation → turn → replies), and the page renders one node of it
at a time. Expanding is zooming in; contracting is Escape. Nothing changes height under the
reader's eyes.

### Levels

| Level | Node | What the page shows | Board |
|---|---|---|---|
| −1 | Library | records: title, when it last moved, a dot | 1ID-0 |
| 0 | Document | the text, marks where understanding has accumulated, the top bar | 1ID-0, 1GZ-0 |
| 1 | Passage | the passage in context, "edited", and the **heads** of its conversations (skipped when there is exactly one) | 1PH-0 |
| 2 | Conversation | the passage as head, then turns, then the composer | 1PH-0, 1TF-0, 1VN-0, 1YZ-0 |
| 3 | Flat thread | the parent turn as head, then all replies, with references within the thread | Single-level threads |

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

Four kinds of thing and nothing else: the passage (as at Level 1, with "edited"), **speech**,
**a decision** when a suggestion is pending, and **the composer**.

### Speech (1YZ-0, 1VN-0)

- **Discs**: 20px in a 32px gutter, text keeps one left edge. People are filled identity discs;
  staff seats are 1.5px identity rings; you are paper-soft with a hairline and an ink initial —
  the same disc as the top bar. One hue; the difference is shape, never a palette.
- **Names** (Inter 12.5/16, 600; ink for you, identity for others) are printed **once**, on a
  speaker's first appearance in the conversation. After that the disc carries the name as its
  second level (name, full seat, "here now" if so). The display form is the seat's first
  segment ("archivist"); the full seat is the title.
- **Runs**: consecutive turns by one speaker share one disc and one name.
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
you** beside it, with the reason ("nik named you 2h ago") as its second level. Sending in a
branch never mentions anyone by itself.

### Resolve — the end of an ask, not a lifecycle (amended 2026-09-15)

Resolve returns, narrowly. It is a quiet text action on the conversation page only, shown only to
the record founder, whoever the last turn names, and whoever opened the conversation. The founder
may finish agent-opened conversations even after accepting their suggested edits. It writes the
existing resolved flag; the mark leaves the text (as resolved marks already do); the conversation
stays reachable from the passage's Level 1 heads and
the foot count. Nothing is lost and nothing is hidden.

It exists for two cases the mention-only rule does not clear by itself: an ask satisfied by an act
other than a reply, and a chore that is finished and whose mark should not sit beside the glosses
forever. It is not a toll: an answer to a question you asked is not a debt and needs no Resolve.

Alongside it, one rule that removes most of the need: **deciding a suggestion answers the ask that
carried it.** Accepting or rejecting a suggestion attached to a turn that names you ends "waiting
on you" for that turn, with no word typed. `unansweredFor` treats the decision as the decider's
answer to that reply.

## 6. Level 3 — a flat thread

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
head quote line, the owed exit row from cc/thread-exit, mono seat labels in turns. (Resolve was retired here on
2026-09-07 as a toll and re-admitted on 2026-09-11 as an exit — see §5.) Retiring is a board row; hiding is not retiring.

## 10. What is not decided here

- **Branches need a model decision.** Threads today are anchored to document text and hold a
  flat list of replies; a reply *to a turn* would be a thread whose anchor is a reply. Whether
  that is a new anchor target in marginalia or a `conversation`-style link like proposals use is
  a marginalia ruling, made before Level 3 is built. Levels −1 to 2 do not depend on it.
- **"Edited" since the first question** needs the anchor's wording at the time the conversation
  began. Verify what `readThreads` retains; if only the current anchor text, the first slice
  records the wording at creation (a model field, fenced) or shows "edited" without the quote.
- **Glosses** (the retired reader-facing register, first-principles 011) may be where an
  understanding exchange ends up for readers. Parked.
- **Reactions** as a zero-word acknowledgement. Held until a real case demands it.

## Amendments after this rewrite — owner rulings, 2026-09-10 and 2026-09-11

These post-date the prose above and supersede it where they disagree.

**Record-first breadcrumb (Julian, 2026-09-10, built in 0.111.0).** §3's crumb is not
"Library › Title": it starts at the record's name. The sidebar is the library, and since 0.109.0
the front door opens the last record read, so a "Library" segment led back to where the reader
already was. Record navigation lives in the sidebar, with the current record's live H1–H3 outline
nested beneath it rather than in a second tab; the sidebar's travel transition and its reduced
motion behaviour are ruled in the dated amendment to `2026-09-07-reading-sidebar-design.md`.

**A pending suggestion reads as the record's own text (Julian, 2026-09-11, built in 0.113.0).**
§3's "struck old / underlined new in place" and §5's in-place quoted diff are superseded. In the
document a pending suggestion shows NOTHING woven into the sentence: proposed insertions are
hidden, wording proposed for removal reads plain, and the block carries one quiet margin mark
(a count when several); the mark opens that suggestion's Accept/Reject. On the decision itself the
change is a WORD diff — only the changed words marked — and, when more than half the words change,
clean labelled "Before" and "After" paragraphs instead of a wall of strike-through. Suggestions are
minted word-aligned since 0.110.0, so even older character-level ones read this way.

**One ground per passage (Julian, 2026-09-11, built in 0.114.0).** A passage that carries a
pending suggestion shows the suggestion's dress, and its conversation mark reduces to the dotted
underline. Inside any block with an open suggestion, conversation washes (including owed and
open-door states) reduce to a dotted underline; the door still opens the conversation. Once no
open suggestion remains in the block, its normal ground returns.
