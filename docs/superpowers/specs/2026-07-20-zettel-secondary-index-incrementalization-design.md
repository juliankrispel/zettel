# Zettel — Secondary-Index Incrementalization — Design Spec

*Date: 2026-07-20. Realizes [ADR 010](../../decisions/010-secondary-index-incrementalization.md), scoped
from the [end-to-end locality verdict](../../e2e-locality-verdict.md). The path-copy store eliminated the
cascades but left the sum-tree's secondary indexes O(n) per edit and per version — the single named cause
of the missed latency bar + non-cheap history. This milestone incrementalizes them, **profile-first**.*

## The target (from the verdict)

- Edit phase is O(n) on splices (13 ms @100k, 399 ms p95 @1M) — the `idIndex` rebuild.
- Cheap history is **89% of O(N·n)** (7 MiB/version) — the per-version `idIndex`.
- Two smaller project-phase residuals (mark-index insert O(marks); dirty-detect O(chunks)).

**Exit bar (numbers, not asymptotics):**
- End-to-end keystroke: **p95 < 2 ms @100k, < 8 ms @1M**.
- Cheap history: **≤ ~1 MiB retained per version @1M**, and a **total retention budget for N = 256
  versions** (≈ ≤ 256 MiB over the shared base). This is a NUMBER on purpose — B-lite's flat
  `leaf→offset` maps are asymptotically O(leaves)/version (i.e. O(N·n/64)), so an "O(N log n)" bar would
  force route-B for *purity*, not *need*. The **verdict reports the asymptotics honestly**; the **bar is
  the byte number**, which B-lite (compact arrays, not Maps) is expected to meet.

A documented residual with a named cause is acceptable if the profile shows it's below target; the
numbers arbitrate every piece past the first.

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

The two forks (entry granularity × keying structure) form a 2×2, but bench only the **two natural
pairings** — the off-diagonals are benched **only if both naturals miss**:

- **Pairing 1 — per-atom + string-hashed HAMT.** One entry per position, direct `hamt.get("agent:counter")`
  lookup. Simplest; ~10× more entries.
- **Pairing 2 — per-run + per-agent radix-on-counter + floor query.** One entry per run (`startId → leaf`,
  ~10× fewer), keyed by a per-agent radix trie on the **dense** counter (no hashing), resolving a
  mid-run id by a **floor query** (the run whose id-range contains it).

Bench both at 1M with allocation/GC reported alongside latency (the M2 lesson); pick from the numbers.
Off-diagonals (per-atom+radix, per-run+HAMT) only if pairings 1 and 2 both miss the bar.

### Piece C — mark-index insert: PROFILE before building

The position-indexed mark insert is an O(marks) array-splice (a `memmove`) on formatting ops. A memmove
is fast; **it must actually appear in the end-to-end numbers to earn an implementation.** After
A+B-lite re-bench, only if the mark-insert shows up as a real project-phase cost do we replace it with
an O(log) insertion (or defer ordering to query time).

### Piece D — dirty-detect changed-chunk signal

The projector diffs `chunkId → version` over ALL chunks each keystroke (O(chunks)). Expose
**`store.changedSince(version): ChunkId[] | null`** — each edit records the leaves it touched in a
**changed-list that lives with its version** (no separate pruning store); `changedSince(V)` walks
versions back to V, **deduping chunk ids across walk steps**. **Cap the parent-walk at ~32 steps** — if
V is further back than the cap, return a **sentinel (`null`)** and the projector **falls back to the
existing O(chunks) `chunkId→version` diff** (known-correct, already benched). The changed-lists living
with versions means no separate pruning is needed. **The `replaceRun`/island path MUST feed its
changed-list too** (an in-slot edit changes the island's one chunk) — that's **its own RED-first test
case**. Build only as the profile earns it (the O(chunks) scan is 2–3 ms at 1M — may or may not need
removing to hit < 8 ms).

## Gates (inherited + one addition)

- **Differential harness** (bit-identical to `arrayStore`) + **immutability property** gate A/B — the
  HAMT and leaf-maps must not change any observable, and retained old versions must stay correct.
- **[CRITICAL gate fix] Extend the immutability property to ID-SPACE reads on retained versions.** Today
  it snapshots only `project()`/`materialize`, which **never read `idIndex`** — so a mutated shared HAMT
  node would corrupt `offsetOf`/`isDeleted` on an old version **invisibly**, and the broken-HAMT proof
  below would PASS (proving the gate blind, not the code wrong). The property MUST also snapshot and
  re-verify, on retained versions, `offsetOf`/`isDeleted` for a **sample of ids** — **live, tombstoned,
  and cross-agent** — so an id-space corruption is actually caught.
- **[Addition] Broken-backend non-vacuity proof:** a deliberately **in-place-mutating** HAMT (mutates a
  shared node instead of copying) MUST **fail the (now id-space-extended) immutability property** — the
  house-style proof that the structural-sharing gate genuinely bites (mirrors M1's `brokenOffsetStore`).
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

- HAMT branching factor — **default 32** (matches the tree's FANOUT); bench 16 **only if GC says so**.
- Per-run floor-query structure if pairing 2 wins (per-agent counter map with a floor query vs a
  sorted-by-counter array) — pick in impl.

(The `changedSince` pruning question is RESOLVED above: cap the walk → sentinel → O(chunks) fallback;
lists live with versions; no separate pruning.)
