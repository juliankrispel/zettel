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
| 3+ | Branch | the turn being answered as head, then its replies (built 0.93.0, §6) | 22W-0 |

The crumb in the top bar grows by one segment per level and ends in the current node. Escape
climbs exactly one level and restores the scroll position of the level it returns to.

### Three contracted forms, none of which toggle

A child is visible from its parent in exactly one form, and that form is a door down:

- at Level 0, the **mark**: a 1px dotted underline in ink 40% (obligation 70% when a turn in it
  names you — the shipped `document.css` rule; owed is the obligation hue, never identity), and a 6px dot after the passage when there is news for you;
- at Level 1, the **head**: disc, name, when, reply count, first line, an obligation dot if it names you;
- at Level 2+, the **reply summary** under a turn: 16px faces of who replied, the count in
  identity, "last …" in faint, and the obligation dot if the branch names you. **Built 0.93.0 as
  the count alone** — "3 replies ›", identity, 11px, a real `<button>` carrying the handle it
  opens. The faces and the "last …" line are unbuilt polish; the branch's own obligation dot needs
  a branch-scoped `unansweredFor` that does not exist, and is named in §6 rather than faked from
  the thread's debt.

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

### The composer, and the foot it sits in

"Reply…" (paper-soft, 7/11) flexed, and — only when the last turn names you — **● waiting on
you** beside it, with the reason ("nik named you 2h ago") as its second level. ~~No Resolve.~~
Sending in a branch never mentions anyone by itself.

**AMENDED 2026-09-09, ruled by Julian, board 2B8-0 — and it REVERSES a retirement, which §9
records under its own name.** Two things in the paragraph above are now wrong, and neither is a
detail of dress:

- **"No Resolve." is struck.** Resolve is a user act in this shell again. It lives in the foot,
  on the row that states what is owed — the act beside its reason — and **not in the composer**,
  because resolving is not a way of writing. It resolves the CONVERSATION at both levels: a branch
  is not separately resolvable in the record, which is the same scope the debt beside it already
  has. It is absent once the thread is resolved; the act disappearing is the only receipt a
  resolve gets.
- **The owed label is no longer beside the field.** It moved down one row, onto the foot row with
  Resolve, and its reason is now PRINTED rather than carried in a `title` nobody hovers —
  "● waiting on you · nik named you 2h ago". W9 clause 3 travels with it unchanged: only a fact
  about the record may wear `--obligation` here, never the presence of a draft.

**The foot pins.** The composer and the owed/Resolve row are one band at the bottom of the level,
and turns scroll between it and the pinned passage above. Same argument as the header (§4): on a
long thread the two things that must never leave the screen are what is being discussed and the
way to answer it.

**Reply on a turn (board 2B8-0).** Every turn carries a `Reply` beside its "N replies ›", and the
two must stay visually distinct because they are different verbs: the door goes DOWN into a branch
that exists, the act MAKES one. Activating it points the composer at that turn (`buildReplyRich`'s
`replyTo`) and gives it the caret. The head of a branch carries neither, because the composer
beneath it is already answering that turn. **Sending finishes the act** — the composer returns to
answering the thread, so a branch chosen once cannot silently swallow every later message. There
is no explicit cancel before sending; that is named as unbuilt rather than approximated.

