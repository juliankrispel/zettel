# Zettel — Piece D: Chunk `liveLength` + `changedChunks` — Design Spec

*Date: 2026-07-20. The next cascade step named by the
[project-phase verdict](../../project-phase-sublinearization-verdict.md) §3.2 / [ADR 010](../../decisions/010-secondary-index-incrementalization.md)
Piece D. Takes the projector's O(chunks) (and secretly O(n)) baseline down toward O(dirty). Store-side
work: expose per-chunk `liveLength` + a single-step `changedChunks` delta; projector-side: consume both.*

## The measured target (post-sublinearization, @1M)

| sub-phase @1M | µs/ks | cause |
|---|---:|---|
| **pass1_chunklist** | **2,487** | **secretly O(n)** — `chunkLiveLength(chunk.runs)` re-walks every run every keystroke |
| splice_dirty | 1,241 | O(chunks) version diff over ALL chunks |
| pass2 cache rebuild | (in pass2_total) | O(chunks) `nextCache` Map rebuild |

The store already has each leaf's live length in `summary.liveLen` and already computes the touched/
replaced leaf ids in `applySplice` — the projector just doesn't get either, so it recomputes O(n)
run-walks and O(chunks) version diffs it doesn't need.

**Exit bar:** pass1 drops from O(n) to O(chunks) (measured @1M via `bench:attrib`); splice_dirty drops to
O(changed) on contiguous keystrokes; projector stays **bit-identical** to pure `project()`; store stays
bit-identical to `arrayStore`. The residual O(chunks) *iteration* (now O(1)/chunk) is disclosed; a
persistent chunk list is the measured escalation, out of scope.

## The design

### Piece D.1 — `Chunk.liveLength` (kills pass1's O(n))

Add `readonly liveLength: number` to the `Chunk` interface (`store.ts`). Populate it O(1) from the source
already computed:
- **sumTree:** each `Leaf` already carries `summary.liveLen` — expose it as the chunk's `liveLength`
  (the leaf IS the chunk). No new computation.
- **arrayStore (oracle):** its single `"root"` chunk's `liveLength` = the store's live length (compute
  as today, once).

Projector pass 1: `const hi = lo + chunk.liveLength;` instead of `lo + chunkLiveLength(chunk.runs)`.
pass 1 becomes O(chunks) iteration with O(1) per chunk. `chunkLiveLength` (the O(runs) helper) is deleted
from the projector.

### Piece D.2 — `changedChunks` (kills splice_dirty's O(chunks))

The store is immutable; each `applySplice`/`replaceRun` returns a new store. Add to `RunStore`:
- `epoch(): number` — a store-level monotonic counter (+1 per `applySplice`/`replaceRun`; base = 0). This
  is NOT a leaf version — it's a whole-store sequence number so the projector can detect a version gap.
- `changedChunks(): readonly ChunkId[]` — the chunk ids whose runs changed **vs the immediate
  predecessor store** (empty on the base store / a no-op splice). Built directly from what `applySplice`
  already knows:
  - **sumTree:** the ids in the `replacements` map / the split's new ids (left `id`@version+1 + any fresh
    right-leaf ids). A tombstone-in-place delete bumps its leaf's version → that id. No prev-chain, no
    retention: the new store carries only this single array + the int epoch.
  - **arrayStore:** `["root"]` on any splice that changed runs, `[]` on a no-op. (Its one chunk always
    "changes".)

**This is a single-step delta, NOT ADR 010's `changedSince(V)` version-walk** — justified because the
projector projects every `applyOp` result in sequence, so the immediate-predecessor delta is exactly what
it needs, and a gap is handled by fallback (below) rather than a capped walk. Simpler, and no
history-chain retention leak.

