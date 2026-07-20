# Project-Phase Sublinearization (Task 1: overlap fix) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement
> this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the mark index's `overlap()` O(marks) candidate walk (measured 60.2% / 39.5 ms per
keystroke @1M) with a splice-stable, rank-keyed augmented interval tree so `overlap()` is O(log marks + k).

**Architecture:** A flat `Int32Array` segment tree over `byStart` document order storing each subtree's
max **end-rank** (a mark's index in `byEnd` — a splice-stable integer). Rebuilt only on mark-add
(O(marks), `offsetOf`-free); reused verbatim on splices (document order is stable). `overlap(lo,hi)`
resolves **only** two window boundaries (O(log marks) `offsetOf`), walks the segment tree in pure integer
comparisons, then resolves + exact-filters the small result set. Plus committed, env-flagged sub-phase
attribution instrumentation (three milestones have needed it — it's infrastructure).

**Tech Stack:** TypeScript strict (noUncheckedIndexedAccess, verbatimModuleSyntax), ESM, pnpm monorepo,
vitest + fast-check. No classes (factory + closure), no dependencies.

## Global Constraints

- **No classes** — factories closing over state; the existing `createPositionIndexedMarkIndex` closure.
- **No dependencies** — hand-rolled segment tree; `Int32Array` is a built-in.
- **`arrayStore`, `buildMarkIndex`, `project()`, `attributesAt()` are untouched oracles** — signatures
  and behavior unchanged; they gate the new code.
- **`overlap()`'s public contract stays EXACT** — returns precisely the marks whose resolved `[s,e)`
  intersects `[lo,hi)`, in `doc.markOps` (`seq`) order. Never a superset (the step-4 filter enforces it).
- **`MarkIndex` / `PositionIndexedMarkIndex` public interface, `foldAttrsAt`, `attrsAt`, `insertSorted`,
  `orderKey`, `ResolvedMark` shape — unchanged.**
- **Space discipline (pin verbatim in code comments):** ranks compare **full-space** (document order),
  boundaries resolve **live-space**, boundary ties **resolve toward inclusion** (superset safe — step-4
  filter cleans false positives; omission is the bug). Within a resolved-tie group, `byStart`/`byEnd`
  internal order is arbitrary — correctness never depends on it because rounding spans the whole group.
- **Projector-local, mutable, NOT retained per version** — reproduce the ADR 011 rider paragraph verbatim
  as a header comment (see spec).
- TS strict green + full suite green after every task.

---

## Task 1: Committed env-flagged sub-phase attribution instrumentation + bench

**Files:**
- Modify: `packages/projection/src/projector.ts` (add timers + exports)
- Modify: `packages/projection/src/index.ts` (re-export the timing accessors)
- Create: `packages/fuzz/src/bench/project-phase-attribution.ts`
- Modify: `package.json` (root — add `bench:attrib` script)

**Interfaces:**
- Produces: `setProjPhases(on: boolean): void`, `resetProjPhases(): void`,
  `projPhaseTimings(): ProjPhaseTimings` (a snapshot object with keys `pass1_chunklist`, `splice_dirty`,
  `mark_dirty`, `addops`, `pass2_overlap`, `pass2_fold`, `pass2_total`, `pass3_blocks`, `pass4_forest`,
  `calls`). Consumed by the attribution bench.

- [ ] **Step 1: Add the timing scaffold to `projector.ts`** (top of file, after imports)

```ts
// ── Sub-phase attribution (committed, env-flagged; zero-cost when off) ─────────
// Third milestone to need project() sub-phase attribution (M2, secondary-index,
// project-phase-sublinearization). A measurement needed three times is
// infrastructure, not scratch. `ZETTEL_PROJ_PHASES=1` (or setProjPhases(true))
// enables per-pass wall-time accumulation; OFF by default with only a boolean
// check per pass (no performance.now() calls) so it cannot perturb normal-path
// numbers. `setProjPhases`/`resetProjPhases`/`projPhaseTimings` are the bench API.
export interface ProjPhaseTimings {
  pass1_chunklist: number; splice_dirty: number; mark_dirty: number; addops: number;
  pass2_overlap: number; pass2_fold: number; pass2_total: number;
  pass3_blocks: number; pass4_forest: number; calls: number;
}
const phaseAcc: ProjPhaseTimings = {
  pass1_chunklist: 0, splice_dirty: 0, mark_dirty: 0, addops: 0,
  pass2_overlap: 0, pass2_fold: 0, pass2_total: 0, pass3_blocks: 0, pass4_forest: 0, calls: 0,
};
let phasesOn = process.env["ZETTEL_PROJ_PHASES"] === "1";
export const setProjPhases = (on: boolean): void => { phasesOn = on; };
export const resetProjPhases = (): void => {
  (Object.keys(phaseAcc) as (keyof ProjPhaseTimings)[]).forEach((k) => { phaseAcc[k] = 0; });
};
export const projPhaseTimings = (): ProjPhaseTimings => ({ ...phaseAcc });
const _t = (): number => (phasesOn ? performance.now() : 0);
const _acc = (k: keyof ProjPhaseTimings, t0: number): void => { if (phasesOn) phaseAcc[k] += performance.now() - t0; };
```

- [ ] **Step 2: Wrap each pass in `project()` and split `buildChunkItems`.** In `project()`: increment
  `phaseAcc.calls` when on; bracket pass 1 (chunk-list build) → `pass1_chunklist`; the splice-dirty loop
  → `splice_dirty`; the new-ops mark-dirty loop → `mark_dirty`; the `markIndex` build/`addOps` block →
  `addops`; the whole pass-2 `for (const c of chunks)` loop → `pass2_total`; the pass-3 block-assembly
  (from the `blocksOrder` build through `blockCache = nextBlockCache; lastBlockRecomputes = …`) →
  `pass3_blocks`; the pass-4 forest block (from `const byId = …` through `blockRawCache = byId;
  lastForestRecomputes = …`) → `pass4_forest`. In `buildChunkItems`, time the `idx.overlap(...)` call →
  `pass2_overlap` and the per-run item loop → `pass2_fold`. Use `const t0 = _t(); … _acc("key", t0);`.
  (See the profile-pass instrumentation in this repo's history for exact bracket points — same points,
  now committed and env-gated.)

- [ ] **Step 3: Re-export from `index.ts`**

```ts
export { setProjPhases, resetProjPhases, projPhaseTimings } from "./projector.js";
export type { ProjPhaseTimings } from "./projector.js";
```

- [ ] **Step 4: Create the attribution bench** `packages/fuzz/src/bench/project-phase-attribution.ts`.
  It mirrors `projection-bench.ts`'s fixture (`buildBaseRuns` marker-every-100, `buildMarkOps`
  bold/italic/link overlapping) and keystroke generator (`genKeystroke`: insert/delete/toggleMark/turnInto
  + front-edit + wide-toggle probabilities), then: warm up the projector (untimed), `resetProjPhases()`,
  `setProjPhases(true)`, replay the pre-generated op stream timing `project()` per keystroke,
  `setProjPhases(false)`, and print per-phase total-ms + µs/keystroke + share of summed sub-phases (with
  `pass2_overlap`/`pass2_fold` shown as sub-components of `pass2_total`). Env-overridable
  `ATTRIB_N1/ATTRIB_ITERS1/ATTRIB_N2/ATTRIB_ITERS2` (defaults 100_000/1000, 1_000_000/300). Assert
  `summed ≈ measured project mean` as a self-check that attribution is near-total. (The complete,
  working script exists at `<scratchpad>/project-phase-attribution.ts.keep` from the profile pass —
  adapt its imports to the committed `setProjPhases/resetProjPhases/projPhaseTimings` accessors instead
  of the reverted `__phase*` names.)

- [ ] **Step 5: Add the root script.** In `package.json` scripts:
  `"bench:attrib": "node --expose-gc --max-old-space-size=24576 --import tsx packages/fuzz/src/bench/project-phase-attribution.ts"`

- [ ] **Step 6: Zero-cost-when-off gate.** Run `pnpm bench:projection` with `ZETTEL_PROJ_PHASES` unset;
  confirm the project-phase p50/mean are within noise of the pre-instrumentation baseline (the numbers in
  ADR 011: ~4.4 ms @100k / ~65 ms @1M project mean). Record it in the task report. The timers must not
  perturb the normal path.

- [ ] **Step 7: Capture the BEFORE number.** Run `pnpm bench:attrib` (reduced iters are fine for the
  smoke, then a full run). Confirm it reproduces the ~60% `pass2_overlap` share. Record the full 100k +
  1M attribution in the task report — this is the milestone's before-number.

- [ ] **Step 8: Verify + commit**

Run: `pnpm -s typecheck && pnpm -s test`
Expected: typecheck clean; all tests pass (instrumentation changes no behavior).
```bash
git add packages/projection/src/projector.ts packages/projection/src/index.ts \
  packages/fuzz/src/bench/project-phase-attribution.ts package.json
git commit -m "feat(projection): committed env-flagged sub-phase attribution + bench:attrib"
```

---

## Task 2: overlap() → splice-stable rank-keyed augmented interval tree

**Files:**
- Modify: `packages/projection/src/mark-index.ts`
- Modify/Test: `packages/projection/src/mark-index.test.ts`

**Interfaces:**
- Consumes: existing `byStart`/`byEnd` `MarkEntry[]`, `insertSorted`, `orderKey`, `lowerBoundIdx`,
  `resolveAnchor`, `foldAttrsAt`.
- Produces: unchanged public `overlap(lo,hi): readonly ResolvedMark[]` and `attrsAt` — internals rewritten.

- [ ] **Step 1: Add a mutable `endRank` to `MarkEntry` + an `upperBoundIdx` helper.**

```ts
// `endRank` = this entry's index in `byEnd` (document-order rank of its END anchor),
// assigned on each rebuild. Splice-stable between mark-adds (document order is
// stable under splice); mutated in place on rebuild to avoid a per-rebuild Map alloc.
interface MarkEntry { readonly op: MarkOp; readonly seq: number; endRank: number }

// First index i in a document-order-sorted array with orderKey(keyOf(arr[i])) > target.
const upperBoundIdx = (doc: Doc, arr: readonly MarkEntry[], keyOf: (op: MarkOp) => AnchorRef, target: number): number => {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (orderKey(doc, keyOf(arr[mid]!.op)) <= target) lo = mid + 1; else hi = mid;
  }
  return lo;
};
```
Update the two `insertSorted` `entry` construction sites (in `indexOps`) to include `endRank: -1`.

- [ ] **Step 2: Add the segment-tree state + `rebuild()` to the closure** (in
  `createPositionIndexedMarkIndex`, alongside `byStart`/`byEnd`):

```ts
let dirty = true;            // rebuild the rank/segment tree lazily on the next overlap after a mark-add
let seg = new Int32Array(0); // heap-indexed segment tree over byStart order; leaf i = byStart[i].endRank, internal = max
let segSize = 0;             // number of leaves rounded up to a power of two

// Rebuild the end-rank of every entry and the max-end-rank segment tree over
// byStart order. O(marks), offset-free (integer ranks only; NO resolveAnchor).
// Called lazily from overlap() when `dirty` (i.e. after a mark-add). Splices never
// dirty it: document order — hence every byEnd index / rank — is stable under a
// splice (ADR 006/007), so the tree stays valid until a mark is actually added.
const rebuild = (): void => {
  for (let r = 0; r < byEnd.length; r++) byEnd[r]!.endRank = r; // end-rank = byEnd index
  const n = byStart.length;
  let size = 1;
  while (size < n) size <<= 1;
  segSize = size;
  seg = new Int32Array(2 * size).fill(-1); // -1 = padding/empty leaf: never satisfies endRank >= loEndRank (>=0)
  for (let i = 0; i < n; i++) seg[size + i] = byStart[i]!.endRank;
  for (let i = size - 1; i >= 1; i--) seg[i] = Math.max(seg[2 * i]!, seg[2 * i + 1]!);
  dirty = false;
};
```

- [ ] **Step 3: Dirty the tree only on mark-add.** In `addOps`, set `dirty` when marks were actually
  added (a pure splice pass — `newOps` empty — must NOT dirty it):

```ts
const addOps = (newDoc: Doc, newOps: readonly MarkOp[]): void => {
  currentDoc = newDoc;
  if (newOps.length > 0) { indexOps(newOps); dirty = true; }
};
```
(`indexOps(doc.markOps)` in the factory seeds `byStart`/`byEnd`; `dirty` starts `true`, so the first
`overlap` builds the tree.)

- [ ] **Step 4: Write the STRICT-boundary overlap increment** (deliberately incomplete — resolves each
  boundary on the entry's EXACT resolved value, the naive assumption that `byStart`/`byEnd` are sorted by
  resolved value; they are sorted by `orderKey`, so resolved values are non-monotonic under bias/collapse).
  Add the segment-tree descent + exact filter (both correct and kept):

```ts
// report leaves in [0, hiRank) with endRank >= thr; integer-only, prune subtree max < thr. O(log n + k).
const reportGE = (node: number, nl: number, nr: number, hiRank: number, thr: number, out: MarkEntry[]): void => {
  if (nl >= hiRank || seg[node]! < thr) return;          // out of prefix, or subtree max below threshold
  if (nr - nl === 1) { out.push(byStart[nl]!); return; } // qualifying real leaf (nl < hiRank <= n)
  const mid = (nl + nr) >> 1;
  reportGE(2 * node, nl, mid, hiRank, thr, out);
  reportGE(2 * node + 1, mid, nr, hiRank, thr, out);
};

const overlap = (lo: number, hi: number): readonly ResolvedMark[] => {
  if (dirty) rebuild();
  const n = byStart.length;
  if (n === 0) return [];
  // STRICT (WIP — replaced in Step 6): binary-search on EXACT resolved values.
  const hiRank = /* first i with resolveAnchor(byStart[i].start) >= hi */ 0; // TODO strict impl
  const loEndRank = /* first i with resolveAnchor(byEnd[i].end) >= lo */ 0;   // TODO strict impl
  const hits: MarkEntry[] = [];
  if (hiRank > 0) reportGE(1, 0, segSize, hiRank, loEndRank, hits);
  const out: (ResolvedMark & { readonly seq: number })[] = [];
  for (const entry of hits) {
    const s = resolveAnchor(currentDoc, entry.op.start);
    const e = resolveAnchor(currentDoc, entry.op.end);
    if (s < hi && e > lo) out.push({ op: entry.op, s, e, seq: entry.seq }); // exact filter — contract stays EXACT
  }
  out.sort((a, b) => a.seq - b.seq);
  return out.map(({ op, s, e }) => ({ op, s, e }));
};
```
Implement the two strict `TODO` searches as plain binary searches over the resolved values. Run
`pnpm -s test packages/projection/src/mark-index.test.ts` — the position-indexed property suites
(`runPositionIndexedSequence`, 300 runs each) are expected to go **RED** on a random tombstone doc
(resolved-value non-monotonicity omits a mark). If they pass by luck, proceed to Step 5's deterministic
witness, which is constructed to force red.

- [ ] **Step 5: Add the deterministic RED-first regression** to `mark-index.test.ts` — the named
  tombstone-collapse + bias-neighbor witness, tie group inserted in reverse document order, with
  **self-validating preconditions** so it can never false-green:

```ts
test("overlap: tombstoned end-anchors collapsing to one live offset at a boundary (reverse-insert tie group)", () => {
  // Base: a,b,c,d,e,f (base:0..5) across three runs so a mid delete tombstones a contiguous span.
  let d: Doc = { store: sumTree([text(pid("base", 0), "ab"), text(pid("base", 2), "cd"), text(pid("base", 4), "ef")]), markOps: [] };
  const idx = createPositionIndexedMarkIndex(d);
  // Insert in REVERSE document order of their END positions (m1 end@3 before m2 end@2):
  //   m1 = link  [0,3) — link's endBias is "after" (a live after-anchor: resolved = offsetOf+1)
  //   m2 = bold  [0,2) — bold's endBias is "before" (resolved = offsetOf)
  d = applyOp(d, addMark(d, 0, 3, "link", pid("m1", 0), true));  idx.addOps(d, d.markOps.slice(-1));
  d = applyOp(d, addMark(d, 0, 2, "bold", pid("m2", 0), true));  idx.addOps(d, d.markOps.slice(-1));
  // Tombstone live offsets [2,4) → deletes c(base:2),d(base:3); base:2 and base:3 now dead & contiguous.
  d = applyOp(d, spliceAt(d, 2, 2)); idx.addOps(d, d.markOps.slice(-1)); // no new markOps; hands over currentDoc
  // PRECONDITIONS (self-validating — assert the scenario actually holds, else the doc needs adjusting):
  const m1 = d.markOps.find((o) => o.id.agent === "m1")!, m2 = d.markOps.find((o) => o.id.agent === "m2")!;
  const e1 = resolveAnchor(d, m1.end), e2 = resolveAnchor(d, m2.end);
  expect(e1).toBe(e2); // distinct dead end-anchors collapse to the SAME live offset (the tie at the boundary)
  // Assert overlap is EXACT (no omission — inclusion rounding; no spurious — step-4 filter) at every offset,
  // via the oracle, across a window straddling the collapse boundary:
  for (let o = 0; o < positionCount(d); o++) expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));
});
```
Run it — **RED against the Step-4 strict increment** (one of the two collapsed-end marks is omitted at
the boundary). (Ensure `positionCount`, `spliceAt`, `text`, `pid`, `applyOp`, `addMark`, `resolveAnchor`,
`attributesAt`, `sumTree` are imported in the test file — most already are.)

- [ ] **Step 6: Replace the strict boundaries with orderKey-based inclusion bounds** (correct + splice-
  stable). Reuse `lowerBoundIdx` (first index with `orderKey >= target`) and the new `upperBoundIdx`:

```ts
  // INCLUSION-rounded, full-space boundaries (orderKey = offsetOf collapse-point, monotonic along the
  // sorted arrays and CONSTANT across a resolved-tie group, so a whole tie group lands on one side):
  //   hiRank    : first byStart index whose start could NOT be < hi  => prefix [0,hiRank) = starts that
  //               could be < hi. orderKey(start) <= true start <= orderKey(start)+1, so upper-bounding on
  //               orderKey(start) at hi includes every start truly < hi (superset; step-4 filter cleans).
  //   loEndRank : first byEnd index whose end could exceed lo (orderKey(end) >= lo). endRank >= loEndRank
  //               is the integer test the segment tree runs — pure full-space rank comparison.
  const hiRank = upperBoundIdx(currentDoc, byStart, (o) => o.start.ref, hi);
  const loEndRank = lowerBoundIdx(currentDoc, byEnd, (o) => o.end.ref, lo);
```
Delete the strict `TODO` lines. Run the regression + both property suites + the duplicate-id property —
all **GREEN**. The only resolves per query are now: the two boundary searches (O(log marks) `offsetOf`)
and the k results (exact filter). Zero per-candidate, zero per-node.

- [ ] **Step 7: Pin the space-discipline + projector-local rider comments.** Add, as header comments on
  the segment-tree section and on `overlap`, the space-discipline paragraph and the ADR-011 projector-
  local/mutable-not-retained-per-version rider (verbatim from the spec), including the reverse-tie-group
  arbitrariness note.

- [ ] **Step 8: Green the full projection gate.**

Run: `pnpm -s test packages/projection packages/fuzz/src/projection-differential.test.ts`
Expected: mark-index suites, the new regression, and the projection differential (incremental `projector()`
== pure `project()`) all pass.

- [ ] **Step 9: Verify + commit**

Run: `pnpm -s typecheck && pnpm -s test`
Expected: all green.
```bash
git add packages/projection/src/mark-index.ts packages/projection/src/mark-index.test.ts
git commit -m "feat(projection): overlap() -> splice-stable rank-keyed interval tree (O(log marks + k))"
```

---

## Task 3: Re-profile + cascade decision gate

**Files:** none (measurement + judgment; the controller runs this, not an implementer subagent).

- [ ] **Step 1: Capture the AFTER number.** Run `pnpm bench:attrib` (full 100k + 1M). Record the new
  `pass2_overlap` share + µs/keystroke and the end-to-end `pnpm bench:projection` p50/p95 vs the bar.
- [ ] **Step 2: Confirm the win.** `pass2_overlap` should drop from ~60% to a small share; overlap
  µs/keystroke from ~O(marks) toward O(log marks + k). Note GC/allocation on mark-add keystrokes (the
  route-B trigger — only escalate to a balanced-BST insert if GC regressed).
- [ ] **Step 3: Decision gate (no new design).** Per ADR 011: if the re-profile still misses the bar
  (expected at 1M — the O(blocks) passes 3+4 now dominate), the **O(blocks) incrementalization is the
  automatic next task, same milestone** — append it to this plan and continue. If the bar is met at both
  scales, write the milestone verdict (honest-miss template) and stop for sign-off.

---

## Self-Review notes

- **Spec coverage:** interval tree (Task 2), rank-keyed offset-free build (Step 2), boundary-resolve-only
  query (Step 6), space discipline + inclusion (Steps 4–6), exact filter (Step 4), tombstone-collapse +
  bias-neighbor RED regression with reverse-tie-group + self-validating preconditions (Step 5), committed
  env-flagged attribution + zero-cost gate (Task 1), projector-local rider (Step 7), cascade decision
  (Task 3). All present.
- **Type consistency:** `MarkEntry` gains a mutable `endRank`; `seg`/`segSize` are closure locals;
  `upperBoundIdx` mirrors `lowerBoundIdx`'s signature; `ProjPhaseTimings` keys match the bench's reads.
- **RED-first honesty:** the property fuzzer is the primary RED signal; the deterministic witness is the
  named documented case and cannot false-green (precondition asserts the collapse actually occurs).
