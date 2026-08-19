# The Editor — the one lane

*Advisor-authored, 2026-07-27, from a scope session with Julian. Revised 2026-07-31 after
M1 and M1.5 shipped: M2 rescoped from "The Margins" to "The Conversation" (glosses cut —
see appendix), M2.5 (vocabulary) added, sequence-to-announce stated. Ruthless by
instruction, both times.*

## The user story (the product's first true one)

> **Anyone can `zettel init` a document into their codebase and collaborate on it with
> their agent.**

The user is a developer whose repo already contains an agent. The pain is real and daily:
agentic codebases run their design lives through markdown files and chat scrollback —
losing attribution, anchored discussion, and reversibility. The record fixes exactly that,
and its carrier (files merged by union) means the document commits and branches with the
code it describes. The filesystem is not a stopgap here; it is the native habitat. `zettel`
is the CLI the way `git` is; the editor is the product's face; the packages remain the
framework beneath, for people building their own surfaces.

We are the first user. The first document is the framework's own thesis.

## M1 — "The Blank Page" — ✅ SHIPPED (board row 22, acceptance held)

`zettel init` (no importer), the doc-agnostic continuous editor (one `createEditor` over
the whole record, newsprint face, v0 vocabulary: paragraph + two headings +
bold/italic/link), `thesis.zettel` born empty. Acceptance was the milestone itself: Julian
and an agent co-wrote against the record live, editor + CLI converging. Composition (IME),
the commit scheduler, and the records-are-cheap rule all landed here. Details: row 22.

## M1.5 — "npx-able" — ✅ SHIPPED (board row 23, merged `095e260`)

The bootstrap story: single-bundle CLI, embedded surface + butler, `--help` as the
protocol front page, seat grammar + machine-local seats (`~/.config/zettel/seats.json`),
and `read --handles` (row 24). No CLAUDE.md is required for guests — the front page and
the command verbs carry the covenant. The stopwatch acceptance was lived, twice; walk 1's
failures became gates (script-graph fetch, no-JS dead-editor, port collision).

Historical note: M1.5 originally shipped a paste-ready `zettel summon` line. That command
has since been removed (`9b94ced`) and is no longer part of the roadmap. Collaboration now
flows through comments/replies with `@seat` mentions, `--butler` roster minting for fresh
agent seats, and `zettel watch --next --json` for the agent holding that seat.

**npm publish remains Julian's own act, in his own words — undated.**

## M2 — "The Conversation" — ✅ SHIPPED (board row 26, machinery rehearsed, lived acceptance pending)

Walk 2's lesson, verbatim: an agent can answer a thread the human cannot see.
`read --handles` opened the CLI door; M2 closes the editor door — `marginalia-invisible.test.ts`
inverted from a gate that *hid* threads to one that shows them. All six items shipped
(board row 26 carries the numbers and the fix rounds):

1. **See threads** — rail indicators on anchored ranges; open a thread from them. ✅
2. **Open a thread from a selection** — the selection affordance, comment only. ✅
3. **The pane, ONE mode** — Study. Drawer and Conversation wait; the v3 mockup
   (`marginalia-mockups-v3.html`) remains the eventual authority. ✅
4. **The draft-then-submit composer** — slice 3c's final home, with row 15's shape (b):
   the composer subtree is never rebuilt, so it keeps the pen after send and a draft
   survives a remote txn arriving mid-compose. ✅ — mutation-proved (Task 7) and rehearsed
   live against a copy of the record (Task 12): a peer's reply landed in the pane while a
   hand-typed draft sat in the composer and survived byte-for-byte.
5. **Resolve** — thread lifecycle, open/resolved (retract rides along only if free). ✅
6. **Orphan cards** — anchors die; threads don't. The record already contains orphans and
   the surface reads them end to end rather than lying about them. ✅

**Cut from the old M2 scope, as planned:** glosses (see appendix — the cut cost nothing
architecturally), reactions, thread links/addressing (stays parked with comments-v2
slice 4), Drawer/Conversation modes, composting and promote-to-gloss.

**The quarry rule held:** the homepage marginalia code ported composer logic, thread
rendering and island reading, and — as warned — the anchor→viewport geometry mapping
needed a real rebuild against the continuous mount (`showBlock`), not a port (Task 5,
F1). Row 25 (the two `tsc` errors in `tools/zettel-cli/test/`) landed first as the
round's warm-up task.

