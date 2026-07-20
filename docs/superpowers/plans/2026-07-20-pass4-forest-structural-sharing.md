# Pass-4 Forest Structural-Sharing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use `- [ ]`.

**Goal:** Make pass 4 (forest-build) O(dirty blocks) allocation instead of O(blocks), by memoizing
`BlockNode` construction on pass 3's reference-stable `AssembledBlock`s — WITHOUT touching the
corrected-parent / cycle valve.

**Architecture:** A memoizing `buildForestIncremental(assembled, correctedParent)` reuses a cached
`BlockNode` by reference iff its `AssembledBlock` is reference-identical AND every child was reused;
changes ripple to root (O(depth)). Replaces the 3 projector call sites of
`buildForestFromCorrectedParents`; the pure-`project()` oracle (`segment.ts`) is untouched. Realizes
[the pass-4 spec](../specs/2026-07-20-pass4-forest-structural-sharing-design.md) / [ADR 011](../../decisions/011-project-phase-sublinearization.md) §2.

**Tech Stack:** TS strict (noUncheckedIndexedAccess), ESM, vitest + fast-check.

## Global Constraints
- No classes; no deps. Intra-package imports `.js`.
- **The corrected-parent / cycle valve is UNTOUCHED** — `correctedParentCache`, `cycleDetected`,
  `hadCycle && anyParentChanged` (cycle break), `removed` fallback, `predicted`/local-patch — all exactly
  as-is. This task changes ONLY the tree construction those branches call.
- **`segment.ts` (`buildForestFromCorrectedParents`/`buildForest`) is NOT modified** — it stays the
  O(blocks) oracle for pure `project()`, the differential's comparison.
- Incremental `projector()` output must be **bit-identical** to pure `project()` (differential gate).
  Public `Projector` interface additions are test-only + documented (as in pass 3).
- TS strict + full suite green after the task.

---

## Task 5: Memoized incremental forest construction

**Files:**
- Modify: `packages/projection/src/projector.ts`
- Test: `packages/projection/src/projection-incremental.test.ts`

**Interfaces:**
- Consumes: `assembled: AssembledBlock[]` (pass 3, ref-stable), a `correctedParent: Map<string, PositionId|undefined>`, `blockKey`, `BlockNode`/`ProjTree` types.
- Produces: unchanged `tree: ProjTree`; a test-only `forestNodeAllocs()` (count of `BlockNode`s allocated
  last pass) to assert ≤ dirty+depth.

- [ ] **Step 1: Closure state.** In `projector()`:
```ts
let nodeCache = new Map<string, import("./tree.js").BlockNode>();
let nodeAssembledOf = new Map<string, AssembledBlock>();
let lastForestNodeAllocs = 0;
```

