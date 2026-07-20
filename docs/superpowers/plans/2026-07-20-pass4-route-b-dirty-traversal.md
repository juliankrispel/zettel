# Pass-4 Route-B (O(dirty) Forest Traversal) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use `- [ ]`.

**Goal:** Make pass-4 forest traversal O(dirty + depth) on text keystrokes (route-A made only allocation
O(dirty); its O(blocks) traversal/bookkeeping caused a ~15% wall-time regression). Keep route-A's reuse
condition + frozen nodes + the corrected-parent/cycle valve UNCHANGED.

**Architecture:** Persist `childrenOf`/`roots`/`present` as block-KEY structures across fast-path
keystrokes (rebuild only on a structural change); on a text keystroke, propagate `dirtyBlockKeys ∪
ancestors` and skip clean subtrees in `buildNode` (no recursion, no transient array). The current
`AssembledBlock` for a key is resolved O(1) from pass-3's `blockIndexByKey` + `assembled`. Realizes
[the route-B spec](../specs/2026-07-20-pass4-route-b-dirty-traversal-design.md).

## Global Constraints
- No classes; no deps. Intra-package imports `.js`.
- **The valve, pass 1–3, the mark index, the store, and `segment.ts` (oracle) are UNCHANGED** — route-B
  READS pass-3's `structureDirty`/`dirtyBlockKeys`/`blockIndexByKey`/`assembled` and the valve branch;
  it changes none of them.
- Route-A's reuse condition (`ab === cached.ab && kids all ===`) and `Object.freeze` contract unchanged.
- Incremental `projector()` stays **bit-identical** to pure `project()` (differential gate).
- `structureChanged` MUST be conservative — any doubt ⇒ `true` ⇒ full route-A path.
- TS strict + full suite green.

---

## Task 6: Route-B — persist structure + skip clean subtrees

**Files:** Modify `packages/projection/src/projector.ts`; test `packages/projection/src/projection-incremental.test.ts`.

- [ ] **Step 1: Expose the signals pass 4 needs** (all already computed in `project()`; hoist to scope):
  - Pass 3 already has `blockIndexByKey` (persisted closure Map, key→index in `assembled`) — reuse it.
  - Make pass 3 record `dirtyBlockKeys: Set<string>` (the fast path already computes this set; in the
    structural fallback, add each block key it recomputes). Hoist to a `project()`-scope `const`.
  - In the pass-4 valve, set `parentStructureChanged = true` in every branch EXCEPT the fast path
    (`changedOrNewRoots.size === 0 && !removed`), where it is `false`. Then
    `const structureChanged = structureDirty || parentStructureChanged;`

- [ ] **Step 2: Persist route-B structure as KEYS** (closure state):
```ts
let childrenOfKeys = new Map<string, string[]>(); // parent key -> child keys (doc order)
let rootKeys: string[] = [];                        // root block keys (doc order)
let presentKeys = new Set<string>();
// nodeCache stays as route-A: Map<string, {node: BlockNode; ab: AssembledBlock}>
```

