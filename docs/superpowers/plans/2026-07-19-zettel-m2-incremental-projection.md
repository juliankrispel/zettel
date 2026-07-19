# Zettel M2 — Incremental Projection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make re-projecting a keystroke cost O(changed chunks + blocks), not O(document), so the sequence-first model has render locality at 100k–1M positions.

**Architecture:** A stateful `projector()` holds a per-chunk memo cache keyed on `(chunkId, chunkVersion, markFingerprint)`; a mark index (sorted resolved boundaries) answers "which mark ops overlap chunk C" and dirties exactly the chunks a mark change touches. Assembly caches per-block inline and re-assembles only blocks overlapping a dirty chunk. The pure `project(doc)` and `attributesAt` stay as cache-free oracles; the fuzz differential harness asserts incremental ≡ fresh bit-identically. Tracer-first: prove correctness with simple O(positions) assembly (Tasks 5–7), then thicken assembly to block-incremental for the latency bar (Task 8).

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`), pnpm monorepo, vitest, fast-check. No classes — factory functions + frozen data. ESM: import from `@zettel/model`/`@zettel/projection` with NO extension across packages, `.js` for intra-package relative imports.

**Execution order:** Tasks 1–4 are pre-tasks (land FIRST — M2's memoization breaks if they are wrong). Tasks 5–9 build the projector: 5 (mark index) → 6 (tracer + differential gate) → 7 (correctness assertions) → 8 (latency thickening) → 9 (bench + verdict).

## Global Constraints

- **No classes.** Factory functions returning frozen closures/data (house style, enforced by review).
- **`project(doc)` and `attributesAt(doc, offset)` are permanent oracles** — never deleted, signatures unchanged. Internals of `project.ts` may be refactored (Task 1) but behavior/output must be identical.
- **`Doc.store` stays polymorphic** (`RunStore`) — the projector consumes `doc.store.chunks()`/`doc.store.runs()`/`doc.markOps`, never a concrete backend (M1 rider 3).
- **Bit-identity is by `stableStringify`** (content equality); attribute comparison uses `attrsEqual` (content, NOT reference — reference-equality drift was a real past bug).
- **Live-space vs full-space per ADR 006.** Tombstoned runs (`r.deleted`) contribute no live offset and are invisible to projection.
- **`sumTree` is the real multi-chunk oracle**; `arrayStore` exposes one chunk so its projector leg is a sanity pass only (bounded-dirty-set and multi-chunk assertions run on `sumTree`).
- Fuzz `numRuns` overridable via existing env; keep default suite fast (< a few seconds/test).

---

## File Structure

- `packages/projection/src/segment.ts` — **CREATE (Task 1).** The single shared block-segmentation pass: walk live runs → ordered `SegItem[]` (marker | inline) with per-marker effective blockType/parent; plus `assembleForest`. Consumed by `project.ts`, `repairs.ts`, and the projector.
- `packages/projection/src/project.ts` — **MODIFY (Task 1).** Re-express the pure projection on top of `segment.ts` (behavior-preserving).
- `packages/projection/src/repairs.ts` — **MODIFY (Task 1, Task 2).** `corrections()` uses the shared pass; recurse into island slot docs.
- `packages/model/src/ops.ts` — **MODIFY (Task 3).** Thread + bump store version across island/path rebuilds (no reset-to-0).
- `packages/model/src/sumtree.test.ts` + `array-store.test.ts` — **MODIFY (Task 4).** Pin `blockAt` strictly-preceding semantics with a direct test on both backends.
- `packages/projection/src/mark-index.ts` — **CREATE (Task 5).** Sorted resolved-boundary index over `doc.markOps`; `attrsAt(offset)` + `overlap(lo,hi)`.
- `packages/projection/src/projector.ts` — **CREATE (Task 6, Task 8).** `projector()` + `SegItem`/segment cache + assembly (simple in Task 6, block-incremental in Task 8) + recompute counter + eviction.
- `packages/projection/src/index.ts` — **MODIFY (Task 6).** Export `projector`, `type Projector`.
- `packages/fuzz/src/projection-differential.test.ts` — **CREATE (Task 6, Task 7).** incremental-vs-fresh over the corpus, non-vacuity self-check, named regressions, identity + bounded-dirty-set assertions.
- `packages/fuzz/src/bench/projection-bench.ts` — **CREATE (Task 9).** keystroke benchmark.
- `docs/m2-projection-verdict.md` — **CREATE (Task 9).** latency + recompute-distribution verdict.

---

## Task 1: Shared block-segmentation pass (DRY refactor, behavior-preserving)

**Files:**
- Create: `packages/projection/src/segment.ts`
- Test: `packages/projection/src/segment.test.ts`
- Modify: `packages/projection/src/project.ts`, `packages/projection/src/repairs.ts`

**Interfaces:**
- Consumes: `doc.store.runs()`, `attributesAt(doc, offset)` (`@zettel/model`), `Run` kinds (`text`/`marker`/`inline-object`/`island`).
- Produces:
  ```ts
  // segment.ts
  export type SegItem =
    | { readonly kind: "marker"; readonly block: RawBlock }       // RawBlock: { id, blockType, parent }
    | { readonly kind: "inline"; readonly node: InlineNode };      // InlineNode from tree.ts
  export interface Segmentation { readonly items: readonly SegItem[]; readonly firstOffsetOf: ReadonlyMap<string, number> }
  export const segment: (doc: Doc) => Segmentation;   // document-ordered, tombstones skipped
  // The shared assembly used by BOTH project() and the projector: an ordered SegItem[] →
  // seam-merged, block-grouped, parent-corrected forest. Extracted here so Task 6 reuses it verbatim.
  export const assembleForest: (items: readonly SegItem[]) => ProjTree;  // seam-merge (attrsEqual) + forest build
  ```
  `RawBlock` is re-exported from `corrections.ts` unchanged. Island/inline-object `SegItem`s carry the same projected `InlineNode` the current `project.ts` builds (island slots recurse via `project`, not the projector — M2 keeps slot projection wholesale). `assembleForest` contains the seam-merge + parent-correction + `finalize` forest build currently inline in `project.ts` steps 2–3.

- [ ] **Step 1: Write the failing test** — `segment.ts` produces ordered items matching a hand-built expectation.

```ts
import { expect, test } from "vitest";
import { pid, text, marker, doc } from "@zettel/model";
import { segment } from "./segment.js";