**Three defects found in-flight were spun off rather than absorbed** (board rows 27, 28,
29 — the "silence at a boundary" family: an island op silently discarded against an
unregistered type, a no-selection fallback throwing instead of clamping under
`showBlock`, and `applyExternal`'s caret restore silently killing a repaint at doc-end).
They get their own design session, per Julian's ruling, rather than a point fix inside M2.

**What did NOT happen here, named as prominently as what did:** the lived acceptance —
Julian opening a thread on a sentence, mentioning an agent, watching the reply land while
a draft survives, then resolving — is his own scene and was not declared held by this
slice. Task 12 rehearsed every step of it against a copy and handed over a runsheet
(`docs/superpowers/specs/2026-07-31-m2-acceptance-runsheet.md`) rather than claiming the
scene itself.

## M2.5 — "The Vocabulary" (after M2, before the announcement)

The credibility floor for the audience the discourse assembled (see
[docs/discourse.md](discourse.md)): a developer's design doc needs **lists** and **code**.

1. **Lists** — parent-pointers with nearest-valid-ancestor correction (ADR 008), the
   shape that has shipped since m3.1c. Earlier wording here said "depth as a property
   on the block marker"; that was a design-time phrasing error, not the implemented
   model. Note: the editor packages already carry list machinery from the m3.1c era
   (`m3.1c-list-*` verdicts: depth, input, outdent-split, backspace-reparent) — this
   slice is re-exposure through newsprint's vocabulary table + `append`/`read`, not
   new list model work.
2. **Code** — inline code and fenced code blocks. Dev design docs are unwritable without
   them; they outrank tables by daily frequency, and the newsprint face needs its
   monospace voice anyway.
3. **Blockquote** — only if it is an hour.

**Explicitly deferred, with design notes rather than silence:** tables (a real slice —
the axes-register design exists; not vocabulary), images/embeds (object positions make
them natural; later). `zettel append` throws clearly on constructs the vocabulary lacks —
refusal over mangling, as everywhere.

## The announcement (after M2.5)

Publish to npm may happen quietly any time (it claims the name and costs no attention).
The announcement waits until a stranger can: install in 90 seconds, write a real design
doc (lists + code), open a thread on a sentence, mention an agent into it, and see the
reply land visibly. Launch material and the claims-to-gates README section draw from
[docs/discourse.md](discourse.md) — every public claim ships with the gate that proves it.

## M3 — Attention

Mentions in the editor, the sitting, roster/masthead identity, and the watched-agent path
around them. The manual summon/pointer path is retired with `zettel summon`; row 20's old
liveness-manners question is therefore retired with it. The doorbell stays intentionally
small: `watch` notices and names the wake; a human or agent session answers with `zettel
answer`. A fuller local daemon remains the only speed rung beyond, in scope but unscheduled.

## Appendix — cut or mothballed, and where each re-awakens

- **Glosses — CUT (2026-07-31), not mothballed, and the cut is free.** Entry 011's finding
  stands: gloss and comment are one island mechanism distinguished by type name, and the
  type name is the publish boundary — comments face collaborators, glosses face readers.
  The homepage's retirement removed the lane's only publish surface, so glosses are
  currently a boundary with nothing on the other side. Because the boundary lives in a
  type name and not in machinery, the day a publish surface exists again a gloss is just
  a new type name on the same mechanism. Composting and promote-to-gloss stay down with it.
- **The homepage**: retired as a tooling surface on 2026-08-19. Its static page and record stay as
  the first collaboration's memory; the planned Revision 4 publish ceremony was superseded rather
  than performed. No further slices target it.
- **ADR 019 implementation**: shipped after all (retirement-by-name merged, `a0ffa78`);
  the freeze clauses bind only the retiring homepage record.
- **Readings in motion (row 11)**: re-awakens as an editor feature (the scrubber gets
  *better* there — no chrome to re-render).
- **Record repo split (row 13)**: moot in the codebase story — records live in the user's
  repo by design. `document.md` (the standing readable projection) is filed with it: later.
- **Comments-v2 slice 4 (links/addressing)**: parked; re-homes to M3 at the earliest.
- **Drawer and Conversation pane modes**: wait behind Study; v3 mockup is the authority.
- **Tables, images**: deferred with design notes (see M2.5).
- **Personal space / `zettel new` (~/Zettel)**: parked by Julian, 2026-07-30 — "there are
  other things that are more important for now." Not a board row. If it returns, it is a
  default location, not a new mechanism, and bare `zettel` stays the front page.
- **The interactive CLI / `zettel .` (row 32)**: removed from the roadmap for now,
  2026-08-03. The handle-kind diagnosis already landed, the `summon` command it wrapped is
  gone, and the picker is not the next collaboration rung.
- **Legacy glosses in the homepage record stay as they are** — readable, published,
  unedited. Nobody cares, per the owner.

One lane. The sequence is: conversation, vocabulary, announcement, attention.