- [ ] **Step 3: Rewrite `buildForestIncremental(assembled, correctedParent, structureChanged, dirtyBlockKeys, indexByKey)`:**
```ts
const abOf = (k: string): AssembledBlock => assembled[indexByKey.get(k)!]!; // O(1) current AB via pass-3 index
if (structureChanged) {
  // Rebuild the key structure from assembled + correctedParent (exactly the oracle's membership test).
  childrenOfKeys = new Map(); rootKeys = []; presentKeys = new Set();
  for (const b of assembled) presentKeys.add(blockKey(b.id));
  for (const b of assembled) {
    const k = blockKey(b.id); const cp = correctedParent.get(k); const cpk = cp ? blockKey(cp) : undefined;
    if (cpk !== undefined && presentKeys.has(cpk)) { const a = childrenOfKeys.get(cpk); if (a) a.push(k); else childrenOfKeys.set(cpk, [k]); }
    else rootKeys.push(k);
  }
}
// Dirty propagation (text mode only; in structural mode the skip is disabled so it's unused).
const dirtySet = new Set<string>();
if (!structureChanged) {
  for (const k of dirtyBlockKeys) {
    let cur: string | undefined = k;
    while (cur !== undefined && !dirtySet.has(cur)) {
      dirtySet.add(cur);
      const cp = correctedParent.get(cur); cur = cp ? blockKey(cp) : undefined; // walk up to root
    }
  }
}
const nextCache = new Map<string, { node: BlockNode; ab: AssembledBlock }>();
let allocs = 0, visits = 0;
const buildNode = (k: string): BlockNode => {
  visits++;
  const cached = nodeCache.get(k);
  // SKIP a provably-clean subtree: text mode + not dirty + cached ⇒ whole subtree unchanged.
  if (!structureChanged && cached && !dirtySet.has(k)) { nextCache.set(k, cached); return cached.node; }
  const ab = abOf(k);
  const childKeys = childrenOfKeys.get(k);
  const kids = childKeys ? childKeys.map(buildNode) : EMPTY_KIDS; // children before parent
  if (cached && cached.ab === ab && cached.node.children.length === kids.length && kids.every((c, i) => c === cached.node.children[i])) {
    nextCache.set(k, cached); return cached.node; // route-A reuse (ancestor whose AB & kids are unchanged)
  }
  allocs++;
  const node = Object.freeze({ kind: "block", blockType: ab.blockType, id: ab.id, inline: ab.inline, children: kids }) as BlockNode;
  nextCache.set(k, { node, ab }); return node;
};
const children = rootKeys.map(buildNode);
nodeCache = nextCache; lastForestNodeAllocs = allocs; lastForestVisits = visits;
return { kind: "root", children };
```
  Redirect the 3 call sites to pass the new args. In the two `fullRecompute` branches, `structureChanged`
  is necessarily true (a parent moved), so the structural path runs. Keep `forestRecomputeCount` as-is.

- [ ] **Step 4: Gate green.** `pnpm -s test packages/fuzz/src/projection-differential.test.ts` +
  `pnpm -s test packages/projection` → bit-identical, green. Add a test-only `forestVisits()` accessor.

- [ ] **Step 5: Regressions** (add/adjust in `projection-incremental.test.ts`):
  - **Deep text edit skips the sibling subtree:** the G/S fixture (one block per leaf); edit deepest G;
    assert sibling subtree root `===` AND `forestVisits()` ≤ (dirty + depth), NOT O(blocks). (Route-A
    would visit all; route-B must not.)
  - **Cycle break / re-parent** (structural ⇒ full path): the M2 cycle-break regression still holds
    (`root→A→B→W`, W not stranded).
  - **turnInto:** mark op ⇒ block in `dirtyBlockKeys` ⇒ rebuilt current type (`blockType==="heading"`).
  - **Marker insert/delete, leaf split:** `structureChanged` true ⇒ structural path ⇒ deep-equal pure.

- [ ] **Step 6: Non-vacuity proof (throwaway).** Force `structureChanged = false` on a marker-insert (or
  empty `dirtySet` on a text edit) and confirm the differential goes RED (a stale skipped subtree
  diverges). Restore; do not commit. Record the RED output.

- [ ] **Step 7: Re-profile.** `ATTRIB_N2=200000 ATTRIB_ITERS2=300 ATTRIB_ITERS1=500 pnpm bench:attrib`
  FOREGROUND, long timeout, no Monitor/background. Confirm pass-4 now DROPS vs route-A (462µs) and the
  pre-route-A base (366µs); `forestVisits`/`forestNodeAllocs` ≤ dirty+depth on text edits. If it exceeds
  the cap, note it; controller re-runs.

- [ ] **Step 8: Verify + commit.** `pnpm -s typecheck && pnpm -s test` green.
```bash
git add packages/projection/src/projector.ts packages/projection/src/projection-incremental.test.ts
git commit -m "feat(projection): pass-4 route-B — O(dirty+depth) forest traversal (skip clean subtrees)"
```

## Self-Review notes
- **Spec coverage:** structureChanged (conservative) from pass3+valve (Step 1); persisted KEY structure
  + O(1) abOf via blockIndexByKey (Steps 2–3); dirty propagation + skip-clean (Step 3); route-A structural
  path unchanged; visit-count regression + cycle-break + turnInto + non-vacuity (Steps 5–6). All present.
- **Type consistency:** `childrenOfKeys: Map<string,string[]>`, `rootKeys: string[]`, `abOf(k)` via
  `indexByKey`; `forestVisits()` test-only accessor; `buildNode` takes a KEY now (route-A took an AB).
- **The load-bearing conservatism:** `structureChanged = structureDirty || parentStructureChanged` — both
  producers already err toward "changed"; the non-vacuity proof confirms a wrongly-false value is caught.
