# Marginalia UX brief — making the annotation surface shine

*Advisor-authored, 2026-07-25, from a live design session: Julian + the advisor critiquing
the running homepage surface together (screenshots + interaction experiments over the real
record). Companion to `docs/comments-v2-design.md` and the Project C spec. This is a design
brief for an operator slice: findings → targets → acceptance. The functional machinery is
done and tested; this brief is about the doors, the typography, and the manners.*

## The north star: the slip standard

The gloss slips are the one element of this page that already shines: paper and hairline,
margin-preferred, the 160 ms fade, tap-safe, quiet until the curious reader asks. **Every
annotation element must read as the slips' family** — rail cards as pinned cousins, the
panel as a drawer of the same desk, chips as typeset marginalia. The page must stay a *page*
when you are only reading: the surface costs nothing to ignore.

## Findings (live session, most severe first)

### 1 · Most of Comments v2 is stranded — no doors

The panel, reaction picker, retract flow, and gloss-body editing are merged and tested — and
unreachable. An interactive-element scan of the running page finds three header links and
the rail card's raw controls; selecting text (even a whole block) surfaces no creation
affordance; clicking a card activates it but opens nothing; there is no visible way to
create or edit a gloss. Capabilities without entry points are indistinguishable from
missing features — Julian, the author of the system, could not add a gloss.

**Target:** every capability has exactly one obvious door. Card click → panel. Selection →
a quiet floating affordance (comment | gloss), slip-styled, on mouseup over a real
selection. Gloss slip (hover-pinned) → edit affordance for the author's register.

> **RE-OPENED 2026-07-26 — a prior audit scored this finding "mostly struck"; that verdict was
> wrong, and the way it was wrong is the lesson.** The audit checked whether the code *existed* —
> selection buttons, panel, gloss-body editing — found it, and struck the finding. Then Julian tried
> to create a gloss on a fresh live build and **could not**. Existence is not operability, and a
> capability you cannot reach is indistinguishable from one that isn't there (which is this finding's
> own first sentence, applied to its own audit).
>
> What the audit missed, code-verified: the selection buttons appear on **any** `selectionchange`,
> but `glossBtn.onclick` bails unless `regions?.focusedRange()` returns a range — so a selection made
> while **reading** (not inside a focused region editor) shows a button that **refuses with a flash**.
> The comment path, by contrast, maps any DOM selection through `pointToRecordOffset`. The gloss door
> was visible, present, and locked.
>
> **How the fix was scoped** (`.superpowers/sdd/task-0.1-facts.md`): resolve the asymmetry in the
> honest direction — gloss creation works from **any selection over addressable text**, since the
> DOM→record mapping already exists (`data-pos` + `offsetOf`); creation is **create-and-edit in one
> gesture** (the new gloss opens in the pane with its body focused for writing, never a
> `"(new gloss)"` placeholder left in the record while the author hunts the rail); and the one-slip
> `Comment | Gloss` consolidation rides along as originally scoped above.
>
> **Acceptance is the sentence that reopened it:** *the author of the system, unprompted, can select
> text while reading and have a gloss written within ten seconds.* Not "the code path exists" — a
> stopwatch and a human.
>
> **Audit lesson, generalised:** a findings audit must score **operability**, not presence. For a
> door, the only evidence that counts is *someone opening it* — walk the user's path, from a cold
> start, with no knowledge of the internals. See `docs/war-stories.md` if this recurs.