test("segment yields marker + inline items in document order with effective blockType", () => {
  const d = doc(marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hi"));
  const { items } = segment(d);
  expect(items.map((i) => i.kind)).toEqual(["marker", "inline", "inline"]); // 'h','i' are 2 inline text nodes pre-merge
  expect(items[0]).toMatchObject({ kind: "marker", block: { id: pid("b", 0), blockType: "paragraph" } });
});

test("segment skips tombstoned runs (no live item, no offset advance)", () => {
  const base = doc(text(pid("b", 0), "abc"));
  const d = { ...base, store: base.store.applySplice([pid("b", 1)], pid("b", 0), []) }; // delete 'b'
  const chars = segment(d).items.filter((i) => i.kind === "inline");
  expect(chars).toHaveLength(2); // 'a','c'
});
```

- [ ] **Step 2: Run — expect FAIL** (`segment` not defined). Run: `pnpm -s test packages/projection/src/segment.test.ts`

- [ ] **Step 3: Implement `segment.ts`** — lift the run-walk currently inline in `project.ts` (the loop building `raws`/inline in `project.ts`), returning ordered `SegItem[]`. Emit one `inline` item per character (pre-seam-merge — merging is `assembleForest`'s job so per-chunk pieces stay splittable), one `marker` item per live marker with effective `blockType`/`parent` from `attributesAt`, and island/inline-object items exactly as `project.ts` builds them today. Populate `firstOffsetOf` (idKey → first live offset) for consumers.

- [ ] **Step 4: Implement `assembleForest(items)` in `segment.ts` and re-express `project.ts`** — move the seam-merge (adjacent same-attrs `TextNode`s via `attrsEqual`), block grouping at `marker` boundaries, the `IMPLICIT` empty-paragraph fallback, and the existing parent-correction + `finalize` forest build (steps 2–3 of current `project.ts`, unchanged) INTO `assembleForest`. `project(doc)` becomes `assembleForest(segment(doc).items)`. `project.ts` is a thin wrapper re-exporting `project`.

- [ ] **Step 5: Re-express `corrections()` in `repairs.ts` on `segment`** — replace its own run-walk (building `raws`) with the `marker` items from `segment(doc)`. Behavior identical.

- [ ] **Step 6: Run the whole suite — expect PASS (no behavior change).** Run: `pnpm -s test && pnpm -s typecheck`. Expected: all previously-green tests still green (project + corrections outputs unchanged).

- [ ] **Step 7: Commit**

```bash
git add packages/projection/src/segment.ts packages/projection/src/segment.test.ts packages/projection/src/project.ts packages/projection/src/repairs.ts
git commit -m "refactor(projection): single shared block-segmentation pass (segment.ts + assembleForest); project + corrections consume it"
```

---

## Task 2: `corrections()` recurses into island slot docs

**Files:**
- Modify: `packages/projection/src/repairs.ts`
- Test: `packages/projection/src/repairs.test.ts` (add)

**Interfaces:**
- Consumes: `segment` (Task 1), island `SegItem`s expose the slot `Doc`s (`IslandRun.slots: Record<SlotId, Doc>`), `corrections(doc)` (self, recursive).
- Produces: `corrections(doc)` returns repairs for invalid nesting inside island slot docs too, with the repair `tx` scoped by `path` (the existing `MarkChange.path` mechanism — a slot path prefix `[islandId, slotId]`).

- [ ] **Step 1: Write the failing test** — an island slot containing an invalid-nested block yields a `path`-scoped correction. **Construct the fixture from the repo's island/table fixtures** (see `packages/model/src/islands.ts` + fixtures): a table whose cell slot doc contains a `heading` parented under a `list-item` (invalid per `CONTAINMENT`). Assert:

```ts
import { expect, test } from "vitest";
import { corrections } from "./repairs.js";
// d = a doc with an island (table) whose cell slot holds an invalid-nested block (heading under list-item)
test("corrections recurses into island slot docs", () => {
  const d = /* build via repo island/table fixtures — cell slot doc with an invalid-nested block */;
  const reps = corrections(d);
  const inSlot = reps.find((r) => r.reason === "invalid-nesting");
  expect(inSlot).toBeDefined();
  expect(inSlot!.tx.ops[0]!.path?.length).toBeGreaterThan(0); // path-scoped into the slot
});
```

- [ ] **Step 2: Run — expect FAIL** (no in-slot correction today). Run: `pnpm -s test packages/projection/src/repairs.test.ts`

- [ ] **Step 3: Implement recursion** — after emitting top-level repairs, for each `island` item walk its slot docs; call `corrections(slotDoc)` and prefix each returned repair's `path` with the slot path (`[islandId, slotId]`, matching existing `path` usage in `ops.ts`/islands). For `table` islands, recurse only over LIVE cells (`liveRowIds`/`liveColIds`).

- [ ] **Step 4: Run — expect PASS.** Run: `pnpm -s test packages/projection/src/repairs.test.ts && pnpm -s test`

- [ ] **Step 5: Commit**

```bash
git add packages/projection/src/repairs.ts packages/projection/src/repairs.test.ts
git commit -m "fix(projection): corrections() recurses into island slot docs (path-scoped repairs)"
```

---

## Task 3: Island/path rebuild version continuity (correctness pre-task)

**Files:**
- Modify: `packages/model/src/ops.ts`
- Test: `packages/model/src/ops.test.ts` (add) or `array-store.test.ts`

**Interfaces:**
- Consumes: `doc.store` version (via `[...doc.store.chunks()][0].version` for arrayStore), `arrayStore(runs, version?)`.
- Produces: after ANY op (splice / mark / island / path), the outer store's version is **strictly greater** than before — never reset to 0.

- [ ] **Step 1: Write the failing test** — an island/path op must not reset version. **Construct the fixture:** a doc with an island, advanced by several splices so `version > 0`, then apply a path-scoped island op.

```ts
import { expect, test } from "vitest";
import { applyOp } from "./ops.js";
// before = a doc containing an island, advanced by splices so store version > 0
test("island/path rebuild keeps store version monotonic (no reset to 0)", () => {
  const before = /* doc with island, version > 0 */;
  const v0 = [...before.store.chunks()][0]!.version;
  const after = applyOp(before, /* an island or path-scoped op */);
  const v1 = [...after.store.chunks()][0]!.version;
  expect(v1).toBeGreaterThan(v0); // currently resets to 0 -> FAIL
});
```

- [ ] **Step 2: Run — expect FAIL** (rebuild resets to 0). Run: `pnpm -s test packages/model/src/ops.test.ts`

- [ ] **Step 3: Fix `ops.ts`** — the island/path branches that rebuild via `arrayStore([...doc.store.runs()])` must pass a version: `arrayStore([...doc.store.runs()], prevVersion + 1)` where `prevVersion = [...doc.store.chunks()][0]!.version`. This prevents a memo-cache collision in M2 (a reset-to-0 could equal a prior real version and serve a stale segment).

- [ ] **Step 4: Run — expect PASS.** Run: `pnpm -s test packages/model/src/ops.test.ts && pnpm -s test`

- [ ] **Step 5: Commit**

```bash
git add packages/model/src/ops.ts packages/model/src/ops.test.ts
git commit -m "fix(model): island/path rebuild keeps store version monotonic (M2 memo-cache correctness)"
```

---

## Task 4: Pin `blockAt` strictly-preceding semantics vs the M2 consumer

**Files:**
- Test: `packages/model/src/sumtree.test.ts` and `packages/model/src/array-store.test.ts` (add a shared-semantics test)

**Interfaces:**
- Consumes: `store.blockAt(liveOffset): PositionId | null`.
- Produces: a committed test pinning the contract the projector relies on: `blockAt(o)` = id of the nearest LIVE marker whose live position is **strictly less than `o`** (a marker does not precede itself at its own offset — the block containing live offset `o` is the marker immediately before it); `null` if no marker precedes. This is what the projector uses in Task 8 to attach a dirty chunk's inline to its containing block.

  **RECONCILED (verified against the implementation, 2026-07-19):** the draft contract below
  originally stated `≤ o` with `blockAt(2)=M` for the marker at its own offset 2. Both backends
  (`array-store.ts`, `sumtree.ts`) already implement, and were already unit-tested for (see the
  pre-existing `"blockAt finds the nearest preceding marker id..."` tests in each `*.test.ts`),
  **strictly-less-than**: `blockAt(2)` returns `null`, not `M`, because a marker does not precede
  itself. The two backends agree with each other (differential-harness-consistent); the contract
  text here was corrected to match that shared, already-tested reality rather than the other way
  around. Task 8 must consume `blockAt` under the strictly-less-than reading: to find the block
  containing a chunk that *starts with* a marker, callers need `blockAt(o + 1)` or must special-case
  "the chunk's own leading marker, if any."

- [ ] **Step 1: Write the test** (both backends) — pin the boundary cases.

```ts
// For a doc: [text "ab"(0,1)] [marker M(2)] [text "cd"(3,4)]
// blockAt(0)=null (no marker precedes 'a'); blockAt(1)=null;
// blockAt(2)=null (AT the marker's own offset — it does not precede itself);
// blockAt(3)=M; blockAt(4)=M.
test.each([["arrayStore", arrayStore], ["sumTree", sumTree]] as const)(
  "blockAt returns the containing block marker (strictly-preceding contract) [%s]",
  (_name, mk) => {
    const s = mk([text(pid("b",0),"ab"), marker(pid("b",2),"paragraph"), text(pid("b",3),"cd")]);
    expect(s.blockAt(0)).toBeNull();
    expect(s.blockAt(2)).toBeNull();
    expect(s.blockAt(4)).toEqual(pid("b",2));
  });
```

- [x] **Step 2: Run.** Run: `pnpm -s test packages/model/src/sumtree.test.ts packages/model/src/array-store.test.ts`. RESULT: the original `≤ o` draft FAILED against both backends (both returned `null` at the marker's own offset, not `M`) — confirmed by direct probe before writing the committed test. Both backends agree with each other, so per the reconciliation rule this is a contract restatement, not a backend bug: the committed test (and this brief) now encode the real, both-backends-agreeing strictly-less-than semantics.

- [ ] **Step 3: Commit**

```bash
git add packages/model/src/sumtree.test.ts packages/model/src/array-store.test.ts
git commit -m "test(model): pin blockAt strictly-preceding contract (both backends) for M2 assembly"
```

---

## Task 5: Mark index — sorted resolved boundaries, per-chunk overlap, attrs equivalence

**Files:**
- Create: `packages/projection/src/mark-index.ts`
- Test: `packages/projection/src/mark-index.test.ts`

**Interfaces:**
- Consumes: `doc.markOps` (`MarkOp {id,type,action,start,end,value?}`), `resolveAnchor(doc, anchor): number`, `pidCompare`, `attrsEqual`, `EMPTY_ATTRS`, `positionCount`.
- Produces:
  ```ts
  export interface ResolvedMark { readonly op: MarkOp; readonly s: number; readonly e: number } // resolved [s,e)
  export interface MarkIndex {
    attrsAt(offset: number): Attrs;                        // MUST equal attributesAt(doc, offset) for all offsets
    overlap(lo: number, hi: number): readonly ResolvedMark[]; // ops whose resolved [s,e) intersects [lo,hi)
  }
  export const buildMarkIndex: (doc: Doc) => MarkIndex;   // resolves every op's anchors once, sorts boundaries
  ```

- [ ] **Step 1: Write the failing test** — `attrsAt` equals `attributesAt` at every offset (the equivalence oracle).

```ts
import { expect, test } from "vitest";
import { pid, text, doc, addMark, tx, apply, attributesAt, positionCount } from "@zettel/model";
import { buildMarkIndex } from "./mark-index.js";

test("mark index attrsAt == attributesAt at every offset (overlapping marks)", () => {
  let d = doc(text(pid("b", 0), "abcdef"));
  d = apply(d, tx({ origin: "t", agent: "a" }, addMark(d, 1, 5, "bold", pid("a", 0), true)));
  d = apply(d, tx({ origin: "t", agent: "b" }, addMark(d, 3, 6, "italic", pid("b", 0), true)));
  const idx = buildMarkIndex(d);
  for (let o = 0; o < positionCount(d); o++) expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));
});
```

- [ ] **Step 2: Run — expect FAIL** (`buildMarkIndex` undefined). Run: `pnpm -s test packages/projection/src/mark-index.test.ts`

- [ ] **Step 3: Implement `mark-index.ts`** — resolve each `op.start`/`op.end` via `resolveAnchor` once into `ResolvedMark[]`. `attrsAt(offset)`: LWW fold over marks with `s <= offset < e` (winner per type by `pidCompare(op.id, cur.id) > 0`, `add` wins → value ?? true, `remove` → absent) — identical rule to `attributesAt`, just over the pre-resolved list. `overlap(lo, hi)`: return marks with `s < hi && e > lo`. First cut: a sorted array of resolved marks + linear scan bounded by a binary-search lower bound. (Interval tree deferred — ADR only if it dominates.)

- [ ] **Step 4: Add a fast-check property (numRuns 500)** generating random marks and asserting `attrsAt(o)` deep-equals `attributesAt(d, o)` for all `o`. Run — expect PASS: `pnpm -s test packages/projection/src/mark-index.test.ts`

- [ ] **Step 5: Commit**

```bash
git add packages/projection/src/mark-index.ts packages/projection/src/mark-index.test.ts
git commit -m "feat(projection): mark index — resolved-boundary attrsAt (== attributesAt oracle) + chunk overlap"
```

---

## Task 6: `projector()` tracer — per-chunk memo + simple assembly, bit-identical to fresh

**Files:**
- Create: `packages/projection/src/projector.ts`, `packages/projection/src/projector.test.ts`
- Modify: `packages/projection/src/index.ts`
- Create: `packages/fuzz/src/projection-differential.test.ts`

**Interfaces:**
- Consumes: `doc.store.chunks()` (each `{id, version, runs}`), `buildMarkIndex` (Task 5), `assembleForest` (Task 1), run/tombstone rules.
- Produces:
  ```ts
  export interface Projector { project(doc: Doc): ProjTree; recomputes(): number /* chunks recomputed on last project */ }
  export const projector: () => Projector;
  ```

- [ ] **Step 1: Write the failing test** — a fresh projector equals `project` on a hand doc, and after an edit. **Use `JSON.stringify` for equality — do NOT import `stableStringify` from `@zettel/fuzz` (projection must not depend on fuzz).**

```ts
import { expect, test } from "vitest";
import { pid, text, marker, doc, apply, tx, spliceAt } from "@zettel/model";
import { project } from "./project.js";
import { projector } from "./projector.js";