Projector splice-dirty:
```ts
// spliceDirty = the chunks whose runs changed. Fast path: the store's single-step delta, valid only when
// this store is the immediate successor of the one we last projected (epoch contiguous). Otherwise
// (cold start, or a skipped version) fall back to the O(chunks) version diff — known-correct.
let spliceDirty: Set<ChunkId>;
if (store.epoch() === lastEpoch + 1) {
  spliceDirty = new Set(store.changedChunks());          // O(changed)
} else {
  spliceDirty = new Set(); // O(chunks) fallback:
  for (const c of chunks) { const cached = cache.get(c.id); if (!cached || cached.version !== c.version) spliceDirty.add(c.id); }
}
lastEpoch = store.epoch();
```
A new chunk id (leaf split) is not in `cache` → still correctly dirty via `changedChunks` (it's in the
replacements) AND would be caught by the fallback. Clean chunks are absent from `changedChunks` ⇒ their
cache entries are reused, so pass 2 needs no per-clean-chunk work beyond the (cheap, O(chunks)) Map copy.

### Why `changedChunks` is a HINT, validated indirectly (not by the store differential)

`arrayStore` (one `"root"` chunk) and `sumTree` (many leaves) have DIFFERENT chunk granularities, so their
`changedChunks` arrays legitimately differ — they can't be bit-compared. `changedChunks` is a **performance
hint**: its correctness = "the projector using it produces the SAME projection as the O(chunks) fallback."
That is exactly what the projection differential (with the projector consuming `changedChunks`) proves,
and the non-vacuity proof (drop an id ⇒ RED) proves it's load-bearing. `liveLength` IS exact per chunk and
gets a direct equality test.

## Files
- **Modify** `packages/model/src/store.ts`: add `liveLength` to `Chunk`; add `epoch()`, `changedChunks()`
  to `RunStore`.
- **Modify** `packages/model/src/array-store.ts` (oracle): `liveLength` on its chunk; `epoch`,
  `changedChunks` (`["root"]`/`[]`). Kept the trivial reference impl.
- **Modify** `packages/model/src/sumtree.ts`: `liveLength` from `summary.liveLen`; a store-level epoch
  counter threaded through `applySplice`/`replaceRun`; `changedChunks` from the replacements/split ids.
- **Modify** `packages/projection/src/projector.ts`: use `chunk.liveLength`; `changedChunks`+epoch
  splice-dirty with the fallback. Delete `chunkLiveLength`.

## Gates (RED-first)
1. **Store differential** (`sumTree` bit-identical to `arrayStore` on all OBSERVABLES) — stays green;
   `liveLength`/`epoch`/`changedChunks` must not perturb any existing observable.
2. **`liveLength` exactness** — a direct test: for both backends, every `chunk.liveLength` equals
   `sum(runLiveLength)` over that chunk's runs, across the fuzz corpus.
3. **Projection differential** (`projection-differential.test.ts`) — incremental `projector()` (now
   consuming `changedChunks`+`liveLength`) stays bit-identical to pure `project()`. The primary gate for
   `changedChunks` correctness.
4. **Non-vacuity proof:** a deliberately-broken `changedChunks` (drop one changed id, or return `[]`) MUST
   make the projection differential go RED — proving the projector genuinely relies on it and the gate
   reads through it. Restore; do not commit.
5. **Epoch-gap fallback test:** project a store, then project a store TWO applyOps later (skipping one) —
   assert the projection is still correct (the fallback fires on the non-contiguous epoch).
6. Full suite + typecheck green.

## Sequence
1. `liveLength` on `Chunk` + both backends + the exactness test (green). Projector reads it; delete
   `chunkLiveLength`. Re-profile pass1.
2. `epoch` + `changedChunks` on both backends. Store differential green (observables unchanged).
3. Projector splice-dirty via `changedChunks`+epoch with fallback. Projection differential green.
4. Non-vacuity proof (broken `changedChunks` ⇒ RED) + the epoch-gap fallback test.
5. Re-profile (`bench:attrib`): pass1 O(n)→O(chunks), splice_dirty→O(changed). Record before/after.
6. Commit; verdict/re-profile decides whether the residual O(chunks) iteration needs a persistent list.

## Non-goals
- Persistent ordered chunk list (the O(chunks) iteration residual — measured escalation, needs split/merge
  order handling).
- ADR 010's full `changedSince(V)` version-walk + cap + sentinel (the single-step delta + epoch-gap
  fallback covers the projector's every-version usage more simply).
- The structural-op route-C (turnInto tail) and the store edit-phase tail — separate slices.
