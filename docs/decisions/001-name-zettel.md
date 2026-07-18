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
- The word "Weft" survives only as a historical placeholder in the frozen handover; do not edit the handover retroactively (handover §6) — this ADR supersedes it.
- Naming is no longer an open question.