test("projector matches fresh project on first call and after an edit", () => {
  const p = projector();
  let d = doc(marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello"));
  expect(JSON.stringify(p.project(d))).toBe(JSON.stringify(project(d)));
  d = apply(d, tx({ origin: "t", agent: "a" }, spliceAt(d, 3, 0, [text(pid("a", 0), "X")])));
  expect(JSON.stringify(p.project(d))).toBe(JSON.stringify(project(d)));
});
```

- [ ] **Step 2: Run — expect FAIL** (`projector` undefined). Run: `pnpm -s test packages/projection/src/projector.test.ts`

- [ ] **Step 3: Implement `projector.ts` (tracer — simple assembly).**
  - Cache: `Map<ChunkId, { version: number; fingerprint: string; items: SegItem[] }>`.
  - `project(doc)`:
    1. `idx = buildMarkIndex(doc)`. Walk `doc.store.chunks()` in order, tracking `chunkLo` (running live offset = sum of prior chunks' live lengths). For each chunk, `chunkHi = chunkLo + liveLen(chunk)`. Compute `fingerprint` = compact string over `idx.overlap(chunkLo, chunkHi)`: for each op `` `${idKey(op.id)}:${op.action}:${s-chunkLo}-${e-chunkLo}:${valueKey(op.value)}` ``, joined — **for EVERY chunk** (never skipped — correctness; see comment in Step 6 of Task 7).
    2. A chunk is **dirty** if absent from cache, or `version` differs, or `fingerprint` differs. Recompute dirty chunks' `SegItem[]` (segment `chunk.runs`, skipping tombstones; attrs via `idx.attrsAt(absoluteOffset)`); reuse cached `items` otherwise. Count recomputes.
    3. Concatenate all chunks' `items` in order → flat `SegItem[]`. Call `assembleForest(items)` (Task 1) — its seam-merge collapses per-char items AND cross-chunk seams, then block-groups + parent-corrects + builds the forest.
    4. **Evict** cache keys absent from the current chunk-id set. Save the current `chunkId → {version, fingerprint, items}` for next call.
  - `recomputes()` returns the last pass's dirty-recompute count.

- [ ] **Step 4: Run — expect PASS.** Run: `pnpm -s test packages/projection/src/projector.test.ts`

- [ ] **Step 5: Wire the differential harness** — `packages/fuzz/src/projection-differential.test.ts`: reuse the generators + `makeDoc`/`specToOp`/`applyOp`/`stableStringify` from `packages/fuzz/src/conformance.ts` and `differential.test.ts`. Build a doc on `sumTree`, hold ONE `projector()`, apply each op, and after every op assert `stableStringify(p.project(doc)) === stableStringify(project(doc))`. Also run an `arrayStore`-based leg (near-vacuous, sanity). numRuns 500 small + 60 large.

```ts
test("incremental projector == fresh project after every op (sumTree, deep trees)", () => {
  fc.assert(fc.property(arbBigBaseRuns, arbBigSpecs, (base, specs) => {
    const p = projector();
    let d = makeDoc(base, sumTree);
    let plan = makeDoc(base, arrayStore);
    expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
    specs.forEach((spec, i) => {
      const op = specToOp(plan, spec, i); plan = applyOp(plan, op); d = applyOp(d, op);
      expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
    });
  }), { numRuns: 60 });
});
```

- [ ] **Step 6: Run — expect PASS.** Run: `pnpm -s test packages/fuzz/src/projection-differential.test.ts`. If red: the tracer has a memo bug (stale segment / missed fingerprint / seam) — fix until bit-identical. This is the correctness gate.

- [ ] **Step 7: Export + commit.** Add `export { projector } from "./projector.js"; export type { Projector } from "./projector.js";` to `packages/projection/src/index.ts`.

```bash
git add packages/projection/src/projector.ts packages/projection/src/projector.test.ts packages/projection/src/index.ts packages/fuzz/src/projection-differential.test.ts
git commit -m "feat(projection): projector() tracer — per-chunk memo, bit-identical to fresh project (differential gate)"
```

---

## Task 7: Non-vacuity self-check, identity, bounded dirty set, named regressions

**Files:**
- Modify: `packages/fuzz/src/projection-differential.test.ts`
- Modify: `packages/projection/src/projector.ts` (fingerprint comment)

**Interfaces:**
- Consumes: `projector()`, `recomputes()`, `project`.
- Produces: proof the gate can fail + the identity/bounded-dirty/regression assertions.

- [ ] **Step 1: Non-vacuity self-check** — a deliberately broken projector must fail the differential. Add a `brokenProjector()` (dirtying disabled: after the first pass, always reuse cached items even when version/fingerprint change) in the test file and assert it diverges.

```ts
test("differential catches a broken projector (dirtying disabled)", () => {
  const bp = brokenProjector();
  let d = doc(text(pid("b", 0), "abc"));
  bp.project(d);
  d = apply(d, tx({ origin: "t", agent: "a" }, spliceAt(d, 1, 0, [text(pid("a", 0), "Z")])));
  expect(stableStringify(bp.project(d))).not.toBe(stableStringify(project(d))); // stale -> diverges
});
```

- [ ] **Step 2: Identity test** — 0 chunks changed AND 0 mark changes ⇒ `recomputes() === 0`. **Fixture: a multi-chunk `sumTree` doc (>200 live positions so >1 leaf).**

```ts
test("identity: re-projecting an unchanged doc recomputes 0 chunks", () => {
  const p = projector();
  const d = /* sumTree doc, >200 positions */;
  p.project(d);
  p.project(d);
  expect(p.recomputes()).toBe(0);
});
```

- [ ] **Step 3: Bounded dirty set** — a single splice into a multi-chunk `sumTree` doc dirties ≤ 3 chunks (ADR 007 chunk-id stability). **Fixture: sumTree doc ~2000 positions (many leaves).**

```ts
test("single splice dirties <= 3 chunks (chunk-id stability, ADR 007)", () => {
  const p = projector();
  let d = /* sumTree doc, ~2000 positions */;
  p.project(d);
  d = apply(d, tx({ origin: "t", agent: "a" }, spliceAt(d, 900, 0, [text(pid("a", 0), "X")])));
  p.project(d);
  expect(p.recomputes()).toBeLessThanOrEqual(3);
});
```

- [ ] **Step 4: Named regression — boundary-hop via tombstone collapse.** Build >2 chunks with a bold mark whose END anchor is deep in a later chunk D; then delete the marked span so its end collapse-point resolves into an earlier, UNEDITED chunk B (B's version never bumps, yet its rendered attrs change). Assert incremental == fresh. **The reviewer must confirm the fixture genuinely crosses a chunk boundary** (print chunk count / boundaries if unsure).

```ts
test("regression: tombstone-collapse moves a mark boundary into an unedited chunk", () => {
  const p = projector();
  let d = /* sumTree, >2 chunks, bold span ending in a later chunk */;
  p.project(d);
  d = /* delete the marked span so the end collapses into an earlier chunk */;
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
});
```

- [ ] **Step 5: Named regression — bias-neighbor hop.** Delete a boundary-adjacent position so a mark boundary's biased anchor lands in a different chunk; assert incremental == fresh.

- [ ] **Step 6: Add the "never skip fingerprints" comment** in `projector.ts` at the fingerprint loop:

```ts
// CORRECTNESS, not optimization: recompute the fingerprint for EVERY chunk each pass. A tombstone
// collapse can move a mark's effective boundary into a chunk whose version never bumped (see the
// projection-differential "tombstone-collapse" regression). Skipping this to save time silently
// corrupts attributes on an unedited chunk.
```

- [ ] **Step 7: Run — expect PASS (all).** Run: `pnpm -s test packages/fuzz/src/projection-differential.test.ts`

- [ ] **Step 8: Commit**

```bash
git add packages/fuzz/src/projection-differential.test.ts packages/projection/src/projector.ts
git commit -m "test(projection): non-vacuity self-check, identity, bounded-dirty-set(<=3), tombstone/bias regressions"
```

---

> **Post-profile redesign (2026-07-19).** The diagnostic profile showed the per-chunk-memo tracer
> misses the latency bar ~20× via three fixed O(n)-per-keystroke costs (the dirty set itself is
> already bounded). Tasks 8–10 remove them, one mechanism per task, re-benchmarking between; Task 11
> is the final bench + verdict. Full design + correctness argument: [docs/m2-incremental-redesign.md](../../m2-incremental-redesign.md).
> The projector's public interface (`project(doc)`, `recomputes()`) is unchanged throughout; the
> projection-differential harness (Task 6/7) gates every step — correctness cannot regress.

## Task 8: Delta-driven dirtying (kill the O(chunks·marks) fingerprint pass)

**Files:** Modify `packages/projection/src/projector.ts`; add a diagnostic assertion to `packages/fuzz/src/projection-differential.test.ts`.

**Interfaces:** Consumes Task 6's chunk cache; `doc.markOps` (append-only); chunk live-offset bounds; `buildMarkIndex` (still per-call for now — Task 9 makes it incremental). Produces: dirty detection in O(chunks) + O(Δmarks·log n), NO per-chunk fingerprint. `project`/`recomputes` signatures unchanged.

- [ ] **Step 1: Replace the fingerprint-every-chunk dirty test** with delta-driven dirtying (per [design note](../../m2-incremental-redesign.md) Mechanism 1). Hold across calls: `prevChunkVersion: Map<ChunkId,number>`, `prevMarkOpCount`. On `project(newDoc)`: (a) **splice-dirty** = chunks new or version-bumped vs `prevChunkVersion` (O(chunks)); (b) **mark-dirty** = for each op in `newDoc.markOps.slice(prevMarkOpCount)`, resolve its `[s,e)` in `newDoc` and add every chunk its interval overlaps; (c) dirty = union; rebuild those, reuse cached items for the rest. Remove the fingerprint field/computation. Keep eviction.
- [ ] **Step 2: Run the differential + Task 7 assertions — expect GREEN unchanged.** `pnpm -s test packages/fuzz/src/projection-differential.test.ts packages/projection/src/projector.test.ts`. The corpus already includes marks/splices/turnInto/indent on multi-chunk sumTree docs; if delta-dirtying ever misses a chunk, incremental diverges from fresh and this throws. If RED, the delta logic is wrong (likely a mark whose interval overlaps a chunk you didn't dirty) — fix; do NOT re-add the fingerprint to paper over it.
- [ ] **Step 3: Confirm the identity + bounded-dirty tests still hold** (0 change ⇒ 0 recompute; single splice ⇒ ≤3). These are the delta path's own guarantees now.
- [ ] **Step 4: Re-run the diagnostic sweep** (the uncommitted `projection-bench.ts` from profiling, or a quick inline run at 100k) and record in the ledger that the fingerprint cost is gone. Commit.

```bash
git add packages/projection/src/projector.ts packages/fuzz/src/projection-differential.test.ts
git commit -m "perf(projection): delta-driven dirtying (version-diff ∪ mark-delta) replaces the O(chunks·marks) fingerprint pass"
```

---

## Task 9: Incremental mark index (kill the per-call `buildMarkIndex` rebuild)

**Files:** Modify `packages/projection/src/mark-index.ts` (add a stateful/incremental variant) and `packages/projection/src/projector.ts` (use it); `packages/projection/src/mark-index.test.ts`.

**Interfaces:** Consumes `doc.markOps` delta + the projector's `(spliceOffset, δ)` from its change detection. Produces resolved marks maintained across calls in O(marks-past-splice) arithmetic + O(Δmarks·log n), NOT a full O(marks·log n) rebuild. `attrsAt`/`overlap` semantics unchanged (still == `attributesAt`).

- [ ] **Step 1: Add an incremental mark index** (design note Mechanism 2): keep `resolved: ResolvedMark[]` across calls; on a mark append resolve+insert the one op; on a splice at live offset `o` with live-length delta `δ`, shift resolved boundaries `≥ o` by `δ`. The projector derives `(o, δ)`: `o` = live-offset start of the first splice-dirty chunk, `δ` = `newLiveLength − prevLiveLength`. If >1 disjoint dirty region in a single call, fall back to a full rebuild that call. Keep the pure `buildMarkIndex` as the oracle/fallback.
- [ ] **Step 2: Unit + property test** — the incremental index's `attrsAt` still deep-equals `attributesAt` at every offset across a random op sequence (extend `mark-index.test.ts`'s property to drive the INCREMENTAL index through splices+marks, comparing to `attributesAt` on the current doc each step).
- [ ] **Step 3: Wire into the projector; run the differential — expect GREEN unchanged.** If RED, a shift is wrong (likely the `(o, δ)` derivation or the multi-region fallback) — fix; the pure `buildMarkIndex` remains the fallback oracle.
- [ ] **Step 4: Re-run the diagnostic sweep; record the buildMarkIndex cost is gone. Commit.**

```bash
git add packages/projection/src/mark-index.ts packages/projection/src/mark-index.test.ts packages/projection/src/projector.ts
git commit -m "perf(projection): incremental mark index (edit-shift, not full rebuild) — attrsAt oracle preserved"
```

---

## Task 10: Block-incremental assembly (kill the full `assembleForest` rebuild)

**Files:** Modify `packages/projection/src/projector.ts`; add a block-level identity assertion to `packages/fuzz/src/projection-differential.test.ts`.

**Interfaces:** Consumes the dirty-chunk set (Task 8), `store.blockAt` (Task 4 contract: nearest live marker strictly before `o`; special-case a chunk that starts with a marker), `assembleForest`'s seam-merge. Produces assembly in O(dirty blocks' items + blocks), not O(positions).

- [ ] **Step 1: Per-block inline cache** (design note Mechanism 3) — `Map<BlockId, InlineNode[]>`; a block is dirty iff an overlapping chunk is dirty; re-assemble only dirty blocks (concat their chunks' cached `SegItem` inline + seam-merge via `attrsEqual`); reuse cached inline for clean blocks; rebuild the forest O(blocks). Evict vanished block ids.
- [ ] **Step 2: Differential + Task 7 tests GREEN unchanged** (cost change, not output). `pnpm -s test packages/fuzz/src/projection-differential.test.ts packages/projection/src/projector.test.ts`.
- [ ] **Step 3: Block-level identity assertion** — editing one block re-assembles ≤ k blocks (instrument a block-recompute counter). Add to the differential test file.
- [ ] **Step 4: Re-run the diagnostic sweep; record assembleForest cost is gone. Commit.**

```bash
git add packages/projection/src/projector.ts packages/fuzz/src/projection-differential.test.ts
git commit -m "perf(projection): block-incremental assembly — O(dirty blocks) per keystroke"
```

---

## Task 11: Final keystroke benchmark + verdict

**Files:** Finalize `packages/fuzz/src/bench/projection-bench.ts`; create `docs/m2-projection-verdict.md`; root `package.json` (`bench:projection`).

- [ ] **Step 1: Finalize `projection-bench.ts`** — `sumTree` doc at N = 100k and 1M, marker every ~100, mark boundary every ~20 chars with overlapping bold/italic/link. Held `projector()`, warm up, mixed keystroke loop: insert / delete / mark-toggle / `turnInto`. **Mark-toggle ranges must reflect real editing** — mostly small (selection-sized), occasional large — so p95 measures the typical path and the inherent O(range) tail is reported separately, not hidden. Also one **island-bearing doc** (table with cells) → its p99. Record p50/p95/p99 + the `recomputes()` histogram + the per-phase breakdown (to confirm all three O(n) costs are gone).
- [ ] **Step 2: Add script + run.** `"bench:projection": "tsx packages/fuzz/src/bench/projection-bench.ts"` (`--expose-gc`/`--max-old-space-size` if 1M needs it). `pnpm bench:projection`. Paste REAL numbers.
- [ ] **Step 3: Write `docs/m2-projection-verdict.md`** — before/after (tracer vs incremental) tables, verdict against **p95 < 2 ms @100k, < 8 ms @1M**, the recompute distribution, the island p99, and the O(range) wide-toggle tail called out honestly. If anything still misses, say so and name the cause (e.g. O(chunks) version-diff floor → store-side changed-chunk signal ADR is the escape). Name `project`/`attributesAt` as the retained oracles.
- [ ] **Step 4: Full fuzz suite with incrementality ON — GREEN.** `ZETTEL_EXHAUSTIVE=1 pnpm -s test packages/fuzz/src/projection-differential.test.ts`. Record in the verdict.
- [ ] **Step 5: Commit.**

```bash
git add packages/fuzz/src/bench/projection-bench.ts docs/m2-projection-verdict.md package.json
git commit -m "bench(projection): M2 incremental projector — keystroke latency + verdict (before/after the redesign)"
```

---

## Slice exit check

- [ ] `pnpm test` green (incl. the projection differential against both backends) and `pnpm typecheck` clean.
- [ ] Incremental projector bit-identical to fresh `project` across the fuzz corpus; non-vacuity self-check proves the gate fails on a broken projector.
- [ ] Identity: 0 changes ⇒ 0 recompute. Bounded dirty set: single splice ⇒ ≤ 3 chunks recomputed (sumTree).
- [ ] Named regressions (tombstone-collapse boundary-hop, bias-neighbor hop) committed and green.
- [ ] Benchmark records p50/p95/p99 @100k & 1M + recompute distribution + island-doc p99 in `docs/m2-projection-verdict.md`, with an honest pass/miss verdict.
- [ ] Pre-tasks (Tasks 1–4) landed first; `attributesAt`/`project` retained as oracles; `Doc.store` still polymorphic.

## Known limitations (log, out of scope)

- Per-slot island incremental projection (slots re-project wholesale in M2; optimize only if the bench p99 demands it).
- Interval tree for the mark index (sorted array first cut; ADR if it dominates).
- Store-side changed-chunk signal (candidate ADR if O(chunks) dirty-detection dominates at 1M — the only legal escape, since the fingerprint pass is correctness not optimization).
- Undo/redo (next slice), M3 UI, EditContext, store structural sharing (M1-deferred).
