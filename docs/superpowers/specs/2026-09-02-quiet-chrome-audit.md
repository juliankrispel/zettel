# Quiet chrome — the surface audit

*2026-09-02, advisor/claude. Every affordance the newsprint surface renders today, read from
source (index.html, main.ts, the pane and view modules), one row each, sorted into a proposed
bucket for Julian to rule on. Left uncommitted in the working tree until the rulings land.*

**The law this audit lives under: hiding is a rendering decision; retiring is a board row.**
Nothing here unbuilds anything. The model, the readers, and every record keep working; a QUIET
or HIDDEN ruling changes pixels only, behind one mechanism — a single `chrome: "quiet" | "full"`
setting, quiet by default — never scattered per-feature booleans.

Buckets: **CORE** always visible · **QUIET** zero pixels until asked (hover, tap, ⌘) ·
**HIDDEN** off unless `chrome: full` · **RETIRE?** candidate for a board row, ruled separately.

## Masthead

| # | affordance | source | proposed | ruling |
|---|---|---|---|---|
| 1 | Documents door (shelf hamburger) | index.html `#shelf-link` | CORE | |
| 2 | Record name | masthead inner | CORE | |
| 3 | Record path chip + tooltip | record-tools.tsx `record-path` | QUIET — plumbing; on tap of the name | |
| 4 | Presence avatars + "working in a thread" markers | record-tools.tsx | QUIET — a single dot when others are here; avatars on hover | |
| 5 | "Invite agent" (bot button) | record-tools.tsx:257 | QUIET — superseded by the summon/correspondence work; keep the door, drop the prominence | |
| 6 | Record status / connection | `#record-status` | CORE, minimal — a glyph; words on tap | |
| 7 | Changes button + unseen dot | pane-buttons.tsx | QUIET — the dot stays, the button folds into one overflow control | |
| 8 | Comments button (absent when none) | pane-buttons.tsx | CORE — already self-quieting; keep exactly as is | |
| 9 | Bell / obligations count | pane-buttons.tsx | CORE — obligations are the product | |
| 10 | Back control | `#go-back` | CORE | |
| 11 | New document (headline form) | `#new-document` | CORE | |
| 12 | Theme control | theme-view | QUIET — into a settings flyout | |
| 13 | Region skip (a11y) | `#region-skip` | CORE — invisible until keyboard-focused; untouchable | |
| 14 | Seat display (masthead attribution) | `#masthead-attribution` | CORE | |
| 15 | Refusal/alarm banners, birth receipt, link offer | `#alarm` etc. | CORE — loud-never-silent is law, not chrome | |

## Shelf (left pane)

| # | affordance | source | proposed | ruling |
|---|---|---|---|---|
| 16 | Quick Find (⌘P + search field) | documents-pane.tsx | CORE | |
| 17 | WAITING ON YOU band | documents-pane.tsx | CORE | |
| 18 | Per-row state line (0.66.0) | documents-pane.tsx | **CONTESTED** — band CORE; I propose the second line QUIET (hover/tap), days after it shipped | **ruled 2026-09-02: as proposed — band CORE, second line QUIET** |
| 19 | Arrangement groups + notes + "How to order the shelf" door | documents-pane.tsx | QUIET — groups render; editing chrome and the door go behind one control | |
| 20 | Unfiled (the derived list) | documents-pane.tsx | CORE — it is the shelf | |

## Document column

| # | affordance | source | proposed | ruling |
|---|---|---|---|---|
| 21 | The editor + typography | main.ts, editor | CORE | |
| 22 | Table of contents + collapse toggle + earlier/later | table-of-contents-view | QUIET — collapsed by default, one keystroke to open | |
| 23 | Floating selection toolbar (bold, italic, underline, strikethrough, code, link, block transforms, Comment on selection) | floating-toolbar.tsx | CORE — appears only on selection, already quiet by nature. **CONTESTED**: trim underline/strikethrough? | **ruled 2026-09-02: keep current features, no trimming** |
| 24 | Block menu (+): paragraph, headings, lists, todo, blockquote, code, table, details, question | block-menu.tsx | CORE — **CONTESTED**: do Table and Details stay in the menu under a stripped app? | **ruled 2026-09-02: keep current features — Table and Details stay** |
| 25 | Record links + autocomplete + create-offer | record-links-* | CORE — navigation is the point | **WORKS — residual: name-based links can move after rename or collide elsewhere; `cc/path-backed-record-links` closes it.** |
| 26 | Backlinks foot | backlinks-foot.ts | QUIET | |
| 27 | Passage deep links + anchor preview | passage-*, anchor-preview | QUIET | **WORKS — residual: the containing record URL is still name-based; `cc/path-backed-record-links` closes rename/collision drift.** |
| 28 | Removed-passage view | removed-passage | CORE — honesty chrome | |
| 29 | Image upload / zoom / captions | image-* | CORE (writing) | |
| 30 | Others' selection presence (live cursors) | selection-presence.ts | QUIET | |
| 31 | Reactions | reactions-view | QUIET | |

