# Take product features out of core

Date: 2026-11-26. Status: approved and implemented on `product-features-out`, with the
deviations below.

## Outcome (2026-11-26)

Where the branch differs from the text that follows:

- **Figure export keeps the `assets/<sha256>` rule** (Julian, 2026-11-26). Markdown import, the
  figure package and clipboard paste accept only that source shape, so export agrees with them
  until figures are redesigned. The rule is still a leftover product convention, in four places.
- **The author class is unchanged.** The existing slug already knew nothing about the name
  grammar; only its comments did. A hash suffix was tried and dropped (Julian, 2026-11-26):
  it changed every class and a host could not compute it.
- **`CARD_PART_ATTR` stays.** The details block's toggle uses it, not only the question cards.
  Its name is now a misnomer, to be fixed with the schema work.
- **The final search has two deliberate hits for `marginalia`:** a test pinning that it is now
  an unknown block type, and one frozen fixture file.
- **ADR numbers remain in nine test titles and string literals**, which were not comments.

## Intent

Zettel is to be a low-level framework: core is mechanism, and anything that is a choice about
what an editor contains lives outside it. Julian's line (2026-11-26): "I'd like zettel to
mostly be a low level framework, maybe we provide a kitchen sink to show off what it can do."

Three tiers follow from that:

- **Core** knows no block, mark or island names. The sequence model, transactions and the
  clock; marks and islands as mechanisms; the projection engine; the DOM view and input; the
  two engines; and, after the next step, the schema.
- **Standard kit**: optional packages built only on the public schema. Paragraph, headings,
  lists, quote, code block; the basic marks; table; figure; markdown.
- **Kitchen sink**: a demo app. Comments and reply threading, suggested edits, per-author
  attribution colouring, mention chips, details blocks.

This step removes what can leave core today. The next step (the schema) gives the rest
somewhere to go.

## Goals

- Core no longer contains question cards, marginalia, or the old products' seat-name grammar.
- No comment or string in `packages/` names the old products (newsprint, Colophon, the CLI,
  marginalia, meki).
- What remains behaves exactly as before.

## Non-goals

- No new extension points. That is the schema step.
- Moving suggested edits, attribution rendering, show-deleted colouring, or the reply-threading
  mark setting (`in-reply-to`). They are wired into core by hand; they stay until the schema
  lands and then move out as its first real test. Reply threading in particular cannot move
  now: its mark setting lives in the model's fixed `markConfig` table and the comment package
  depends on it.
- Moving the comment, table or figure packages. They are already separate packages; this step
  only reclassifies them in the tier list above.
- Reading documents written by the old product. Not required (Julian, 2026-11-26).

## Anti-goals

- A feature half-removed: a mount option, type or export left behind that nothing implements.
- Deleting a capability along with a feature. "Read the document including deleted text and
  who deleted it" is mechanism and stays; only product presentation goes.

## What is removed

Line numbers are from the survey of 2026-11-26 and will have drifted; find by content.

**Question cards.** Remove outright; a working copy remains in the old repository.
- `view-dom/src/render.ts`: `decorateQuestion` and everything only it uses (`CARD_PART_ATTR`,
  the handling of the `kind`, `status`, `chosen`, `recommended` attributes), and the
  question-card gate on list items.
- `view-dom/src/reconcile.ts`: the card-part cases.
- `view-dom/src/mount.ts`: `QuestionTarget`, the options `onOptionTap` and `onQuestionOther`,
  their handlers, and the question branches of the click handler.
- `editor/src/editor.ts`: the pass-throughs for the above.
- `editor/src/block-insertion.ts`: the `kind=question` exclusion.
- `model/src/attribution.ts`: `resolveAmongSiblings`, if nothing else uses it once the cards
  are gone.
- Their tests.

**Marginalia.**
- `projection/src/corrections.ts`: the `marginalia` entry in the root row of `CONTAINMENT`.
- `editor/src/block-insertion.ts`: the `marginalia` exclusion.
- Comments that refer to it (`mount.ts`, `hidden-span.ts`).

**Seat naming.**
- `view-dom/src/render.ts`: the mention chip stays as a generic inline object keyed by its
  props, but the comments and any code that assume the `cc/perf`-style "agent-first" grammar
  go. The author class on deleted and inserted text (`del-author-…`, `ins-author-…`) is derived
  from the raw agent name by a plain slug, with no knowledge of the grammar.

**Leftover product references.**
- `markdown/src/from-doc.ts`: the image rule tied to the content-addressed `assets/<sha256>`
  path pattern. A figure exports as a markdown image from its `src`, whatever the path.
- Comments across `packages/` that name the old products or their tools are reworded to
  describe the code, or deleted where they only narrate history.
- References to ADRs by number stay only if the ADR exists in this repository. None do today
  (`docs/decisions` was not carried over), so each such comment either states the rule it
  cites in a sentence or loses the citation.

## Constraints

- Typecheck clean; full suite green. Tests that exist only for a removed feature are deleted
  with it; no other test changes its assertions.
- The fences in `scripts/` (whole-record scan and its allowlist, reachable-test-files,
  reading-hint sites) stay green; allowlist rows that name removed code are removed.
- `@zettel/model` stays free of DOM and Node APIs.
- After the change, a search of `packages/` for `question`, `marginalia`, `newsprint`,
  `colophon`, `meki`, `zettel-cli` and the seat grammar finds nothing but unrelated uses of the
  word "question".

## Approaches

1. **Delete from this repository (chosen).** The old repository holds a working copy of every
   removed feature. Nothing has to load old records, so no compatibility shim is needed.
2. **Extract into packages in this repository.** Rejected: question cards and marginalia would
   need extension points that do not exist yet, and they are the old product's features, not
   kitchen-sink material anyone has asked for.
3. **Delete everything product-shaped now, including suggested edits and attribution.**
   Rejected by Julian on 2026-11-26 in favour of keeping the hand-wired features in place, with
   their tests, until the schema can host them.

## Left to the builder

- Whether `resolveAmongSiblings` and similar helpers have another user and must stay.
- The exact slug function for author classes.
- How to reword each comment.
