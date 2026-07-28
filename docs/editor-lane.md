# The Editor — the one lane

*Advisor-authored, 2026-07-27, from a scope session with Julian. This page supersedes the
prior queue: one lane, three milestones, everything else mothballed (appendix). Ruthless by
instruction.*

## The user story (the product's first true one)

> **Anyone can `zettel init` a document into their codebase and collaborate on it with
> their agent.**

The user is a developer whose repo already contains an agent (and a `CLAUDE.md`). The pain
is real and daily: agentic codebases run their design lives through markdown files and chat
scrollback — losing attribution, anchored discussion, and reversibility. The record fixes
exactly that, and its carrier (files merged by union) means the document commits and
branches with the code it describes. The filesystem is not a stopgap here; it is the native
habitat. `zettel` is the CLI the way `git` is; the editor is the product's face; the
packages remain the framework beneath, for people building their own surfaces.

We are the first user. The first document is the framework's own thesis.

## M1 — "The Blank Page" (the next slice)

Three deliverables, nothing else:

1. **`zettel init <dir>`** — creates an empty record: `base.json` holding a single
   paragraph marker, an empty `txns/`. The first record-birth that involves no importer.
2. **The generic editor surface** — doc-agnostic, built from the newsprint guts of
   `tools/homepage/web` with every homepage-specific organ removed (no golden gate, no
   publish, no chrome, no extract/render, no `data-pos` mapping). Loads any record dir via
   the butler; mounts **one `createEditor` over the whole record** — continuous, no
   regions. v0 vocabulary: paragraph + two heading levels (a block-rendering table),
   bold/italic/link. Typing, Enter-split, Backspace-join, undo/redo, IME. `onCommit` →
   POST; SSE → `applyExternal`. Masthead with the seat. Nothing in the margins.
3. **`thesis.zettel`** — created by `init`; first keystroke is Julian's.

**Acceptance = the milestone itself:** Julian and the advisor co-write the thesis's opening
paragraphs live — editor + CLI, over the butler, converging while he watches. If that
session holds, M1 ships. (The first-conversation gate, applied to writing.)

**Day-one risk check for the brainstorm:** does `@zettel/editor`'s continuous mount already
handle structural typing (Enter-split / join) over a full record? Project B deferred
cross-block ops; they may never have been exercised in a whole-doc mount. If they work, M1
is mostly deletion and CSS. If not, that gap IS the slice — it is core typing.

## M2 — The margins

The marginalia surface re-mounts onto the editor: rail, pane (Drawer/Study/Conversation +
the rich draft-then-submit composer, slice 3c's final home), comments, glosses,
selection affordance, composer-keeps-the-pen (board row 15's shape (b)). All existing code,
re-homed. The composting cycle and promote-to-gloss wake up here if wanted.

## M3 — Attention

Mentions in the editor, the sitting, the summon command (buildPointer → `@zettel/marginalia`),
roster/masthead identity. The doorbell stays as descoped: summon by hand; the local daemon
remains the only speed rung beyond, in scope but unscheduled.

## Appendix — mothballed, and where each re-awakens

- **The homepage**: retires as a finished artifact after Julian publishes Revision 4
  (clause 4 is lift-ready; his act alone). Its record stays as the first collaboration's
  memory. No further slices target it.
- **ADR 019 implementation (row 10)**: deferred to the docket. The atemporality trap fired
  on migrating legacy marks — a museum crime; fresh records set handle-values once at birth.
  The ADR stands as the decision of record; implementation waits for a document that
  actually hits it. The freeze becomes moot-by-retirement (it binds a document that stops
  changing).
- **Readings in motion (row 11)**: re-awakens as an editor feature (the scrubber gets
  *better* there — no chrome to re-render).
- **Record repo split (row 13)**: moot in the codebase story — records live in the user's
  repo by design. `document.md` (the standing readable projection) is filed with it: later.
- **Comments-v2 slice 4 (links/addressing)**: re-homes to M2/M3.
- **Legacy glosses stay as they are** — readable, published, unedited. Nobody cares, per
  the owner.

One lane. Nothing parallel until Julian and the advisor are writing in it.