## Margin and panes

| # | affordance | source | proposed | ruling |
|---|---|---|---|---|
| 32 | Thread cards: reply, resolve, retract | pane-view | CORE — collapsed to quiet indicators until opened | |
| 33 | Reply-branch visual grouping | thread-class, pane | QUIET — render flat until a branch is opened | |
| 34 | Question cards (+ edit, add option, recommend, remove, convert, other answer) | question-* | CORE to answer; QUIET to edit — the editing chrome shows only to the asker | |
| 35 | Mention menu + mention brief | mention-* | CORE — this is the summon path | |
| 36 | Attention panel (the bell's pane) | attention-panel | CORE | |
| 37 | Changes pane + fresh-ink | changes-pane, changes.ts | QUIET | |
| 38 | Pane resize / stack chrome | pane-resize, pane-stack | CORE (plumbing) | |

## Not yet built, pre-ruled by this audit

| # | affordance | proposed | ruling |
|---|---|---|---|
| 39 | Correspondence section + compose ("write to this record") | CORE when it ships | |
| 40 | Suggested-edits accept/reject | CORE when open — an undecided proposal is the loop | |
| 41 | Staff page / run card | Its own page; never in the reading chrome | |

## The slice this becomes

One `chrome` setting read at boot, quiet default. Every QUIET row keeps its module and its
tests; only its default visibility changes, in one legible place per surface. HIDDEN rows render
nothing unless `chrome: full`. No row deletes code — a RETIRE ruling goes to the board, not here.

## Fresh ink — ruled from use, 2026-09-02

Julian, reading a live record: the fresh-ink gutter hairlines are confusing. Three defects,
observed on screen: a bare vertical bar carries no meaning of its own (it reads as blockquote or
selection as easily as "recent"); it marks the reader's OWN ink back at them (a "J" bar on a
heading Julian just wrote is a mirror, not news); and it never retires, so it decays into texture.

**Ruling for the quiet-chrome slice — row 37 sharpened:** the current fresh-ink markers go QUIET
with the changes pane. Their replacement is the delta-reading direction, under three laws: a
newness mark never marks the reader's own writing; a mark carries a word, never a bare line
("new · cc/codex · yesterday"); and marks retire once read (reader-local, never in the record —
reading never writes). Until that ships, no always-on newness decoration in the gutter.

## Ruled from the walk — Julian with screenshots, 2026-09-02

**W1 · TOC overlap is a defect, not chrome.** The collapsed contents strokes paint across the
document column's border hairline. Fix rides with the quiet-chrome slice (row 22 already sends
the TOC quiet; it should come back non-broken).

**W2 · "New document" moves.** A text button sitting between icon buttons in the masthead's
right cluster is neither icon row nor action. Proposal: it belongs to the SHELF (the place
documents live), as the one primary action there; the masthead keeps icons only.

