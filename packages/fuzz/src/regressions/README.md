# Regression corpus
Every fuzz counterexample lands here as a named `*.test.ts` with a comment explaining
the interleaving it captures and the rule that resolved it. Never delete these.

## The differential harness

`../conformance.ts` + `../differential.test.ts` are **the differential harness**: every
`RunStore` backend is validated bit-for-bit against the `ArrayStore` oracle, and CI fails
on any divergence. `ArrayStore` is never deleted — it is the permanent reference
implementation every other backend (SumTree, and any future WASM/CRDT backend) is
checked against.

`differential(storeA, storeB, base, specs)` builds a `Doc` on `storeA` and a `Doc` on
`storeB` from the same base run-list, applies the same sequence of splices (planned
against an independent ArrayStore-backed "plan" doc so op shape never depends on either
backend under test), and after **every** op asserts:
- `materialize` is identical
- `positionCount` is identical
- `offsetOf(id)` is identical for every position id ever seen (including deleted/
  tombstoned ids, not just currently-live ones)
- `stableStringify(project(doc))` is identical (the projected tree)

It throws with a labeled diff on the first mismatch. In this task `storeA === storeB
=== arrayStore` (sanity: proves the harness itself is correct, green at `numRuns: 2000`).
`differential.test.ts` also includes two intentionally-broken backend factories
(`brokenOffsetStore`, `brokenMaterializeStore`) asserting the harness actually throws —
proof it's a genuine cross-check, not a vacuous pass. M1 Task 4 swaps `storeB` for the
`SumTree` backend; this file does not change.

Workflow when Task 9 fails:
1. Copy fast-check's `Counterexample` seed/args from the failure output.
2. Create `NNN-short-name.test.ts` reconstructing that exact base + t1 + t2.
3. Assert the property that failed. Confirm it FAILS (red).
4. Fix `rebase.ts`/`anchor.ts`; confirm the new test + `pnpm test` all pass (green).
5. Record the bias/tiebreak rule you settled in a comment on the code that implements it.