> **Findings 2–6 all LANDED 2026-07-26 — by TWO SESSIONS WORKING IN PARALLEL, which is its own
> finding.** A parallel homepage track landed **2** (Attribution A, `f766e4a`), **5** (house fade,
> `c16a6f0`) and **6** (masthead) as "Conversation Pane Plan A" (`8bb8f66`); this session landed
> **3** and **4** (`ffd69d3`) and *also* built **2**, not knowing it was already done. The
> reconciliation merge (`53d2e5f`) keeps the parallel track's Finding 2 and discards this session's,
> on the merits: theirs carries the author's name in the **agent's own colour** (colour is the agent,
> everywhere on this surface) and arrives with the house fade. **The board's claim column exists to
> prevent exactly this and didn't, because neither session claimed a per-finding row** — Findings 2–5
> sat inside one task cell as "separate slices". Claim the finding, not the task.
>
> What landed for 3 and 4, verified against a **copy** of the record with computed styles read from
> the real cascade rather than structure alone: RESOLVE/RETRACT are `.text-action` small caps in the
> panel's header region, first in DOM order, with the composer last and no lifecycle action adjacent
> to it; the composer is a hairline-underlined field on the paper with a typeset `↵` send glyph
> (itself a door — Enter-to-send is invisible to a pointer user). Three traps worth recording:
> `#panelBody button:not(.chip)` **outranks** `.text-action`, so without a `:not(.text-action)`
> exclusion the lifecycle actions rendered italic and the two registers collapsed back into one;
> `:last-of-type` never matched the last reply, because the composer is a `div` sibling too, so the
> "one hairline between turns" rule is now a `border-top` on subsequent turns, which has no last-one
> case to get wrong; and **both were invisible in the source — only the computed cascade showed
> them**, which is the CSS analogue of Finding 1's existence-vs-operability lesson.

### 2 · Thread structure has no typography

One thread (julian's comment + claude-cowork's reply) reads as two undifferentiated
paragraphs — Julian asked "are those two comments?" about his own product. Author names run
into their sentences in the same face, size, and colour.

**Target:** attribution is typographically primary — author in small caps (or the agent's
colour), claimed time quiet in the corner, one hairline between turns, replies subtly
inset. A thread must read as a conversation at a glance.

### 3 · Resolve wears the submit button's clothes

The resolve button sits directly beneath the reply input, styled as the only button — the
exact position and look of "send". A lifecycle action in the composer's seat.

**Target:** separate the registers. Composing: input with Enter-to-send (plus a small
typeset send glyph). Lifecycle: RESOLVE / RETRACT as quiet small-caps text-actions in the
card/panel header region, siblings of SHOW DELETED. Never adjacent to the composer.

### 4 · Raw browser chrome on handmade paper

The reply `<input>` and `resolve` `<button>` are stock browser controls — the loudest
wrong note on the page.

**Target:** the slips' form language — hairline-underlined text field, typeset text-
actions, no bevels, no default borders. (The composer stays plain-text this slice; rich
draft-then-submit is Comments v2 slice 3c, already tracked.)

### 5 · Arrivals don't arrive

Remote replies pop into the card on the next paint. The slips taught this page a 160 ms
fade; the rail didn't inherit it.

**Target:** the slip motion vocabulary everywhere — new card/reply/chip fades in over
~160 ms; resolve/retract fades out; the active-pin relayout eases rather than jumps.
Nothing bounces. Reduced-motion respected.

### 6 · The header is debug chrome

AGENT-NAME · SHOW DELETED · UNDO · REDO — functional, unconsidered, the one strip that
doesn't know it's on newsprint.

**Target:** a considered masthead line in the page's own voice: reading controls
(SHOW DELETED) reading as part of the page's apparatus; session identity quiet; undo/redo
as typeset marks. Small slice, big tone shift.

### 7 · Known and already tracked (not this slice)

No rich text in the browser composer (3c, draft-then-submit, decided); thread links /
deep-linking (the addressing slice); promote-to-gloss (Project C slice 2).

> **Note 2026-07-26 — half of "no rich text in the composer" was a locked door, and it is now
> open (`da58d1f`).** The composer's *authoring surface* is still 3c's to design, but the marks
> were never missing: `Client.reply` has always run the text through `parseMarkdownToParas`, so
> `**bold**`, `` `code` `` and safe links have always reached the record and always rendered
> (`blockToHtml`). Two things hid that. (a) Nothing on the page said markdown worked — now a quiet
> hint line demonstrates the syntax. (b) The composer was a single-line `<input>`, and an
> `<input>` **sanitizes newlines out of its own value** (`"a\n\nb"` → `"ab"`, measured), while
> `parseMarkdownToParas` splits paragraphs on blank lines — so a multi-paragraph reply was
> *structurally unreachable* from the browser though the record, builder and renderer all
> supported it. A `<textarea>` (Enter sends, Shift+Enter newlines) closes it. Same lesson as
> Finding 1: the capability existed and had no door. **3c still owns** draft-then-submit, a real
> rich editing surface, and Finding 4's form language for this field.

