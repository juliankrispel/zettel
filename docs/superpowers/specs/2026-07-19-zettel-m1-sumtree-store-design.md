# Zettel M1 — Real Store (sum-tree) — Design Spec

*Date: 2026-07-19. Builds on the merged model (M0 + Slices 2–5). Realizes HANDOVER §3.7 ("logically flat, physically sum-tree; the sequence is an interface — length/read/splice/resolveAnchor — not a data structure") and §3.8 ("dual backends, one conformance suite; CI fails on divergence"). Replaces the naive array-of-runs with a sum-tree behind a `RunStore` interface, with the array kept forever as the reference oracle.*

## Goal

Extract a `RunStore` interface; make the current array logic the `ArrayStore` reference backend; implement a `SumTree` backend that passes the identical conformance suite; and prove O(log n) edits + cheap history via benchmarks — headline being the fuzz-suite runtime dropping from ~9.5min (naive, 100k) toward seconds.

## Decisions (green-lit 2026-07-19, with four riders)

1. **Full store extraction (option A).** The model talks to a `RunStore` interface, never to a raw run array. `Doc = { store: RunStore; markOps }`. `doc.ts`/`ops.ts`/`project.ts`/`transaction.ts`/`repairs.ts` call store methods instead of walking `doc.runs`. Option B (sum-tree as an internal index beside the array) is rejected — it's the binding-layer disease reinvented internally.

2. **[Rider 1] Chunk + version identity in the interface NOW (stub in 1a, implement in 1c).** The interface exposes *chunk-level* access — each chunk carries a stable `ChunkId` and a monotonically-bumped `version` — not just `iterate()`. M2's incremental projection memoizes per chunk-version; if the interface only exposed a flat run iterator, M2 would be an interface break. `ArrayStore` may be a single chunk whose version bumps per edit; `SumTree`'s leaves are the real chunks.

3. **[Rider 2] Immutability is an interface CONTRACT, not an impl detail.** `applySplice(...)` returns a NEW store that structurally shares (path-copies) unchanged structure with the old — old snapshots stay valid and cheap. A 1d benchmark measures snapshot/version-retention cost (cheap history is a thing M1 exists to prove).

4. **[Rider 3] Store choice is per-sequence, forever.** `Doc.store` is a `RunStore` polymorphically — never a hard-wired `SumTree`. Island slot docs are tiny (a 5-char cell needs no B+tree), so `ArrayStore`-for-small / `SumTree`-for-large is a legal FUTURE policy the interface must not preclude. M1 doesn't build the policy; it keeps `Doc` store-agnostic so the policy is addable.

5. **[Rider 4] `ArrayStore` is never deleted — it graduates to permanent oracle.** 1b's bit-identical cross-check fuzz is the **differential harness**: every future backend (SumTree now; WASM/CRDT later) is validated against `ArrayStore` for identical observable behavior. Named as "the differential harness" in the docs.

## The `RunStore` interface (`@zettel/model`)

An immutable value. Live-space vs full-space naming follows ADR 006.

```
type ChunkId = string;                 // stable per leaf; survives edits that don't touch the leaf
interface Chunk { readonly id: ChunkId; readonly version: number; readonly runs: readonly Run[] }

interface RunStore {
  liveLength(): number;                 // LIVE positions (tombstones contribute 0)
  fullLength(): number;                 // incl. tombstones
  chunks(): Iterable<Chunk>;            // [rider 1] chunk-level, id + version
  runs(): Iterable<Run>;               // flat convenience iterate (materialize/project)
  positionIdAt(liveOffset: number): PositionId;   // LIVE
  offsetOf(id: PositionId): number | null;        // LIVE, collapse-point for a dead id (FULL scan)
  isDeleted(id: PositionId): boolean;             // FULL
  blockAt(liveOffset: number): PositionId | null; // nearest preceding marker id — summary-guided (stub ok in 1a)
  applySplice(deleteIds: readonly PositionId[], after: InsertRef, content: readonly Run[]): RunStore; // [rider 2] new store, structural sharing
}
```

Marks stay separate (`Doc.markOps`) — the store is runs only. `resolveAnchor`/`attributesAt` consume `offsetOf`/`positionIdAt` from the store.

## Backends

- **`ArrayStore`** (reference / oracle): wraps `readonly Run[]`; the current `doc.ts`/`ops.ts` logic moves behind it verbatim. `chunks()` yields one chunk `{ id: "root", version, runs }`, version bumped on each `applySplice`. O(n) — correctness reference, never removed.
- **`SumTree`** (1c): B+tree of run chunks. Internal nodes carry a `Summary { liveLen, fullLen, markerCount, islandCount }` fold; a secondary **ID index** (`positionId → leaf`) gives O(log n) `offsetOf`. `applySplice` is a path-copy tree edit (rider 2). Leaves are the chunks (rider 1: id + version). **Lazy leaf hydration:** design the leaf boundary for it (a leaf can be a lazy handle), STUB it — don't build hydration in M1.

## Conformance & differential harness

- The existing model + convergence tests become a **conformance suite** parameterized over a `makeStore(runs): RunStore` factory; run against `ArrayStore` (1a) and `SumTree` (1c) — identical results required.
- **The differential harness** (1b, `@zettel/fuzz`): generate random docs + op sequences, apply against `ArrayStore` AND `SumTree`, assert bit-identical observable results (materialize, `offsetOf` for every id, projection tree, convergence) every iteration. CI fails on any divergence. This is the permanent gate for every future backend.

## Benchmarks (1d)

- `splice` at 1M chars: SumTree O(log n) vs ArrayStore O(n).
- Anchor resolution (`offsetOf`) and `blockAt(offset)` at 1M chars.
- **[Rider 2]** snapshot/version-retention: cost of keeping N historical store versions (structural-sharing memory + per-edit allocation).
- **Headline:** full fuzz-suite (100k) wall-clock on SumTree vs the ~9.5min naive baseline — record the number.

## Slice roadmap (tracer → thicken)

- **1a** — extract `RunStore` (with chunk/version + immutability contract in the type); `ArrayStore` reference impl; `Doc = { store, markOps }` (polymorphic — rider 3); rewrite the store-touching model/projection code to call store methods; **the full existing suite passes against `ArrayStore` unchanged** (proves faithful abstraction).
- **1b** — the differential harness: conformance-suite parameterization + the bit-identical `ArrayStore` cross-check fuzz (named the differential harness in docs). Green against `ArrayStore` vs itself first (sanity), ready for `SumTree`.
- **1c** — `SumTree` backend: B+tree of chunks + summaries + ID index + path-copy edits (structural sharing); passes the conformance suite AND the differential harness against `ArrayStore` bit-for-bit. Lazy hydration stubbed.
- **1d** — benchmarks (above), including the headline fuzz-runtime number; a written O(log n) verdict.

## Non-goals for M1

- Lazy leaf hydration (design for, stub). The per-sequence small-vs-large store *policy* (rider 3 keeps it possible; M1 doesn't implement it). WASM/CRDT backend (differential harness readies it). Incremental projection (M2 — but 1a's chunk/version identity unblocks it). Any UI (M3 scout is a separate throwaway track).

## Open questions

- SumTree fanout + leaf chunk-size target — pick from the splice/read benchmark, log an ADR.
- ID-index representation (hash map vs tree-embedded) — start with a map keyed by `${agent}:${counter}`, revisit if it dominates memory.
- ChunkId allocation/stability across splits/merges — enough stability that M2's memoization hits; specify in 1c, log an ADR.
