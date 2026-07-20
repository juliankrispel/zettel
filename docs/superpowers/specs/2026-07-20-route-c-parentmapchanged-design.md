# Zettel — Route-C: `parentMapChanged` (decouple blockType from structure) — Design Spec

*Date: 2026-07-20. The structural-op tail named by the
[Piece D verdict](../../piece-d-verdict.md) §3 as the biggest remaining p95 lever: `turnInto`
(~25% of the op mix → **53% of the 1M project phase**) forces the forest valve's local-patch branch into
the full O(blocks) route-A rebuild, even for a leaf block where NO corrected-parent moved. Route-C
decouples "a blockType changed" (an O(dirty) AssembledBlock change) from "the corrected-parent structure
changed" (structural), by keying route-B's `structureChanged` on whether the corrected-parent map
ACTUALLY moved — not on whether the valve ran.*

## The target

The valve's **local-patch branch** ([projector.ts ~865–882](../../packages/projection/src/projector.ts))
handles `turnInto`/`indent`/new-block. It computes `patched` (recomputed corrected-parents for the
bounded `predicted` set), copies the cache, patches it, and passes `structureChanged = true` (hardcoded)
to `buildForestIncremental` → full O(blocks) rebuild. But for a **leaf-block `turnInto`**, every `patched`
value equals the cache: the blockType changed, no parent moved.

**Exit bar:** leaf-block `turnInto` takes route-B's fast path (`forestVisits ≤ dirty + depth`, not
O(blocks)); a `turnInto` that reparents a child stays structural and correct; bit-identical to pure
`project()` throughout. Measured via `bench:attrib` (pass4_forest drop) and the visit-count regression.

## The design

In the local-patch branch, after computing `patched`, decide structural-ness by whether the corrected
parent map actually changed, and — critically — **do NOT copy the cache on the fast path**:

```ts
// parentMapChanged: did any recomputed corrected-parent actually differ from the cache?
// Domain = the FULL `predicted` key set (exactly the keys whose corrected-parent was recomputed —
// the local-patch branch has already proven nothing OUTSIDE predicted can have moved). Handle
// undefined-vs-missing EXPLICITLY: a key absent from the cache is a NEW block (structural); a
// PositionId↔undefined transition (had-a-parent ↔ root) is a change. `parentIdEquals` compares
// undefined and PositionId correctly, but Map.get aliases "absent" and "present-as-undefined", so
// the `.has(k)` guard is load-bearing.
let parentMapChanged = false;
for (const k of predicted) {
  if (!correctedParentCache.has(k) || !parentIdEquals(correctedParentCache.get(k), patched.get(k))) { parentMapChanged = true; break; }
}

if (!parentMapChanged) {
  // INVARIANT (pin at the site): the corrected-parent map is LITERALLY unchanged, so no block
  // reparented, no orphan flipped, and no cycle can exist on this path (a patch-introduced cycle
  // is a difference AND is caught by `cycleDetected` in the branch ABOVE, which fires first). So
  // route-B's persisted childrenOfKeys/rootKeys/presentKeys are valid, and structural-ness is
  // driven only by pass 3. Reuse the cache verbatim — NO O(blocks) `new Map` copy.
  const structureChanged = structureDirty;
  tree = buildForestIncremental(assembled, correctedParentCache, structureChanged, dirtyBlockKeys, blockIndexByKey);
  forestRecomputeCount = predicted.size; // resolveParent WAS run for `predicted` (metric unchanged)
  // correctedParentCache: unchanged (values identical). hadCycle: untouched (as in this branch today).
} else {
  // Some corrected-parent moved (indent, or a turnInto that reparents a child) — patch the map and
  // rebuild structurally, exactly as today.
  const nextCorrectedParent = new Map(correctedParentCache);
  for (const [k, v] of patched) nextCorrectedParent.set(k, v);
  tree = buildForestIncremental(assembled, nextCorrectedParent, true, dirtyBlockKeys, blockIndexByKey);
  correctedParentCache = nextCorrectedParent;
  forestRecomputeCount = predicted.size;
}
```

**Why the turnInto'd block still rebuilds correctly on the fast path:** `turnInto` mark-dirties its
marker's chunk, so pass 3 rebuilds that block's `AssembledBlock` with the new blockType → the block is in
`dirtyBlockKeys`. Route-B's `dirtySet = dirtyBlockKeys ∪ ancestors` includes it → its node is rebuilt
(new blockType), ancestors ripple (new children refs), and its CHILDREN (unchanged AB + unchanged
corrected-parent) are skipped and reused by reference — so they hang correctly off the retyped node.

## Ask #1 — every consumer of `structureChanged` / side-effect state in this branch, enumerated

The risk is state the always-structural rebuild refreshed as a side effect and now (on the fast path)
must be either provably-unaffected or preserved:

