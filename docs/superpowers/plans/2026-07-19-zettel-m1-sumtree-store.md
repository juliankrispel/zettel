# Zettel M1 — Sum-Tree Store Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extract a `RunStore` interface (chunk/version identity + immutability contract in the type from day one), move the current array logic behind an `ArrayStore` reference backend, refactor the model to talk only to the store, add a differential harness (ArrayStore = oracle), then implement a `SumTree` backend that passes the identical conformance suite and proves O(log n) + cheap history.

**Architecture:** `Doc = { store: RunStore; markOps }`. The store is a run sequence with live/full lengths, chunk-level access (id+version), `positionIdAt`/`offsetOf`/`isDeleted`/`blockAt`, and an immutable `applySplice` that path-copies. `ArrayStore` wraps `Run[]` (O(n), permanent oracle); `SumTree` is a B+tree of run chunks with summaries + an ID index (O(log n)). Every model test runs against both; a fuzz differential harness asserts bit-identical behavior.

**Tech Stack:** pnpm workspaces, TypeScript 7 strict, Vitest, fast-check. Same monorepo.

## Global Constraints

- `@zettel/model` zero runtime deps, no DOM. TS strict + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`. No classes where plain data + functions suffice — BUT a store is legitimately a value-with-methods; use `interface RunStore` + factory functions returning frozen objects (closures), NOT `class`. Immutable throughout.
- **[Rider 1]** the interface exposes chunks with `ChunkId` + `version` NOW (stub in ArrayStore, real in SumTree).
- **[Rider 2]** `applySplice` returns a NEW store, structurally sharing with the old; old snapshots stay valid.
- **[Rider 3]** `Doc.store` is polymorphic `RunStore` — never hard-wire `SumTree`. Island slot Docs each carry their own store.
- **[Rider 4]** `ArrayStore` is never deleted; the 1b cross-check fuzz is "the differential harness," named in docs.
- Live-facing behavior (materialize/projection/live-offsets/convergence) EXTERNALLY UNCHANGED — 1a is a behavior-preserving refactor; the whole prior suite must stay green.
- Every fuzz counterexample → committed named regression. Conventional commits; commit per task; stage only each task's files.

---

## File Structure

```
packages/model/src/
  store.ts        # CREATE: RunStore interface, ChunkId/Chunk, InsertRef re-export
  array-store.ts  # CREATE: ArrayStore reference backend (current logic moves here)
  sumtree.ts      # CREATE (1c): SumTree backend
  doc.ts          # MODIFY: Doc = {store, markOps}; positionCount/positionIdAt/offsetOf/isDeleted/materialize delegate to store
  ops.ts          # MODIFY: applyOp splice -> store.applySplice; mark/island/path routing unchanged in shape
  fixtures.ts     # MODIFY: doc(...runs) -> { store: arrayStore(runs), markOps: [] }
  transaction.ts  # MODIFY: sliceOnePosition/idsOf iterate store.runs()
  index.ts        # MODIFY: export store types + backends
packages/projection/src/
  project.ts      # MODIFY: iterate doc.store.runs()
  repairs.ts      # MODIFY: iterate doc.store.runs()
packages/fuzz/src/
  conformance.ts  # CREATE (1b): the suite parameterized over makeStore
  differential.test.ts # CREATE (1b): ArrayStore-vs-store bit-identical fuzz (the differential harness)
  bench/          # CREATE (1d): splice@1M, offsetOf, blockAt, snapshot-retention, fuzz-runtime
docs/decisions/   # ADRs: sumtree fanout, chunk-id stability
```

---

### Task 1: `RunStore` interface + `ArrayStore` reference backend

**Files:**
- Create: `packages/model/src/store.ts`, `packages/model/src/array-store.ts`
- Test: `packages/model/src/array-store.test.ts`

**Interfaces:**
- Produces (store.ts): `type ChunkId = string`; `interface Chunk { id: ChunkId; version: number; runs: readonly Run[] }`; `interface RunStore { liveLength(); fullLength(); chunks(): Iterable<Chunk>; runs(): Iterable<Run>; positionIdAt(o): PositionId; offsetOf(id): number|null; isDeleted(id): boolean; blockAt(o): PositionId|null; applySplice(deleteIds, after, content): RunStore }`.
- Produces (array-store.ts): `arrayStore(runs: readonly Run[], version?: number): RunStore` — the current `doc.ts`/`ops.ts` run logic, verbatim, behind the interface.

- [ ] **Step 1: Create `store.ts`** — the interface (chunk/version + immutability in the type)

```ts
import type { PositionId } from "./ids.js";
import type { Run } from "./runs.js";
import type { InsertRef } from "./ops.js";

