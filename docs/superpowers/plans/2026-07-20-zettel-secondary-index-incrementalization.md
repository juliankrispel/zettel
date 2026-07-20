# Zettel — Secondary-Index Incrementalization — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Make the sum-tree's secondary `idIndex` incremental + structurally shared (persistent HAMT), so a keystroke is O(log n + edit) and retained history is cheap — reaching the end-to-end bar the e2e-locality verdict missed.

**Architecture:** `idIndex` (id→leaf, O(atoms), the dominant cost) becomes a persistent HAMT: a path-copy edit updates only the changed leaves' entries and shares the rest across versions. The `leaf→offset` maps stay flat per-edit (B-lite — O(leaves), sub-ms, ~KB/version). Everything past the first re-bench (pairing 2, mark-insert, changed-chunk signal, route-B) is built **only as the profile earns it**.

**Tech Stack:** TS strict (`noUncheckedIndexedAccess`, `verbatimModuleSyntax`), pnpm, vitest, fast-check. **No classes** — factory + frozen data, no deps. ESM: `@zettel/*` no extension, `.js` intra-package.

## Global Constraints

- **No classes; no dependencies.** The HAMT is hand-rolled (factory + `Object.freeze`d nodes).
- **`arrayStore` is the untouched O(n) oracle.** Differential bit-identity gates every change.
- **Immutability is a hard contract:** a path-copy edit / HAMT update MUST NOT mutate any node a prior version shares.
- **`Doc.store` polymorphic; `project`/`attributesAt` pure oracles**, signatures unchanged.
- **Exit bar (numbers):** end-to-end p95 **< 2 ms @100k, < 8 ms @1M**; cheap history **≤ ~1 MiB/version @1M**, total budget for **256 versions ≤ ~256 MiB** over the shared base. The verdict reports asymptotics; the bar is the byte number.

## Current shape (what you're changing)

`packages/model/src/sumtree.ts`: `interface Built` carries `idIndex: ReadonlyMap<string, Leaf>` +
`leafStart`/`leafFullStart`/`leafIndex` (all `ReadonlyMap`) + `nextCounter`. `indexLeaves(leaves)`
rebuilds all four O(atoms+leaves). `offsetOf(idIndex, leafStart, id)` and `isDeleted(idIndex, id)` +
the path-copy fast paths (`tryFastSplice`/`tryFastRangeDelete`/`replaceRunInTree`/`resolveTargetLeaf`)
all read `idIndex.get(idKey(...))`. **This plan swaps `idIndex` from `Map` to a persistent HAMT and
makes its update incremental; the leaf-maps stay flat (B-lite).**

---

## File Structure

- `packages/model/src/id-hamt.ts` — **CREATE (Task 2).** The persistent HAMT (id→leaf): `get`/`set`/`remove`/`build`, structural sharing, frozen nodes.
- `packages/model/src/id-hamt.test.ts` — **CREATE (Task 2).**
- `packages/model/src/sumtree.ts` — **MODIFY (Task 3).** `idIndex` → HAMT; incremental update per edit; read-site swaps. Leaf-maps stay flat.
- `packages/fuzz/src/differential.test.ts` — **MODIFY (Task 1, 2).** Immutability property extended to id-space reads; broken-in-place-HAMT non-vacuity proof.
- `packages/fuzz/src/bench/projection-bench.ts` — **MODIFY (Task 4, 9).** Re-bench end-to-end + cheap-history + alloc/GC.
- `docs/secondary-index-verdict.md` — **CREATE (Task 9).**
- (conditional) `packages/model/src/store.ts`, `sumtree.ts`, `array-store.ts`, `packages/projection/src/projector.ts` — **Task 8 (Piece D).**
- (conditional) `packages/projection/src/mark-index.ts` — **Task 7 (Piece C).**

---

## Task 1: Extend the immutability property to ID-SPACE reads (the gate)

**Files:** Modify `packages/fuzz/src/differential.test.ts`.

**Why first:** the current immutability property snapshots only `project()`/`materialize`, which never
read `idIndex`. A mutated shared HAMT node (Task 3) would corrupt `offsetOf`/`isDeleted` on old versions
INVISIBLY. This gate must SEE id-space before the HAMT lands — it passes today (flat `idIndex`) and
becomes the net that catches a broken HAMT.

