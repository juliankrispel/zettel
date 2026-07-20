# Route-C: `parentMapChanged` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use `- [ ]`.

**Goal:** Take `turnInto` (the structural-op tail, ~53% of the 1M project phase) off the O(blocks) forest
rebuild when it doesn't actually move a corrected-parent — by keying route-B's `structureChanged` on
whether the corrected-parent map ACTUALLY changed, in the valve's local-patch branch only.

**Architecture:** In the local-patch branch, compute `parentMapChanged` over the `predicted` key set; pass
`structureChanged = structureDirty || parentMapChanged` to `buildForestIncremental`, and on the fast path
REUSE `correctedParentCache` (no O(blocks) copy). Realizes
[the route-C spec](../specs/2026-07-20-route-c-parentmapchanged-design.md).

## Global Constraints
- No classes; no deps. Intra-package `.js`.
- **Only the local-patch branch changes.** `buildForestIncremental`, the fast-path / `removed` /
  cycle-formation / cycle-break branches (the M2-Critical area), pass 1–3, the mark index, the store —
  UNCHANGED.
- Incremental `projector()` stays **bit-identical** to pure `project()`.
- The fast path must NOT do the `new Map(correctedParentCache)` copy (that's the O(blocks) cost being
  removed); reuse the cache verbatim.
- TS strict + full suite green.

---

## Task 1: `parentMapChanged` in the local-patch branch

**Files:** Modify `packages/projection/src/projector.ts` (local-patch `else` branch only); tests in
`packages/projection/src/projection-incremental.test.ts`.

- [ ] **Step 1: Replace the local-patch branch body.** Current (the `else` after the cycle check):
```ts
const nextCorrectedParent = new Map(correctedParentCache);
for (const [k, v] of patched) nextCorrectedParent.set(k, v);
tree = buildForestIncremental(assembled, nextCorrectedParent, true, dirtyBlockKeys, blockIndexByKey);
correctedParentCache = nextCorrectedParent;
forestRecomputeCount = predicted.size;
```
Replace with:
```ts
// Route-C: did any recomputed corrected-parent ACTUALLY differ from the cache? Domain = the full
// `predicted` set (the branch has already proven nothing outside it can move). `.has(k)` is
// load-bearing — Map.get aliases absent (a NEW block ⇒ structural) with present-as-undefined (root);
// parentIdEquals handles PositionId↔undefined (had-a-parent ↔ root) transitions.
let parentMapChanged = false;
for (const k of predicted) {
  if (!correctedParentCache.has(k) || !parentIdEquals(correctedParentCache.get(k), patched.get(k))) { parentMapChanged = true; break; }
}
if (!parentMapChanged) {
  // INVARIANT: the corrected-parent map is byte-identical to the cache ⇒ no reparent, no orphan flip,
  // and no cycle (a cycle-forming patch is a difference AND is caught by `cycleDetected` above, which
  // routes structural before this code). So route-B's persisted childrenOfKeys/rootKeys/presentKeys are
  // valid and structural-ness is driven only by pass 3. Reuse the cache VERBATIM — no O(blocks) copy
  // (this is a leaf-`turnInto`: blockType changed, no parent moved; the retyped block's new blockType is
  // in `dirtyBlockKeys` from pass 3, so route-B rebuilds its node and reuses its children by reference).
  tree = buildForestIncremental(assembled, correctedParentCache, structureDirty, dirtyBlockKeys, blockIndexByKey);
  forestRecomputeCount = predicted.size; // resolveParent still ran for `predicted`
  // correctedParentCache unchanged (values identical); hadCycle untouched (as in this branch today).
} else {
  // A corrected-parent moved (indent, or a containment-flipping turnInto) — patch the map, rebuild
  // structurally, exactly as before.
  const nextCorrectedParent = new Map(correctedParentCache);
  for (const [k, v] of patched) nextCorrectedParent.set(k, v);
  tree = buildForestIncremental(assembled, nextCorrectedParent, true, dirtyBlockKeys, blockIndexByKey);
  correctedParentCache = nextCorrectedParent;
  forestRecomputeCount = predicted.size;
}
```
(`parentIdEquals` is already defined/used at the top of the pass-4 valve — reuse it.)

