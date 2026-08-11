# Domain documentation

This is a single-context repository.

## Before exploring

- Read `HANDOVER.md` for the architecture and current system boundaries.
- Read the relevant accepted decisions under `docs/decisions/`.
- Read feature-specific briefs, specs, plans, findings, and verdicts under `docs/` and `docs/superpowers/` when the task names or touches them.
- If a task is owned by a `.zettel` record, use the collaboration workflow in `AGENTS.md` to read its current document and comments.

The repository does not currently use a root `CONTEXT.md`; its established architectural front door is `HANDOVER.md`. Proceed without proposing a duplicate context file.

## Vocabulary

Use the terms in the owning design artifact and ADRs. Preserve distinctions such as name versus offset, live versus dead-but-known, and record content versus reader-local UI state.

## ADR conflicts

Surface any conflict with `docs/decisions/` explicitly. Never silently override an accepted decision.