- [ ] **Step 1: Extend the property.** In the existing "immutability: a retained old version is never
  mutated by later edits" test, when snapshotting the version-k `Doc`, ALSO snapshot `offsetOf(id)` and
  `isDeleted(id)` for a SAMPLE of ids: **live** ids (from the current runs), **tombstoned** ids (from a
  prior delete's ids — track them), and **cross-agent** ids (ids from different agents). After the later
  edits, re-verify the captured doc's `offsetOf`/`isDeleted` for those ids match the snapshot.

```ts
// alongside the existing materialize/project snapshot at version k:
const sampleIds: PositionId[] = /* pick ~8: live from runs, tombstoned from earlier deletes, cross-agent */;
const idSnap = sampleIds.map((id) => ({ id, off: kept.store.offsetOf(id), del: kept.store.isDeleted(id) }));
// ...after N more edits on a separate reference...
for (const s of idSnap) {
  expect(kept.store.offsetOf(s.id)).toBe(s.off);   // old version's id-space unchanged
  expect(kept.store.isDeleted(s.id)).toBe(s.del);
}
```

- [ ] **Step 2: Run — expect GREEN** (flat idIndex is already immutable). `pnpm -s test packages/fuzz/src/differential.test.ts`. This confirms the extended gate passes on the current code (so a Task-3 regression is attributable to the HAMT).

- [ ] **Step 3: Commit.**

```bash
git add packages/fuzz/src/differential.test.ts
git commit -m "test(fuzz): immutability property also verifies offsetOf/isDeleted on retained versions (id-space gate for the HAMT)"
```

---

## Task 2: Persistent HAMT (pairing 1: per-atom, string-hashed) + broken-backend proof

**Files:** Create `packages/model/src/id-hamt.ts`, `packages/model/src/id-hamt.test.ts`; modify `packages/fuzz/src/differential.test.ts`.

**Interfaces:**
```ts
// id-hamt.ts — immutable HAMT keyed by string (idKey "agent:counter"), value V.
export interface IdMap<V> { get(key: string): V | undefined; set(key: string, v: V): IdMap<V>; }
export const emptyIdMap: <V>() => IdMap<V>;
export const idMapFromEntries: <V>(entries: Iterable<[string, V]>) => IdMap<V>;
```
Standard HAMT: 32-way branching (matches tree FANOUT), 5-bit chunks of a string hash, frozen bitmap
nodes, path-copy on `set` (share untouched subtrees by reference). No classes.

- [ ] **Step 1: Failing unit tests.** get/set round-trip; `set` returns a NEW map with the old unchanged
  (immutability); structural sharing — after `set` on a large map, unrelated subtrees are the SAME
  object (reference-equality); hash collisions handled; 10k-key property test vs a plain `Map` oracle.

```ts
test("idMap: set is persistent — old map unchanged, unrelated subtrees shared", () => {
  const a = idMapFromEntries([...Array(1000)].map((_, i) => [`ag:${i}`, i] as [string, number]));
  const b = a.set("ag:500", 999);
  expect(a.get("ag:500")).toBe(500);   // old unchanged
  expect(b.get("ag:500")).toBe(999);   // new updated
  expect(b.get("ag:0")).toBe(0);       // untouched entries preserved
});
```

- [ ] **Step 2: Run — FAIL.** `pnpm -s test packages/model/src/id-hamt.test.ts`

- [ ] **Step 3: Implement `id-hamt.ts`** — 32-way bitmap-indexed nodes, string hash (e.g. FNV-1a of the
  key), `set` path-copies root→leaf sharing siblings, collision leaves as sorted entry lists. All nodes
  `Object.freeze`d. Property test green vs `Map` oracle (numRuns ≥300).

- [ ] **Step 4: Broken-backend non-vacuity proof** in `differential.test.ts`: a deliberately
  **in-place-mutating** `IdMap` (its `set` mutates a shared node's array instead of copying) MUST make
  the extended immutability property (Task 1) FAIL when used as the store's idIndex. (You can prove this
  at the HAMT level directly: a broken `set` that mutates in place, wrapped so an old snapshot sees the
  mutation, must be caught — assert the old map's `get` changed, i.e. the property WOULD fire.) This
  proves the id-space gate genuinely bites, not just that the real HAMT happens to pass.

- [ ] **Step 5: Commit.**

```bash
git add packages/model/src/id-hamt.ts packages/model/src/id-hamt.test.ts packages/fuzz/src/differential.test.ts
git commit -m "feat(model): persistent HAMT (id-hamt.ts) — structural-sharing id map + broken-in-place-mutation proof"
```

---

## Task 3: Wire the HAMT as `idIndex` — incremental update, leaf-maps stay flat (B-lite)

**Files:** Modify `packages/model/src/sumtree.ts`.

**Interfaces:** `Built.idIndex` becomes `IdMap<Leaf>` (was `ReadonlyMap`). `offsetOf`/`isDeleted`/
`resolveTargetLeaf`/`replaceRunInTree` read `idIndex.get(idKey)` (same call shape). `leafStart`/
`leafFullStart`/`leafIndex` stay `ReadonlyMap` rebuilt flat per edit (B-lite).

- [ ] **Step 1: Build the HAMT in `buildTree`.** `indexLeaves` builds the leaf-maps flat AND the idIndex
  as an `IdMap<Leaf>` via `idMapFromEntries` (per-atom entries). Read sites swap `Map.get` → `IdMap.get`
  (identical shape). Run the full suite — differential + immutability (incl. Task 1's id-space) green
  with a fresh-built HAMT on every edit (not yet incremental — correctness first).

- [ ] **Step 2: Make the update INCREMENTAL.** On each path-copy edit (`tryFastSplice`/
  `tryFastRangeDelete`/`replaceRunInTree`), instead of rebuilding the HAMT from all leaves, start from
  the PREVIOUS version's HAMT and `set` only the entries for atoms in the CHANGED leaves (the leaves in
  `replacements`/new split leaves) to their new leaf refs; unchanged leaves' entries are shared. Thread
  the prev HAMT into the fast-path helpers. **The leaf-maps stay flat-rebuilt** (B-lite).
  - Subtlety: a split moves atoms from leaf L to L_left/L_right → set those atoms to the new leaf. A
    range delete gives affected leaves new versions (new leaf objects) → set their atoms to the new leaf.
    Atoms in unchanged (shared) leaves keep their entry (same leaf object) → untouched in the HAMT.
  - The rebuild-first fallback path rebuilds the HAMT fresh (O(n)) — fine, it's the narrow fallback.

- [ ] **Step 3: Gate.** `pnpm -s test packages/fuzz/src/differential.test.ts packages/model/` — differential
  bit-identical (offsetOf/isDeleted correct via the HAMT) + immutability (incl. id-space) green. The
  immutability property is now the real guard that incremental HAMT updates don't corrupt old versions.
  `pnpm -s typecheck` clean.

- [ ] **Step 4: Unit test — incremental HAMT shares.** After an interior edit on a multi-leaf doc, assert
  the new idIndex shares structure with the old (a sampled unchanged atom resolves through the SAME HAMT
  node path — or, pragmatically, that a retained old version's `offsetOf` still works and the edit
  touched only O(edit) entries). Commit.

```bash
git add packages/model/src/sumtree.ts
git commit -m "perf(model): idIndex is a persistent HAMT, updated incrementally per edit (leaf-maps stay flat / B-lite)"
```

---

## Task 4: Re-bench (end-to-end + cheap-history) — the decision checkpoint

**Files:** Modify `packages/fuzz/src/bench/projection-bench.ts` (mostly re-run; add per-version retention breakdown if missing).

- [ ] **Step 1: Run the end-to-end bench** (`pnpm bench:projection`, `--expose-gc`) at 100k + 1M: p50/p95/p99, edit-vs-project split, **allocation/GC per edit**, and the cheap-history section (**per-version retained bytes**, old-versions-verified). Paste REAL numbers.

- [ ] **Step 2: Record the decision** in the ledger + an interim note: does **pairing 1** (per-atom
  string-HAMT + B-lite) hit the bar — p95 < 2 ms @100k / < 8 ms @1M, **≤ ~1 MiB/version @1M**? Break out
  what remains (edit-phase idIndex now O(edit)? leaf-map retention under 1 MiB? project-phase mark-insert
  / dirty-detect still showing?).

- [ ] **Step 3: Commit the interim numbers** (no verdict yet).

```bash
git add packages/fuzz/src/bench/projection-bench.ts
git commit -m "bench(model): re-bench with HAMT idIndex (pairing 1) — the profile-decision checkpoint"
```

**DECISION GATE (controller reads Task 4's numbers):**
- If pairing 1 hits the full bar → skip Tasks 5–8, go to Task 9 (verdict).
- Retention > 1 MiB/version → Task 8 (route-B) OR compact leaf-maps.
- Edit-phase still O(n) / GC-heavy → **Task 5** (pairing 2: per-run radix).
- Project p95 blocks the bar → **Task 6/7** (mark-insert / changedSince) per which phase shows.

---

## Task 5 (CONDITIONAL — only if pairing 1 misses on latency/GC): pairing 2

**Files:** `packages/model/src/id-hamt.ts` (add a per-agent radix variant) or a new `id-radix.ts`; `sumtree.ts` (per-run entries + floor query).

- [ ] Build **pairing 2 — per-run entries + per-agent radix-on-counter + floor query**: `startId → leaf`
  (one entry per run), keyed by a per-agent radix trie on the dense counter (no hashing); resolve a
  mid-run id via a floor query (largest startId ≤ id within the agent, range-check). Same persistent
  sharing. Gate: differential + immutability (id-space) green.
- [ ] Re-bench; compare pairing 1 vs 2 on latency + alloc/GC at 1M; keep the winner. Off-diagonals
  (per-atom+radix, per-run+HAMT) only if BOTH pairings miss. Commit with the comparison.

---

## Task 6 (CONDITIONAL — only if the profile shows it): Piece C — mark-insert O(log)

**Files:** `packages/projection/src/mark-index.ts`.

- [ ] Only if Task 4's project-phase numbers show the position-indexed mark **insert** (O(marks) memmove)
  as a real cost: replace it with an O(log) insertion (balanced structure) or defer ordering to query
  time. Gate: `attrsAt == attributesAt` property + projection-differential green. Re-bench. Commit.

---

## Task 7 (CONDITIONAL — only if the O(chunks) dirty-detect blocks < 8 ms): Piece D — changedSince signal

**Files:** `packages/model/src/store.ts` (interface), `sumtree.ts`, `array-store.ts`, `packages/projection/src/projector.ts`; tests.

- [ ] **Store signal:** `store.changedSince(version): ChunkId[] | null`. Each edit records the leaves it
  touched in a changed-list living WITH its version; `changedSince(V)` walks versions back to V,
  **deduping chunk ids**, **capped at ~32 steps** → beyond the cap return `null`. `arrayStore` implements
  it trivially (single chunk). **`replaceRun`/island path feeds its changed-list — its own RED-first
  test.**
- [ ] **Projector:** consume `changedSince(prevVersion)`; if `null`, **fall back to the existing
  O(chunks) `chunkId→version` diff** (known-correct). Re-point the **bounded-dirty property at the
  signal, written RED first** (fails until wired). Gate: projection-differential + bounded-dirty green;
  the fallback path stays covered. Re-bench. Commit.

---

## Task 8 (CONDITIONAL — only if B-lite retention > 1 MiB/version): route-B

**Files:** `packages/model/src/sumtree.ts`, `id-hamt.ts`.

- [ ] Only if Task 4 shows leaf-map retention over the ≤1 MiB/version bar: store the root→leaf **route** in
  the HAMT value and compute leaf offset by descent, eliminating the per-version `leafStart`/etc.
  **Named caveat:** a **root split invalidates all routes** — recompute routes on a root split (rare;
  a real p99 event to report). Gate: differential + immutability + offsetOf correctness. Re-bench. Commit.

---

## Task 9: Final bench + verdict

**Files:** `packages/fuzz/src/bench/projection-bench.ts` (final run); create `docs/secondary-index-verdict.md`; root `package.json`.

- [ ] **Final end-to-end + cheap-history bench** with whatever pieces landed. Paste REAL numbers.
- [ ] **Write `docs/secondary-index-verdict.md`** (M2/e2e-verdict template — honest-miss framing): the
  before (e2e-locality verdict: edit O(n), 89% of O(N·n)) → after; p50/p95/p99 @100k & 1M vs the bar;
  per-version retention vs **≤ 1 MiB/version + 256-version budget**; alloc/GC; **report the asymptotics
  honestly** (B-lite is O(leaves)/version) even though the BAR is the byte number. State plainly whether
  the end-to-end bar is now MET; name any residual + its cause. Name the oracles + gates (differential,
  id-space immutability, broken-HAMT proof).
- [ ] Full 100k fuzz green + typecheck. Commit.

```bash
git add packages/fuzz/src/bench/projection-bench.ts docs/secondary-index-verdict.md package.json
git commit -m "bench+docs: secondary-index verdict — HAMT idIndex, end-to-end latency + cheap-history vs the bar"
```

---

## Slice exit check

- [ ] `pnpm test` green (differential bit-identical incl. HAMT idIndex; immutability property EXTENDED to id-space; broken-HAMT proof fails the gate) + `pnpm typecheck` clean.
- [ ] End-to-end bench p95 < 2 ms @100k / < 8 ms @1M **OR** a documented residual with a named cause.
- [ ] Cheap history **≤ ~1 MiB/version @1M**, 256-version budget met (verdict reports asymptotics honestly).
- [ ] Conditional pieces (pairing 2 / C / D / route-B) built ONLY as Task 4's profile earned them — each recorded with the number that earned it.
- [ ] `arrayStore` untouched oracle; `Doc.store` polymorphic; no classes; no new deps.

## Known limitations (log, out of scope)

- Tombstone compaction (ADR 006). Undo/redo (next slice, on this milestone's cheap history). M3 UI. Per-cell island incremental projection.
