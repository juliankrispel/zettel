# Zettel — Secondary-Index Incrementalization — Design Spec

*Date: 2026-07-20. Realizes [ADR 010](../../decisions/010-secondary-index-incrementalization.md), scoped
from the [end-to-end locality verdict](../../e2e-locality-verdict.md). The path-copy store eliminated the
cascades but left the sum-tree's secondary indexes O(n) per edit and per version — the single named cause
of the missed latency bar + non-cheap history. This milestone incrementalizes them, **profile-first**.*

## The target (from the verdict)

- Edit phase is O(n) on splices (13 ms @100k, 399 ms p95 @1M) — the `idIndex` rebuild.
- Cheap history is **89% of O(N·n)** (7 MiB/version) — the per-version `idIndex`.
- Two smaller project-phase residuals (mark-index insert O(marks); dirty-detect O(chunks)).

**Exit bar:** re-run the end-to-end bench — **p95 < 2 ms @100k, < 8 ms @1M end-to-end**, and
cheap-history genuinely **O(N log n)**. A documented residual with a named cause is acceptable if the
profile shows it's below target; the numbers arbitrate every piece past the first.

## Decisions (green-lit 2026-07-20, with corrections)

### Piece A + B-lite — ship them TOGETHER (A alone cannot yield `offsetOf`)

`offsetOf(id)` needs **two** things: (1) `id → leaf` (the O(atoms) `idIndex`, the dominant cost), and
(2) the leaf's **live-start offset** (`leafStart`). Offset is **version-specific**, and a persistent
tree has **no parent pointers**, so there is nothing for an "order-stat descent" to descend *by*
without stored routes. Therefore A and B are co-designed and land together:

- **A — `idIndex` → persistent HAMT** (immutable hash array-mapped trie; factory + frozen nodes, no
  classes, no deps). Keyed by the position id, value = leaf ref. Built once for the base (O(n)); each
  path-copy edit updates only the changed leaves' entries (O(edit region)), sharing the rest by
  structure. `offsetOf`/`isDeleted`/`resolveTargetLeaf`/`replaceRun` read `hamt.get(id)`. Fixes both
  the edit-phase O(atoms) rebuild AND per-version retention (shared → O(N log n) for this structure).
- **B-lite — KEEP `leafStart`/`leafFullStart`/`leafIndex` as flat per-edit rebuilds.** They are
  O(leaves) ≈ n/64 — at 1M that's ~20 k entries, **sub-ms to rebuild** and **~100s of KB retained per
  version** (vs the current 7 MiB). This is the pragmatic default; a single edit shifts every
  downstream leaf's offset, so these maps cannot be sparsely shared — flat rebuild is the honest
  cheapest correct option, and is very likely already under **both** the latency and retention targets
  once A lands.
- **Route-B (escalation, only if the bench disagrees):** store the root→leaf route in the HAMT value
  and compute offset by descent. **Named caveat:** a **root split invalidates all routes** (rare, but a
  real p99 event) — so this is built only if B-lite's O(leaves) retention/latency provably misses the
  bar, not by default.

### Forks to bench (do NOT decide upfront — the profile picks)

Both affect entry count and GC pressure (the M2 lesson: at 1M, allocation/GC counts):

1. **Entry granularity: per-run vs per-atom.** Per-run (`startId → leaf`, one entry per run, ~10× fewer
   than per-atom) + a **floor query** to resolve a mid-run id (find the run whose id-range contains it),
   vs per-atom (one entry per position, simple direct lookup). Per-run cuts the constant 10×; the floor
   query adds lookup complexity.
2. **HAMT keying: per-agent radix-on-counter vs string-hashed.** Ids are `(agent, counter)` with
   **dense** per-agent counters — a radix trie grouped by agent, keyed on the counter, needs **no
   hashing** and has dense keys, vs a string-hashed HAMT on `"agent:counter"`. Same structural sharing;
   the radix form may cut hashing cost + GC.

Bench both forks under A+B-lite at 1M, report allocation/GC alongside latency, pick from the numbers.

### Piece C — mark-index insert: PROFILE before building

The position-indexed mark insert is an O(marks) array-splice (a `memmove`) on formatting ops. A memmove
is fast; **it must actually appear in the end-to-end numbers to earn an implementation.** After
A+B-lite re-bench, only if the mark-insert shows up as a real project-phase cost do we replace it with
an O(log) insertion (or defer ordering to query time).

### Piece D — dirty-detect changed-chunk signal

The projector diffs `chunkId → version` over ALL chunks each keystroke (O(chunks)). Expose
**`store.changedSince(version): ChunkId[]`** — implemented via a **per-version changed-list + parent
walk** (each edit records the leaves it touched; `changedSince(V)` walks versions back to V accumulating).
**The `replaceRun`/island path must feed the changed-list too** (an in-slot edit changes one chunk). The
projector consumes the signal → O(changed) dirty detection. Build only as the profile earns it (the
O(chunks) scan is 2–3 ms at 1M — may or may not need removing to hit < 8 ms).

## Gates (inherited + one addition)

- **Differential harness** (bit-identical to `arrayStore`) + **immutability property** gate A/B — the
  HAMT and leaf-maps must not change any observable, and retained old versions must stay correct.
- **[Addition] Broken-backend non-vacuity proof:** a deliberately **in-place-mutating** HAMT (mutates a
  shared node instead of copying) MUST **fail the immutability property** — the house-style proof that
  the structural-sharing gate genuinely bites (mirrors M1's `brokenOffsetStore`).
- **`attrsAt == attributesAt`** oracle gates C (if built).
- **Bounded-dirty property** re-pointed at D's `changedSince` signal, written **RED first** (fails until
  the signal is wired), if D is built.
- Full 100k fuzz + typecheck green throughout.

## Sequence

**A + B-lite together** (A alone can't ship `offsetOf`) — with the two granularity/keying forks benched
→ **re-bench** (end-to-end + cheap-history) → **route-B / C / D only as the profile earns them** →
final bench + verdict against the exit bar. `arrayStore` stays the untouched oracle; `Doc.store`
polymorphic; no classes.

## Non-goals

- Undo/redo (the NEXT slice, built on this milestone's now-cheap history).
- M3 UI. WASM/CRDT backend. Per-cell island incremental projection.
- Tombstone compaction / GC (ADR 006 keeps tombstones for convergence).

## Open questions (resolve in the plan / by bench)

- HAMT branching factor (16 vs 32) — bench for GC/depth.
- Per-run floor-query structure if per-run wins (sorted-by-agent-then-counter vs per-agent counter map).
- `changedSince` version-list pruning (unbounded history → the changed-lists accumulate; cap/compact,
  or is it bounded by the projector only ever asking for the immediately-previous version?).
