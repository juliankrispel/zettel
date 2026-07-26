# Readings in motion — the time machine and the arrivals

*Advisor-authored, 2026-07-26, from a design session with Julian (his viewport-pill sketch is
the §2 authority). Two features, one idea: the record already remembers everything and already
converges live — these make **memory visible** and **liveness visible**. Both are pure
projections: no model change, no new ops, no interaction with the LWW freeze or ADR 019.
Sequencing: after the conversation-pane slice lands (they share the surface and the motion
vocabulary it establishes).*

## 1 · The time machine — history as a reading

**The fact to exploit:** canonical replay order means *any prefix of the transaction set is a
complete, consistent document*. Time travel is `loadDoc(base, txns where seq ≤ T)` — a pure
reading. Nothing to store, nothing to invert. The record reaches back to adoption (`base.json`
is the beginning: the Revision-3 page); extending further back is the runbook's
"replay the pre-adoption revisions as transactions" idea, which this feature finally makes
worth doing.

**The scrubber (house idiom):**

- A timeline strip along the bottom of the page: **one tick per transaction, coloured by
  agent** (the one-identity-one-colour rule — the week reads as a braid). Heavier ticks for
  **editions** (publish points: Revision 3, Revision 4) and for session boundaries.
- Hovering a tick shows a slip: agent, claimed time, and the txn's `origin` (`comment`,
  `reply`, `edit`, `resolve`, `gloss`, `invert(…)`) — the metadata we have been writing all
  along becomes free labels.
- Dragging re-renders the page **as of** that transaction; blocks that differ from the
  previously shown state cross-fade with the house 160 ms. Keyboard: ←/→ steps one txn,
  ⇧←/⇧→ jumps editions.
- While scrubbing, the rail shows the threads *as they stood then* — open threads open,
  later ones absent. The dateline reads whatever it read then. (The scrubber is read-only by
  construction: no editor mounts while time-travelling; a visible "viewing the past — return
  to now" slip keeps the state unambiguous.)
- **Scrub position is UI state, never record content** (docket 007's fence, as always).

**The demo that sells the framework** (name it in the implementation so it becomes a test):
scrub to seq 33–35 and watch the abstract's "disturbance" sentence die and its replacement
fade in — *with the comment thread that caused the edit sitting in the rail beside it*.
Documents remember; now watchably.

**Gates:** as-of rendering at every txn boundary of the live record loads without error
(replay-prefix fuzz over the real 86); scrub to T renders byte-identically to a fresh
`loadDoc` truncated at T; the past is read-only (no dispatch path reachable); editions
mapped correctly; reduced-motion disables the cross-fade; golden gate untouched.

## 2 · The arrivals — remote edits you can feel (Julian's sketch)

When another agent's transaction integrates while you read or write, the change must be
visible to the eye without costing the reader anything. Julian's mockup is the authority:
**a small pill/slip at the viewport edge nearest the off-screen change, arrow pointing
toward it** — bottom edge with ↓ when the edit landed below the fold, top edge with ↑ when
above (his two-panel sketch: box + ↓ at bottom-right; box + ↑ at top).

- **Out of viewport:** a paper slip, hairline border, the editing agent's colour as an edge
  tick, small caps: *“CLAUDE-COWORK edited § 6 ↓”*. Arrives with the house fade. Click →
  smooth-scroll to the block, which flashes its arrival tint on arrival-in-view. Dismisses
  on click, on scrolling past the change, or after a quiet timeout. Multiple pending changes
  coalesce into one slip per direction (“2 edits below ↓”), never a stack.
- **In viewport:** the changed content fades in (house 160 ms) plus a **brief tint in the
  author's colour** decaying over ~1.5 s — the eye learns *that* and *who* without reading.
  Deletions under the default reading: the space closes with the same ease; under
  showDeleted the strike-through appears in the deleter's colour as it already does.
- **Section naming** for the slip label comes from the block's containing section (the
  chrome already knows it); fall back to “above/below” when unsectioned.
- **Ephemerality is a rule, not a preference:** pills, tints, and seen/unseen state are
  per-session UI state. The record never learns what you noticed. (Same fence as presence;
  same reason.)
- Reduced motion: tints become a static outline that clears on scroll; no smooth-scroll.

**Gates:** applyExternal of a below-fold txn produces exactly one ↓ slip whose click scrolls
to and tints the changed block; above-fold ↑ mirror; in-view arrival tints without a slip;
coalescing (N txns → one slip per direction); nothing persists to the record (txn-count
unchanged by any amount of noticing); reduced-motion path asserted.

## 3 · Shared foundations (both features)

- **One identity, one colour** — attribution, showDeleted, the scrubber's ticks, the
  arrival tints and pill edges all draw from the same agent-colour assignment. One rule,
  five duties.
- **The house fade (160 ms)** is the only entrance; the decaying tint is its only
  ornament. Nothing bounces, nothing pulses (the vetoed presence dot stays vetoed —
  arrivals signal *events*, which are real; presence would signal *state* we don't have).
- Both are overlay/projection code in the homepage web surface + `@zettel/marginalia`
  helpers where DOM-free (as-of loading, txn-tick metadata, viewport-relative change
  classification is pure given rects). Zero core edits — the standing gate.

## Out of scope, named

Editing while time-travelled ("branch from the past") — a real feature someday, but it
mints new semantics (what does an edit *from* a past reading mean?) and deserves its own
interrogation; the scrubber ships read-only. Cross-*session* notification (arrivals while
you were away → that is the pane's thread-activity story, later). Pre-adoption history
replay (runbook idea; becomes attractive once the scrubber exists).