export type ChunkId = string;
export interface Chunk { readonly id: ChunkId; readonly version: number; readonly runs: readonly Run[] }

// The physical backend behind a run sequence. IMMUTABLE: applySplice returns a NEW store that
// structurally shares with the old (rider 2). Live-space vs full-space per ADR 006.
export interface RunStore {
  liveLength(): number;                            // LIVE positions
  fullLength(): number;                            // incl. tombstones
  chunks(): Iterable<Chunk>;                       // [rider 1] chunk-level, id + version
  runs(): Iterable<Run>;                          // flat convenience iterate
  positionIdAt(liveOffset: number): PositionId;    // LIVE
  offsetOf(id: PositionId): number | null;         // LIVE, collapse-point for a dead id
  isDeleted(id: PositionId): boolean;              // FULL
  blockAt(liveOffset: number): PositionId | null;  // nearest preceding marker id (summary-guided; O(n) ok in ArrayStore)
  applySplice(deleteIds: readonly PositionId[], after: InsertRef, content: readonly Run[]): RunStore;
}
```

- [ ] **Step 2: Write failing tests** — `array-store.test.ts` (exercise every interface method against the current semantics)

```ts
import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, marker } from "./fixtures.js";
import { arrayStore } from "./array-store.js";

test("arrayStore reports live/full length and iterates runs", () => {
  const s = arrayStore([text(pid("a", 0), "ab"), marker(pid("a", 2), "paragraph")]);
  expect(s.liveLength()).toBe(3);
  expect(s.fullLength()).toBe(3);
  expect([...s.runs()]).toHaveLength(2);
  expect(s.positionIdAt(2)).toEqual(pid("a", 2));
  expect(s.offsetOf(pid("a", 1))).toBe(1);
});

test("arrayStore.applySplice tombstones deletes and returns a NEW store (old unchanged)", () => {
  const s = arrayStore([text(pid("a", 0), "abc")]);
  const s2 = s.applySplice([pid("a", 1)], pid("a", 0), []); // delete 'b'
  expect([...s2.runs()].map((r: any) => r.text ?? "").join("")).not.toBe("");
  expect(s2.liveLength()).toBe(2);          // 'b' tombstoned
  expect(s.liveLength()).toBe(3);           // old store unchanged (immutability)
  expect(s2.isDeleted(pid("a", 1))).toBe(true);
});

test("arrayStore exposes one chunk whose version bumps on edit", () => {
  const s = arrayStore([text(pid("a", 0), "a")]);
  const v0 = [...s.chunks()][0]!.version;
  const s2 = s.applySplice([], pid("a", 0), [text(pid("b", 0), "X")]);
  expect([...s2.chunks()][0]!.version).toBe(v0 + 1);
});
```

- [ ] **Step 3: Run — expect FAIL.**

- [ ] **Step 4: Implement `array-store.ts`** — move the current logic behind the interface

```ts
import { pid, pidEquals, type PositionId } from "./ids.js";
import { runLength, liveLength as runLiveLength, type Run } from "./runs.js";
import type { InsertRef } from "./ops.js";
import { spliceRuns } from "./ops.js"; // extract the pure run-splice from applyOp (see Task 2)
import type { RunStore, Chunk } from "./store.js";

