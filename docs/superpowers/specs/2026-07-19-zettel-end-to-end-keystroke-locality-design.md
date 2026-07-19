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

- **[Finding 1 — day-one red] Path-copy INVALIDATES ADR 007's "leaf boundaries are unobservable"
  proof, which relied on GLOBAL recompress.** Rebuild-first flattens the whole run list and
  `spliceRuns` recompresses it end-to-end, so the run sequence is always canonical and leaf boundaries
  never affect observable behavior (materialize, `positionIdAt`, `attributesAt`). Path-copy touches
  only the edited leaf, so two adjacent same-attrs runs left on either side of a seam would NOT merge →
  the boundary becomes observable → the store diverges from the `arrayStore` oracle (which stays
  fully recompressed). **Mechanism (required): local seam re-canonicalization.** On every path-copy
  edit, recompress the runs at the edited leaf's seams with its immediate neighbor leaves (merge
  adjacent same-kind/same-attrs runs, drop empties) — enough to restore canonical form locally without
  a global pass. This is the correctness crux of Piece 1, not an optimization. **ADR 007 must be
  updated to restate the whole "boundaries unobservable" argument for path-copy** (local
  re-canonicalization + the invariant it preserves), not merely the split-id policy.
- **[Findings 1 & 4] Seam + range splice generator shapes (differential corpus MUST cover these).**
  The hard path-copy code is exactly the boundary cases; enumerate them as explicit generator cases so
  the harness exercises them, not just interior edits: **insert-at-leaf-end**, **insert-at-leaf-start**
  (both trigger seam merges), **delete-to-boundary**, **delete-across-leaves** (multi-leaf range delete
  + rebalance with ids preserved), **delete-causing-merge/underflow**, **insert-causing-split**, and a
  range **delete spanning ≥3 leaves**. Range splices (multi-leaf delete + rebalance, ids preserved) are
  the hardest code — every shape above is a named corpus case.
- **[Decision] Tracer-first, differential-gated.** Land path-copy as a *behavior-preserving* rewrite
  behind the unchanged `RunStore` interface, bit-identical to `arrayStore` under the M1 differential
  harness (with the seam/range shapes above added), BEFORE any perf claim. `arrayStore` stays the
  untouched O(n) oracle. The **front-edit bounded-dirty test is written RED first** (`insert@0` on a
  multi-chunk doc ⇒ ≤3 dirty chunks, asserted via the projector's `recomputes()`), and turning it green
  is the acceptance gate for stable identity — it fails against today's positional matching and passes
  only when identity is structural.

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
  the parent's `blockType`, so a block's type/parent change can reparent its direct children — detect
  nodes whose corrected parent moved, and patch the cached tree.
- **[Finding 3 — the ripple is GLOBAL under cycles.]** "Dirty blocks + direct children" is NOT a sound
  bound in general: per ADR 005, a `resolveParent` **cycle → reparent to root**, so a single `indent`
  that closes a cycle can flatten blocks living in *clean* chunks (their chunk never changed, yet their
  corrected parent moves to root). Orphan-chain changes ripple similarly. **Pinned valve condition:**
  after the incremental recompute over the predicted set, if **any** block's corrected parent differs
  outside the predicted set ⇒ **full `buildForest` that pass**. Cheaply decided: parent/`blockType`-
  changing ops (`indent`/`turnInto`) are the only ops that can alter a corrected parent, and they are
  rare relative to typing — so the fast path applies to plain text/mark edits (which cannot change any
  corrected parent), and any delta containing a parent/`blockType` op takes the full-rebuild path
  unless a bounded check proves the ripple stayed local. Correctness first; the fast path is for the
  common (typing) case.
- **Named regressions (RED first):** an incremental **cycle-forming indent** (A→B then B→A, flattening
  both in an unedited chunk) and an **orphan-chain** change must both match fresh `project`. **Confirm
  the differential corpus generates cycle-forming `indent`s** (it already emits `indent` with a
  parent index — verify some sequences actually close a cycle).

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
- **[Finding 5] The document-order comparison is `offsetOf` via the store's ID index — O(log n) per
  comparison, NOT a linear scan.** Comparing two ids in document order (for the sorted structure's
  insert and the overlap binary search) resolves each through the store's `offsetOf` (full-space, ID
  index → O(log n) on `sumTree`). Name it in the impl so nobody ships an O(n) run-walk comparator; the
  binary search is then O(log marks · log n).
