# Zettel — Pass-4 Forest Structural-Sharing — Design Spec

*Date: 2026-07-20. Realizes [ADR 011](../../decisions/011-project-phase-sublinearization.md) §2, the
pass-4 half of the O(blocks) cascade (pass 3 landed first). After pass 3, pass 4 (forest-build) is the
top project-phase cost (~36%). This memoizes `BlockNode` construction on top of pass 3's now
reference-stable `AssembledBlock`s — WITHOUT touching the corrected-parent / cycle-valve machinery (the
M2-Critical area stays byte-for-byte as-is).*

## The measured target (post-pass-3 re-profile)

| sub-phase @100k | µs/ks | share |
|---|---|---|
| **pass4_forest** | ~379 | **~36% (now top)** |
| pass3_blocks | 191 | ~18% |
| pass1_chunklist | ~190 | ~18% |
| pass2 (overlap fixed) | ~240 | ~17% |

`buildForestFromCorrectedParents` allocates a `BlockNode` per block **twice** (build + `finalize`
recursion), rebuilding the entire `ProjTree` with fresh identities every keystroke — even on the fast
path where nothing moved. The cost is O(blocks) deep-object allocation for nodes that didn't change.

**Exit bar (this task):** `pass4_forest` drops from O(blocks) allocation to O(dirty blocks) allocation,
measured by `bench:attrib`; the incremental `projector()` stays **bit-identical** to pure `project()`
(differential harness) + the named forest regressions; the honest math continues (pass 1 next if 1M
still misses).

## The design — memoized `BlockNode` construction (the valve is UNTOUCHED)

The corrected-parent map + the cycle-formation/cycle-break/fallback valve are **not changed at all**.
Only the *tree construction from that map* becomes incremental. All three projector call sites of
`buildForestFromCorrectedParents` (`fullRecompute` line 217, the fast path 581, the local-patch branch
640) are redirected to a new memoizing builder; the pure-`project()` oracle
(`segment.ts` `buildForest` / `buildForestFromCorrectedParents`) stays the untouched O(blocks) reference,
so the differential compares incremental-vs-oracle bit-for-bit.

### The enabling property

A `BlockNode` is `{ kind:"block", id, blockType, inline, children }`. It is fully determined by its
`AssembledBlock` (id/blockType/inline — pass 3 makes this reference-stable) and its ordered `children`
nodes. So a node is **reusable by reference iff its `AssembledBlock` is reference-identical AND every
child node was reused (reference-identical)**. A change to any block ripples up: its parent's `children`
array gets a new element identity ⇒ the parent rebuilds ⇒ up to root (O(depth); nesting is shallow).

### Closure state (projector)

- `nodeCache: Map<string, BlockNode>` — the memoized node per block key (persisted across keystrokes).
- `nodeAssembledOf: Map<string, AssembledBlock>` — the `AssembledBlock` each cached node was built from,
  for the reference check.

### `buildForestIncremental(assembled, correctedParent)` — replaces the 3 call sites

1. Build `childrenOf: Map<string, string[]>` and the `roots: string[]` list from `correctedParent` +
   `assembled`'s doc order — **exactly as `buildForestFromCorrectedParents` does today** (a block whose
   corrected parent is present is a child of it, else a root; doc order preserved). This is O(blocks) but
   **cheap** (key pushes, no deep allocation) — the disclosed residual (same shape as pass 3's
   `slice()`); a fully-incremental `childrenOf` is the noted route-B escalation, built only if the
   re-profile says so.
2. Memoized `buildNode(key)` (post-order — children first):
   ```ts
   const ab = assembledByKey.get(key)!;                    // reference-stable from pass 3
   const kids = (childrenOf.get(key) ?? []).map(buildNode); // recurse (children before parent)
   const cached = nodeCache.get(key);
   if (cached && nodeAssembledOf.get(key) === ab &&
       cached.children.length === kids.length && kids.every((c, i) => c === cached.children[i])) {
     nextNodeCache.set(key, cached); nextAssembledOf.set(key, ab);
     return cached;                                         // REUSE by reference — no allocation
   }
   const node = Object.freeze({ kind: "block", id: ab.id, blockType: ab.blockType, inline: ab.inline, children: kids }) as BlockNode;
   nextNodeCache.set(key, node); nextAssembledOf.set(key, ab);
   return node;
   ```
3. `tree = { kind: "root", children: roots.map(buildNode) }`. Swap `nodeCache`/`nodeAssembledOf` to the
   `next*` maps (evicting nodes for blocks gone this pass).