> **Note 2026-08-06 — the remote caret has no shape at a block boundary.** Filed out of the
> presence-wire fix ([ADR 024](decisions/024-names-at-the-boundaries.md)), which found it by
> construction while measuring something else. A remote caret is painted as a `Decoration` — a
> range of characters — and `.remote-caret` styles it as an inset bar on the LEFT edge of the
> character it precedes. That reads correctly mid-paragraph and produces **nothing at all** when
> the caret rests at the end of a block, because the position it names is the next block's marker
> and a marker has no text node to decorate. So a peer whose caret sits at the end of a paragraph
> — an extremely ordinary place for a caret to sit — is invisible to everyone else.
>
> **Pre-existing and unchanged by ADR 024**: the old offset wire only appeared to render one there
> by landing in the following block, which was the clairvoyance bug, not a working caret. **Not a
> patch:** a caret is a boundary, not a span, and `Decoration` cannot currently express a
> zero-width one. Painting the preceding character instead would put the bar on the wrong edge.
> The real fix is a projection design decision — teach `Decoration` a boundary shape — which is
> why this is named here rather than fixed there. Tracked with its slice on task-board row 36.

## What already meets the standard (keep, and generalize)

The active-card ↔ anchor-highlight coupling (amber border + deeper tint) is slip-quality —
generalize that coupling to panel-open and hover states. The card's paper/hairline base is
right; it's the contents that betray it. The highlight tints on anchors are correct:
visible when sought, ignorable when reading.

## Incident appendix (from the same session)

- Reply submit once blanked the entire app (Enter in the rail input; unreproduced on
  retry; no console captured). Find and fix before polish — a composer that can
  white-screen the page defeats every other refinement.
- The rail card's inline reply input predates the panel ("compact opener") — decide its
  fate deliberately: either it stays as the quick-reply and gets the §4 treatment, or it
  goes and the card is purely an opener. Don't ship both ambiguously.
- **"The rail sits off the left edge (`#rail { left: -300px }`)" — filed 2026-07-26 in passing,
  dismissed the same day. Not a defect; a measurement artifact.** Walked against the real dev
  stack (butler on :4321 serving `site/homepage.zettel` —
  `txns=132 · positions=12716 · digest=sha256:4de1a9b56c4428be` — with `npm run web` on :5174),
  cold load at 375 / 1280 / 1600 / 2400 CSS px: `#page .measure` is present (two of them) and
  `renderRail`'s clamp lands the rail on-screen at every width — `left` = 75 / 980 / 1300 / 1843,
  the last flush inside the measure's own right edge once the measure caps at 62rem. Door walked
  from a cold start with a **real mouse click**, not a dispatched event: slip visible in the
  margin → click → panel opens with reply box, reaction trays, resolve/retract.
  −300px is exactly what the clamp returns when `innerWidth === 0` (`pageRect.right - railW`
  = `0 - 300`), and a browser-automation pane that has not been sized yet reports a 0×0
  viewport — that is where the original number came from. It survived "every viewport width I
  tried" because `renderRail` (`tools/homepage/web/main.ts:226`) writes `left` once and is re-run
  only by `paintComments` or the `resize` listener (`main.ts:402`), and a CDP viewport override
  fires no `resize` — so the stale inline value rode through each resize unchanged. The first
  guess (a scratch webroot missing `.measure`) was wrong too: `.measure` comes from `chrome.html`,
  which every copy of the webroot carries. **To measure the rail headlessly: size the viewport
  before loading, and after any programmatic resize `dispatchEvent(new Event('resize'))` before
  reading `left`.**

## Acceptance (the session's own test, re-run)

A motivated first-time user, given the live page and no instructions, can within one
minute: open a thread at length, reply, react, resolve; select text and comment; select
text and gloss; edit a gloss they authored. Each act looks like it belongs to the
newsprint page, arrives with the house fade, and leaves the reading experience untouched
for someone who does none of it.
