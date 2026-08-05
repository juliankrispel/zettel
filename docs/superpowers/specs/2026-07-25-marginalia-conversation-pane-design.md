> **ARCHIVED 2026-08-04 — recovered from `claude/conversation-pane` before that branch was deleted.**
> The implementation LANDED and has since evolved past this document on `main` (`guard.ts` and
> `guard.test.ts` arrived byte-identical; `masthead.test.ts` and `attribution.ts` went further).
> **This is a record of what was designed, not a set of instructions — do not execute it.** The
> homepage it targets is retiring as a finished artifact at Revision 4.

# Marginalia — The Conversation Pane (UX-brief slice + Comments v2 slice 3c)

*Spec, 2026-07-25. Merges `docs/marginalia-ux-brief.md` (advisor findings → targets →
acceptance) with Comments v2 **slice 3c** (the rich draft-then-submit composer, § 2 amendment
of `docs/comments-v2-design.md`). Follower to
`docs/superpowers/specs/2026-07-25-project-c-marginalia-surface-design.md` (the merged
gloss+comment surface). The design authority is `docs/marginalia-mockups-v3.html` (spatial:
the three pane modes + the focus-expanding composer) with `docs/marginalia-mockups.html` (v1)
authoritative for the sections v3 does not restate: attribution, the selection affordance,
the masthead, and the gloss/orphan panel states. v2 is superseded except as the record of how
we arrived. The functional machinery is merged and tested; this slice is the doors, the
typography, and the manners.*

## The north star (from the brief)

The gloss slips already shine — paper and hairline, margin-preferred, the 160 ms fade,
tap-safe, quiet until asked. **Every annotation element must read as the slips' family.** The
page stays a *page* when you are only reading; the whole surface costs nothing to ignore. This
slice earns that standard for the rail card, the pane, the composer, and the masthead.

## 0 · Where this sits

