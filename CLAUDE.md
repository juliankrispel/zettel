# CLAUDE.md

@AGENTS.md

Read `HANDOVER.md` for architecture. Specs/ADRs live in `docs/` and
`docs/superpowers/`; the operator process (brainstorm → spec → plan) is
unchanged by anything below.

## Agent skills

### Issue tracker

Work is tracked in the repository's existing Markdown and Zettel documents under `docs/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Local planning artifacts use the five default triage-role names when a canonical role is needed. See `docs/agents/triage-labels.md`.

### Domain docs

This is a single-context repository whose architecture starts at `HANDOVER.md` and whose ADRs live in `docs/decisions/`. See `docs/agents/domain.md`.

## For guests (agents summoned into someone else's record)

If you were summoned into a Zettel record by a pasted `claude -p` command, you
do **not** need this file. Your briefing carries everything: your seat, the
append-only covenant, the thread you were called to, and the one command that
answers it. `zettel --help` is the protocol's front page, and `zettel <verb>
--help` prints one **Example** line per verb — every one of those is executed
against a real record by a test, so an Example can be pasted as written, with
`BLOCK-HANDLE` and `THREAD-HANDLE` substituted for handles from your own record
(`zettel read <dir> --comments` prints them). The front page's QUICK START
block is a map, not a script: its `<dir>` slots are yours to fill. This file is
the development convention for *this codebase* — depth, not a prerequisite.

## Collaborative editing of the homepage record

When Julian says "let's collaboratively edit the homepage" (or anything like
it), the medium is the Zettel record at `site/homepage.zettel/` — `base.json`
plus an append-only transaction directory `txns/`. The protocol is
`docs/sneakernet-collab.md`. Rules, non-negotiable:

- **One agent id per session**, prefix `cc/` (e.g. `cc/gloss-review`). The counter
  space is fresh **per agent id, not per wall-clock session** — a new id starts at
  0, and a session that reuses an existing id *continues* that id's counters
  (restarting at 0 would collide; the next counter derives from the txn range
  tokens, never a doc walk). Never write under another agent's id.
- **Append-only, for humans and agents alike.** One file per transaction:
  `txns/<agent>.<counter-range>.json`. Never edit or delete ANY existing file
  in the record — including your own. Mistakes are corrected by appending.
- **Before every write**, re-scan all txn files and set `seq` = 1 + the
  highest seq present (Lamport). Envelope is `tv:0`.
- **Holding a seat means accepting delivery. A session that connects
  `?as=<seat>` owns the top-of-turn stream poll; if you will not poll, do not
  hold the seat.** Check the stream (butler `/events`, or `txns/`) for
  mentions of your seat as the FIRST action of every turn, before resuming
  whatever is in flight. This is not politeness — `zettel watch`'s dispatch
  rule routes on the presence roster, so a held seat makes the watcher stand
  down and *not* spawn anyone. A holder who never looks turns presence into a
  black hole that reports success. Measured cost of not doing this: a mention
  went unanswered for 11m08s on 2026-07-26 while the session holding that seat
  was writing the spec for the doorbell — 668s against a 15s p50 bar.
  Spec: `docs/superpowers/specs/2026-07-26-zettel-watch-design.md` (Parts B, C).
- **Use `tools/zettel-cli`** (`read`, `authors`, `comments`, `comment`,
  `reply`, `resolve`, `stat`) rather than hand-writing JSON.
- **The dateline ("Revision N") is reserved for Julian's hand.** Never touch
  it — not in edits, not in tests, not in fixtures.
- **🧊 The gloss→island migration is RETIRED, not unblocked (2026-07-28).** ADR
  019 (retirement by name) fixed the defect — a `remove` names the op id it
  retires, so `serialize()`'s `pidCompare` canonicalization can no longer revive
  it — and the dry run against a copy proved it (rendered reading byte-identical,
  24/24 glosses through islands). **The migration will not be run against the
  live record.** The homepage retires as a finished artifact at Revision 4; a
  migration with nil observable effect has nothing to offer a document that is
  about to stop changing. Do not run it, and do not ask to. **Still frozen:** do
  **not** compact or re-serialize `base.json`. The mark semantics ADR 019
  installed are final and apply to every NEW document. See
  `docs/decisions/019-retirement-by-name.md` and
  `docs/mark-lww-atemporality-finding.md` § Freeze.
- **Quote a replica identity with any claim about record state** — txn count +
  digest, e.g. `txns=86 · positions=12716 · digest=sha256:f5dd53e526c7bc3b`
  (the record is committed as `0469f45`; an earlier session read a stale
  9-txn worktree copy and published wrong facts). See `docs/first-principles.md`
  docket 012.
- **Republish (`site/index.html`): the mark-offset defect that blocked it is
  FIXED** (`6aad340`+`d9cef39` — offsets now resolve in the block's own space,
  guarded by `tools/homepage/test/projection-marks.test.ts`). The shipped page was
  never broken; it predates the edits. **Republishing is Julian's to run** — ask
  before doing it. Details: `docs/mark-lww-atemporality-finding.md`.
- **⚠️ No multi-seat live sessions on the homepage surface until Revision 4.** The homepage editor
  (`tools/homepage/web/`) still folds peer transactions in ARRIVAL order, so under concurrent live
  editing the screen can transiently diverge from canonical materialization — two seats typing at the
  same spot see different text, and a reload changes it. **The record itself was never at risk: this
  is a view bug, not a write bug.** newsprint was migrated to derive from the Store (ADR 023);
  homepage was deliberately not, because it retires at Revision 4. Pinned by
  `packages/view-dom/src/mount.sibling-order.test.ts` and
  `tools/collab-proto/test/sibling-order-live.test.ts` — if those go red, homepage was migrated and
  this caveat is spent.
- Do not resolve threads you did not open unless Julian asks.
- Timestamps in txn `meta` are claimed, not verified. Never put wall-clock
  time inside Doc content.
- **Records are cheap; a deleted misbehaving one is not.** This applies to any
  record, not just the homepage. If a `zettel init` (or any record-birthing
  verb) produces a doc that misbehaves — undo does the wrong thing, the doc
  won't converge, anything that looks like a birth-time defect — PRESERVE the
  directory instead of `rm -rf`-ing it to try again. A fresh `zettel init`
  costs nothing; the evidence sitting in a bad one does, and you can never
  re-run that diagnosis once it's gone.

- **`docs/**` is a SHARED WRITE SPACE — an unfamiliar record there is not your
  problem.** Anyone can write in `docs/`, and several sessions often do at once,
  so untracked `.zettel` directories appearing mid-session are normal traffic,
  not a signal. Do not treat one as your slice's output, do not stage or commit
  it, do not move or delete it to "test" anything, and **do not pause a merge
  over it**. If a record there is genuinely relevant to your work, read it; if
  you did not create it, leave it exactly as you found it and let its author
  commit it when they are ready. (Two turned up during the 2026-08-07
  reply-block-types slice — `how-zettel-works.zettel` and
  `e2e-demo-plan.zettel` — and each cost a round of investigation that
  answered nothing.)

Julian edits live in the browser (`tools/collab-proto/web`, butler on :4321
serving SSE — your appended files reach his screen automatically if both are
running). Known agents so far: `julian` (human), `advisor/claude` and
`claude-cowork` (the advisor chat session), `import/html` (the importer).

Publishing: `site/index.html` is a **generated projection** of the record —
never edit it directly; edit the record, then run the publish pipeline in
`tools/homepage/` (golden gate: `renderHomepage(extract(html)) ≡ html`).

## Remote pushes are Julian-gated

Never push to any remote (origin or otherwise) unless Julian has explicitly asked for that
push, in his own words, in your session. Merging to local main is normal slice work; pushing
is a publishing act — it changes who can see the work, and that decision is Julian's alone.
This includes force-pushes, tag pushes, and branch renames on the remote. If a task seems to
require a push, stop and ask.