export const arrayStore = (runs: readonly Run[], version = 0): RunStore => {
  const store: RunStore = {
    liveLength: () => runs.reduce((n, r) => n + runLiveLength(r), 0),
    fullLength: () => runs.reduce((n, r) => n + runLength(r), 0),
    chunks: function* () { yield { id: "root", version, runs } satisfies Chunk; },
    runs: () => runs,
    positionIdAt: (o) => positionIdAt(runs, o),
    offsetOf: (id) => offsetOf(runs, id),
    isDeleted: (id) => isDeleted(runs, id),
    blockAt: (o) => blockAt(runs, o),
    applySplice: (deleteIds, after, content) => arrayStore(spliceRuns(runs, deleteIds, after, content), version + 1),
  };
  return Object.freeze(store);
};
```
Move the current `positionIdAt`/`offsetOf`/`isDeleted` walks (from `doc.ts`) and `blockAt` (new: nearest preceding marker, O(n) scan skipping dead) into `array-store.ts` as module-private functions over `readonly Run[]`. They are the CURRENT tombstone-aware implementations verbatim (live-offset accounting, collapse-point for dead ids).

- [ ] **Step 5: Extract `spliceRuns` from `ops.ts`** (Task 2 wires it) — the pure `(runs, deleteIds, after, content) → runs` mark-dead + exact-insert + recompress, lifted out of `applyOp`'s splice branch so both `applyOp` (during Task 2) and `arrayStore` call it. No behavior change.

- [ ] **Step 6: Run — expect PASS.** `pnpm test` (array-store tests) + `pnpm typecheck`.

- [ ] **Step 7: Commit** — `git add packages/model/src/store.ts packages/model/src/array-store.ts packages/model/src/array-store.test.ts packages/model/src/ops.ts && git commit -m "feat(model): RunStore interface + ArrayStore reference backend (chunk/version + immutable applySplice)"`

---

### Task 2: `Doc = { store, markOps }` — refactor the model onto the store

**Files:**
- Modify: `packages/model/src/doc.ts`, `packages/model/src/ops.ts`, `packages/model/src/fixtures.ts`, `packages/model/src/transaction.ts`, `packages/model/src/index.ts`
- Modify: `packages/projection/src/project.ts`, `packages/projection/src/repairs.ts`

**Interfaces:**
- Produces: `interface Doc { readonly store: RunStore; readonly markOps: readonly MarkOp[] }`; all store-touching code delegates to `doc.store`.

- [ ] **Step 1: Change `Doc` in `doc.ts`** to `{ store: RunStore; markOps }` and make the free functions delegate:
```ts
export interface Doc { readonly store: RunStore; readonly markOps: readonly MarkOp[] }
export const positionCount = (doc: Doc): number => doc.store.liveLength();
export const positionIdAt = (doc: Doc, o: number): PositionId => doc.store.positionIdAt(o);
export const offsetOf = (doc: Doc, id: PositionId): number | null => doc.store.offsetOf(id);
export const isDeleted = (doc: Doc, id: PositionId): boolean => doc.store.isDeleted(id);
export const materialize = (doc: Doc): string =>
  [...doc.store.runs()].filter((r) => !r.deleted).map((r) => r.kind === "text" ? r.text : r.kind === "marker" ? " " : "￼").join("");
