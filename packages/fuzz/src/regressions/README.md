# Regression corpus
Every fuzz counterexample lands here as a named `*.test.ts` with a comment explaining
the interleaving it captures and the ADR that resolved it. Never delete these.

Workflow when Task 9 fails:
1. Copy fast-check's `Counterexample` seed/args from the failure output.
2. Create `NNN-short-name.test.ts` reconstructing that exact base + t1 + t2.
3. Assert the property that failed. Confirm it FAILS (red).
4. Fix `rebase.ts`/`anchor.ts`; confirm the new test + `pnpm test` all pass (green).
5. Write `docs/decisions/NNN-<rule>.md` recording the bias/tiebreak rule you settled.
