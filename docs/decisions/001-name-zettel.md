# 001 — Project name: Zettel

- **Status:** Accepted
- **Date:** 2026-07-18
- **Supersedes:** HANDOVER.md §5 open question "Naming — 'Weft' is a placeholder"

## Context

The handover used **Weft** as a placeholder working name and explicitly listed naming as an open question. The package scope `@weft/*` was provisional. The project's design descends directly from Julian's 2019–20 **Zettel** (github.com/juliankrispel/zettel) — flat character sequence, inline block tokens, tree as derived ViewState, splice changes — which is the same lineage this framework modernizes.

## Decision

Name the project **Zettel**. Package scope is `@zettel/*` (`@zettel/model`, `@zettel/projection`, `@zettel/fuzz`, future adapters). This reclaims the ancestor's name, making the lineage the identity rather than a footnote.

## Consequences

- All package scopes and repo references use `@zettel/`.
- `HANDOVER.md` was intentionally renamed to Zettel too (title, positioning, monorepo scopes), keeping one reference to the old placeholder in its Naming line to record the lineage. The handover §6 "frozen" discipline applies to the design doc (`sequence-first-editor-framework.md`), not to the handover's project name — updating the name to match reality is not a retroactive design change.
- Naming is no longer an open question.