The parent surface spec unified `comment-thread` and `gloss` onto one rail + panel on the real
homepage editor flow, reading through `@zettel/marginalia` — but it deliberately left the
**reply composer as the plain `<input>`** ("the draft-then-submit rich composer is Comments v2
slice 3c, tracked separately"). **This slice is that 3c**, plus the brief's polish pass over
the whole annotation surface.

Two facts make the sequencing clean:

- The white-screen incident (brief appendix) was **"Enter in the rail input"** — the plain reply
  input the parent spec deliberately left in place (its § 4: "the reply composer on the homepage
  is the plain input for this slice"). On `main` that input now lives in the **panel**
  (`buildPanelBody`; `onReply` → `client.reply(...)` → `renderPage(false)`), the rail having
  already become a pure opener (Landing 2, `main.ts:249`). Replacing it with the isolated
  draft-then-submit composer is both the 3c upgrade and the structural remedy. We still
  **diagnose to root cause first** (§ 1); we do not merely route around it.
- Everything here is **overlay chrome** — projections and UI state, no record/model change. The
  **golden gate stays green throughout**; the rail layout stays byte-for-byte unchanged.

## Decisions already taken (not open for this brainstorm)

- **Default pane mode: Study** (640 px column). Drawer (460) and Conversation (page collapses
  to a 360 px margin) are one toggle away. *(Julian, spec-time verdict.)*
- **Presence line vetoed / deferred.** The "…is reading this thread" breathing dot implies a
  live presence channel; the sneakernet/txn-file collab model has no truthful "who's viewing
  now" signal, so it would be fiction. Cut this slice; revisit only if real presence data
  appears. *(Julian, spec-time verdict.)*
- **Composer is draft-then-submit**, not a live nested mount — a scratch `createEditor` (real
  marks, IME, draft-local undo); on Send, one atomic record-level reply transaction, the same
  Doc shape the CLI `reply` path produces. *(§ 2 amendment, `comments-v2-composer-amendments`.)*
- **The rail card stays a pure opener; the single composer lives in the pane.** On `main` the
  rail slip is *already* a compact opener (`main.ts:249`; a slip click opens the panel — Landing
  2), so the brief's "decide the inline rail input's fate" is already settled in the opener
  direction. This slice **affirms** that (no inline rail input returns) and upgrades the one
  remaining plain control — the **panel's** reply `<input>` (`buildPanelBody`) — to the rich
  draft-then-submit composer. One composer, one code path, one register. *(Julian confirmed the
  deliberate retirement.)*

## Open verdict (for Julian at spec review, with the mockups)

**Attribution — treatment A vs B (v1 § 2).**

- **A — coloured names:** author in small caps, each agent owning its colour (the same colour
  `showDeleted` already uses — one identity, one colour, everywhere). Warm, instantly scannable.
- **B — ink names + coloured tick:** small-caps ink names with only a coloured `▎` before the
  name. Quieter; scales past a handful of agents without the rail turning to confetti.

**Recommendation: A.** v3, the current authority, already renders coloured names, and the
system already couples colour-to-identity in `showDeleted`; A reinforces one existing rule
rather than introducing a second. B is the graceful degradation the day many agents share a
thread — the spec keeps B's tick in reserve as that fallback. The build honours whichever
Julian picks at review; the CSS differs by one rule (`.who` colour vs a coloured `▎` prefix).

---

## Landing 0 · Fresh-build re-audit — the brief was scored against a stale bundle

The UX brief's findings were gathered against a **stale dev bundle**: the advisor drove the
running surface after Landing 2 merged but before the server rebuilt, so the "no doors / debug
masthead / raw chrome" it observed was *pre-Landing-2* code. **Landing 0 is the correction**:
restart the stack on this branch and re-score every finding against what `main` actually ships.

**Method & status.** Fresh esbuild build passes (`node web/build.mjs`, 262 kb, exit 0 — the
`@zettel` symlinks resolve). The live stack runs: butler on `:4321` (86 txns) + `serve` on
`:5174`, serving **23 comment-thread islands + 25 gloss islands**. The interactive one-minute
walk could **not** be driven in-tool — the in-app browser pane blocks `localhost` by policy — so
findings are re-scored against the **shipping source**, which is authoritative for "what ships"
(the interactive behaviours all live in `main.ts` / `panel.ts` / `index.html`). A visual walk via
the real-Chrome bridge remains available if wanted; it would confirm, not change, these verdicts.

**Corrected finding list (the plan's real scope):**

| # | Brief (stale) | Against `main` | Verdict |
|---|---|---|---|
| 1 | "no doors — unreachable" | Selection surfaces `#commentBtn`/`#glossBtn` on `selectionchange` (`main.ts:306-322`); card→panel (`slipHandlers.onSelect`); gloss edit (`buildEditGlossBody`) — **doors exist** | **Mostly struck.** Remainder: consolidate two raw buttons into one slip-styled, hairline-divided floating affordance with the house fade. Small. |
| 2 | attribution not primary | `panel.ts:112-118`: `.panel-meta` = one muted line `author · time`, no small-caps/agent-colour | **Survives.** Attribution treatment **A**. Real. |
| 3 | resolve wears submit's clothes | `panel.ts:129-154`: reply `<input>` immediately followed by resolve/retract `.row` | **Survives.** Relocate lifecycle to the head. Real. |
| 4 | raw browser chrome | Buttons already text-actions (`index.html:65`); reply input custom-bordered (`:62`) | **Mostly struck.** Minor: input → hairline underline; superseded by the rich composer anyway. |
| 5 | arrivals don't fade | **No `@keyframes` arrival fade, no `prefers-reduced-motion`** anywhere in shipping CSS | **Survives.** House fade + departures + eased relayout + reduced-motion. Real. |
| 6 | masthead is debug chrome | `#runhead` (`index.html:71-75,86`) is already a small-caps typeset line; show-deleted/undo/redo are hairline text-actions | **Mostly struck.** Remainder: v1 § 4 polish — italic "writing as AGENT", `↶`/`↷` glyphs. Small. |

**Net-new (dominates the real scope — not "already there" like most findings):**

- **The three pane modes (Drawer/Study/Conversation).** `main` ships a **single fixed 380 px
  drawer** (`index.html:38`); the mode system, the page-push, and the toggle are entirely new.
- **The rich draft-then-submit composer (slice 3c).** `main` ships the plain reply `<input>`
  (`panel.ts:130`); the scratch-editor, focus-expanding composer is new (and replaces it).
- **The white-screen guard** (§ 1) — the rejection-swallowing submit path is live on `main`.

So the plan builds **little of Findings 1/4/6** (already landed — strike, don't rebuild),
**the polish of Findings 2/3/5**, and — the bulk — **the pane modes + the composer**. The
sections below describe the target; Landing 0's table governs which parts are actually built.

---

## 1 · Task zero — the white-screen failure class (guard the class, not the corpse)

The brief's incident — "Enter in the rail input blanked the whole app" — happened in a control
that **no longer exists** (the stale-bundle rail input; the rail is now a pure opener). Requiring
a faithful reproduction of a demolished crime scene is archaeology, not engineering. What the
Landing 0 audit *did* confirm is that the **failure class is alive**: every panel handler
(`onReply`, `onResolve`, `onReact`, `onEditBody` — `main.ts`) runs inside a `void (async …)()`
that **swallows rejections**, so any mid-render throw blanks the surface silently.

**Landing 1 guards the class:**

- **Wrap the class.** Every record-mutating handler must surface a throw as an error *inside the
  panel* and **never unmount the surface** — no `void (async …)()` that lets a rejection vanish
  and a half-cleared re-render leave the page blank. The re-render path must not tear down before
  it can rebuild.
- **Prove by injection, not excavation.** The regression test **injects** a throw — a failing
  `post`, a throwing `renderPage` — and asserts the surface stays mounted and the error is
  visible. It does not try to rediscover the original crash.
- **If a natural reproduction falls out** while wiring the guard, document it; **do not gate on
  it.**
- **The composer inherits the guard.** The isolated draft-then-submit composer (§ 5) replaces the
  plain reply input; its submit path is wrapped the same way, and its scratch doc "cannot be
  clobbered" by a concurrent reply.

Landing 1 is green when every record-mutating handler is wrapped (throw → surfaced, never
unmounts), proven by an injected-throw regression test.

## 2 · The doors — every capability, exactly one obvious entrance

The brief's severest finding: the machinery is merged and **unreachable**. Three doors close
that gap.

- **Card → pane.** Clicking a rail card opens the pane on that thread at the default mode
  (Study). The pane is the Comments v2 drawer; opening is UI state (`let`), never a record op.
  On comment *creation* the pane also opens, focused on the new thread. The rail card is a
  **compact opener** — anchor excerpt, agent-colour dots, turn count (v2's opener) — not a
  full-thread card; the thread typography (§ 4) lives in the pane.
- **Selection → creation affordance (v1 § 3).** This door **exists** on `main` — two floating
  buttons (`#commentBtn` / `#glossBtn`) appear on `selectionchange` at the selection's end
  (`main.ts:306-322`). Landing 0's remnant is **consolidation, not construction**: the two raw
  buttons become **one** slip-styled floating affordance — two words, hairline-divided,
  **`Comment | Gloss`** — that arrives with the house fade, is slip-styled (paper, hairline, no
  browser chrome), and vanishes on any click elsewhere or on selection collapse. It is the first
  thing a new user's mouse discovers, so the door should look like the house. `Comment` →
  `client.comment(...)` (opens the pane on the new thread); `Gloss` → `buildGloss(...)` — both
  already wired, so the change is **form, not behaviour**.
- **Gloss slip (hover-pinned) → edit.** A gloss the reader authored exposes an edit affordance
  in the author's register. The **landed** pattern (parent slice, spike Path B) is a panel
  textarea committing via `buildEditGlossBody` — one atomic, path-scoped splice on the island's
  body slot (mirroring `buildComment` / `buildGloss`), explicitly **not** a region-editor mount.
  This slice follows that landed pattern by default; upgrading gloss-body editing to a live
  region editor is a **named decision for the implementation plan**, not a path the plan backs
  into by citation. Reading a gloss stays quiet; editing is one deliberate step, and the panel's
  `edit hint` ("click to edit — this text publishes") names the publish boundary.
- **Pane-open-by-handle (minimal).** A compact opener/handle on the page (v2's opener card, the
  count + agent dots) opens the pane for its thread. Thread links / deep-linking stay out of
  scope **except** this trivially-adjacent handle-open; no addressing work (§ 9).

## 3 · The three pane modes + the space-follows-attention composer

The pane **pushes** the page rather than covering it (v3): the page keeps its measure, the
conversation gets a real column, and closing the pane returns the exact newsprint page.

- **Drawer — 460 px.** The compact glance layer; the page keeps its full measure.
- **Study — 640 px (default).** The thread gets a real reading/writing column; the page stays
  fully readable beside it.
- **Conversation — inverted.** The page collapses to a ~360 px context margin (`flex:0 0 360px`,
  smaller type) and the thread takes the room; the composer widens its gutters (`padding … 15%`)
  and expands taller. For long agent replies and code walkthroughs.

Mode lives in a `modebar` (bottom-left, three text-actions); the active mode is a `let`. Width,
mode, and scroll position are **UI state, never record content** (the same fence that keeps
selection out of the model — Comments v2 § 1). Mode transitions ease (`.22s`), never jump; the
page column and pane width animate together.

**Space follows attention (the composer).** The composer is compact at rest (a single
hairline-underlined line, `min-height:48px`) and becomes a real writing surface the moment you
enter it (`focus` → `min-height:240px`; 320 in Conversation), easing over `.18s`; it collapses
again on blur *only if the draft is empty*. The composer earns its size by being used — it does
not shout for it while you read.

## 4 · Thread typography — a conversation at a glance

The brief's second finding: one thread read as two undifferentiated paragraphs; Julian asked
"are those two comments?" about his own product. Attribution becomes typography.

- **Attribution primary.** Author in small caps (treatment A or B — open verdict), claimed time
  quiet in the corner (`oldstyle-nums`, muted, right-aligned).
- **Turns and hairlines.** In the pane, each turn takes full measure, separated by one hairline
  (`.turn + .turn { border-top }`) — v3's treatment, which **supersedes the brief's earlier
  "replies inset" suggestion** (that was a rail-card device; the rail no longer shows turns).
  A thread reads as a conversation at a glance.
- **The excerpt renders from the live reading.** If the anchored text is since deleted, the
  excerpt renders in `showDeleted` styling (struck through, in the deleter's colour) — the
  comment never loses its place (§ 6, the orphan state).
- **Rich reply bodies.** Replies are `blocks` in a real Doc (they always were); the pane renders
  them via `blockToHtml` — paragraphs, lists, `code`, `pre`, emphasis, links. At Study width a
  reply reads like a page because it is one.
- **Reactions.** Chips beneath a turn (`👍 1`, `💡 1`) with a quiet `＋` picker, paper-toned,
  consistent with the slips (Julian's amendment).

**Lifecycle register separation (brief § 3).** `Resolve` / `Retract` are quiet small-caps
text-actions in the **pane/card head** (siblings of `Show deleted`), **never** adjacent to the
composer. The composer is the compose register only; a lifecycle action never wears the send
button's clothes.

## 5 · The composer — draft-then-submit (slice 3c, final form)

The composer is a **scratch `createEditor`** instance (real marks, IME, draft-local undo) —
*not* a live nested mount on the record. Rationale (§ 2 amendment): the record gets utterances,
not drafts; a live mount would tombstone every keystroke of every reply forever, a cost the main
document earns but a comment composer does not.

- **Form language (brief § 4).** No stock browser chrome: a hairline-underlined field
  (amber underline on focus), a quiet format bar (`B` · `I` · `</>` · `⌘K`), a typeset
  `Send ↩`, and the hint *"drafts stay yours — only Send enters the record."*
- **Input register.** `Enter` sends; `Shift+Enter` is a newline. Formatting scope v1: bold,
  italic, code, links (the existing mark family), paragraphs (markers). No islands-in-comments
  this slice.
- **On Send:** one atomic record-level reply transaction — markers + runs + marks in the
  thread island's body slot, ids from the real allocator at Send time — **the same Doc shape
  the CLI `reply` path produces** (a gate: browser-composed and CLI-composed replies read
  identically).
- **Liveness while composing.** Peers' replies render live: the thread view applies external
  replies to the **record** and redraws; the composer's scratch doc is a separate document and is
  never touched, so the draft survives an arrival **by construction** (isolation, not the seam's
  anchor-preservation). The live nested mount — where an external edit into the composer *itself*
  would need that anchor machinery — remains the named upgrade for the day two agents co-write
  one reply.

## 6 · The affordance matrix, visible as absence

The publish boundary is rendered as UI truth (parent spec § 2): the difference between a comment
and a gloss is *what is not there*, and nothing apologises for it.

- **Gloss panel: no composer, no reaction chips.** A gloss has one author's voice and a body
  that publishes; it has no thread, so it has no reply row and no picker. The absence *is* the
  type.
- **Orphaned thread.** When the anchored text is deleted, the excerpt shows its dead anchor
  struck through in the deleter's colour (`showDeleted` styling); the thread keeps its place and
  its lifecycle actions. The panel is where "the comment never loses its place" becomes visible.

## 7 · Arrival — the house fade everywhere

The slips taught this page a 160 ms fade; the rail and pane inherit it.

- **Arrivals.** New card / reply / chip fades in over ~160 ms (opacity + 3 px rise). Nothing
  bounces.
- **Departures.** Resolve / retract fades out.
- **Relayout.** The active-pin relayout and mode transitions **ease** rather than jump.
- **Coupling, generalized.** The active-card ↔ anchor-highlight coupling (amber border + deeper
  tint, `paintComments` via the Custom Highlight API) — already slip-quality — extends to
  **panel-open** and **hover** states.
- **Reduced motion respected.** `prefers-reduced-motion: reduce` disables the fade, the mode/
  layout transitions, and any ambient animation.

## 8 · The masthead — two edits, one carrying user evidence

Landing 0 struck the brief's "debug chrome" framing: `#runhead` (`index.html:71-75,86`) already
ships as a small-caps typeset line — `show deleted` / `undo` / `redo` are already hairline
text-actions. The masthead task is therefore **narrow**, two edits, no rebuild:

- **"writing as AGENT-NAME"** (identity, italic). This stopped being a nicety: Julian looked at
  the shipping masthead and asked whether the agent name meant *someone was present* — identity
  misread as presence, by the system's own author, on the shipping strip. The `.who` span (already
  in the markup) becomes an italic *writing as* `AGENT-NAME` so the label says what it means. One
  line of markup, now with user evidence behind it. (Note the pairing with the presence-line veto
  in Decisions: the system says who is *writing*, never implies who is *watching*.)
- **Undo / redo as glyphs** — `↶` / `↷` in place of the words.

That is the whole masthead slice.

## 9 · Out of scope (named)

- **Mark migration** — Project C Landing 3, a separate session.
- **Promote-to-gloss** (the composting cycle) — Project C slice 2.
- **Thread links / deep-linking / addressing** — the addressing slice; **except** the trivially-
  adjacent pane-open-by-handle (§ 2).
- **Islands inside comment bodies** — nothing forbids it; simply not this slice.
- **Live nested-mount composer** — the named upgrade beyond draft-then-submit.

## 10 · Gates & acceptance

- **Golden gate green throughout.** Everything here is overlay chrome; no record/model change.
- **Rail layout byte-for-byte unchanged**; the pane is a projection (layout tests extended).
- **Incident guard (Landing 1):** the specific white-screen cause proven gone; a throwing submit
  surfaces an error in the composer and never unmounts the surface; regression test drives submit
  under the reproduced condition and under concurrent `applyExternal`.
- **Composer equivalence:** a browser draft-then-submit reply and the CLI `reply` path produce
  equivalent Docs (same reading output); a concurrent reply arriving mid-composition preserves
  the draft.
- **Reduced-motion:** every animation is disabled under `prefers-reduced-motion`.
- **The brief's own test, re-run.** A motivated first-time user, given the live page and no
  instructions, can within one minute: open a thread at length, reply, react, resolve; select
  text and comment; select text and gloss; edit a gloss they authored. Each act looks like it
  belongs to the newsprint page, arrives with the house fade, and leaves the reading experience
  untouched for someone who does none of it.

## 11 · Units (isolation map)

Each unit has one purpose, a defined interface, and named dependencies — buildable and testable
on its own.

- **Pane container** — owns mode (Drawer/Study/Conversation), width, scroll, open/closed. *Interface:*
  `openPane(annotation)`, `setMode(mode)`, `closePane()`. *State:* module `let`, never record.
  *Deps:* `readMarginalia`.
- **Doors** — selection affordance + card-open + handle-open + gloss-edit entrance. *Interface:*
  emits `create-comment` / `create-gloss` (→ `buildComment` / `buildGloss`) and `open-pane`.
  *Deps:* selection reading, the Pane container.
- **Thread view** — renders turns, attribution, hairlines, excerpt (live/dead), reply `blocks`,
  reaction chips; redraws from the record on arrival. *Deps:* `blockToHtml`, `readThreads`,
  reactions reader, `showDeleted` styling.
- **Composer** — scratch `createEditor`, focus-expand, format bar, Send → one atomic reply txn.
  *Interface:* `mount(bodySlot)`, `onSend(txn)`. *Deps:* `createEditor`, the allocator, the
  md-import subset / `blockToHtml` for the Doc shape. (ADR 017's live mount is the named upgrade,
  not a dependency of the scratch composer.)
- **Masthead** — session identity + reading apparatus + undo/redo, page-native. *Deps:*
  `showDeleted` toggle, history.
- **Motion** — the house fade, departures, eased relayout, the highlight coupling, reduced-motion.
  *Applied across* rail, pane, chips, and `paintComments`.

The work stages into independently-green landings — incident/composer-path, then doors,
modes + composer, typography, matrix-as-absence, motion, and masthead — the exact cut and
ordering to be pinned by the implementation plan.
