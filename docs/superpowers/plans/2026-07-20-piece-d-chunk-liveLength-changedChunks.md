# Piece D: Chunk `liveLength` + `changedChunks` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use `- [ ]`.

**Goal:** Take the projector's O(chunks) baseline down: pass1 O(n)→O(chunks) via `Chunk.liveLength`;
splice-dirty O(chunks)→O(changed) via store `epoch()`+`changedChunks()`.

**Architecture:** Store exposes each chunk's `liveLength` (from the leaf summary) and a single-step
`changedChunks` delta (the ids `applySplice` already computes in `replacements`) + a monotonic `epoch`.
Projector reads `liveLength` in pass 1 and uses `changedChunks` for splice-dirty when the epoch is
contiguous (else the existing O(chunks) version-diff fallback). Realizes
[the Piece D spec](../specs/2026-07-20-piece-d-chunk-liveLength-changedChunks-design.md).

**Tech Stack:** TS strict, ESM, vitest + fast-check. No classes; no deps.

## Global Constraints
- No classes; no deps. Intra-package `.js`, `@zettel/*` no extension.
- `arrayStore` stays the trivial reference oracle — it gets `liveLength`/`epoch`/`changedChunks` too, kept minimal.
- The sumTree↔arrayStore **store differential** (all observables bit-identical) stays green. `changedChunks`
  is a HINT (backends differ in chunk granularity) — NOT bit-compared; validated by the projection
  differential + non-vacuity.
- The projector stays **bit-identical** to pure `project()`.
- `project()`/`attributesAt`/the corrected-parent valve/the mark index — untouched. TS strict + full suite green.

---

## Task 1: `Chunk.liveLength` (pass 1 O(n) → O(chunks))

**Files:** `packages/model/src/store.ts`, `array-store.ts`, `sumtree.ts`, `projector.ts`; a test in
`packages/fuzz/src/` (differential area) or `packages/model/src/sumtree.test.ts`.

- [ ] **Step 1: Add `liveLength` to `Chunk`** (`store.ts`):
```ts
export interface Chunk { readonly id: ChunkId; readonly version: number; readonly runs: readonly Run[]; readonly liveLength: number }
```
- [ ] **Step 2: sumTree** — its `chunks()` generator yields `liveLength` from the leaf summary (O(1)):
```ts
for (const leaf of leaves) yield { id: leaf.id, version: leaf.version, runs: leaf.runs, liveLength: leaf.summary.liveLen } satisfies Chunk;
```
- [ ] **Step 3: arrayStore** — its single `"root"` chunk carries the store's live length:
```ts
chunks: function* () { yield { id: "root", version, runs, liveLength: runs.reduce((n, r) => n + runLiveLength(r), 0) } satisfies Chunk; },
```
- [ ] **Step 4: Exactness test (RED-first).** For both backends, across the fuzz corpus (reuse the
  differential arbitraries), assert every `chunk.liveLength === sum(runLiveLength)` over that chunk's runs.
  Write it before wiring the projector; it pins the store contract independently.
- [ ] **Step 5: Projector uses it.** In pass 1: `const hi = lo + chunk.liveLength;`. Delete the
  `chunkLiveLength` helper (grep-confirm no other use).
- [ ] **Step 6: Gate.** `pnpm -s test packages/fuzz packages/model packages/projection` — store differential,
  liveLength exactness, projection differential all green; `pnpm -s typecheck` clean.
- [ ] **Step 7: Re-profile pass 1.** `ATTRIB_N2=1000000 ATTRIB_ITERS2=100 ATTRIB_ITERS1=500 pnpm bench:attrib`
  FOREGROUND, long timeout, no Monitor/background. Record pass1_chunklist before (2,487µs @1M) vs after
  (expect a large drop — O(n)→O(chunks)). If it exceeds the cap, note it; controller re-runs.
- [ ] **Step 8: Commit.** `git commit -m "feat(model): Chunk.liveLength from leaf summary — pass1 O(n) -> O(chunks)"`

---

## Task 2: `epoch()` + `changedChunks()` (splice-dirty O(chunks) → O(changed))

**Files:** `packages/model/src/store.ts`, `array-store.ts`, `sumtree.ts`, `projector.ts`; tests in
`packages/fuzz/src/projection-differential.test.ts` (or its area).

- [ ] **Step 1: Interface** (`store.ts`) — add to `RunStore`:
```ts
epoch(): number;                          // monotonic store sequence number (+1 per applySplice/replaceRun; base = 0)
changedChunks(): readonly ChunkId[];      // chunk ids whose runs changed vs the IMMEDIATE predecessor ([] on base / no-op)
```
- [ ] **Step 2: arrayStore.** Thread `epoch` (its existing `version` IS the epoch — reuse it) and
  `changedChunks`:
