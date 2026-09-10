# The passage door — a mark you can edit, a door you can see

**Status:** designed with Julian, 2026-09-08, after Z2b shipped (`efd38410`, 0.90.1). Four rulings,
each taken against a board or a shipped line rather than from description.

**Amends** `2026-09-07-zoom-shell.md` §3 (a mark is a door) and §5 (the passage at Level 2). Amends
nothing about the dress law, the token registry, W9, the owed derivation, or writes.

---

## 1. Why

Two things went wrong in the same place, and they turn out to be one design.

**You cannot edit a sentence anybody has discussed.** The reading column is genuinely
`contentEditable` — click plain prose and you get a caret and can type; measured on the live host,
2026-09-08. But clicking *marked* text zooms to its conversation instead, so marked text is the one
place in the document where a caret is unreachable. That is exactly the text most likely to need
revising, because someone has already questioned it. Today the only way to edit a discussed
sentence is to leave for the classic page.

**A passage with several conversations is a dead end.** `levelForPassage` (`zoom/levels.ts:60-68`)
sends a passage with one conversation to Level 2 and a passage with two or more to Level 1 — and
Level 1 is unbuilt, so it renders `#zoom-pending`'s placeholder. Measured on the live `Insulin`
record: three of its four marks land there.

```
mark 0 "Insulin is a "         -> #p/1988...  "Arrives in Z2."
mark 1 "peptide hormone"       -> #p/1988...  "Arrives in Z2."
mark 2 " (a signaling mole…"   -> #p/1988...  "Arrives in Z2."
mark 3 "reatment requires ex…" -> #c/120...   conversation ✓
```

The same gesture does two different things depending on how many threads a passage happens to
carry, and the reader cannot tell which until they land. An explicit door can say where it goes.

**And the passage scrolls away.** At Level 2 the passage sits at the top of the turns and leaves
the screen on any thread longer than a few replies — so the thing being discussed is absent from
the discussion. Board `1GZ-0`'s own caption already ruled otherwise: *"The passage stays at the top
with a sentence of context, dimmed."* Z2a built the component and did not pin it.

## 2. A mark is text first

**Clicking marked text places the caret**, exactly as it does in unmarked prose. Nothing about a
mark makes its text less editable than the sentence beside it.

This amends §3's *"a mark is a door"*. The mark is still a door; the door is no longer the whole
mark. What the mark carries — the dotted underline — remains a statement about the text: a
conversation lives here.

**The keyboard door is Cmd/Ctrl+Enter.** Added 2026-09-08, after the plan found that this design as
first written silently removed keyboard access to a conversation. `marks.ts` has a keyboard door
today — a bare `Enter` on a collapsed caret inside a mark opens the conversation — and §2 makes
that binding unbuildable, because a bare Enter has to split the paragraph like it does in any other
prose. The visible door cannot take its place: it is a pseudo-element (a real node inside a block's
inline content is removed on every reconcile, `view-dom/reconcile.ts:91`), and a pseudo-element is
not focusable, not tabbable, and not activatable by a key.

So the binding moves rather than disappearing: **bare Enter splits the paragraph, Cmd/Ctrl+Enter
opens the conversation**, from the caret the reader already has. The modifier is unclaimed —
`margin.ts:901`, `conversation/composer.ts:106` and `marks.ts`'s own handler all explicitly exclude
meta and ctrl. Both halves are gated: a bare Enter must not open, and must not `preventDefault()`.

## 3. The door

> **SUPERSEDED 2026-09-09 by §3A below.** Everything in this section describes the door as a dot
> INSIDE the line, which shipped in 0.91.0–0.91.7 and is being withdrawn. It is kept, not deleted,
> because §3A is only legible as an answer to it: three separate defects here — findability, the
> wrap, and the missing keyboard route — turned out to be one defect, which is that a door does not
> belong in the text at all. Board `276-0` draws the replacement.

**A 6px ring, `--identity`, 4px after the mark**, vertically centred on the line and never
shrinking. Board `1GZ-0` draws this slot already, as a filled 6px circle at `#7A4A1F` with
`border-radius: 3px`, `align-self: center`, `flex-shrink: 0`, in a flex row with `column-gap: 4px`.
Those are the numbers.

