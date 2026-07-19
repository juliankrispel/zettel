# Zettel — End-to-End Keystroke Locality — Design Spec

*Date: 2026-07-19. Builds on merged M0 + Slices 2–5 + M1 (sum-tree store) + M2 (incremental
projection). Closes both gaps named in [docs/m2-projection-verdict.md](../../m2-projection-verdict.md)
in one milestone — because neither fix alone reaches the latency bar.*

## Why one milestone

M2 proved projection can be made incremental and bit-identical to the oracle (p50 @100k 32.5 ms →
2.83 ms), but the latency bar is missed for **two** reasons, and they interact:

1. **Store** (ADR 009): `sumTree` is rebuild-first, so (a) `applySplice` is O(n) per edit (~26 ms@100k,
   ~430 ms@1M) and (b) leaf versioning is *positional*, so a leaf split/merge (or any front-of-doc
   edit) re-versions every downstream chunk → unbounded dirty set for ~6% of keystrokes → p95/p99
   blown.
2. **Projector residual**: even a bounded edit pays an O(blocks + marks) floor (2.5 ms@100k →
   27 ms@1M) — the forest structure is rebuilt over all blocks each call, and the mark index
   re-resolves O(marks-past-the-edit).

Fixing (1) alone still leaves the projector floor; fixing (2) alone still leaves the O(n) edit and the
cascade. The bar is *end-to-end* (`applySplice + project`), so both must land together.

## Scope (four pieces) + the decisions (green-lit 2026-07-19)

### Piece 1 — Path-copy `applySplice` + stable leaf identity (foundation)

Rewrite `sumTree.applySplice` (`packages/model/src/sumtree.ts`) from rebuild-first
(flatten → `spliceRuns` → `buildTree` with positional `prevLeaves` matching) to a **persistent
(path-copy) B+tree edit**: descend to the affected leaf, copy only the root→leaf path, share every
untouched sibling subtree **by reference**. Identity is then structural — a shared node keeps its
object, hence its `ChunkId` and `version`. Leaf overflow past `LEAF_TARGET` splits (left keeps id +
bumped version, right gets a fresh id); underflow merges (survivor keeps id). O(log n) nodes change
per edit; untouched leaves keep id AND version. **ADR 009 pieces 1+2 done together — sharing gives
identity by construction, so there is no separate versioning scheme.**

- **[Decision] Tracer-first, differential-gated.** Land path-copy as a *behavior-preserving* rewrite
  behind the unchanged `RunStore` interface, bit-identical to `arrayStore` under the M1 differential
  harness, BEFORE any perf claim. `arrayStore` stays the untouched O(n) oracle. The **front-edit
  bounded-dirty test is written RED first** (`insert@0` on a multi-chunk doc ⇒ ≤3 dirty chunks,
  asserted via the projector's `recomputes()`), and turning it green is the acceptance gate for stable
  identity — it fails against today's positional matching and passes only when identity is structural.

### Piece 2 — In-place run update for island/path ops (kills the §5 collapse)

Today an in-slot edit (`ops.ts` path/island branch) does `arrayStore([...doc.store.runs()], …)`,
collapsing the entire outer store to one `arrayStore` chunk regardless of prior backend. But an
in-slot edit changes exactly one run's content (the island run's `slots`), not the outer sequence.

- Add **`RunStore.replaceRun(id: PositionId, newRun: Run): RunStore`** — replaces the run with matching
  id in place (same position, same id), path-copying only the leaf that holds it. `arrayStore`
  implements it as a map over runs (version bump); `sumTree` path-copies (only that leaf's chunk bumps
  version). `Doc.store` stays polymorphic (M1 rider 3).
- `ops.ts` path/island branches call `store.replaceRun(islandId, updatedIslandRun)` instead of
  rebuilding as `arrayStore`. The outer store stays `sumTree`; only the island's chunk dirties, so the
  projector re-projects just that chunk.
- **Out of scope:** per-cell wholesale island reprojection (`buildChunkItems` calls `projectPure`
  per cell) — that is the separate island-incremental follow-up. This piece fixes only the *collapse*.

### Piece 3 — Incremental forest assembly

`buildForest` (`packages/projection/src/segment.ts`) is O(blocks): it recomputes `resolveParent` for
*every* block and rebuilds the whole tree each call.

- The projector caches the corrected-parent map + block nodes. On dirty blocks, recompute
  `resolveParent` for **the dirty blocks + their direct children** — containment validity depends on
  the parent's `blockType`, so a block's type/parent change can reparent its direct children (a
  *bounded* ripple, not global) — detect nodes whose corrected parent moved, and patch the cached tree
  (O(changed blocks + moved subtrees + affected ancestors)).
