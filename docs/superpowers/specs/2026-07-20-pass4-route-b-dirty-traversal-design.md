# Zettel — Pass-4 Route-B (O(dirty) Forest Traversal) — Design Spec

*Date: 2026-07-20. The earned route-B escalation flagged by
[the pass-4 spec](2026-07-20-pass4-forest-structural-sharing-design.md) and plan-review Note 2: the
route-A memoizer made `BlockNode` **allocation** O(dirty) but its **traversal + bookkeeping** stayed
O(blocks) (rebuild `childrenOf`/`present` every pass, ref-check every node, a transient `kids` array per
non-leaf) — a measured ~15% pass-4 wall-time regression. Route-B makes the traversal O(dirty) too, using
signals the other passes already produce. Route-A's reuse condition + frozen-node contract are UNCHANGED;
the corrected-parent/cycle valve is UNCHANGED.*

## The target

Route-A's `buildForestIncremental` visits every block each keystroke. Route-B keeps route-A's node
cache + reuse condition but:
1. **persists `childrenOf`/`roots`/`present`** across fast-path keystrokes (rebuild only on a structural
   change), and
2. on the fast path, **skips clean subtrees without visiting them** via up-front dirty propagation.

**Exit bar:** on a text keystroke, pass-4 traversal touches only O(dirty + ancestor depth) nodes and
allocates no transient comparison arrays for clean subtrees; `bench:attrib` shows pass-4 dropping (not
regressing); differential stays bit-identical + the forest regressions + a non-vacuity proof.

## The design

### The two signals route-B reads (it does NOT change either producer)

- **`structureChanged`** = pass-3's `structureDirty` (block set/order changed) **OR** the valve took a
  parent-changing branch (anything but the fast path — i.e. `correctedParentCache` was replaced). When
  false, the block id set, doc order, AND the corrected-parent map are all identical to last pass, so
  `childrenOf`/`roots`/`present` are unchanged (they depend on ids + corrected parent, NEVER on inline).
- **`dirtyBlockKeys: Set<string>`** = the blocks whose `AssembledBlock` changed this pass — exposed by
  pass 3 (the fast path's `dirtyBlockKeys`; the fallback records the blocks it recomputed). These are the
  only leaves of forest change on a fast path.

### Persisted state (projector closure)

`childrenOf: Map<string, AssembledBlock[]>`, `roots: AssembledBlock[]`, `present: Set<string>` — plus
route-A's `nodeCache`. Rebuilt (route-A's structure derivation) only when `structureChanged`.

### `buildForestIncremental` — two modes

- **`structureChanged` (rare — marker/indent/leaf-split):** rebuild `childrenOf`/`roots`/`present` from
  `assembled` + `correctedParent` exactly as route-A/the oracle does, then run route-A's memoized
  `buildNode` over the whole forest (visits all blocks, reuses unchanged nodes). O(blocks), but only on
  structural keystrokes. (This IS route-A — kept verbatim as the structural path.)
