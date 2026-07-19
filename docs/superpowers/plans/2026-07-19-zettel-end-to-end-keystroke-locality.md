# Zettel — End-to-End Keystroke Locality — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a whole keystroke (`applySplice` + `project`) O(log n + change), not O(n), so end-to-end latency meets p95 < 2 ms @100k / < 8 ms @1M including front-of-doc edits.

**Architecture:** Four pieces, sequenced. (1) Rewrite `sumTree.applySplice` from rebuild-first to a persistent **path-copy** B+tree — structural sharing gives stable leaf identity by construction, with **local seam re-canonicalization** preserving ADR 007's "boundaries unobservable" invariant. (2) `RunStore.replaceRun` so island/path ops stop collapsing the outer store to `arrayStore`. (3) Incremental forest assembly with a pinned cycle-safe valve. (4) Position-indexed marks (by stable `startId` document order) so mark resolution is O(log + overlap). Every piece is bit-identical to the `arrayStore` oracle / fresh `project` under the differential harness — the permanent gate.

**Tech Stack:** TypeScript strict (`noUncheckedIndexedAccess`, `verbatimModuleSyntax`), pnpm monorepo, vitest, fast-check. No classes — factory functions + frozen data. ESM: `@zettel/*` imports no extension, `.js` intra-package.

## Global Constraints

- **No classes.** Factory functions + `Object.freeze`d data.
- **`arrayStore` is the untouched O(n) oracle** — never modified; the differential harness compares every `sumTree` change against it bit-for-bit.
- **`project(doc)` / `attributesAt` remain pure oracles**, signatures unchanged.
- **Immutability is a hard contract:** a path-copy edit returns a NEW store; it MUST NOT mutate any node the previous version shares. Guarded by the immutability property (Task 1).
- **ADR 006 tombstones**, **ADR 005 corrections/cycle→root**, **ADR 007 boundaries-unobservable** all still hold and are re-verified.
- `Doc.store` stays polymorphic (`RunStore`). Fuzz `numRuns` env-overridable; default suite fast.

---

## File Structure

- `packages/model/src/sumtree.ts` — **MODIFY (Tasks 2–4).** Path-copy `applySplice` (descend/copy-path/share), split/merge with stable ids, local seam re-canonicalization. Replaces rebuild-first `buildTree`-on-every-edit.
- `packages/model/src/store.ts` — **MODIFY (Task 5).** Add `replaceRun` to `RunStore`.
- `packages/model/src/array-store.ts` — **MODIFY (Task 5).** `replaceRun` (map over runs).
- `packages/model/src/ops.ts` — **MODIFY (Task 6).** Path/island branches call `store.replaceRun`, not `arrayStore(...)`.
- `packages/projection/src/projector.ts` — **MODIFY (Tasks 7, 8).** Incremental forest cache + valve; position-indexed mark resolution.
- `packages/projection/src/mark-index.ts` — **MODIFY (Task 8).** Position-indexed (startId doc-order) structure; pure `buildMarkIndex` stays the oracle.
- `packages/fuzz/src/differential.test.ts` — **MODIFY (Tasks 1–5).** Seam/range/replaceRun generator shapes; immutability property.
- `packages/fuzz/src/projection-differential.test.ts` — **MODIFY (Tasks 1, 7).** Cycle/orphan regressions; front-edit bounded-dirty; block-level identity.
- `packages/fuzz/src/bench/*` — **MODIFY (Task 9).** End-to-end (`applySplice + project`) + alloc/GC + cheap-history-uses-old-versions.
- `docs/decisions/007-sumtree-fanout-and-chunk-ids.md` — **MODIFY (Task 4).** Restate boundaries-unobservable for path-copy.
- `docs/e2e-locality-verdict.md` — **CREATE (Task 9).**

---

## Task 1: RED acceptance tests + immutability property + hard-shape generators

**Files:** Modify `packages/fuzz/src/differential.test.ts`, `packages/fuzz/src/projection-differential.test.ts`.

**Interfaces:** Consumes `sumTree`, `arrayStore`, `projector`, `project`, `makeDoc`, the existing generators. Produces the gates the rest of the milestone turns green.

