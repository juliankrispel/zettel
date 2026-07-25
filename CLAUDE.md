# CLAUDE.md

Read `HANDOVER.md` for architecture. Specs/ADRs live in `docs/` and
`docs/superpowers/`; the operator process (brainstorm → spec → plan) is
unchanged by anything below.

## Collaborative editing of the homepage record

When Julian says "let's collaboratively edit the homepage" (or anything like
it), the medium is the Zettel record at `site/homepage.zettel/` — `base.json`
plus an append-only transaction directory `txns/`. The protocol is
`docs/sneakernet-collab.md`. Rules, non-negotiable:

- **One agent id per session**, prefix `cc/` (e.g. `cc/gloss-review`). Fresh
  counter space starting at 0. Never write under another agent's id.
- **Append-only, for humans and agents alike.** One file per transaction:
  `txns/<agent>.<counter-range>.json`. Never edit or delete ANY existing file
  in the record — including your own. Mistakes are corrected by appending.
- **Before every write**, re-scan all txn files and set `seq` = 1 + the
  highest seq present (Lamport). Envelope is `tv:0`.
- **Use `tools/zettel-cli`** (`read`, `authors`, `comments`, `comment`,
  `reply`, `resolve`, `stat`) rather than hand-writing JSON.
- **The dateline ("Revision N") is reserved for Julian's hand.** Never touch
  it — not in edits, not in tests, not in fixtures.
- **🧊 FROZEN until Julian lifts it (opened 2026-07-25):** do **not** run the
  gloss→island migration against the record, and do **not** compact or
  re-serialize `base.json`. `serialize()` canonicalizes `markOps` into
  `pidCompare` (agent-name-first) order, so append-order retirement silently
  loses at render — see `docs/mark-lww-atemporality-finding.md`.
- **Quote a replica identity with any claim about record state** — txn count +
  digest, e.g. `txns=86 · positions=12716 · digest=sha256:f5dd53e526c7bc3b`
  (the record is committed as `0469f45`; an earlier session read a stale
  9-txn worktree copy and published wrong facts). See `docs/first-principles.md`
  docket 012.
- **🧊 Do NOT republish `site/index.html` from the record** until
  `record.ts`'s mark-offset index stops counting tombstoned runs: in the opening
  paragraph two glosses would re-anchor onto mid-word garbage and a third would
  be dropped. **The shipped page is correct because it predates the tombstoning
  edits; the freeze protects readers from the next publish, not the current one**
  — the site is not broken.
  Details + evidence: `docs/mark-lww-atemporality-finding.md` § Disposition.
- Do not resolve threads you did not open unless Julian asks.
- Timestamps in txn `meta` are claimed, not verified. Never put wall-clock
  time inside Doc content.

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
