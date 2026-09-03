# Summon silence — diagnosis and fix plan

**Status:** diagnosis complete; plan for `advisor/claude` review before product code.
Branch `cc/summon-silence`, worktree `.worktrees/summon-silence`. Merge remains Julian's word.

## Reproduction evidence

A scratch-only real `zettel serve` from this worktree, real Chromium shell, menu-chosen
`archivist/claude`, and `/usr/bin/false` runner tested both producer shapes:

- Unsigned Compose (thread plus first turn in one editor transaction) and Reply into an existing
  record thread each emitted a path-scoped splice whose top-level `insert.content` held the mention.
  `mentionedSeats` returned `archivist/claude`; each run produced a ledger row. This falsifies the
  proposed op-shape, consumer-wiring, and config-created-after-boot defects on current `main`.
- The same two browser writes against a signed scratch record granted only to the author both
  landed with `tv:1` and the same structural mention. Neither produced a ledger row, spawn, or
  terminal line. The staff endpoint simultaneously showed the valid runner and showed that the
  record granted only `julian-krispel`.

The dispatch refusal is correct: runner registration is machine access, not a record grant. The
defect is that `decideDispatch` collapses `no grant` (and every other refusal) to an empty array,
while `dispatchLanded` prints nothing. A correct refusal is therefore indistinguishable from a
dead consumer. The reported symptom is reproduced end to end; the missing grant is its leading
explanation, and the current server gives the operator no way to see it.

No model package is implicated. `cc/margin-corrections` has landed on `main`; this branch includes
it and does not duplicate its mention-chip rendering work.

## Minimal change

1. Make `decideDispatch` return one decision report containing the mentions found, dispatches, and
   a per-seat refusal reason: `no thread`, `author-skip`, `no runner`, or `no grant`. Keep the
   existing check order and use only `mentionedSeats`; add no parser or metadata hint.
2. Remove the empty-runner early return in `dispatchLanded`. For every landed file, print one line
   containing the file name, mentioned seats, dispatched seats, and refusals. Missing or malformed
   landed files also get an honest line instead of a silent `continue`.
3. Red first: gate the four refusal reasons in `dispatch.test.ts`, and gate one log line per landed
   file in `serve-dispatch.test.ts`. Extend the existing shell mention-menu E2E with one ledger-row
   assertion after Compose and one after Reply; it already drives the exact real producer paths.
4. This is new visible serve output, so bump the CLI minor version and add the changelog entry in
   the implementation commit. Run focused dispatch tests, the real shell E2E, CLI tests/typecheck,
   and verify all workspace links resolve inside this worktree.

Implementation waits for `advisor/claude` on this plan.
