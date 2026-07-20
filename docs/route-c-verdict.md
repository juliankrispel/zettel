# Route-C verdict — `parentMapChanged` (leaf `turnInto` skips the structural rebuild)

- **Status:** Written for human sign-off (Julian). Single-task slice on branch `route-c-parentmapchanged`,
  opus-reviewed (the task review doubled as the whole-branch review — one diff hunk).
- **Date:** 2026-07-20
- **Scope:** the forest valve's local-patch branch in `packages/projection/src/projector.ts`.
- **Basis:** the [Piece D verdict](piece-d-verdict.md) §3 named the structural-op tail (`turnInto`, ~53%
  of the 1M project phase) as the biggest remaining p95 lever.

## Overall — the target is HIT at scale (`turnInto` O(blocks) → O(dirty)); the end-to-end bar still misses on a now-different residual

Route-C decoupled "a blockType changed" from "the corrected-parent structure changed": the valve's
local-patch branch now keys route-B's `structureChanged` on whether the corrected-parent map **actually
moved** (`parentMapChanged`), not on whether the valve ran. A leaf-block `turnInto` — blockType changed,
no parent moved — takes route-B's O(dirty) fast path instead of the full O(blocks) rebuild.

- **pass4_forest @1M: 6,519 → 4,642 µs/keystroke (−28.8%)** — the `turnInto` tail (25% of the op mix)
  removed from the O(blocks) path. The win is **1M-concentrated**: the eliminated cost was the branch's
  unconditional `new Map(correctedParentCache)` copy (O(blocks)) + the full-forest visit, both of which
  only bite at large block counts. **@100k pass4 is flat (~294 µs)** — correct and expected, not a
  regression.
- **Correctness by construction, proven in review.** `parentMapChanged` is read over exactly the
  `predicted` set the old body already patched, so route-C **inherits** the pre-existing completeness
  invariant and adds nothing new (`resolveParentDetailed` is a one-level snap; any out-of-`predicted`
  move is routed to the `removed`/cycle branches first). Cycle-safe by construction: a cycle-forming
  patch is both a difference (⇒ `parentMapChanged` true) AND caught by `cycleDetected` in the branch
  above. The M2-Critical cycle/removed/cycle-break branches are **byte-unchanged** (a single diff hunk).

## The bar

End-to-end p95 @100k remains a **MISS** — but the driver has shifted. With `turnInto` off the O(blocks)
path, the project phase is no longer the story at 100k; the **edit phase (the SumTree splice, a prior
milestone) is now a large share of the p95**, and bench variance at this scale is high (~±20%,
compounded by machine load — observed p95 across runs spanned 2.5–3.5 ms). The honest read: the
**projector's** structural residual is now small; the remaining end-to-end miss is dominated by the
**store edit-phase tail**, a different subsystem.

## Correctness — PASS

Projection differential bit-identical (25/25); 5 RED-first regressions (leaf-`turnInto` fast /
children-no-flip fast-with-children-attached / reparent-child structural / A→B→A toggle no-residue /
cycle-forming indent structural), each discriminating via `forestVisits`/`forestRecomputes`; a
non-vacuity proof (force `parentMapChanged=false` on a reparenting `turnInto` → RED, child stranded).
Full suite 213 passed / 6 skipped; typecheck clean. Cycle valve, `buildForestIncremental`, pass 1–3, the
store — untouched.

## Conclusion — what's done, what's next

**Done & reviewed:** `turnInto` is O(dirty) when it doesn't reparent (the dominant case) — the last named
*projector* structural floor, removed at scale, with the cycle machinery provably untouched.

**Named, not yet fixed — with a profile correction (measured after this slice):**
- **The store edit-phase tail is mostly IRREDUCIBLE, not a missing optimization.** A profile of
  `applySplice` (single-char insert) revoked the secondary-index verdict's premise that the flat
  leaf-map rebuild dominates: `indexLeafMaps` is only **19.3% @100k / 27.3% @1M** of the edit phase.
  The other ~75% is the persistent-tree path-copy + HAMT update + node allocation/GC — inherent to an
  immutable persistent B+tree (O(log n × fanout) fresh nodes per edit + GC), the cost of the structural
  sharing that makes the CRDT model and cheap history work. The one clearly-reducible piece —
  incremental `indexLeafMaps` (reuse `leafIndex` on non-split edits; `leafStart` still shifts its whole
  suffix, O(leaves) worst case unless order-statistics tree descent is added) — is a modest ~10–13%
  end-to-end win and technically hard. Diminishing returns; a store slice, deliberately deferred.
- Route-B fast-path constant overhead at 1M (the remaining pass4 ~4.6 ms is the O(dirty) fast path across
  all keystrokes) — diminishing returns; profile before pursuing.
- A fully-general cross-lineage / incremental-`childrenOf` projector — only if a real consumer needs it.

**The honest end state:** every remaining end-to-end p95 miss is now named with a number and a cause —
the irreducible persistent-tree edit cost + bench variance — not an unattacked projector floor. The
projector's structural work is done.