- [ ] **Step 2: Gate green.** `pnpm -s test packages/fuzz/src/projection-differential.test.ts` +
  `pnpm -s test packages/projection` → bit-identical, green. `pnpm -s typecheck` clean.

- [ ] **Step 3: Regressions** (add to `projection-incremental.test.ts`; each deep-equals pure `project`
  PLUS the structural assertion):
  - **Leaf-block `turnInto` → fast path:** paragraph→heading on a childless block; assert
    `forestVisits() ≤ (1 + depth)` (NOT O(blocks) — route-A/pre-route-C would visit all), projected
    blockType is "heading", and an untouched sibling subtree root is `===` across the keystroke. RED
    against the hardcoded-true (which forced the structural full-visit).
  - **`turnInto` on a block WITH children, containment does NOT flip → fast AND children correct:** a
    parent block (e.g. a `list` with `list-item` children, or any type→type where containment holds);
    retype the parent to another still-containing type; assert fast path fires (`forestVisits ≤ dirty+
    depth`), the parent node carries the new blockType, and its child nodes still hang off it (deep-equal
    pure). The leaf case can't express a stale-children bug; this does.
  - **`turnInto` that REPARENTS a child (containment flips) → structural + correct:** retype a parent so a
    child becomes invalidly nested and reparents; assert the tree deep-equals pure (child moved) and it
    went structural (`forestRecomputes()` = all blocks, i.e. `parentMapChanged` routed structural).
  - **A→B→A toggle across two keystrokes:** `turnInto` to B, then back to A on a leaf block; assert BOTH
    project deep-equal pure, BOTH take the fast path, and the second block carries type A (no B residue).
  - **Cycle-forming op stays structural:** an `indent` whose patch forms a corrected cycle (A→B then
    B→A); assert it lands in the cycle machinery (structural; deep-equal pure) — the `parentMapChanged`
    fast path is never taken. The existing cycle-break regression must also stay green.

- [ ] **Step 4: Non-vacuity proof (throwaway).** Force `parentMapChanged = false` on a `turnInto` that DOES
  reparent a child, and confirm the projection differential goes RED (a child stranded under the wrong
  parent — the fast path reuses a stale childrenOfKeys). Restore; do NOT commit. Record the RED output.

- [ ] **Step 5: Re-profile.** `ATTRIB_N2=1000000 ATTRIB_ITERS2=200 ATTRIB_ITERS1=1000 pnpm bench:attrib`
  FOREGROUND, long timeout, NO Monitor/background. Record pass4_forest before (~299µs @100k / ~6,519µs
  @1M, 53%) vs after (expect a large drop — turnInto now O(dirty)). Also end-to-end `bench:projection`
  @100k p95. If it exceeds the cap, note it; controller re-runs.

- [ ] **Step 6: Verify + commit.** `pnpm -s typecheck && pnpm -s test` green.
```bash
git add packages/projection/src/projector.ts packages/projection/src/projection-incremental.test.ts
git commit -m "feat(projection): route-C — leaf turnInto skips the structural rebuild (parentMapChanged)"
```

## Self-Review notes
- **Spec coverage:** parentMapChanged with `.has` guard + undefined handling (Step 1); the fast-path
  cache-reuse-no-copy (Step 1); leaf-turnInto + children-no-flip + reparent-structural + A→B→A + cycle
  regressions (Step 3); non-vacuity (Step 4); re-profile (Step 5). All present.
- **Type consistency:** `parentMapChanged: boolean`; reuses `parentIdEquals`, `predicted`, `patched`,
  `correctedParentCache`, `structureDirty`, `buildForestIncremental`'s existing signature.
- **Only the local-patch branch changes** — the cycle/removed/fast branches are byte-for-byte untouched.