- [ ] **Step 1: Front-edit bounded-dirty test (RED now).** In `projection-differential.test.ts`, on a multi-chunk `sumTree` doc (>2000 positions), project once, `insert@0`, project again, assert `p.recomputes() <= 3`.

```ts
test("RED-until-path-copy: insert@0 dirties <= 3 chunks (structural leaf identity)", () => {
  const p = projector();
  let d = makeDoc(alternatingBlocks(220, 20), sumTree); // >2000 positions, many leaves
  p.project(d);
  d = applyOp(d, spliceAt(d, 0, 0, [text(pid("z", 0), "Z")]));
  p.project(d);
  expect(p.recomputes()).toBeLessThanOrEqual(3); // FAILS today (positional matching → all chunks)
});
```

- [ ] **Step 2: Run — expect FAIL** (recomputes ≈ full chunk count). Run: `pnpm -s test packages/fuzz/src/projection-differential.test.ts -t "insert@0 dirties"`. Mark it `test.fails(...)` OR skip-with-comment so the suite is green until Task 4 flips it — **but leave the assertion exact** so Task 4 removes the marker and it must pass. (Preferred: `test.fails` so CI proves it's still red until fixed.)

- [ ] **Step 3: Immutability property (green now, gates Tasks 2–4).** In `differential.test.ts`: snapshot `materialize`+`stableStringify(project)` of a `sumTree` doc at a mid-sequence version k, apply N more random ops, re-verify the SNAPSHOT still materializes/projects identically (no later edit mutated a shared node).

```ts
test("immutability: a retained old version is never mutated by later edits", () => {
  fc.assert(fc.property(arbBigBaseRuns, arbBigSpecs.filter((s) => s.length >= 4), (base, specs) => {
    const k = Math.floor(specs.length / 2);
    let d = makeDoc(base, sumTree);
    let plan = makeDoc(base, arrayStore); // op-generation oracle, never under test
    let kept: Doc | null = null;
    let keptSnap: { m: string; t: string } | null = null;
    specs.forEach((spec, i) => {
      const op = specToOp(plan, spec, i);
      plan = applyOp(plan, op);
      d = applyOp(d, op);
      if (i === k) { kept = d; keptSnap = { m: materialize(d), t: stableStringify(project(d)) }; }
    });
    // After ALL later edits, the captured version-k Doc must still project/materialize as it did at k.
    if (kept && keptSnap) {
      expect(materialize(kept)).toBe(keptSnap.m);
      expect(stableStringify(project(kept))).toBe(keptSnap.t);
    }
  }), { numRuns: 200 });
});
```
It PASSES today, trivially, because rebuild-first shares nothing; it must STAY green when path-copy introduces sharing — a later edit mutating a node the version-k doc shares would flip it red.

- [ ] **Step 4: Add hard-shape splice generators** to `differential.test.ts`'s corpus (used by Tasks 2–4). Add named `SpliceSpec` shapes so the harness exercises seam/range cases, not just interior edits: `insert-at-leaf-end`, `insert-at-leaf-start`, `delete-to-boundary`, `delete-across-leaves` (multi-leaf range), `delete-spanning-≥3-leaves`, `insert-causing-split`, `delete-causing-merge`. Derive leaf boundaries from `[...d.store.chunks()]` live offsets so the shapes actually land on/across seams. Keep the existing random shapes too.

- [ ] **Step 5: Cycle/orphan forest regressions (RED-ready for Task 7)** in `projection-differential.test.ts`: a `cycle-forming indent` (A→B then B→A on markers in an UNEDITED chunk) and an `orphan-chain` change; assert incremental == fresh. Also assert the corpus's `arbOpSpec` actually generates some cycle-closing `indent`s (log a count over a fixed seed). These pass today (full forest rebuild); they gate Task 7's incremental valve.

- [ ] **Step 6: Run the suite — green** (front-edit test is `test.fails`, others pass). Commit.

```bash
git add packages/fuzz/src/differential.test.ts packages/fuzz/src/projection-differential.test.ts
git commit -m "test(fuzz): RED front-edit bounded-dirty + immutability property + seam/range/cycle generator shapes"
```

---

## Task 2: Path-copy applySplice — single-leaf edits + local seam re-canonicalization

**Files:** Modify `packages/model/src/sumtree.ts`.

**Interfaces:** `applySplice(deleteIds, after, content): RunStore` — unchanged signature; internals become path-copy for the single-leaf case (no split/merge yet — Task 3/4). Consumes the existing node types (`Leaf`/`Internal`), `spliceRuns` (for the local run edit within a leaf), `foldRuns`/`foldNodes` summaries.

- [ ] **Step 1: Locate the target leaf + copy the path.** Implement descent: from root, use summaries to find the leaf containing the edit point (`after` id / delete range start); copy root→leaf path (new node objects along the path), share all sibling subtrees by reference. Apply the run edit **within the leaf's runs** via `spliceRuns(leafRuns, deleteIds∩leaf, after, content)`. Recompute summaries up the copied path only.

- [ ] **Step 2: Local seam re-canonicalization (the correctness crux).** After editing the leaf, re-canonicalize its runs against the immediate previous/next leaves' boundary runs: merge adjacent same-kind same-attrs text runs across the seam, drop zero-length runs — restoring the canonical form `arrayStore` (globally recompressed) has. Confine changes to the ≤3 leaves at the seam (copy those too). Identity: the edited/merged leaves get bumped versions; ids preserved (single-leaf case, no split).

- [ ] **Step 3: Assign versions/ids by structural sharing.** The edited leaf keeps its `ChunkId`, `version+1`; every shared (untouched) leaf keeps its exact node → id AND version. Rebuild `idIndex`/`leafStart` incrementally (or lazily) — only the copied path's leaves changed. (For this task, recomputing the two secondary indexes over the new leaf set is acceptable if O(leaves); optimize in a later pass only if the bench demands.)

- [ ] **Step 4: Gate — differential green on interior + seam shapes.** Run the differential harness (with Task 1's seam shapes, EXCLUDING split/merge-causing shapes for now — guard those generators off until Task 3/4, or let them fall back to the old rebuild path if you keep it temporarily). Assert bit-identical to `arrayStore`. Run: `pnpm -s test packages/fuzz/src/differential.test.ts`. Also the immutability property (Task 1) must stay green — proving your path-copy didn't mutate shared nodes.

- [ ] **Step 5: Typecheck + commit.** `pnpm -s typecheck`.

```bash
git add packages/model/src/sumtree.ts
git commit -m "perf(model): path-copy applySplice for single-leaf edits + local seam re-canonicalization"
```

---

## Task 3: Leaf split + stable ids + cross-boundary seam re-canonicalization

**Files:** Modify `packages/model/src/sumtree.ts`.

- [ ] **Step 1: Split on overflow.** When an edited leaf exceeds `LEAF_TARGET`, split it: **left half keeps the id + bumped version; right half gets a fresh `ChunkId` (from the store's monotonic counter, never reissued)**. Copy the parent path to insert the new right leaf; if the parent overflows `FANOUT`, split it too (propagate up, path-copy each level). Recompute summaries up the copied path.

- [ ] **Step 2: Seam re-canonicalization interacts with split** — re-canonicalize BEFORE deciding the split boundary (merge cross-seam runs first, then split at LEAF_TARGET). Confirm a run never straddles the split point in a way that reissues an id.

- [ ] **Step 3: Gate.** Enable the `insert-causing-split` and `insert-at-leaf-end` generator shapes; differential green (bit-identical to arrayStore) + immutability green. Add a direct unit test: fill a leaf to LEAF_TARGET, insert one more, assert (a) materialize correct, (b) the un-split downstream leaves kept their ids+versions (only the split leaf + new right leaf changed).

- [ ] **Step 4: Commit.**

```bash
git add packages/model/src/sumtree.ts
git commit -m "perf(model): path-copy leaf split with stable ids (left keeps id, right fresh) + seam re-canon"
```

---

## Task 4: Leaf merge/rebalance + multi-leaf range delete; front-edit test GREEN; ADR 007 restatement

**Files:** Modify `packages/model/src/sumtree.ts`, `docs/decisions/007-sumtree-fanout-and-chunk-ids.md`, un-`test.fails` in `projection-differential.test.ts`.

- [ ] **Step 1: Underflow → merge.** When a delete drops a leaf below the merge threshold, merge with a sibling: **survivor keeps its id (bumped version); the absorbed leaf's id retires** (never reissued). Propagate underflow up the path-copied internal nodes (merge/rebalance children, FANOUT invariant). Range delete spanning multiple leaves: remove whole interior leaves (their ids retire), path-copy the boundary leaves, re-canonicalize the two surviving seam leaves. **ids of untouched leaves outside the range are preserved.**

- [ ] **Step 2: Gate — all splice shapes.** Enable ALL Task 1 generator shapes (delete-across-leaves, delete-spanning-≥3-leaves, delete-causing-merge). Differential green bit-identical to arrayStore + immutability green. This is the full path-copy correctness gate.

- [ ] **Step 3: Front-edit bounded-dirty test GREEN.** Remove the `test.fails` marker from Task 1's `insert@0 dirties <= 3 chunks` test; it must now PASS (a front-insert path-copies only the first leaf + its ancestors; downstream leaves shared → same id+version → not dirty). Also add a `delete@0` variant. Run: `pnpm -s test packages/fuzz/src/projection-differential.test.ts`.

- [ ] **Step 4: ADR 007 restatement.** Rewrite the "leaf boundaries are unobservable" argument for path-copy: the invariant (canonical run sequence), the mechanism (local seam re-canonicalization, not global recompress), the split/merge id policy (left-keeps/right-fresh, survivor-keeps, ids never reissued), and why identity is structural (shared node ⇒ shared id+version). Note the rebuild-first version is retired.

- [ ] **Step 5: Full suite + typecheck + commit.** `pnpm -s test && pnpm -s typecheck`.

```bash
git add packages/model/src/sumtree.ts docs/decisions/007-sumtree-fanout-and-chunk-ids.md packages/fuzz/src/projection-differential.test.ts
git commit -m "perf(model): path-copy leaf merge/rebalance + range delete; front-edit bounded-dirty GREEN; ADR 007 restated"
```

---

## Task 5: `RunStore.replaceRun` on both backends

**Files:** Modify `packages/model/src/store.ts`, `packages/model/src/array-store.ts`, `packages/model/src/sumtree.ts`; `packages/fuzz/src/differential.test.ts`.

**Interfaces:** Produces `replaceRun(id: PositionId, newRun: Run): RunStore` on `RunStore` — replaces the run whose identity is `id` in place (same position), path-copying only the leaf holding it. Precondition: `newRun` occupies the same position id(s) as the replaced run (an island/inline-object run: one position). Throws if `id` not found or `newRun` changes the position count.

- [ ] **Step 1: Interface + arrayStore.** Add `replaceRun` to `RunStore`. `arrayStore`: map over runs, replace the matching run, bump version. Failing test first (both backends): replace an island run's props, assert `[...store.runs()]` reflects it, other runs unchanged, version bumped.

```ts
test.each([arrayStore, sumTree])("replaceRun swaps one run in place, preserves the rest (%#)", (mk) => {
  const isl = /* an island run at pid("i",0) */;
  const s = mk([text(pid("a",0),"ab"), isl, text(pid("a",3),"cd")]);
  const s2 = s.replaceRun(pid("i",0), /* updated island run, same id */);
  expect([...s2.runs()].find(r => r.kind==="island")).toEqual(/* updated */);
  expect(s2.liveLength()).toBe(s.liveLength()); // position count unchanged
});
```

- [ ] **Step 2: sumTree.replaceRun** — descend to the leaf holding `id`, path-copy that leaf (replace the run, bump version), share the rest. Only that leaf's chunk changes.

- [ ] **Step 3: Differential coverage.** Add a `replaceRun` op shape to `differential.test.ts` (replace an island/inline-object run's props) so both backends are asserted bit-identical under it. Immutability green.

- [ ] **Step 4: Commit.**

```bash
git add packages/model/src/store.ts packages/model/src/array-store.ts packages/model/src/sumtree.ts packages/fuzz/src/differential.test.ts
git commit -m "feat(model): RunStore.replaceRun (in-place, path-copy the holding leaf) on both backends"
```

---

## Task 6: ops.ts island/path ops use `replaceRun` (kill the §5 collapse)

**Files:** Modify `packages/model/src/ops.ts`; test in `packages/model/src/ops.test.ts`.

- [ ] **Step 1: Failing test.** A `sumTree`-backed outer doc containing an island; apply an in-slot (path-scoped) op; assert the outer store still has **>1 chunk** (not collapsed to one `arrayStore` chunk) and only the island's chunk version bumped.

```ts
test("in-slot edit keeps the outer sumTree store multi-chunk (no collapse)", () => {
  let d = /* sumTree outer doc, >200 positions, with an island at a known id */;
  const before = [...d.store.chunks()].length;
  d = applyOp(d, /* path-scoped splice into the island's slot */);
  expect([...d.store.chunks()].length).toBe(before); // was: collapses to 1
});
```

- [ ] **Step 2: Fix.** In `applyOp`'s path branch (and island branch): compute the updated island run (as today, via the recursive `applyOp` on the slot), then `return { store: doc.store.replaceRun(islandId, updatedIslandRun), markOps: doc.markOps }` — instead of `arrayStore([...runs], nextVersion(doc))`. Keep `nextVersion`/monotonicity via `replaceRun`'s version bump.

- [ ] **Step 3: Gate.** The differential's path/island op shapes stay green (bit-identical); the new test passes; full suite green. Commit.

```bash
git add packages/model/src/ops.ts packages/model/src/ops.test.ts
git commit -m "fix(model): island/path ops use replaceRun — outer store stays sumTree, no collapse (M2 verdict §5)"
```

---

## Task 7: Incremental forest assembly + pinned cycle-safe valve

**Files:** Modify `packages/projection/src/projector.ts`; `packages/fuzz/src/projection-differential.test.ts`.

**Interfaces:** `project`/`recomputes`/`blockRecomputes` unchanged; add `forestRecomputes()` (blocks whose corrected-parent/node was recomputed) for the test.

- [ ] **Step 1: Cache corrected-parent + nodes.** Across calls, cache the `blockId → correctedParent` map and block nodes. On a pass: if the op delta contains NO `indent`/`turnInto` mark op (no parent/blockType change possible), take the **fast path** — patch only the dirty blocks' inline (Task 10 of M2 already does inline), reuse the cached corrected-parent map and tree structure. Else take the **valve**: recompute `resolveParent` over the predicted set (dirty blocks + their direct children), then **verify no block OUTSIDE the predicted set has a changed corrected parent** — if any does (cycle/orphan ripple, ADR 005), fall back to a full `buildForest` this pass.

- [ ] **Step 2: Cycle/orphan regressions GREEN (from Task 1).** The cycle-forming indent + orphan-chain tests must match fresh `project` — via the valve's full-rebuild fallback (correct, if not yet minimal). Assert.

- [ ] **Step 3: Block-forest identity.** A plain text edit ⇒ `forestRecomputes()` is 0 (no parent recompute, tree reused). Add the assertion.

- [ ] **Step 4: Gate + commit.** Differential green; identity/bounded assertions green.

```bash
git add packages/projection/src/projector.ts packages/fuzz/src/projection-differential.test.ts
git commit -m "perf(projection): incremental forest assembly + cycle-safe valve (full rebuild on out-of-set corrected-parent)"
```

---

## Task 8: Position-indexed mark structure

**Files:** Modify `packages/projection/src/mark-index.ts`, `packages/projection/src/projector.ts`; `packages/projection/src/mark-index.test.ts`.

**Interfaces:** A stateful mark structure indexing marks by `startId` document order (compared via `store.offsetOf` — O(log n) per compare, NOT a linear run-walk). `overlap(chunkLo, chunkHi)` returns marks intersecting the chunk via binary search on the stable order; resolution to live offsets only for those. `attrsAt(offset)` still == `attributesAt` (the oracle).

- [ ] **Step 1: Build the structure.** Marks held sorted by `offsetOf(startId)` (full-space document order, stable under splices — inserts add ids without reordering existing ones). A new mark inserts by binary search (O(log marks · log n)). No re-sort on splice. `overlap(C)` = binary-search the marks whose `[startId,endId)` intersects `[Clo,Chi)` in document order; resolve those to live offsets on demand.

- [ ] **Step 2: Property test (the oracle).** Extend `mark-index.test.ts`: drive the position-indexed structure through random splices + add/remove marks; assert `attrsAt(o) === attributesAt(doc, o)` for all o after each step (numRuns ≥300), INCLUDING deletes/tombstoned startIds (full-space order for the boundary test, live-space for resolution — spec open question).

- [ ] **Step 3: Wire into the projector**, replacing the M2 incremental-index re-resolve-past-lower-bound with overlap-scoped resolution for dirty chunks. Differential green.

- [ ] **Step 4: Commit.**

```bash
git add packages/projection/src/mark-index.ts packages/projection/src/projector.ts packages/projection/src/mark-index.test.ts
git commit -m "perf(projection): position-indexed marks (stable startId doc-order via offsetOf) — O(log+overlap) resolution"
```

---

## Task 9: End-to-end bench + cheap-history + verdict

**Files:** Modify/extend `packages/fuzz/src/bench/*`; create `docs/e2e-locality-verdict.md`; root `package.json`.

- [ ] **Step 1: End-to-end bench.** Measure **`applySplice + project` per keystroke** (the WHOLE keystroke, not project alone) on a `sumTree` doc at 100k and 1M, mixed op stream **including front-of-doc edits** (2% front, small mark-toggle ranges + occasional wide). Record p50/p95/p99 split into edit-phase vs project-phase. **[Finding 6] Record allocation + GC:** bytes/nodes allocated per edit + GC time (`--expose-gc`, `gc()` before/after windows, `process.memoryUsage`), reported next to the latency percentiles.

- [ ] **Step 2: Cheap-history bench that USES old versions.** Retain N (e.g. 1000) intermediate store versions of a 100k doc; measure retained memory (expect O(N log n), not O(N·n)); then **project/materialize a sample of the OLD versions** and assert they're still correct (ties to the immutability property). Record memory + the per-version cost.

- [ ] **Step 3: Run + write `docs/e2e-locality-verdict.md`** (following the M2 verdict template — honest-miss framing): the end-to-end p50/p95/p99 @100k & 1M vs the bar, edit-vs-project split, alloc/GC, the front-edit case (now bounded), cheap-history O(N log n) result, and an HONEST verdict — does the whole keystroke meet p95 < 2 ms @100k / < 8 ms @1M? Flag any residual miss with its cause. Name the oracles + the differential + immutability gates.

- [ ] **Step 4: Full 100k fuzz green** (`ZETTEL_EXHAUSTIVE=1`) + typecheck. Record in the verdict.

- [ ] **Step 5: Commit.**

```bash
git add packages/fuzz/src/bench docs/e2e-locality-verdict.md package.json
git commit -m "bench: end-to-end keystroke latency + cheap-history (O(N log n), uses old versions) + verdict"
```

---

## Slice exit check

- [ ] `pnpm test` green (differential bit-identical arrayStore↔sumTree incl. seam/range/replaceRun shapes; immutability property; projection differential; cycle/orphan regressions) + `pnpm typecheck` clean.
- [ ] Front-edit bounded-dirty (`insert@0`/`delete@0` ⇒ ≤3 chunks) GREEN.
- [ ] End-to-end bench records p50/p95/p99 @100k & 1M + alloc/GC + edit/project split in `docs/e2e-locality-verdict.md`, with an honest pass/miss verdict against p95 < 2 ms @100k / < 8 ms @1M.
- [ ] Cheap-history O(N log n) measured AND old versions verified correct.
- [ ] ADR 007 restated for path-copy (boundaries-unobservable via local seam re-canon).
- [ ] `arrayStore` untouched as oracle; `Doc.store` polymorphic; no classes.

## Known limitations (log, out of scope)

- Per-cell incremental island projection (this milestone fixes only the outer-store collapse).
- Incremental secondary-index (`idIndex`/`leafStart`) rebuild if it shows up in the bench (Task 2 allows O(leaves) rebuild first).
- Undo/redo (next slice, on this milestone's cheap history). M3 UI. WASM/CRDT backend.