**A ring, not the board's fill, and this is a ruling.** Board `PK-0` governs the anchor vocabulary
and ends with *"No color fills at rest; amber is the open state's ink alone."* The board's filled
dot did not contradict that, because it was the **news** marker and appeared only when there was
news for you — a per-device, local-bookmark fact, by `1GZ-0`'s own caption, not a record fact. A
door is present whenever a conversation is, which is to say at rest, so it takes the at-rest
vocabulary: an outline, not a fill.

**The 6px ring is the one number here that was not proven at size.** It is below the board's own
tested form. Build it, look at it at 1440, and if it reads as noise or vanishes, the fallback is
the board's filled dot at reduced opacity — a one-line change, named here so it is a decision and
not a discovery. **Settled 2026-09-09: it reads.** At Retina it is a small quiet open circle,
clearly distinct from the dotted underline and clearly not punctuation; at 1× the hole nearly
closes and it reads as a warm dot. Kept at 6px / 1px; the fallback was not taken.

### KNOWN DEFECT — the door wraps onto its own line, and no CSS rule fixes it

> **CLOSED 2026-09-09 by §3A**, not by a rule. The three candidates below all fail, and that was
> the evidence that the door had to leave inline flow — which is what §3A does. The measurements
> are kept because they are the argument.

**Found by looking, 2026-09-09, on the first render of a real record.** When a marked passage ends
flush against the measure's right edge, the ring plus its 4px gap has no room, so it breaks to the
next line and sits alone at the left margin — reading as a stray dot with no relationship to the
text it belongs to. A whole-block mark (what `zettel comment <block-handle>` produces, so most
CLI-written threads) makes this likely, because such a mark ends wherever the paragraph ends.

The cause is structural: the door is `display: inline-block`, and an atomic inline creates a
line-break opportunity before it regardless of there being no whitespace.

**Three candidate rules were measured in Chromium against both shapes — a mark ending flush, and a
mark mid-sentence with text after it. All three fail, each differently:**

| candidate | flush mark | mid-sentence mark |
|---|---|---|
| **A** — current: `inline-block`, `margin-left: 4px` | **wraps to line 2** | correct |
| **B** — zero advance: as A plus `margin-right: -10px` | stays on the line | **ring overlaps the next word** (`a marked phrase ⊙followed`) |
| **C** — no atomic inline: ring painted as a `radial-gradient` background inside a reserved `padding-right` | **wraps to line 2** | correct |

C is the one that looks like it should work and does not: the reserved padding needs the same room,
so the breaker moves the whole thing. B trades a rare wrap for a common overlap, which is worse.

**So the fix is not a rule.** The door has to leave inline flow — positioned by script against each
mark's last client rect (the seam `paintOwedAnchors` already occupies, re-run on every commit, plus
a resize listener it does not currently need), or moved into the gutter, which costs the
association between a door and which phrase it belongs to when a paragraph carries several marks.
That is a design decision with a real cost either way, so it is named here rather than guessed at.

**Shipped as-is in 0.91.0**, knowingly: the wrap is cosmetic and occasional, the door is still
reachable in every case (including by keyboard, via Cmd/Ctrl+Enter), and holding the slice for an
unsolved layout problem trades a small visible flaw for a large invisible one.

### One dot, one appearance

**The door looks identical whether or not the thread owes you.** Debt is already said by the
underline, and `PK-0` says exactly how:

> *"One dotted underline is the whole at-rest vocabulary: ink at 40% ordinarily, obligation at 70%
> when this reader owes the reply."*

That ships — `document.css`'s `#editor .zthread[data-margin-owed]` rule is
`color-mix(in srgb, var(--obligation) 70%, transparent)`, and
`css-contract`'s live-Chromium test already asserts the resolved value. A door that also turned
`--obligation` would give debt a second home on the same mark, two characters from the first. That
is the duplication §5 exists to forbid, and it is the same reason the sidebar's Outline carries no
per-heading owed dots.

```
at rest   peptide hormone ○      underline: --ink 40%, 1px dotted, offset 3px
 owed     peptide hormone ○      underline: --obligation 70%, otherwise identical
                          ^ the door never changes
```

### One door per passage — not one per mark fragment