- **Safety valve:** if a pass's structural change exceeds the bounded-ripple assumption (detected, not
  guessed), fall back to a full `buildForest` for that pass. Correctness preserved; only that pass is
  O(blocks). The differential harness is the gate.

### Piece 4 — Position-indexed mark structure

The Task-9 lesson: resolved offsets cannot be shifted arithmetically (sentinels `doc-start`/`doc-end`,
`after`-bias). Stop indexing marks by resolved offset.

- **[Decision] Index marks by their `startId`'s document-order position.** Document order of existing
  position ids is **stable under splices** (an insert adds ids but never reorders existing ones), so
  the structure only ever *inserts* new marks — never re-sorts on a splice. "Marks overlapping dirty
  chunk C = `[Clo, Chi)`" is a binary search on that stable order (a mark's `[startId, endId)`
  overlaps C iff `startId` is at-or-before C's last id and `endId` is after C's first id — a
  document-order comparison, stable). **Resolution to live offsets happens only for the marks that
  overlap the (now bounded) dirty set** — O(log marks + overlap) per dirty chunk, correct under
  splices by construction.
- The pure `buildMarkIndex` / `attributesAt` stay as the oracle; `attrsAt == attributesAt` (all
  offsets) is the per-op gate, plus the differential harness.

## Exit criteria (the M2 bar, inherited, measured END-TO-END)

1. **End-to-end keystroke latency.** `packages/fuzz/src/bench/*` measures **`applySplice + project`**
   per keystroke (not projection alone) on a mixed op stream **including front-of-doc edits**, at 100k
   and 1M, realistic mark density. Bar: **p95 < 2 ms @100k, < 8 ms @1M**. p50/p95/p99 + per-phase
   (edit vs project, and the project sub-phases) recorded in the verdict.
2. **Front-edit bounded-dirty assertion, RED first.** `insert@0` on a multi-chunk `sumTree` doc ⇒ ≤3
   dirty chunks (via `recomputes()`). Written to FAIL against today's positional matching; passing it
   is the acceptance test for structural leaf identity (Piece 1).
3. **Differential harness green throughout** — every piece stays bit-identical to the `arrayStore`
   oracle / fresh `project`, bit-for-bit, at every step (the permanent gate; no piece may weaken it).
4. **Cheap-history re-bench.** Retaining N historical store versions costs **O(N log n)** (path-copy
   structural sharing), not O(N·n) — measured (memory + time) and recorded in the verdict. This is the
   substrate the undo slice builds on.
5. **Full 100k fuzz suite green.**

## Sequencing

Piece 1 (foundation — nothing else's benefit lands without bounded dirty sets + O(log n) edits) →
Piece 2 (needs the store's path-copy `replaceRun`) → Pieces 3 & 4 (projector-side, independent-ish) →
end-to-end bench + verdict. Each piece: differential-gated, re-benchmarked before the next.

## Non-goals

- Per-cell incremental island projection (this milestone fixes only the outer-store collapse).
- Lazy leaf hydration (ADR 007, still stubbed — but path-copy leaves must carry stable ids without
  materializing; design for it).
- Undo/redo (the NEXT slice, built on this milestone's cheap history).
- M3 UI.
- WASM/CRDT store backend (the differential harness readies it).

## Open questions (resolve in the plan / ADR)

- **Leaf split/merge id policy** — on split, which half keeps the id (proposal: the left/lower half
  keeps id + bumped version, the right gets a fresh id); on merge, the survivor's id. Must not collide
  after repeated splits; specify with the impl and pin in an ADR update to 007/009.
- **`replaceRun` for a run that spans a leaf boundary** — an island run is a single position (one
  run, one leaf), so this is simple; confirm no island run can straddle leaves, else `replaceRun`
  needs the general path.
- **Incremental-forest ripple bound** — is "dirty blocks + direct children" provably sufficient, or
  can a `resolveParent` cycle/orphan change ripple further? Derive the exact bound; the safety-valve
  full rebuild covers correctness while the bound is confirmed empirically by the differential harness.
- **Mark structure under tombstones** — a `startId` may be tombstoned (dead); document order is still
  defined (dead ids retain position, ADR 006), so the stable-order index still works, but confirm the
  overlap comparison uses FULL-space document order for the boundary test and LIVE-space for
  resolution.