**W3 · The agent-watcher brief RETIRES — row 5 upgraded from QUIET to a board row.** The bot
button copies a brief that tells an agent to run `zettel --agent SEAT watch` and mints a
session-suffixed seat (`agent/session-7f3a`). Three strikes: resident watchers are dead by
ruling (sessions spawn, nothing watches); seat-per-session is the anti-pattern the staff design
replaces — the live record already carries a ghost (`agent/session-e35f`, "wrote here before,
not connected", forever); and MCP + managed sessions is the safer door. The button goes; the
CLI `watch` verb becomes a retirement-wave candidate; existing session seats stay in records as
the testimony they are.

**W4 · The changes pane inherits the fresh-ink laws.** Observed: it opens with "SINCE YOU WERE
LAST HERE · 28 acts, 1 hand" and then leads with JULIAN · 203 revisions — the reader's own ink,
the mirror again, and the count contradicting the header. Rulings: the pane NEVER lists the
reader's own acts (it shrinks to what other hands did, which is the whole question); consecutive
acts by one seat collapse to one entry; "show the ink" appears once per entry, not as a refrain.
This is the delta-reading direction's pane form arriving early.

**W5 · The notifications pane retires as a surface; the obligation count survives.** Row 9
corrected — I proposed CORE; the walk shows the pane doesn't earn it: an empty NEEDS YOU, an
empty WORKING NOW, a presence roster (row 4's job), and WROTE HERE BEFORE (bylines' job). The
bell's number is real (obligations are the product) but its pane is a grab bag. Proposal: the
count stays in the masthead and OPENS THE SHELF'S WAITING BAND — one home for "what is owed",
not two. Presence folds into row 4's quiet treatment. CONTESTED only in mechanism, not in
direction; Julian: "debatable whether notifications are useful at all currently."

**W6 · The shelf reads as a terminal, not a front page.** Everything is uppercase mono — group
names, record slugs (`meki`, `question-cards`) — while the document behind it knows its real
title ("GNN Software"). Rulings-in-waiting: records list by TITLE in the document face, slugs
join the path as plumbing (row 3's treatment); group headers stop shouting; the
ARRANGEMENT / ACTIVITY / FOLDER tab row goes quiet — arrangement is the default, the other two
readings behind one control. The masthead's record name gets the same title treatment
(`meki.zettel` → the record's title, path on tap).

## W7 · Addressability — ruled 2026-09-02

Membership and addressability split. Membership (the grant chain) says who MAY write and is
forever; addressability says who WILL ANSWER and is only true while a delivery mechanism stands
behind the seat. The mention menu (row 35) offers ONLY addressable seats: member humans
(delivered when they next read — the menu says so) and managed agents with a runner (the menu
says "answers in minutes"). Session-minted ghost seats and runner-less agent seats are never
offered — excluded by construction once seats are only minted for durable agents, never by a
cleanup. Bylines, presence and history keep showing every member; the @ menu is a ledger of
promises the system can keep. Deferral, named: cross-host answerability (a claim in the agent's
brief record, so the promise travels) waits for shared records.

## W8 · New-surface inheritance rulings — Julian, 2026-09-03

Context: the audit is now the PARITY SPEC for a new shell around the existing editor core
(newsprint chrome retires as legacy at its own route once parity rows close). Two rulings:

- **Collapsibles (details blocks) INHERIT.** Full parity in the new shell; the minimap renders a
  collapsed block as one honest gap, like folded unchanged prose.
- **Question elements are DITCHED — forward, never backward.** The new shell never mints or edits
  question cards: no Question block-menu entry, no question-tools chrome (amends row 24, which
  predates this ruling). Their job falls to threads: a question is a message, deciding is a
  reply, the band carries the obligation. Born-under law stands: EXISTING cards in records render
  read-only as a quiet reading (question, options, decision, decider) — testimony, not tools.
  The write machinery (question builders, commands, tools surfaces) goes to a retirement wave by
  name once the new shell is default; readThreads keeps reading old cards forever. The
  margin-questions design (2026-08-30) is superseded in its write half by this ruling.

## W9 · One dismissible contract — Julian, 2026-09-05

Every transient surface in Colophon obeys one contract:

1. Escape dismisses exactly one layer, innermost first, and does not reach past it. Escape inside
   the new-document form closes the form, not the shelf.
2. Dismissal by Escape, Cancel, or light-dismiss returns focus to the control that opened that
   layer, always.
3. Dismissal leaves no presentation state to recover: no open flag, disclosure position, filter,
   search, selection, or scroll offset. Authored prose is not presentation state: the document
   composer's draft and each thread reply draft, including chosen-mention ranges, survive in page
   memory and return with the caret at the end when that composer reopens. Their resting doors do
   not advertise a waiting draft. Successful send clears the draft; leaving the record or ending
   the page clears it. The new-document form is not prose and clears Headline and status when
   dismissed.
4. A transient never paints outside its own lane.

This binds the shelf and its new-document form, the Changes card, the document composer, every
thread reply composer, the mention menu, the grant confirmation, both staff confirmations, and the
minimap hover panel. Refusal is never dismissal. The mention menu consumes the first Escape, its
composer consumes the second, and a third reaches no enclosing thread, margin, or page surface.
The resting reply door is a real button with the quiet field's dress and the accessible name
“Reply to this conversation”. The minimap rail and its resolved focus geometry remain inside its
44px lane.