**Added 2026-09-09, after Julian found three rings on one paragraph.** A mark is not always one
element. When marks overlap or nest — a whole-block mark with a narrower mark inside it, which is
the ordinary shape of a discussed paragraph — view-dom splits the covering mark into several
`.zthread` wrappers. A door painted by `.zthread::after` therefore appears on *every fragment*,
including mid-sentence, which says there is a conversation where there is only a seam.

**The rule: a fragment carries the door if and only if it is the last fragment, in document order,
of at least one thread it carries.** A passage is a thread's own marked range, and the door belongs
at the end of that range.

The obvious rule — group fragments by their thread-set and mark the last of each group — is
**wrong**, and the counterexample is gated in `marks.test.ts`. Two *overlapping* marks produce
fragments `{T1}`, `{T1,T2}`, `{T2}`. The first fragment's set is unique, so thread-set grouping
calls it the last of its group and paints a ring in the middle of T1's own mark — the very defect.
Correct doors there are `[false, true, true]`.

CSS cannot express "the last element carrying this class", so a marker attribute is written by
script on the same commit subscription that already re-applies owed state (`paintOwedAnchors`'s
seam in `marks.ts`), clear-then-mark. It must re-run per commit: mark wrappers are rebuilt fresh
on every reconcile, and a fragment can also *survive* one through view-dom's reference-skip fast
path, so a painter that only added would leave a ring on a fragment that has stopped being the end
of anything.

**The hit box moves with the paint.** A fragment with no door does not navigate at its right edge.
Without that, the last 10px of a middle fragment would stay a strip of prose that opens a
conversation with nothing drawn there to say so.

### The active-anchor wash does not belong here

`decorateActiveAnchor` (`web/thread-class.ts`) washes an anchor in `--highlight` when its thread is
the open one, and `web/boot.ts`'s own click listener sets that state. It could never fire on this
page before, because a caret could never enter marked text; §2 turned it on. Board `PK-0` rules the
wash means *"the thread's card is open, hovered, or focused in the margin"* — this page has no
cards, so the wash asserts something untrue. It is opted out at the attach site through
`ShellBootOptions`, defaulting to on so the classic page is untouched by construction, exactly as
the anchor hovercard already is.

Two listeners do run on a click here — `bindMarks`'s and `boot.ts`'s — and they do not compete:
only the first navigates, only the second decorated. That is why the door's own gate stayed green
throughout the defect.

### Where the door goes

| the passage has | the door opens |
|---|---|
| one conversation | that conversation (Level 2) |
| two or more | the passage and its conversations (Level 1) |

This is `levelForPassage` unchanged. What changes is that a reader chose to go, instead of
discovering they had gone.

## 3A. The door floats — ruled by Julian, 2026-09-09. Board `276-0`

**The door leaves the text.** It becomes a small raised sheet, floating just above the passage and
left-aligned to where the mark begins, in the same dress as the selection float that already lives
on this page: `--paper-raised`, 1px `--hairline`, `--radius-sheet`, `12.5px/16px --font-talk`, and
one soft shadow at `0 1px 3px` of ink 10%.

**It appears on a collapsed caret inside the mark, or on hover, and leaves when the caret leaves.**
Both gestures already name exactly one passage, which is the whole requirement — the door never has
to guess which conversation a reader meant.

**It cannot collide with the selection float, by construction rather than by z-index.** That float
shows on a RANGE (`B / I / link / Ask / Suggest`); this one shows on a COLLAPSED caret. A selection
is never a caret, so the two states are disjoint. This page has already shipped one silent
transient-ordering bug (the Escape handshake) and one borrowed transient (the anchor hovercard);
stating the disjointness as the mechanism, rather than arranging for it, is what keeps a third from
arriving.