```ts
export const arrayStore = (runs, version = 0, changed: readonly ChunkId[] = []): RunStore => { const store = { ...,
  epoch: () => version,
  changedChunks: () => changed,
  applySplice: (d, a, c) => arrayStore(spliceRuns(runs, d, a, c), version + 1, ["root"]),
  replaceRun: (id, nr) => arrayStore(replaceRun(runs, id, nr), version + 1, ["root"]),
}; ... };
```
- [ ] **Step 3: sumTree — thread epoch + changedChunks through `makeStore`.** `makeStore` gains params:
```ts
const makeStore = (built: Built, epoch: number, changed: readonly ChunkId[]): RunStore => { ...
  epoch: () => epoch,
  changedChunks: () => changed,
  applySplice: (deleteIds, after, content) => {
    const fast = tryFastSplice(...) ?? tryFastRangeDelete(...);
    if (fast) return makeStore(fast.built, epoch + 1, fast.changed);
    // full-rebuild fallback (rare): everything may have changed — return ALL current leaf ids (conservative superset, correct).
    ... const newBuilt = ...; return makeStore(newBuilt, epoch + 1, newBuilt.leaves.map((l) => l.id));
  },
  replaceRun: (id, newRun) => makeStore(replaceRunInTree(built, id, newRun) /* returns {built,changed} */ .built, epoch + 1, [id]),
};
```
  The fast paths (`tryFastSplice`/`tryFastRangeDelete`/`replaceRunInTree`) already build a `replacements`
  Map — change each to return `{ built, changed }` where
  `changed = [...replacements.values()].flat().map((l) => l.id)` (the version-bumped id + any fresh split
  ids). `sumTree(runs)` (the base factory) → `makeStore(buildTree(...), 0, [])`.
- [ ] **Step 4: Projector splice-dirty via epoch + `changedChunks`** (closure state `let lastEpoch = -1;`):
```ts
let spliceDirty: Set<ChunkId>;
if (doc.store.epoch() === lastEpoch + 1) {
  spliceDirty = new Set(doc.store.changedChunks());                     // O(changed)
} else {                                                                // cold start / skipped version
  spliceDirty = new Set();
  for (const c of chunks) { const cached = cache.get(c.id); if (!cached || cached.version !== c.version) spliceDirty.add(c.id); }
}
lastEpoch = doc.store.epoch();
const dirty = new Set<ChunkId>(spliceDirty);
```
  (Keep the mark-dirty union that follows unchanged.)
- [ ] **Step 5: Projection differential green** — `pnpm -s test packages/fuzz/src/projection-differential.test.ts`
  (the projector now consumes `changedChunks`; must stay bit-identical). Plus `pnpm -s test packages/model`
  (store differential — observables unchanged by the epoch/changedChunks additions).
- [ ] **Step 6: Non-vacuity proof (throwaway).** Temporarily break `changedChunks` (drop one id, or return
  `[]`) and confirm the projection differential goes RED (a chunk not marked dirty ⇒ stale projection).
  Restore; do not commit. Record the RED output.
- [ ] **Step 7: Epoch-gap fallback test (committed).** Build a doc, apply op A → store S1, apply op B → S2;
  project S0 then project S2 (skipping S1) with ONE projector; assert the projection equals pure
  `project(S2)` — proving the non-contiguous-epoch fallback (S2.epoch !== lastEpoch+1) fires and is correct.
- [ ] **Step 8: Re-profile.** `bench:attrib` (as Task 1 Step 7): splice_dirty before (1,241µs @1M) vs after
  (O(changed), expect near-zero on text keystrokes). Record.
- [ ] **Step 9: Commit.** `git commit -m "feat(model): store epoch()+changedChunks() single-step delta — splice-dirty O(changed)"`

---

## Task 3: Re-profile + verdict decision (controller-run)

- [ ] **Step 1:** Full `bench:attrib` (100k + 1M) + end-to-end `bench:projection` @100k. Record the new
  project-phase split + end-to-end p50/p95.
- [ ] **Step 2:** Compare to the sublinearization verdict's numbers. Confirm pass1 O(n)→O(chunks) and
  splice_dirty→O(changed). Note the residual O(chunks) *iteration* (store.chunks() + pass2 Map) — is it now
  the floor?
- [ ] **Step 3: Decision (ADR 010 / verdict):** if the residual O(chunks) iteration still misses the 1M
  bar, the persistent ordered chunk list is the escalation (needs split/merge order handling) — a separate
  slice. Update the verdict; decide continue vs bank.

## Self-Review notes
- **Spec coverage:** liveLength on Chunk + both backends + exactness test + projector + delete helper
  (Task 1); epoch + changedChunks + fast-path `{built,changed}` returns + projector fallback + non-vacuity
  + epoch-gap test (Task 2); re-profile (Task 3). All present.
- **Type consistency:** `Chunk.liveLength: number`; `RunStore.epoch(): number`/`changedChunks(): readonly ChunkId[]`;
  fast paths return `{ built: Built; changed: readonly ChunkId[] }`; `makeStore(built, epoch, changed)`.
- **The hint framing:** `changedChunks` is validated by the projection differential + non-vacuity, NOT the
  store differential (backends differ in granularity) — Task 2 Steps 5–6 encode exactly that.