**Cost:** O(blocks) **traversal** (buildNode visits every node to check reuse) + O(dirty) **allocation**
(only changed nodes + their ancestor paths + affected sibling arrays are re-allocated). The dominant
cost today — the 2× O(blocks) deep-node allocation — becomes O(dirty). The O(blocks) traversal is cheap
(a few reference comparisons per node, no allocation); a truly O(dirty) traversal (up-front dirty
propagation over ancestor chains) is the route-B escalation, only if the re-profile shows the traversal
itself missing the bar.

### Why bit-identical to the oracle

A node is reused only when its `AssembledBlock` is reference-identical (⇒ same id/blockType/inline) AND
all its children were reused (⇒ same subtree). So a reused node is **deep-equal to what a fresh
`buildForestFromCorrectedParents` would build** from the same `assembled`+`correctedParent`. Roots and
children are emitted in the same doc order as the oracle. The differential proves it every keystroke.

## Correctness invariants (pin in comments)

- **The valve is untouched.** `correctedParent`/`correctedParentCache`, cycle formation (`cycleDetected`),
  cycle break (`hadCycle && anyParentChanged`), the `removed`/full-recompute fallback — all exactly
  as-is. This task only replaces the *node construction* the valve calls.
- **A node is reused iff `AssembledBlock` ref-identical AND all children reused.** Both conditions —
  dropping either is a correctness bug (stale inline, or a stale subtree under a moved parent).
- **`nodeAssembledOf` compares by REFERENCE**, relying on pass 3's guarantee that a clean block's
  `AssembledBlock` is reference-stable and a changed block's is a fresh object. If pass 3 ever returned a
  fresh object for an unchanged block, this degrades to a rebuild (correct, just slower) — never wrong.
- **Frozen nodes** (`Object.freeze`) so a shared reused node can never be mutated in place.

## Files
- **Modify** `packages/projection/src/projector.ts`: add `nodeCache`/`nodeAssembledOf` closure state +
  `buildForestIncremental`; redirect the 3 call sites (lines ~217, ~581, ~640) to it. The valve logic,
  pass 1–3, mark index, store — unchanged.
- **Do NOT modify** `packages/projection/src/segment.ts` (`buildForestFromCorrectedParents`/`buildForest`
  stay the untouched O(blocks) oracle used by pure `project()`).
- **Add** forest regressions to `packages/projection/src/projection-incremental.test.ts`.

## Gates (RED-first where they can fail a WIP memoizer)
1. **Projection differential** (`projection-differential.test.ts`) — incremental `projector()` ==
   pure `project()`, bit-identical, over the fuzz corpus (already exercises indent/turnInto/cycle ops).
   Primary gate; stays green.
2. **Targeted forest regressions (the M2 lesson — the corpus missed the cycle-break):**
   - **Cycle formation** — indent A→B then B→A; assert the projected forest matches pure (both promoted
     per ADR 005) and node reuse didn't cache a pre-cycle subtree.
   - **Cycle break** (the M2 Critical) — form a cycle, then redirect one parent so it opens; assert the
     formerly-promoted outside block returns to its correct parent (a stale reused node would keep it
     promoted).
   - **Deep re-parent identity ripple** — reparent a deeply-nested block; assert every ancestor up to
     root got a NEW node identity (`!==` cached) while untouched sibling subtrees stayed `===`.
   - **Orphaned-parent** — tombstone a marker that was a parent; assert the orphan reparents per pure and
     its node rebuilt.
   - **Inline-only change reuses structure** — a text edit under a deep block; assert only that block's
     node + its ancestors are new (`!==`), all siblings `===` (reuse fired; `forestRecomputes`/a node-
     alloc count ≤ dirty+depth, not O(blocks)).
3. **Non-vacuity proof (forest-valve discipline):** a throwaway diagnostic that forces node REUSE on a
   changed block (skip the `AssembledBlock`/children check) MUST make the differential go RED — proving
   the memoizer's reuse condition reads through the real inputs. Restore after; do not commit.
4. Full suite + typecheck green.

## Sequence
1. Add `buildForestIncremental` + closure state; redirect the 3 call sites. Differential + full suite
   GREEN (a memoizer that always rebuilds — before wiring the reuse check — is trivially correct; then
   enable reuse and re-green).
2. Add the forest regressions (cycle break etc.) + the reference-identity assertions.
3. Non-vacuity proof (force-reuse → differential RED → restore).
4. Re-run `bench:attrib` → record pass4 before/after; confirm node allocs ≤ dirty+depth on text edits.
5. Commit. Then re-profile #2 (next task): if 1M still misses, pass 1 O(chunks) via Piece D.

## Non-goals (this task)
- Any change to the corrected-parent / cycle valve (untouched by design).
- Fully-incremental `childrenOf` maintenance or O(dirty) traversal (route-B escalations, only if the
  re-profile earns them).
- Pass 1 O(chunks) via `changedSince`/Piece D (the final cascade step).
- Per-cell island incremental projection; undo/redo; M3.