```
(The tombstone-aware walk logic now LIVES in `array-store.ts`; `doc.ts` is a thin facade. `runContains`/`atomOrTextIdAt` move to `array-store.ts`.)

- [ ] **Step 2: `fixtures.ts` `doc(...runs)`** → `{ store: arrayStore(runs), markOps: [] }`. Island/inline fixtures unchanged (they produce runs). Any test that constructs a slot `Doc` literal (`{ runs:[], markOps:[] }`) — there are a few in `ops.ts` routing (`{ runs: [], markOps: [] }` default slot) — becomes `{ store: arrayStore([]), markOps: [] }`; grep and fix.

- [ ] **Step 3: `ops.ts` `applyOp`** — the splice branch delegates to the store; mark/island/path routing keep their shape:
```ts
if (op.op === "mark") return { ...doc, markOps: [...doc.markOps, op.markOp] };
if (op.op === "island") { /* find island run via doc.store.runs(), applyTableChange, rebuild via a store with the new run */ ... }
// path routing: walk into the target slot Doc (its own store) and recurse
// splice (empty path): return { store: doc.store.applySplice(deleteIds, after, content), markOps: doc.markOps };
```
Island ops mutate a single run in place — rebuild the store from `[...doc.store.runs()]` with the run replaced (an ArrayStore rebuild; SumTree can optimize later). Path routing: `slot = islandRun.slots[slotId]` is a `Doc` (own store); recurse `applyOp(slot, {...op, path: rest})`; rebuild the island run's slots + the store.

- [ ] **Step 4: `transaction.ts`** — `idsOf`/`sliceOnePosition` iterate `doc.store.runs()` instead of `doc.runs`.

- [ ] **Step 5: `project.ts` / `repairs.ts`** — iterate `doc.store.runs()` (replace `for (const r of doc.runs)` with `for (const r of doc.store.runs())`).

- [ ] **Step 6: Run — the ENTIRE prior suite must pass unchanged** (this is a behavior-preserving refactor; that green suite is the proof the abstraction is faithful). `pnpm test` + `pnpm typecheck`. Fix every `doc.runs` reference the compiler flags.

- [ ] **Step 7: Commit** — stage the modified model + projection files; `git commit -m "refactor(model): Doc talks to RunStore (store-agnostic); full suite green against ArrayStore"`

---

### Task 3: The differential harness (conformance parameterization + ArrayStore oracle)

**Files:**
- Create: `packages/fuzz/src/conformance.ts`, `packages/fuzz/src/differential.test.ts`

**Interfaces:**
- Produces: a `makeStore` seam so the conformance suite runs against any backend; `differential.test.ts` — generate random docs + op sequences, apply against two stores, assert bit-identical observable results (materialize, `offsetOf` for every live+dead id, projection tree, convergence). Named "the differential harness."

- [ ] **Step 1: Write the differential harness** — `differential.test.ts`

```ts
import fc from "fast-check";
import { arrayStore } from "@zettel/model"; // + a second factory (SumTree in Task 4)
// generate a base run-list + a sequence of splices; build a Doc on storeA and storeB;
// after each op assert: materialize equal; offsetOf(id) equal for every id ever seen;
// stableStringify(project(docA)) === stableStringify(project(docB)); liveLength equal.
// In THIS task, storeA = storeB = arrayStore (sanity: the harness itself is correct and green).
```
Wire at `numRuns: 2000`.

- [ ] **Step 2: Document it** — a short note (in the fuzz README or an ADR) naming this "the differential harness: every backend is validated bit-for-bit against the ArrayStore oracle; CI fails on divergence."

- [ ] **Step 3: Run — expect PASS** (ArrayStore vs ArrayStore is trivially identical; proves the harness is correct and ready for SumTree). `pnpm test` + `pnpm typecheck`.

- [ ] **Step 4: Commit** — `git add packages/fuzz/src/conformance.ts packages/fuzz/src/differential.test.ts && git commit -m "test(fuzz): the differential harness — bit-identical store cross-check (ArrayStore oracle)"`

---

### Task 4: `SumTree` backend

**Files:**
- Create: `packages/model/src/sumtree.ts`, `packages/model/src/sumtree.test.ts`
- Create: `docs/decisions/007-sumtree-fanout-and-chunk-ids.md`
- Modify: `packages/fuzz/src/differential.test.ts` (add SumTree as storeB), `packages/model/src/index.ts`

**Interfaces:**
- Produces: `sumTree(runs): RunStore` — a B+tree of run chunks; internal nodes carry `Summary { liveLen, fullLen, markerCount, islandCount }`; a secondary ID index (`${agent}:${counter}` → leaf) for O(log n) `offsetOf`; `applySplice` is a path-copy edit (structural sharing); leaves carry stable `ChunkId` + bumped `version`. Lazy leaf hydration: leaf boundary designed for it, STUBBED.

- [ ] **Step 1: ADR 007** — fanout (start 32), target leaf chunk size (start ~64 positions), ChunkId allocation (stable per leaf; on split, left keeps id, right gets a fresh id; a leaf's version bumps when its runs change — enough stability for M2 memoization), ID-index = map. Log the decisions.

- [ ] **Step 2: Write SumTree unit tests** — mirror the ArrayStore tests (length, positionIdAt, offsetOf collapse-point, isDeleted, applySplice immutability + version bump, blockAt via summary descent) so SumTree is testable in isolation before the differential harness.

- [ ] **Step 3: Implement `sumtree.ts`** — B+tree with summaries + ID index + path-copy `applySplice`. This is the substantial algorithmic task; its acceptance is (a) the SumTree unit tests, (b) the conformance suite, and (c) the differential harness bit-identical vs ArrayStore. Structural sharing: an edit rebuilds only the O(log n) nodes on the path to the affected leaf; sibling subtrees are shared by reference.

- [ ] **Step 4: Add SumTree as `storeB` in the differential harness** — run the bit-identical cross-check (materialize/offsetOf/projection/convergence) ArrayStore-vs-SumTree at 2000, and via `fuzz:exhaustive` at 100k.

- [ ] **Step 5: Run — expect PASS**: SumTree unit tests + the full conformance suite against SumTree + the differential harness bit-identical. If ANY divergence: that is the harness doing its job — shrink, add a named regression, fix SumTree (never weaken the harness). `pnpm typecheck`.

- [ ] **Step 6: Commit** — `git add packages/model/src/sumtree.ts packages/model/src/sumtree.test.ts packages/fuzz/src/differential.test.ts packages/model/src/index.ts docs/decisions/007-sumtree-fanout-and-chunk-ids.md && git commit -m "feat(model): SumTree store backend — O(log n) splice, summaries, ID index, structural sharing; differential-harness bit-identical to ArrayStore"`

---

### Task 5: Benchmarks + O(log n) verdict

**Files:**
- Create: `packages/fuzz/src/bench/store-bench.ts`, `docs/m1-store-verdict.md`
- Modify: root `package.json` (a `bench` script)

**Interfaces:**
- Produces: benchmarks proving O(log n) edits + cheap history, and the headline fuzz-runtime number.

- [ ] **Step 1: Write `store-bench.ts`** (tsx-runnable): for ArrayStore vs SumTree, at doc sizes 1k / 100k / 1M positions, measure: `applySplice` (mid-doc), `offsetOf` (random id), `blockAt` (random offset). **[Rider 2]** snapshot-retention: build a 100k doc, apply 1000 edits KEEPING every intermediate store version, measure total time + rough retained memory (structural sharing should keep it sub-linear vs copying). Print a table.

- [ ] **Step 2: Measure the headline** — full `fuzz:exhaustive` (100k) wall-clock with the model on SumTree vs the recorded ~9.5min ArrayStore baseline. Record the number.

- [ ] **Step 3: Write `docs/m1-store-verdict.md`** — the benchmark table + a verdict: is `applySplice`/`offsetOf`/`blockAt` empirically O(log n) on SumTree vs O(n) on ArrayStore; is snapshot retention cheap (structural sharing confirmed); the fuzz-runtime win. Flag anything that isn't sub-linear.

- [ ] **Step 4: Commit** — `git add packages/fuzz/src/bench/store-bench.ts docs/m1-store-verdict.md package.json && git commit -m "bench: store benchmarks + M1 O(log n) / cheap-history / fuzz-runtime verdict"`

---

## Slice exit check

- [ ] `pnpm test` green (conformance suite passes against BOTH ArrayStore and SumTree); `pnpm typecheck` clean.
- [ ] `RunStore` interface exposes chunk id + version (rider 1); `applySplice` immutable + structurally sharing (rider 2); `Doc.store` polymorphic (rider 3).
- [ ] The differential harness (rider 4) is bit-identical ArrayStore-vs-SumTree at 100k; ArrayStore retained as the permanent oracle, named in docs.
- [ ] Benchmarks show O(log n) splice/offsetOf/blockAt + cheap snapshot retention + the fuzz-runtime win (`docs/m1-store-verdict.md`).

## Known limitations (log, out of scope)

- Lazy leaf hydration (designed-for, stubbed). The per-sequence small-vs-large store POLICY (interface allows it; M1 doesn't implement it). WASM/CRDT backend (differential harness readies it). Incremental projection (M2 — unblocked by the chunk/version identity here).