**It says what is behind it.** `archivist · 3 replies ›` with the author's disc when a passage
carries one conversation; `● 2 conversations ›` when it carries several — the obligation dot only
when one of them owes this seat. So the two destinations (§3's table, unchanged) are now visibly
different before the reader commits, where the dot gave no clue which they would get.

### What this retires, and why all three go together

| retired | because |
|---|---|
| the inline dot | it was a 7px target competing with an eight-line underline, and unfindable at 1× |
| the wrap defect | a floated element is out of inline flow, so there is nothing to wrap |
| `Cmd/Ctrl+Enter` | a real element is focusable and tabbable; the modifier existed only because `::after` is not |

Three defects, one cause. The dot could not be found because it was small; it could not be made
bigger without making the line ugly; it wrapped because it took room on the line; and it needed a
modifier key because a pseudo-element cannot hold focus. Every one of those is a consequence of
putting a control inside prose.

**`data-conversation` survives this and `data-door` does not.** The first marks every fragment a
conversation covers and is what §3B's ground reads; the second marked the last fragment only, to
place a ring, and has no reader once the ring is gone.

## 3B. The mark is a ground, not a line

**The underline goes. The passage takes `--highlight` at 14% at rest**, deepening to the full
`--highlight` (30%) while the caret is in it and the float is up.

**Because the line vocabulary is spent, and the collision is measured, not feared.** `document.css`
already spends every underline style on link states:

| | style | colour |
|---|---|---|
| conversation mark (shipped) | dotted 1px | `--ink` 40% |
| `.record-link-dangling` | **dotted 1px** | `--ink-soft` |
| `.record-link` | solid 1px | `--identity` 64% |
| `.record-link-ambiguous` | dashed 1px | `--ink-muted` |

A conversation and a dangling record link are **the same treatment**, and the link is the darker of
the two. Board `276-0`'s comparison row sets all three in one sentence so this is visible rather
than argued. There is no fourth line style worth having, and a fifth link state would collide again.

A ground is a different KIND of mark, so it cannot be read as a link however the link palette grows.
It scales, which a rule does not: a whole-block conversation — what `zettel comment <block-handle>`
produces, and most of the live record's — tints a paragraph, where a 1px rule under eight lines
reads as damage. And it makes one progression instead of two signals: the same hue, faint at rest
and full when focused.

**Owed still changes the mark, and still has one home.** Where the rest tint is `--highlight` 14%,
an owed passage takes `--obligation` at 12% instead — the same idea in the page's debt hue. The
float's dot stays the only other owed marker, exactly as §3's "one dot, one appearance" ruled.

### This amends board `PK-0`, openly

`PK-0` ends: *"No color fills at rest; amber is the open state's ink alone."* That rule was written
when the mark WAS the door and amber meant "this thread's card is open in the margin". With the door
moved out of the text there are no cards, the mark's only remaining job is to say a conversation
lives here, and the vocabulary that used to say it belongs to links. The amendment is recorded here
rather than made silently, per §5 of the parent spec.

### As built, 2026-09-09 — three places the design needed a decision it did not carry

**1. "14%" is a number on the alpha scale, and `--highlight` already spends 30% of it.** The token
is defined as the amber at 30% alpha — which is exactly the 30% §3B calls "the full
`--highlight`" — so the CSS cannot say `14%`. It says
`color-mix(in srgb, var(--highlight) 46.7%, transparent)`, because 14/30 = 46.7%. Writing the
spec's number literally ships 4.2% alpha, which at 1440 is indistinguishable from paper: the mark
would simply be gone, and no gate but the eye would say so. `--obligation` is opaque, so the owed
tint's 12% *is* 12% and needs no conversion.

**2. The door takes no Escape listener, and the absence is the decision.** W9 dismisses one LAYER
per press, innermost first — and a layer is something the reader is acting INSIDE: a composer
holding an unsent draft, a float holding a pending command. This door holds nothing. It is raised
by where the caret and the pointer are and leaves the moment either moves, which is its own raise
condition inverted rather than a dismissal to ask for. Taking Escape would also cost something
real: §2 made a caret in marked text ORDINARY, so a listener here would eat the first Escape of
every reader who had just clicked a discussed sentence — two presses to climb in marked text, one
everywhere else. Gated in a browser, both halves: with the door up at Level 0 the door stays up and
the level does not change, and at Level 2 the first press still climbs.

**3. A mark and a record link can be the SAME element, and the ground must not silence the link.**
`buildClassAt` merges every covering decoration's classes per offset, so `[[other]]` inside a
discussed paragraph arrives as one span carrying `zthread zthread-<handle> record-link-dangling` —
not a link nested inside a mark. Taking the underline off `.zthread` therefore took it off the
link too, and a link with no line and no colour of its own is prose. Measured on a real record
before the fix: both links resolved to `text-decoration-line: none`. Link spans are now excluded
from the rule and keep whatever `document.css` gives them — which is the MARK's dotted line rather
than the link's own, since `#editor .zthread` (1,1,0) outranks a bare `.record-link-dangling`
(0,1,0). **That collision is pre-existing and identical on both shells** (measured on the classic
page: dotted, ink 40%, on exactly that span), so it is recorded here rather than fixed: the file it
lives in is linked by the classic page too, and its margin's own design owns that question.

## 4. The passage stays

**A sticky passage header, one component, used at both Level 1 and Level 2.** It pins directly
below the top bar; the turns (Level 2) or the conversation list (Level 1) scroll beneath it.

Numbers read from board `1GZ-0`'s "Passage in context" (`1HT-0`), not described:

- container `display: flex; flex-wrap: wrap; column-gap: 4px`
- the passage: `--ink` on `--highlight` (`rgb(241 188 38 / 30%)` — the token, exactly)
- the sentence around it: `--ink-muted`
- both Literata `17px / 162%` — `--size-body`, `--leading-body`
- a hairline rule beneath, then the turns

The derivation already exists and is tested: `conversation/context.ts`'s `sentenceAround` returns
`{before, passage, after}` from the materialised doc and the anchor's resolved offsets, capped at
200 characters a side.

**The crumb hands the passage back.** `crumbLabelOf` caps the crumb's conversation segment at 60
characters because the crumb was the only thing naming the passage. With the passage pinned and
whole, the crumb returns to naming the record. Keep the cap — a record name is short and the
function is tested — but the conversation segment stops carrying prose.

## 5. Level 1 — a passage and its conversations

The level nobody drew, which is why nobody built it.

The same sticky passage header, then **the conversations on that passage, one row each**: the
opening turn's author and its first line, the reply count, and the same owed treatment the rest of
the page uses. No cards, no previews of every turn, no composer — a composer belongs to a
conversation, and at Level 1 you have not chosen one yet. Clicking a row zooms to Level 2.

Level 1 shows its children and nothing else, which is the level model working as written.

## 6. The numbering, reconciled

**Board `1GZ-0` labels the passage-plus-exchange "LEVEL 1"; the ruled spec calls that Level 2.** The
spec's numbering stands — it is what the router, the hash grammar (`#p/`, `#c/`), and every test
already use. This document records the discrepancy so the next reader of that board does not build
to it. The board is right about the design and loose about the number.

## 7. What this does not build

- **The news dot.** Board `1GZ-0`'s 6px dot was "news since you last read", per-device and local.
  The door now occupies that position. News keeps the home it already has — the news line at the
  top of the page and the top bar's state dot. Reviving a per-mark news marker needs its own
  design, and would run straight into the duplication §3 rules out.
- **Editing from Level 1 or Level 2.** The passage in the header is a quotation, not an editing
  surface. Editing happens at Level 0, where the caret now works.
- **Touch.** The door is a 6px target, which is below any reasonable touch minimum. This page has
  never been designed for touch and this design does not start; when it is, the door is one of the
  things that must grow.
- **Branches (Level 3).** ~~Unchanged from Z2a's deferral — still waiting on a marginalia ruling on
  what a branch's anchor is.~~ **Built 2026-09-09 (0.93.0), and the ruling was not needed:**
  `Reply.inReplyTo` plus `foldBranches` were the whole of the model side, and the page renders
  itself at a turn rather than anchoring anything new. See `2026-09-07-zoom-shell.md` §6.

## 8. Gates

- clicking marked text places a caret and typing lands in the document — the defect this fixes,
  asserted in a browser, since jsdom has no caret to place;
- clicking the door zooms, and a passage with 2+ conversations reaches Level 1 rather than a
  placeholder — the `Insulin` shape, as a fixture;
- the door renders identically owed and not owed, while the underline differs — one assertion for
  each half, so neither can silently absorb the other;
- the passage header stays at a fixed offset through a 2000px scroll at both levels;
- Escape still climbs a level with the caret in marked text, and the composer still consumes the
  first Escape — the handshake is now four-party and only a browser can decide it;
- `pageerror` is empty throughout every scene above. A green scene proved nothing about a stack
  overflow for two releases; every new browser scene asserts the page stayed quiet.

Every gate proven red first, with the mutation asserted applied before the failure is trusted.