| State | How the structural path touched it | Fast-path status |
|---|---|---|
| `childrenOfKeys`/`rootKeys`/`presentKeys` | REBUILT by `buildForestIncremental`'s structural path | **Reused** — valid because `parentMapChanged` false ⇒ corrected-parent unchanged, and `turnInto` adds/removes/reorders no block ⇒ block set/order unchanged. Exactly route-B's persistence invariant, now covering leaf-`turnInto`. |
| `correctedParentCache` | reassigned to `nextCorrectedParent` (a fresh O(blocks) map copy) | **Reused verbatim, NO copy** — its values are already identical (that's what `!parentMapChanged` means). This is the O(blocks)→O(1) fix; the copy was the hidden cost. |
| `forestRecomputeCount` (`forestRecomputes()`, test-only) | `= predicted.size` | **Unchanged** — `resolveParentDetailed` still ran for `predicted`; the metric means "corrected-parents recomputed", which is still `predicted.size`. (Node-rebuild count is the separate `forestNodeAllocs`/`forestVisits`.) |
| `hadCycle` | left as-is (this branch never updates it — see its comment) | **Untouched** — identical to today; the fast path changes nothing here. |
| `blockRawCache` | `= byId`, set AFTER the whole if/else | **Unaffected** — set unconditionally on every path, carries the new blockType for next pass's `changedOrNewRoots`. |
| `nodeCache` | swapped inside `buildForestIncremental` | **Correct** — route-B's fast path updates it (reused + rebuilt nodes) exactly as on any text keystroke. |
| pass3→pass4 handoff (`dirtyBlockKeys`, `blockIndexByKey`, `assembled`) | consumed as args | **Unaffected** — pass-3 outputs, valid regardless of branch; the fast path reads them exactly as route-B does. |

No state is silently un-refreshed.

## Ask #3 — the site invariant + cycle-safety by construction

**Pin at the fast-path site:** `!parentMapChanged` ⇔ the corrected-parent map is byte-identical to the
cache ⇒ (a) no reparent, (b) no orphan flip, (c) no cycle — because a patch that would form a cycle is a
DIFFERENCE from the cache (so `parentMapChanged` would be true) AND is caught earlier by `cycleDetected`
in the branch above, which routes structural before this code is ever reached. The fast path is reachable
only when the forest topology is provably identical.

## Gates (RED-first)
1. **Projection differential** — bit-identical to pure `project()`; the primary gate, drives turnInto/
   indent/cycle ops. Stays green.
2. **Regressions:**
   - **Leaf-block `turnInto` → fast path** — a paragraph→heading on a childless block; assert
     `forestVisits() ≤ dirty + depth` (NOT O(blocks)), the projected block's blockType is current, and
     an untouched sibling subtree root is `===` across the keystroke. RED against today's hardcoded-true.
   - **`turnInto` on a block WITH children, containment does NOT flip → fast path AND children correct
     (Ask #4a)** — a parent (e.g. list) with child blocks; retype it to another type that still validly
     contains them; assert fast path fires, the parent node has the new blockType, and its children still
     hang off it (deep-equal pure). The leaf case cannot express a stale-children bug; this can.
   - **`turnInto` that REPARENTS a child (containment flips) → structural + correct** — retype a parent so
     a child becomes invalidly-nested and reparents; assert `parentMapChanged` routes structural and the
     tree deep-equals pure (child moved).
   - **A→B→A toggle across two keystrokes (Ask #4b)** — `turnInto` to B, then back to A; assert fast path
     BOTH times, both projections deep-equal pure, no cache residue (the second keystroke's block carries
     type A, not a stale B).
   - **Cycle-forming op stays structural (Ask #3)** — an `indent` (or op) whose patch forms a corrected
     cycle: assert it lands in the cycle machinery (structural, `forestRecomputes()` = all blocks) and
     the tree deep-equals pure — the `parentMapChanged` fast path is never taken. (`turnInto` alone
     cannot introduce a raw-parent cycle; `indent` can, and always routes structural since it moves a
     raw parent ⇒ `parentMapChanged` true / `cycleDetected`.) The existing cycle-break regression must
     also stay green (route-C does not touch that branch).
3. **Non-vacuity proof:** force `parentMapChanged = false` on a `turnInto` that DOES reparent a child, and
   confirm the projection differential goes RED (a stale child under the wrong parent). Restore; do not
   commit.
4. Full suite + typecheck green.

## Files
- **Modify** `packages/projection/src/projector.ts`: the local-patch branch only (add `parentMapChanged`
  + the fast/structural split; skip the map copy on the fast path). `buildForestIncremental`, the
  fast-path/removed/cycle branches, pass 1–3, the mark index, the store — UNCHANGED.
- **Add** regressions to `packages/projection/src/projection-incremental.test.ts`.

## Non-goals
- The removed/cycle-formation/cycle-break branches (the M2-Critical area) — untouched; they stay
  structural (correctness-first).
- Incremental `childrenOf` MAINTENANCE for the cases that DO reparent (indent, containment-flip turnInto)
  — those stay structural; route-C only spares the no-op-reparent case (the dominant `turnInto`).
- The store edit-phase tail — separate slice.