- [ ] **Step 2: The memoizing builder** (closure function so it can read/write the caches):
```ts
// Bit-identical to buildForestFromCorrectedParents(assembled, correctedParent) (the oracle), but reuses
// unchanged BlockNodes by reference. A node is reused iff its AssembledBlock is reference-identical
// (pass 3 guarantees clean blocks are ref-stable, changed blocks are fresh objects) AND every child was
// reused — so a reused node is deep-equal to a fresh oracle build. childrenOf/roots derived exactly as
// the oracle does (doc order). O(blocks) cheap traversal + O(dirty) allocation.
const buildForestIncremental = (assembled: readonly AssembledBlock[], correctedParent: ReadonlyMap<string, PositionId | undefined>): ProjTree => {
  const byKey = new Map<string, AssembledBlock>(assembled.map((b) => [blockKey(b.id), b]));
  const childrenOf = new Map<string, string[]>();
  const roots: string[] = [];
  for (const b of assembled) {
    const k = blockKey(b.id);
    const cp = correctedParent.get(k);
    const cpk = cp ? blockKey(cp) : undefined;
    if (cpk !== undefined && byKey.has(cpk)) { const arr = childrenOf.get(cpk) ?? []; arr.push(k); childrenOf.set(cpk, arr); }
    else roots.push(k);
  }
  const nextCache = new Map<string, import("./tree.js").BlockNode>();
  const nextAssembledOf = new Map<string, AssembledBlock>();
  let allocs = 0;
  const buildNode = (k: string): import("./tree.js").BlockNode => {
    const ab = byKey.get(k)!;
    const kids = (childrenOf.get(k) ?? []).map(buildNode); // children before parent
    const cached = nodeCache.get(k);
    if (cached && nodeAssembledOf.get(k) === ab && cached.children.length === kids.length && kids.every((c, i) => c === cached.children[i])) {
      nextCache.set(k, cached); nextAssembledOf.set(k, ab);
      return cached; // REUSE — no allocation
    }
    allocs++;
    const node = Object.freeze({ kind: "block", id: ab.id, blockType: ab.blockType, inline: ab.inline, children: kids }) as import("./tree.js").BlockNode;
    nextCache.set(k, node); nextAssembledOf.set(k, ab);
    return node;
  };
  const children = roots.map(buildNode);
  nodeCache = nextCache; nodeAssembledOf = nextAssembledOf; lastForestNodeAllocs = allocs;
  return { kind: "root", children };
};
```
(Import `BlockNode` properly at the top rather than inline `import(...)` if the file already imports from
`./tree.js`; use whichever matches the file's style.)

- [ ] **Step 3: Redirect `fullRecompute` to return the parent map only** (drop its tree build; the caller
  builds via the memoizer). Change its return to `{ correctedParent, anyCycle }` (remove `tree`), delete
  its `buildForestFromCorrectedParents` call. Each caller then does
  `tree = buildForestIncremental(assembled, full.correctedParent)`.

- [ ] **Step 4: Redirect the 3 call sites** in `project()`:
  - Fast path (~line 581): `tree = buildForestIncremental(assembled, correctedParentCache);`
  - `removed` fallback + cycle-valve branches: `const full = fullRecompute(assembled, byId); tree = buildForestIncremental(assembled, full.correctedParent); correctedParentCache = full.correctedParent; forestRecomputeCount = assembled.length; hadCycle = full.anyCycle;`
  - Local-patch branch (~line 640): `tree = buildForestIncremental(assembled, nextCorrectedParent);`
  Remove the now-unused `buildForestFromCorrectedParents` import if nothing else uses it in projector.ts.

- [ ] **Step 5: Gate green (memoizer correctness).** `pnpm -s test packages/fuzz/src/projection-differential.test.ts` and `pnpm -s test packages/projection` → GREEN (bit-identical to oracle). Add the test-only `forestNodeAllocs: () => lastForestNodeAllocs` to the returned `Projector`.

- [ ] **Step 6: Targeted forest regressions** (each deep-equals pure `project` after the op, PLUS the
  structural assertion). Add to `projection-incremental.test.ts`:
  - **Cycle formation** (indent A→B, B→A) — deep-equal to pure; no stale pre-cycle subtree reused.
  - **Cycle break** (form the cycle, then redirect one parent to open it) — the formerly-promoted OUTSIDE
    block returns to its correct parent; deep-equal to pure. (The M2 Critical — a stale reused node would
    keep it promoted.)
  - **Deep re-parent identity ripple** — reparent a nested block; assert every ancestor up to root is a
    NEW node (`!==` its previous identity) while an untouched sibling subtree's root stays `===`.
  - **Orphaned-parent** — tombstone a parent marker; orphan reparents per pure; its node rebuilt.
  - **Inline-only change reuses structure** — text edit under a deep block; assert `forestNodeAllocs()` ≤
    (1 + depth), untouched sibling subtree roots `===` across the keystroke.

- [ ] **Step 7: Non-vacuity proof (throwaway).** Temporarily force node REUSE on a changed block (skip
  the `nodeAssembledOf===`/children check, always return cached when present) and confirm the differential
  goes RED. Restore; do NOT commit. Record the RED output in the report.

- [ ] **Step 8: Re-profile.** `ATTRIB_N2=200000 ATTRIB_ITERS2=300 ATTRIB_ITERS1=500 pnpm bench:attrib`
  (FOREGROUND, long timeout, no Monitor/background). Record pass4 before (~379µs @100k / ~813µs @200k)
  vs after; confirm `forestNodeAllocs` ≤ dirty+depth on text edits. If it exceeds the foreground cap, note
  it and the controller re-runs.

- [ ] **Step 9: Verify + commit.** `pnpm -s typecheck && pnpm -s test` green.
```bash
git add packages/projection/src/projector.ts packages/projection/src/projection-incremental.test.ts
git commit -m "feat(projection): pass-4 forest structural sharing — memoized BlockNode reuse, O(dirty) allocation"
```

## Self-Review notes
- **Spec coverage:** memoizer with the exact reuse condition (Step 2); valve untouched — only tree
  construction redirected (Steps 3–4); oracle untouched; cycle-break + ripple + orphan + inline-reuse
  regressions (Step 6); non-vacuity (Step 7). All present.
- **Type consistency:** `nodeCache: Map<string, BlockNode>`; `buildForestIncremental(assembled,
  correctedParent): ProjTree`; `fullRecompute` returns `{correctedParent, anyCycle}` (no `tree`);
  `forestNodeAllocs()` added to `Projector`.
- **Residual disclosed:** `childrenOf`/`roots` build + memoized traversal are O(blocks)-cheap; route-B
  (fully-incremental) deferred.