- The pure `buildMarkIndex` / `attributesAt` stay as the oracle; `attrsAt == attributesAt` (all
  offsets) is the per-op gate, plus the differential harness.

## Exit criteria (the M2 bar, inherited, measured END-TO-END)

1. **End-to-end keystroke latency.** `packages/fuzz/src/bench/*` measures **`applySplice + project`**
   per keystroke (not projection alone) on a mixed op stream **including front-of-doc edits**, at 100k
   and 1M, realistic mark density. Bar: **p95 < 2 ms @100k, < 8 ms @1M**. p50/p95/p99 + per-phase
   (edit vs project, and the project sub-phases) recorded in the verdict.
   - **[Finding 6] Record allocation + GC alongside latency.** Path-copy shifts cost from copying to
     allocation (O(log n) new nodes per edit) — the p95 latency sees GC pauses that the *mean* hides.
     The bench records bytes allocated / node count per edit and GC time (`--expose-gc`, `gc()` +
     `process.memoryUsage`), reported next to p50/p95/p99 so a GC-driven p95 is visible, not masked.
2. **Front-edit bounded-dirty assertion, RED first.** `insert@0` on a multi-chunk `sumTree` doc ⇒ ≤3
   dirty chunks (via `recomputes()`). Written to FAIL against today's positional matching; passing it
   is the acceptance test for structural leaf identity (Piece 1).
3. **Differential harness green throughout** — every piece stays bit-identical to the `arrayStore`
   oracle / fresh `project`, bit-for-bit, at every step (the permanent gate; no piece may weaken it).
4. **[Finding 2 — structural sharing hides old-version corruption] Immutability property.** The
   differential harness only checks the *current* doc, so an accidental mutation of a shared node
   (breaking path-copy's immutability) would silently corrupt an *older* version and go undetected. New
   fuzz property: **snapshot `project(doc)` (and `materialize`) at version k mid-sequence, apply N more
   edits, then re-verify the snapshot projects/materializes identically** — proving no later edit
   mutated a node the old version shares. This is the acceptance gate that structural sharing is truly
   persistent.
5. **Cheap-history re-bench — that USES old versions, not just holds them.** Retain N historical store
   versions, then **read/project a sample of the old versions** (not merely keep references): cost
   **O(N log n)** memory (path-copy sharing) AND every retained version still projects correctly.
   Measured (memory + time) and recorded in the verdict — the substrate the undo slice builds on.
   Holding tests memory; *using* tests they weren't corrupted (ties to criterion 4).
6. **Full 100k fuzz suite green.**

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

## Required doc deliverable

- **ADR 007 restatement (Piece 1).** Restate the whole "leaf boundaries are unobservable" argument for
  path-copy: the invariant (the run sequence is canonical), the mechanism that preserves it under
  path-copy (**local seam re-canonicalization**, not global recompress), and the split/merge id policy.
  This is a rewrite of the argument, not an addendum.

## Open questions (resolve in the plan)

- **Leaf split/merge id policy** — on split, which half keeps the id (proposal: the left/lower half
  keeps id + bumped version, the right gets a fresh id); on merge, the survivor's id. Must not collide
  after repeated splits; specify with the impl and pin in the ADR 007 restatement.
- **`replaceRun` for a run that spans a leaf boundary** — an island run is a single position (one run,
  one leaf), so this is simple; confirm no island run can straddle leaves, else `replaceRun` needs the
  general path.
- **Mark structure under tombstones** — a `startId` may be tombstoned (dead); document order is still
  defined (dead ids retain position, ADR 006), so the stable-order index still works, but confirm the
  overlap comparison uses FULL-space document order (`offsetOf` counts dead ids' collapse points) for
  the boundary test and LIVE-space for resolution.
- **Incremental-forest fast-path predicate** — confirm "delta contains no `indent`/`turnInto`" is the
  exact condition under which no corrected parent can change (so the fast path is sound), vs needing
  the post-hoc out-of-predicted-set check as the primary valve.