- **`!structureChanged` (the common text keystroke) — O(dirty + depth):**
  1. **Dirty propagation:** `dirtySet` = `dirtyBlockKeys` ∪ their ancestors. For each dirty key, walk up
     the corrected-parent chain (`correctedParentCache`), adding each ancestor, stopping at root or an
     already-marked node. O(dirty × depth). *Completeness:* on a non-structural pass a node's `children`
     array changes iff a descendant's `AssembledBlock` changed (no child added/removed/reordered — that
     would be structural), so "AB-changed ∪ ancestors" is exactly the set of nodes needing a rebuild.
  2. **Skip-clean `buildNode(ab)`:** `k = blockKey(ab.id)`. **If `k ∉ dirtySet` and `nodeCache` has `k`:
     carry the cached node forward and return it — NO recursion, NO `kids` array** (the whole clean
     subtree is provably unchanged). Else rebuild: `kids = childrenOf.get(k).map(buildNode)` (recurse —
     children are clean-grafted or dirty-rebuilt), then route-A's exact reuse check (`ab === cached.ab &&
     kids all ===`) — which still fires for a pure-ancestor node whose own AB didn't change but a
     descendant did (it rebuilds because a `kids` element differs). Freeze new nodes as route-A does.
  3. `tree = { kind:"root", children: roots.map(buildNode) }`; swap `nodeCache`.

`byKey` (block key → `AssembledBlock`) is derived from pass 3's `blockIndexByKey` + `assembled` rather
than rebuilt (Note-2 breadcrumb), or dropped entirely since the structural path already carries
`AssembledBlock`s in `childrenOf`/`roots` and the fast path indexes dirty blocks by key.

### Why bit-identical

The skip returns a cached subtree only when the node is not in `dirtySet` — i.e. neither it nor any
descendant had an `AssembledBlock` change, and (non-structural pass) no child moved. So the cached
subtree equals a fresh oracle build. The structural path is route-A verbatim (already proven
bit-identical). The differential proves both every keystroke.

## Correctness invariants (pin in comments)

- **Route-A's reuse condition and frozen-node contract are unchanged** — route-B only adds an *earlier*
  skip for provably-clean subtrees and persists the structure between structural keystrokes.
- **The valve and pass 3 are unchanged** — route-B READS `structureDirty`, the valve branch taken, and
  pass 3's `dirtyBlockKeys`; it changes none of them.
- **`dirtySet` completeness is the load-bearing claim:** on a `!structureChanged` pass, a node needs
  rebuilding iff its own AB changed or a descendant's did ⇒ `dirtyBlockKeys ∪ ancestors`. If
  `structureChanged` is ever wrongly false when the structure did change, the skip would serve a stale
  subtree — so `structureChanged` MUST be conservative (any doubt ⇒ true ⇒ the full route-A path). The
  non-vacuity proof guards exactly this.

## Files
- **Modify** `packages/projection/src/projector.ts`: persist `childrenOf`/`roots`/`present`; expose pass
  3's `dirtyBlockKeys` to pass 4; compute `structureChanged`; add the dirty-propagation + skip-clean
  fast mode to `buildForestIncremental`. Valve, pass 1–3 logic, mark index, store, `segment.ts` oracle —
  unchanged.
- **Add** regressions to `packages/projection/src/projection-incremental.test.ts`.

## Gates (RED-first)
1. **Projection differential** — bit-identical, stays green (the primary gate; drives structural + text +
   cycle ops).
2. **Targeted regressions (route-A's set, re-pointed at the skip path):**
   - **Deep text edit skips the sibling subtree** — assert the untouched sibling subtree root is `===`
     AND that `buildNode` did NOT recurse into it (e.g. a traversal-visit counter ≤ dirty+depth, not
     O(blocks)); the dirty block + ancestors get new identities.
   - **Cycle break / re-parent** — a `structureChanged` keystroke ⇒ full route-A path ⇒ the M2 cycle-break
     regression still holds (W un-stranded).
   - **turnInto** — mark op ⇒ its chunk dirties ⇒ `dirtyBlockKeys` includes the block ⇒ rebuilt with
     current type; assert `blockType==="heading"`.
   - **Marker insert/delete, leaf split** — `structureChanged` true ⇒ structural path ⇒ deep-equal pure.
3. **Non-vacuity proof:** force `structureChanged = false` on a structural edit (or empty the `dirtySet`
   on a text edit) and confirm the differential goes RED (a stale skipped subtree diverges). Restore.
4. **Re-profile:** `bench:attrib` — pass-4 must now DROP vs route-A and vs the pre-route-A base;
   `forestNodeAllocs` and a visit-count both ≤ dirty+depth on text edits.
5. Full suite + typecheck green.

## Non-goals
- Any change to the valve, pass 3, or the oracle. Pass 1 (Piece D) — the final cascade step, separate task.
- Fully-incremental `childrenOf` MAINTENANCE (patch instead of rebuild-on-structural) — the structural
  path stays a full rebuild; it's rare, so not worth incremental maintenance now.