**The way back, in the gutter (board 2B8-0).** Escape has climbed a level since Z1 and the crumb's
parent segments have been doors since FIX 4b, and neither said so — an invisible route is worse
than an absent one, because the page asks the reader to guess. A control in the empty gutter left
of the reading column (the space §3's retired margin lane left) **names its destination** — "←
Insulin" at Level 2, "← peptide hormone" from a branch — and prints `esc` beside it in
`--font-address`. It is the same act as `router.up()`, through the same router, and it is absent at
Level 0, where that call returns false.

**Owner reversal, 2026-09-10: disclose the destination progressively.** The printed parent took
too much gutter space. The resting control now reads `← esc`; hover or keyboard focus reveals
`Back to <parent>` in a tooltip, which also supplies the button's accessible name. The earlier
reasoning — a reader choosing whether to leave is choosing where to go — still requires that
information to be reachable, but no longer requires it to be printed at rest. Keep both gates:
Level 2 names the crumb's record segment; Level 3 names its passage segment, not the record.

**AMENDED 2026-09-08, from what Z2b actually built.** The paragraph above is unchanged and still
describes the resting appearance; measured on the running page at 1440×900 it holds exactly —
field padding 7/11, field text 12.5/16, owed text 11/14, 12px between them, 18px above the row.
What follows is what a reader of that paragraph could not know, and one sentence in it that the
implementation contradicts.

- **A plain one-row `<textarea>`, not `web/composer.ts`'s rich composer.** Board 1PH-0 shows one
  field and one label; the rich composer pairs Preact chrome with an opaque rich editor, an
  `@`-menu dropdown and a grant flow, none of which this level has. The zoom fence pins the
  decision, so the edge cannot appear later by accident.
- **Enter sends. Shift+Enter inserts a newline** — the browser's own default in a `<textarea>`,
  deliberately not prevented. The plan's "does NOT build" list claimed Shift+Enter "is not wired
  to a newline either"; it does not have to be wired, it is what a textarea already does, and the
  running page was measured doing it (`"one"` → `"one\n"`). The field stays one row and scrolls,
  so a second line is typable but only one is visible. **Auto-growing height is the answer to
  that, and it is unbuilt** — a real polish item, not a rule.
- **No Send button** (the board shows none), and **no live `@`-autocomplete**. A typed `@seat`
  still mints a REAL mention at send, through `parseMentions`'s own typed-token detection — the
  record is honest about who was named; there is simply no dropdown while typing it.
- **No grant flow.** `web/margin.ts`'s composer proactively grants a mentioned staff seat over
  MCP before sending. This one does not. A mention of an ungranted seat is recorded and nothing
  else happens.
- **The label never signals a draft.** Its visibility is driven only by `unansweredFor`'s
  mention-only fact (§7's debt rule, W9 clause 3): an unsent draft is visible as the field's
  contents and in no other way — no dot, no badge, no obligation hue. The reason is carried as
  both `title` and `aria-label`, because a `title` on a `<span>` gives a screen reader nothing.
- **An unsent draft survives dismissal**, in this device's page memory and never the record, and
  returns with the caret at the end. Leaving and re-entering a conversation writes no transaction.
- **Level 3 is still unbuilt, so "sending in a branch never mentions anyone by itself" is not
  implemented.** Every reply this composer sends omits `replyTo` and answers the open thread at
  Level 2. That sentence remains a Level-3 sentence; §10's branch entry is where it waits.

#### The Escape handshake — the reasoning above was written backwards, and the correction is the point

An earlier draft of this design (and the first draft of the Z2b plan) argued that a bubble-phase
listener on the field beats `select.ts`'s selection float because the float registers later. That
is wrong, and it is worth writing down as wrong because it is the kind of wrong that gates green.
**There are three parties to Escape at Level 2 and they do not share one ordering:**

- Against `main.ts`'s **level router** — a BUBBLE listener on `document` — the field's own bubble
  listener wins by TREE POSITION, since bubbling runs target-to-root. Registration order is
  irrelevant.
- Against the **selection float** the field does not win at all. That listener is on `document` in
  the **CAPTURE** phase, and capture runs root-to-target, so `document` sees the key FIRST no
  matter what the field attached. Nothing the composer can add would change that.
- The composer is safe **only because the float's handler is a no-op while the float is closed**,
  and the float cannot be open at Level 2, where the editor it measures a selection inside is
  hidden. **That is a behavioural invariant, not a DOM-ordering guarantee** — so it is gated in a
  real browser, with all three parties live at once, and deliberately NOT in jsdom, which would
  only ever agree with whichever ordering the test itself set up.

The behaviour, unchanged from what the paragraph implies: the first Escape blurs the field and
keeps the draft, without moving the level; a second Escape, with the field no longer focused,
reaches the router and climbs exactly as it does everywhere else on this page.

#### Two defects this level shipped with, found only by that browser gate

Recorded because both were invisible to every other surface, and one of them made the level's
central act impossible.

1. **Opening a conversation blew the stack, silently, from Z2a onward.** The zoom page's
   `repaint()` announced itself as a commit, and `main.ts`'s commit callback legitimately calls
   back into the page to keep the crumb in step — an unbounded cycle. Nothing saw it: the
   conversation's DOM was already painted, and the `RangeError` left a click handler as an
   uncaught page error no assertion reads. The composer is where it stopped being invisible,
   because `send()` catches: it arrived as a refusal, and the reply never landed. Fixed by firing
   the callback from the editor's own commit subscription instead, which ends the class — no
   chrome update can announce a commit now.
2. **A reply this seat sent did not appear.** The page renders a conversation from the CLIENT's
   doc and txn files; view-dom's bare change-ping fires BEFORE it drains the commit listeners, and
   it is one of those that folds the transaction into that client. So at ping time the reply was
   in the editor's doc and in the record, and in neither of the two things a conversation renders
   from. A remote reply has no such gap. Fixed by refreshing from the composer's own send, after
   the whole synchronous commit chain has run.

## 6. Level 3+ — a branch (22W-0)

Zoom into a reply summary and the turn being answered becomes the head of the page, in full,
with its date spelled out and the edit it made shown as the diff. One rule ("3 replies ·
Tuesday 2 September"), then the replies as ordinary turns. The composer names who you are
answering. There is no branch component: it is the conversation page rendered at a turn.

**BUILT 2026-09-09 (0.93.0).** The paragraph above is unchanged and describes what ships, with one
clause it does not: the edit a turn made is not shown as a diff, because nothing on this page shows
an edit yet (§5's "words after a turn" carries facts like "edited the text" and that line is
unbuilt at every level). What follows is what a reader of the paragraph could not know, and the
three rulings the build made.

- **One tree, one page, asked at a different handle.** `conversation/branch.ts`'s
  `conversationTree(thread)` answers "what are this node's children" for the thread node (Level 2:
  the turns nobody is answering) and for any turn node (Level 3+: the turns answering it).
  `conversation/mount.ts` gained `showTurn(handle)` beside `show(handle)` and one `paint()` serves
  both; `main.ts` gained one branch in its router. No second component exists, and `fence.test.ts`
  no longer forbids the reply-count door it used to pin as unbuilt — that test is inverted, not
  deleted.
- **THE COUNT IS DIRECT CHILDREN, NOT BRANCH SIZE — a ruling, and the one place `foldBranches`
  alone is not enough.** That fold is FLAT: a reply-to-a-reply-to-a-root is one of the root's
  `turns`, however deep the `inReplyTo` chain ran. Board 22W-0 rules depth "unbounded and uniform",
  so zooming into "3 replies" must show three — a count taken from the branch's size promises three
  and paints two the moment one of those replies has a reply of its own. `conversationTree` reads
  the fold's `pointsAt` as an edge list and counts direct children instead.
- **A branch whose head is retracted has no head to draw, so its members stay at the thread node.**
  `foldBranches` roots such a branch at the retracted handle with `root: null`; there is no turn to
  render and therefore no door, and the alternative — hiding those replies behind a door that
  cannot exist — loses them. Nothing is lost and nothing is duplicated; cardinality is gated.
- **THE HEAD CARRIES NO DOOR OF ITS OWN**, found by looking at 1440 against a real record. Built
  through the ordinary turn builder it arrived with its own "2 replies ›" row — a control pointing
  at the page the reader is already standing on, saying what the rule 20px beneath it already says.
  A level shows its children; from the head, its children *are* the page.
- **The crumb is a list now, not a label.** `TopBarModel.conversation: {label} | null` became
  `trail: readonly string[]` — one segment per level below the document, board 22W-0's
  `Library › Insulin › Regulation › you, Sep 2 › archivist, 10:15`. Every segment but the last is a
  door (`TopBarOptions.openTrail`). The board draws a clock in the last segment ("archivist,
  10:15"); this prints the page's own relative time instead ("archivist, 3h ago"), because there is
  no clock formatter here and the day formatters are deliberately UTC — a bare "10:15" would read
  as local and be wrong in every other timezone. The head's own "date spelled out" is `dayLabelOf`,
  the same formatter the day rules use.
- **The composer takes a target, not a handle.** `{ thread, replyTo, answering }`: at Level 3 it
  passes `buildReplyRich`'s sixth argument, which is the whole write of this level, and prints
  "Reply to archivist…". Drafts are keyed on the whole target, so one written in a branch does not
  follow the reader up a level. "Sending here never mentions anyone by itself" needed no code: this
  composer has no mention machinery at all.
- **NOT BUILT, and named rather than approximated:** §3's fuller reply summary — the 16px faces of
  who replied, the "last …" line, and **the obligation dot when the branch names you**. The first
  two are polish; the third needs a BRANCH-scoped `unansweredFor`, and the one that exists reads a
  thread's last live reply. The composer's owed label at Level 3 is therefore the thread's fact,
  which is true of the conversation the branch is part of, and says nothing about the branch.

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
head quote line, the owed exit row from cc/thread-exit, ~~Resolve as a user act in the shell,~~
mono seat labels in turns. Retiring is a board row; hiding is not retiring.

**~~Resolve as a user act in the shell~~ — UNRETIRED 2026-09-09, ruled by Julian, board 2B8-0.**
Struck above rather than deleted, because the rule cuts both ways: if retiring something takes a
board row, so does bringing it back, and a list that quietly lost an entry would leave no trace
that the decision was ever made. Resolve returns in the foot, on the row that states what is owed
— see §5. What was actually right about the retirement is narrow and worth keeping: this design
retired the thread header row that USED to carry Resolve, and the act went with it because that is
where it lived. **The row is still retired. The act is not.**

## 10. What is not decided here

- **~~Branches render flat~~ — CLOSED 2026-09-09 (0.93.0). See §6.** This entry read: the data
  ships and is tested, Level 2 renders a thread's replies flat, and it is still open whether
  Level 3 needs a new anchor target in marginalia or reuses the `conversation`-style link
  proposals use. **It needed neither.** `Reply.inReplyTo` and `foldBranches` were the whole of the
  model side; the page reads the fold as an edge list (`conversation/branch.ts`) and renders itself
  at a node. Nothing was added to marginalia, and no new persisted fact exists. What the entry got
  right is why it mattered: `AGENTS.md` rule 9 makes a branch reply the ordinary shape of an agent
  turn here, so Level 2's flat rendering was hiding the structure of every one of those
  conversations.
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

## 11. Motion (2DQ-0)

**Superseded 2026-09-10 by the aperture ruling.** The copy/flight/dimming model below is
historical. The real `#editor`, its text nodes and its mark remain rendered at Levels 1 and 2,
inert and seen through a rectangular aperture. Over `--travel` (240ms), `--ease-travel` closes
`clip-path` from the full document to a band around the union of the passage rectangles while translating it
to the shared sticky slot and scaling it by `--aperture-scale` (1.1). Nothing outside that window
remains painted. The frame, not a new type size or a copy of the sentence, identifies the subject.
The slot reserves the scaled context-band height and supplies its accessible passage name; the words keep
the document's face and size. Live changes remeasure the real mark.

**Context refinement, 2026-09-10.** Keep one computed document line-height above and below the
passage, and up to 32px of its sentence on either side, clipped to the document's bounds. This
bounded band keeps a long block from becoming the whole header. The existing 1.1 scale is a ceiling;
shrink it only when necessary to fit the band into the header slot, without reflowing the document.
As the clip closes, the mark's ground fades to transparent and surrounding text reaches 38% ink
alpha. The original passage fragments and their descendants stay at full ink. Both use `--travel`
and `--ease-travel`: one progress value replaces the ground with contrast as the frame closes,
rather than dropping the highlight before the context has dimmed. Text-fill alpha preserves each
fragment's own hue without dimming a compositing ancestor of the subject. The climb reverses both;
reduced motion reaches the identical context, transparent ground and full subject ink immediately.

**Branch refinement, 2026-09-10.** The constant between a conversation and a branch is the turn
the reader opens. Reuse that original article and its unchanged body/text nodes when it becomes
the head; update its date and actions in place. Animate its translation over `--travel` (240ms),
on `--ease-travel`, then admit the replies and chrome, with the crumb last. The climb returns the
same turn to its parent's list in 200ms. This also applies to deeper branches that share a turn;
unrelated pages and fresh links have no source to move. Never animate a newly rendered copy of
the turn. The gate requires node identity, visible full ink and more than 15% of the journey still
remaining halfway through, in both directions. Reduced motion keeps the same nodes and end states.


**Live departure refinement, 2026-09-10.** A turn leaving an already-open page keeps its
original article, body and text nodes on screen. Over `--settle`, it rises 6px during the first
40% on `--ease-travel`, retaining full ink through the first half of that rise, then fading on
`--ease`. Only after the ink is gone does its height and run margin close, during the remaining
60% on `--ease-travel`. A departing turn's preceding day rule leaves with it. Turns above hold
still; turns below wait until the space closes. No copy, overlay or deferred router is involved.
The conversation body holds its current reading during these beats, then paints the latest
queued commit. Departing controls are inert immediately; the composer target follows the live
record immediately. Undo can cancel a departure. Navigation, hide and destruction cancel it and
its queued paint; level travel retains its synchronous seam. Reduced motion paints the identical
final reading immediately. No new duration or distance token is needed.

**What actually leaves.** Both Level 2 and Level 3+ use default `readThreads`, which hides
retracted replies and threads. The view's `retracted` tombstone is only rendered when a caller
explicitly supplies a deleted row; that is a change in place, not the live page's retraction path.
Retracting a child removes that article. Retracting the open branch head or its thread replaces
the page with its gone line, after its original turns leave. Logical removal and undo that make
rows absent use the same seam, although transaction files remain append-only. A turn also leaves
when branch membership changes: for example, restoring a retracted parent sends its surfaced
children back behind its door. Changed parent claims, recovered missing parents and changes to
the fold's cycle quarantine can change membership too. Merely answering a turn never moves
existing replies: the new answer starts inside its branch. Edits, reactions, run/day regrouping,
resolution and proposal decisions update the existing page; resolution does not remove a turn.
Navigation changes the displayed set through level/record travel, outside this live-departure seam.
Level 1's contracted conversation rows are a different surface, not turn articles.

**Departure gates.** Real-record tests cover retraction at both levels, head/thread gone lines,
a restored parent reclaiming its children, and commits arriving mid-departure. Lifecycle gates
cover undo, queued departures and cancellation. Browser scenes pause the original nodes halfway
through the rise: visible full ink, identical body/text nodes, more than 15% of movement remaining,
and unchanged positions above and below. At the ink boundary no space has closed; halfway through
closure more than 15% remains. Single and multiple departures (including a day rule) compare their
final DOM and geometry against reduced motion. Remote-retraction e2e scenes exercise the live
commit path under both preferences. Browser scenes and e2e require a controller run where Chromium
and the local server are permitted; geometry-only unit checks are not evidence of perceptibility.

The turn, door, ground and arrival rules below remain. Reduced motion reaches the identical clip,
transform and rendered text immediately; neither distance nor scale is zeroed. Perceptibility
requires full visible ink **and** a crop still more than 15% incomplete at halfway. Geometry alone
is supporting evidence, never proof that a reader can see the transition.

Historical text:

Added 2026-09-09. Boards `2DQ-0` (two motion studies) and `2B8-0` (the way back).

Zoom is the metaphor of the whole shell and the one thing it never animated. A level change
today is a repaint: the document is there, then it isn't, and a conversation is in its place.
That is not a zoom, it is a cut, and it is why the way back has to be signposted at all.

**The passage is the constant between levels.** It is a phrase inside a paragraph at Level 0
and the header at Level 2 — the same words, twice. So the passage is the element that moves,
and it is the only one. Everything else falls away or arrives; nothing else travels.

**Zoom in — 240ms.** The document dims and holds still. The passage lifts out of its line and
travels to the header slot, growing from body size to header size on the way. Only when it has
landed do the turns arrive, 60ms behind, rising rather than fading. The rule under the header
draws with them.

**Zoom out — 200ms, the same run backwards.** Escape reverses it: turns leave first, the header
travels back into its line, the document comes back up. The scroll position it returns to is
the one it left (§ scroll restoration), so the passage lands where the reader last saw it.

**A turn arriving — 160ms.** A turn that arrives while you are reading must not move what you
are reading. Every existing turn keeps its exact position; the new one takes space at the foot
by animating its own height from zero, then rises the last 6px and gains its ink. If the reader
is not at the foot it still lands, quietly below the fold. **A turn you posted yourself does not
animate** — it was already on screen as your draft, and animating it would read as a second
event.

**The door — 90ms, opacity only.** It never slides; a door that moves toward the passage is
competing with the passage for attention. The ground behind a selected passage lights on the
same 90ms.

**That is the entire vocabulary.** Five transitions, three duration tokens (`--travel` 240ms,
`--settle` 160ms, `--tint` 90ms) and one easing. Nothing else in the shell animates — not the
sidebar, not a tab, not a scroll the reader asked for. A sixth transition is a spec change, not
an implementation detail.

**Reduced motion collapses all of it to 0ms.** Under `prefers-reduced-motion: reduce` every
duration above is zero and every end state is unchanged. The end states are the truth; the
motion is only how you reach them. This is a hard requirement, not a courtesy — a gate asserts
it.

## 11A. A sense of space — the drift (amended 2026-09-10)

**Partly superseded by the aperture ruling (§11).** The document's independent fade, lateral
drift, hidden source mark and separate passage flight are retired. The arriving level retains
its existing drift/rise, and the pinned foot retains its opacity-only arrival. The former account
below is historical wherever it describes the document or a separately travelling passage.

§11 said "the document dims and **holds still**". It no longer does, and this amends that clause
on the owner's ruling after seeing the descent run.

Holding still is legible only if something else tells the reader which way they went. With the
passage travelling and everything else merely fading, a descent and a climb are the same picture:
the reader is told something changed, never which direction. Going a level deeper is a move
through space, and the motion should say so.

**A short lateral drift, not a push.** The document leaving drifts one `--drift` to the LEFT as it
fades; the level arriving comes in from the RIGHT, the same distance, alongside the 6px rise it
already had. `--drift` is 24px — the only distance in this vocabulary, and small on purpose.

**Why not a full push.** A level sliding off one edge while the next slides in from the other says
it far more loudly, and it is the wrong instrument here: it would carry the passage along with the
page it sits in, and the passage is the one thing that must travel its *own* path between levels.
It would then have to counter-animate against the slide — two animations fighting to look like
none. 24px implies the space without contesting the constant.

**What still holds still.** The document moves sideways and only sideways: no vertical movement, no
reflow, no width change. A reader's eye is on that prose at the moment they click, and a line that
jumps or rewraps under them is what the original clause was really protecting. That half is gated.

**Two exceptions, both structural.**
- **The passage drifts neither way.** It is the constant; it has its own flight.
- **The foot does not move.** `#zoom-level-foot` is `position: sticky; bottom: 0`, pinned to the
  window rather than carried by the page, and a transform on a sticky element displaces it from
  where sticky put it — measured at 6px off the bottom of the screen, for the life of the page. It
  takes the opacity half only.

**`--drift` is NOT collapsed under `prefers-reduced-motion`.** The durations do that work: at 0ms
an animation never paints its `from`, so there is no jump to prevent. Zeroing the distance instead
*creates* a divergence, because the document's end state includes the drift — it would land at
x:0 under reduced motion and x:-24 without, which is exactly what the end-state gate forbids.

## 11B. Two curves, and the crumb last (amended 2026-09-10)

**Amended by the aperture ruling (§11).** Both curves and the crumb-last ordering remain.
`--ease-travel` now governs the real editor's clip, translation, scale and context focus together,
and the original shared turn's translation on branch edges. The copied
header flight discussed below is retired. Its halfway geometry gate alone did not catch a fading,
invisible source; the aperture gate also requires the real passage to remain fully inked.

**A movement and a fade want different curves, and §11's single easing was wrong.** `--ease`
(`cubic-bezier(.2, .8, .2, 1)`) is 77% travelled at a QUARTER of its duration. For a fade that is
right. For a movement it is fatal: the passage flight measured
`scale(1.184) translate(-56px, -4.9px)` at 0ms and `scale(1.010) translate(-3.0px, -0.27px)` at
120ms — 95% gone by the halfway point, so the visible travel was over in about 40ms while the
document faded for the full 240. It was reported three times as "the passage doesn't transition",
and every existing gate passed throughout, because they all measured the flight's GEOMETRY and none
measured its perceptibility.

`--ease-travel` (`cubic-bezier(.4, 0, .2, 1)`) is 24% at a quarter and 78% at half. **Things that
move take it; things that fade keep `--ease`.** One shared subject moves on each edge: the
passage at the document boundary, the opened turn at a branch boundary. **Gate: the flight must still be more than 15% short of home at its halfway point.**
Against the fade curve that reads 0.054.

**The crumb arrives last.** The passage travels, the level arrives behind it, and the crumb — which
says where the reader now *is* — settles half a `--settle` after the level. Order is the argument: a
crumb that updated first would announce a destination before the reader had arrived at it, and one
that moved with the level would be another thing in motion in an already busy frame. Last, it reads
as the sentence that closes the move. It fades and rises only, never drifts: it is a fixed address
at the top of the window, not part of the page that moved.

This raises the arrival hook from `#zoom-conversation` to `#zoom-frame`, since the crumb is a
sibling of the page rather than a descendant of the conversation.

## 11C. Between records (amended 2026-09-10)

A record hop has no shared element. The original mounted reading page leaves, then the new
record's mounted page arrives. Sidebar selections and inline record links use the same in-page
navigator. A new visit or browser Forward is forward: out to the left, in from the right. Browser
Back reverses both. Direction comes from the record depth on history entries; level entries keep
that state. Legacy entries without depth use zero; an ambiguous equal-depth hop defaults forward.
Selecting the already mounted record does not animate it.

Both halves translate one `--drift` over `--travel`, using `--ease-travel`. Departure retains
full ink until the final `--tint`, then fades on `--ease`; arrival inks in during its first
`--tint`. Halfway through either move, ink must be visible and more than 15% of the distance
must remain. There is no clone, reflow, or shared flight between records. The crumb is outside
this motion. No new token is introduced.

Fetch starts with departure. Teardown, including the editor and conversation, waits for departure
only, never for the network. An accessible “Opening <record>…” status covers the network gap;
a fast response mounts in the same turn after departure. Fetch failure replaces that status with
an explanation and keeps navigation available. Overtaken requests cannot mount or announce errors.
Pending edits flush to the old record before its input is frozen. The sidebar and browser history
remain usable throughout; record content becomes interactive when arrival completes.

The level router and aperture are retired with the old record and initialized from the incoming
URL after mount. They do not paint a different record's hash on the departing document. Aperture
remeasurement pauses during record drift, then refreshes at landing so it cannot bake the lateral
translation into its fixed coordinates. Their within-record transitions are unchanged.

Reduced motion immediately reaches the same pending, failed and mounted states, with no residual
translation or inert state. The browser gate compares these end states and pauses both halves at
halfway to inspect the actual text and node identity. E2e covers sidebar/link navigation, browser
Back/Forward, delayed fetch, failure and retry on the real boot path.

## 12. The climb reverses (implemented by the aperture, 2026-09-10)

**The deferred-paint blocker below is superseded for the climb.** The document was never
removed, so the same clip opens and the same document translates/scales home in 200ms (5/6 of
`--travel`, on `--ease-travel`). Painting stays synchronous. The next animation frame measures
the destination after the router's synchronous scroll restoration; the animation then runs against
that real destination, leaving no clip, transform or inert state at Level 0. An interrupted flight
is cancelled before the next one and a queued frame is cancelled on destruction.

**The branch climb uses the same synchronous seam.** The renderer now retains the shared turn's
article and unchanged ink through `replaceChildren`, so it can move home after the router restores
scroll. Capture its actual painted rect before cancelling an interrupted flight, hold that original
until the next frame measures home, and cancel queued work on destruction. Its date and actions
change with its role; its body is never replaced merely to travel. No second window or copied turn
is needed. Browser perceptibility checks remain a required pre-merge gate.

No generic deferred-paint router was introduced, and neither of the two things once said to need one
did. Live message departure holds the original conversation body locally (§11). Record navigation is
implemented independently at bootShell’s asynchronous swap seam (§11C), rather than through a
deferred level paint.

Historical blocker analysis:

§11 says the climb is "the same run backwards" and does not say how, because when it was
written the descent was not built either. Building the descent found the asymmetry, and it is
structural rather than a matter of effort.

**Going in, the thing that moves is the destination.** The header exists after the paint, so it
can be animated from where the mark was into where it now stands. Nothing has to be held open.

**Coming out, the thing that should move is the header — and the paint has already destroyed
it.** The destination on the way out is a `.zthread` span inside a paragraph, which cannot carry
a transform without shearing the line it sits in. So the animation has to run *before* the
repaint, which is the one thing the current seam cannot do.

**The blocker is the router, not the animation.** `createLevelRouter`'s `onPopState` restores
the scroll offset immediately after `render` returns. Defer the paint and that restore fires
against the page being left, landing the reader at the wrong offset on the page they are
returning to.

**The change:** let `render` report when it has finished, and move the scroll restore behind
that. `levels.ts` is 138 lines and nothing else is in it now that Level 2's chrome has landed.
The climb then runs the three beats backwards at 200ms — turns leave, the header travels back
into its line, the document comes up — against a scroll offset restored at the right moment.

**This is a prerequisite, not just a feature.** Three things wait on a paint that can be
deferred, and this is the only one that needs no new vocabulary:

1. The climb itself.
2. **A message leaving a thread.** Only arrival is built. A departure has to animate before the
   turn is removed from the DOM, which is the same problem — and the record is append-only, so
   "leaving" means retracted, or moved into a branch, never deleted.
3. **Record to record, forwards and back.** A different seam again (`bootShell`'s record
   navigator, not the level router) and with no shared element between two records to carry
   across — so it wants the outgoing record leaving and the incoming one arriving, rather than
   one thing travelling. It still needs the deferred paint.

Build the deferred paint once. Do not bolt three half-versions onto a seam that cannot hold them.

## Amendment — owner Julian, 2026-09-10: record-first breadcrumb

The Library segment described in §3 and the earlier board examples is retired. The top bar starts
at the record name; deeper segments retain their per-segment enter/leave motion and parent
navigation. The sidebar supplies record navigation, with the current record's live H1–H3 outline
nested beneath it instead of separate Documents and Outline tabs. See the dated owner amendment
in `2026-09-07-reading-sidebar-design.md`, which also rules the sidebar's travel transition and
reduced motion behavior. The earlier text above remains as the history of the previous ruling.


## Amendment — 2026-09-11, owner ruling: one ground per passage

A passage that carries a pending suggestion shows the suggestion's dress, and its conversation
mark reduces to the dotted underline — one ground per passage. Since 0.113.0 the suggestion's
dress is the quiet margin mark: proposed insertions are hidden and removed wording stays plain.
Inside any block with an open suggestion, conversation washes (including owed and open-door
states) reduce to a dotted underline. The conversation door still opens it. Once no open
suggestion remains in that block, its normal conversation ground returns.
