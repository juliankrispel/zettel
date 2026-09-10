> **SUPERSEDED 2026-09-03** by `2026-09-03-new-shell-kickoff.md`: the rulings all stand,
> but they are implemented by building a new shell around the editor core, not by threading a
> chrome flag through the legacy surface. The audit remains the spec; this file remains the
> record of the earlier implementation intent.

# Kickoff — the quiet chrome slice

*2026-09-02, advisor/claude, all rulings in. Deliverable: an implementation plan from the
operator, back to the advisor for review before code. The spec for this slice IS the ruled
audit — `2026-09-02-quiet-chrome-audit.md` — read it first and whole; this kickoff only
sequences it.*

## What this slice is, in one sentence

The app finds its shape by lowering its voice: one `chrome: "quiet" | "full"` setting, quiet by
default, implementing every ruled row of the audit — and nothing else.

## What this slice is NOT

- Not the delta-reading direction, the correspondence column, the staff page, or any reading
  mockup made real. Those come after the page is quiet.
- Not a feature diet: rows 23/24 are ruled keep-everything. Visibility changes; capability does
  not.
- Not a code-deletion wave. One exception is named below (W3); everything else keeps its module
  and its tests at quiet defaults.

## The mechanism

One setting, read at boot, threaded to each surface in one legible place per surface — never
scattered per-feature booleans. `full` restores today's chrome exactly, which is also the gate
that proves quieting deleted nothing.

## Task groups, in order

**A · The setting and the quiet defaults.** Rows ruled QUIET render nothing until asked; rows
ruled CORE are untouched. Per-surface: masthead (rows 3, 4, 7, 12), shelf (18, 19), document
column (22, 26, 27, 30, 31), margin (33, 34's editing chrome, 37).

**B · The walk fixes.** W1 TOC overlap (a defect: fix, don't hide). W2 "New document" moves to
the shelf as its one primary action; masthead right cluster becomes icons only. W4 the changes
pane under the fresh-ink laws: never the reader's own acts, one entry per seat-burst, "show the
ink" once per entry. W6 the shelf as front page: records list by TITLE in the document face,
slugs and paths to row-3 treatment, group headers stop shouting, ACTIVITY/FOLDER behind one
control. Masthead record name likewise title-first.

**C · The removals.** W3: the agent-watcher brief button goes — removed, not hidden, since the
practice it teaches (resident watchers, session-minted seats) is dead by ruling. W5: the
notifications pane and the bell both retire; the obligation count's one home is the shelf's
WAITING ON YOU band. Board rows filed at claim time: the CLI `watch` verb as a
retirement-wave candidate; the fresh-ink replacement (delta-reading arrival marks) as designed,
unbuilt.

## Gates, the ones that bite

- `chrome: full` renders every affordance of today's app; the diff between quiet and full is
  exactly the ruled table. No test deleted, none skipped.
- The changes pane NEVER lists the reader's own acts — asserted with a fixture where the reader
  wrote most of the history, which is the real corpus's shape.
- No notifications pane, no bell, and the obligation count in the band equals what the bell
  counted — same derivation, one home (the shelf-state kernel already owns it).
- TOC open/collapsed at both chrome levels: no stroke crosses the column border.
- Reading never writes: the full open/expand/navigate cycle leaves `txns/` byte-identical.
- Refusal banners, birth receipt, removed-passage: LOUD at both levels — a gate asserts they
  render under `quiet`.

## Constraints

Worktree per AGENTS.md. Plan back to the advisor before code. Newsprint-only exemption does NOT
apply if the shelf-state or butler surface is touched (W5 likely touches the pane-buttons seam
only; say so in the plan either way). Merge is a question asked in so many words.
