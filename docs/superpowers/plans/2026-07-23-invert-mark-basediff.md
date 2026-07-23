# Mark inversion by base-diff — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended)
> or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Replace `invert`'s per-op mark telescoping with a base-diff (splices-first, then diff `before`
vs the splice-undone doc `D`), closing the multi-mark+delete+revive undo gap and removing the fuzz's
one-mark cap.

**Architecture:** Within one `invert(t, before)`: invert splices by the existing id-stable revive/delete
logic; compute `D = apply(after, spliceInvs)` whose live-atom set equals `before`'s; diff marks per
touched `(path, type)` against the slot base and emit dominating fresh-id counter-ops restoring
`before`'s per-offset value; inverse tx = `spliceInvs ++ markCounterOps`. Full-slot walk is the
definition (Task 1); a restricted domain is the shipped optimization (Task 3) guarded by a standing
equivalence differential.

**Tech Stack:** TypeScript, `@zettel/model`, `@zettel/fuzz`, vitest, fast-check.

## Global Constraints

- **Round-trip oracle:** `apply(doc, invert(t, base).tx) ≡ base` on **live-atom identity AND effective
  marks over all types on all paths** (total comparison). This is the load-bearing property.
- **Public signatures unchanged:** `invert(t, before, alloc?) → Inverted`; barrier semantics
  (`island`/non-invertible op → `{ barrier: true }`); `compose`; the `History` group-undo/redo contract.
- **Counter-ops carry the undoer's id** (the passed `alloc`'s agent, or `t.meta.agent` in the fallback);
  ADR 012 cross-agent LWW **attribute/winner** assertions stay green with no changes. Exact counter-op
  *id-value* assertions do not exist in the suite (tests assert `attributesAt`), so none should need to.
- **No change** to `compose`/`rebase`/`reconcileOverLive`.
- **Test runner:** `pnpm -w exec vitest run <path>` (the `--filter <pkg> test` script is a no-op).
  Typecheck: `pnpm -w exec tsc -b`.
- Restriction (Task 3) ships in THIS slice; the equivalence differential proves it ≡ the full walk.

---

### Task 1: Diff-based `invert` (full-walk), with the RED-first named regression

**Files:**
- Modify: `packages/model/src/transaction.ts` (rewrite `invert`'s body; keep `invertSplice`, `opInvertible`, `compose`, `idsOf`)
- Modify: `packages/model/src/mark-invert.ts` (replace per-op `invertMarkOp` with a whole-tx `diffMarks`; keep `undoAllocator` only if still referenced, else remove)
- Test: `packages/model/src/invert-basediff.test.ts` (new — the named regression + core cases)

**Interfaces:**
- Consumes: `applyOp`, `Op`, `Splice`, `MarkChange` (`ops.ts`); `invertSplice` (kept, `transaction.ts`); `docAtPath` (`islands.ts`); `attributesAt`, `addMark`, `removeMark`, `MarkOp` (`marks.ts`); `resolveAnchor` (`anchor.ts`); `positionCount` (`doc.ts`); `createAllocator`, `Allocator` (`ids.ts`).
- Produces: `invert(t, before, alloc?)` — same signature, base-diff internals. `diffMarks(before, D, ops, alloc, domain?)` where `domain: "full" | "restricted"` (Task 1 always uses `"full"`; Task 3 wires `"restricted"` + the oracle).

- [ ] **Step 1: Write the failing regression test**

Create `packages/model/src/invert-basediff.test.ts`. The counterexample (a top-level Doc — no island —
so it isolates the mark-invert composition gap), asserted under BOTH allocator paths.

```ts
import { test, expect } from "vitest";
import {
  pid, text, doc, tx, apply, invert, attributesAt, positionCount, createAllocator,
  type Doc, type Transaction,
} from "@zettel/model";
import { addMark } from "@zettel/model";
import { spliceAt } from "@zettel/model";

// Effective-marks + live-atoms dump (live-only: undo-of-insert leaves an in-place tombstone,
// so `restored` legitimately carries more dead atoms than `before`).
const dump = (d: Doc): string => {
  const atoms: string[] = [];
  for (const r of d.store.runs()) {
    if (r.deleted || r.kind !== "text") continue;
    for (let i = 0; i < r.text.length; i++) atoms.push(`${r.startId.agent}:${r.startId.counter + i}:${r.text[i]}`);
  }
  const n = positionCount(d);
  const attrs: string[] = [];
  for (let o = 0; o < n; o++) attrs.push(JSON.stringify(attributesAt(d, o)));
  return `[${atoms.join(",")}][${attrs.join(",")}]`;
};

// Build the reproduced burst: mark bold@[1,2), insert 'B'@0, delete@3, mark bold@[2,3) (redundant).
const buildBurst = (before: Doc): Transaction => {
  let p = before;
  const ops = [] as Parameters<typeof tx>[1][];
  const step = (op: Parameters<typeof tx>[1]) => { ops.push(op); p = apply(p, tx({ origin: "op", agent: "z" }, op)); };
  step(addMark(p, 1, 2, "bold", pid("z", 0), true));
  step(spliceAt(p, 0, 0, [text(pid("z", 1), "B")], undefined, undefined));
  step(spliceAt(p, 3, 1, undefined, undefined, undefined, pid("z", 2)));
  step(addMark(p, 2, 3, "bold", pid("z", 3), true));
  return tx({ origin: "burst", agent: "z" }, ...ops);
};

const roundTrips = (before: Doc, alloc?: ReturnType<typeof createAllocator>): boolean => {
  const t = buildBurst(before);
  const after = apply(before, t);
  const inv = invert(t, before, alloc);
  if (inv.barrier !== false) throw new Error("burst reported as barrier");
  return dump(apply(after, inv.tx)) === dump(before);
};

test("REGRESSION: multi-mark + delete + revive round-trips (shared session allocator)", () => {
  const before = doc(text(pid("b", 0), "world"));
  expect(roundTrips(before, createAllocator("z", 1000))).toBe(true);
});

test("REGRESSION: multi-mark + delete + revive round-trips (allocator-less fallback)", () => {
  const before = doc(text(pid("b", 0), "world"));
  expect(roundTrips(before, undefined)).toBe(true);
});
```

- [ ] **Step 2: Run the regression — verify it FAILS against current telescoping code**

Run: `pnpm -w exec vitest run packages/model/src/invert-basediff.test.ts`
Expected: BOTH tests FAIL (`false` — `bold:true` clings to the revived atom). Confirms the test catches
the defect before any fix. (If either passes now, STOP — the repro isn't reproducing; re-derive.)

- [ ] **Step 3: Rewrite `invert` to base-diff (full-walk), and replace `invertMarkOp` with `diffMarks`**

In `packages/model/src/mark-invert.ts`, replace the per-op `invertMarkOp` with a whole-transaction
diff. Keep `sameMarkValue`.

```ts
import type { Allocator } from "./ids.js";
import { createAllocator } from "./ids.js";
import type { Doc } from "./doc.js";
import { positionCount } from "./doc.js";
import type { MarkOp } from "./marks.js";
import { attributesAt, addMark, removeMark } from "./marks.js";
import { resolveAnchor } from "./anchor.js";
import type { Op, MarkChange } from "./ops.js";
import { docAtPath, type Path } from "./islands.js";

const sameMarkValue = (a: unknown, b: unknown): boolean => a === b || (a === undefined && b === undefined);
const pathKey = (p: Path | undefined): string => (p ? JSON.stringify(p) : "");

// Fallback allocator when no shared allocator is threaded in (direct invert/test calls). Same-agent,
// seeded above every counter that agent could already hold — mirrors the splice fallback's high seed.
// Real undo/redo pass a dominating shared allocator, so this is the allocator-less path only.
export const fallbackAlloc = (agent: string): Allocator => createAllocator(agent, 2_000_000);

// Merge/sort [start,end) ranges into disjoint ascending segments.
const mergeRanges = (ranges: readonly [number, number][]): [number, number][] => {
  const sorted = [...ranges].filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: [number, number][] = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
};

// Domain over which a (slot, type) is diffed. "full" = the whole slot (the DEFINITION). "restricted"
// (Task 3) = the union of this type's mark-op spans in D ∪ revived segments.
const diffDomainFor = (
  DSlot: Doc, type: string, slotOps: readonly MarkChange[], revived: readonly [number, number][],
  mode: "full" | "restricted",
): [number, number][] => {
  if (mode === "full") return [[0, positionCount(DSlot)]];
  const spans: [number, number][] = [];
  for (const mc of slotOps) {
    if (mc.markOp.type !== type) continue;
    spans.push([resolveAnchor(DSlot, mc.markOp.start), resolveAnchor(DSlot, mc.markOp.end)]);
  }
  return mergeRanges([...spans, ...revived]);
};

// Emit fresh-id, dominating counter-ops restoring `beforeSlot`'s per-offset value for `type` over the
// offsets of [segStart,segEnd) where beforeSlot and DSlot disagree. Anchored in DSlot (final config).
const emitSegment = (
  beforeSlot: Doc, DSlot: Doc, type: string, segStart: number, segEnd: number,
  alloc: Allocator, path: Path | undefined, out: Op[],
): void => {
  let runStart = -1;
  let runVal: unknown = undefined;
  const flush = (end: number): void => {
    if (runStart < 0) return;
    const id = alloc.alloc(1)[0]!;
    const m = runVal === undefined
      ? removeMark(DSlot, runStart, end, type, id)
      : addMark(DSlot, runStart, end, type, id, runVal);
    out.push(path ? { ...m, path } : m);
    runStart = -1;
  };
  for (let o = segStart; o < segEnd; o++) {
    const va = attributesAt(beforeSlot, o)[type];
    const vd = attributesAt(DSlot, o)[type];
    if (sameMarkValue(va, vd)) { flush(o); continue; }
    if (runStart >= 0 && !sameMarkValue(va, runVal)) flush(o);
    if (runStart < 0) { runStart = o; runVal = va; }
  }
  flush(segEnd);
};

// Whole-transaction base-diff: for each touched (path,type), restore `before`'s marks over `D`.
export const diffMarks = (
  before: Doc, D: Doc, ops: readonly Op[], alloc: Allocator, mode: "full" | "restricted" = "full",
): Op[] => {
  const groups = new Map<string, { path: Path | undefined; marks: MarkChange[]; deleteIds: string[][] }>();
  for (const op of ops) {
    const path = op.path && op.path.length ? (op.path as Path) : undefined;
    const key = pathKey(path);
    let g = groups.get(key);
    if (!g) { g = { path, marks: [], deleteIds: [] }; groups.set(key, g); }
    if (op.op === "mark") g.marks.push(op as MarkChange);
    else if (op.op === "splice" && (op as { deleteIds?: unknown }).deleteIds) {
      const ids = (op as unknown as { deleteIds: { agent: string; counter: number }[] }).deleteIds;
      g.deleteIds.push(ids.map((i) => `${i.agent}:${i.counter}`));
    }
  }
  const out: Op[] = [];
  for (const { path, marks } of groups.values()) {
    if (marks.length === 0) continue;
    const beforeSlot = path ? docAtPath(before, path) : before;
    const DSlot = path ? docAtPath(D, path) : D;
    const revived = revivedSegments(DSlot, path, groups.get(pathKey(path))!.deleteIds.flat());
    const types = new Set(marks.map((m) => m.markOp.type));
    for (const type of types)
      for (const [s, e] of diffDomainFor(DSlot, type, marks, revived, mode))
        emitSegment(beforeSlot, DSlot, type, s, e, alloc, path, out);
  }
  return out;
};

// Offsets in DSlot occupied by the given (revived) atom ids — a safety superset of the diff domain.
const revivedSegments = (DSlot: Doc, _path: Path | undefined, deletedIds: readonly string[]): [number, number][] => {
  if (deletedIds.length === 0) return [];
  const want = new Set(deletedIds);
  const segs: [number, number][] = [];
  let o = 0;
  for (const r of DSlot.store.runs()) {
    if (r.deleted || r.kind !== "text") { if (!r.deleted) o += r.text.length; continue; }
    for (let i = 0; i < r.text.length; i++, o++) {
      const id = `${r.startId.agent}:${r.startId.counter + i}`;
      if (want.has(id)) segs.push([o, o + 1]);
    }
  }
  return segs;
};
```

Then in `packages/model/src/transaction.ts`, rewrite `invert` (keep `invertSplice`, `opInvertible`,
`compose`, `idsOf` exactly as they are):

```ts
import { diffMarks, fallbackAlloc } from "./mark-invert.js";
// ... (drop the old `invertMarkOp` import)

export const invert = (t: Transaction, before: Doc, alloc?: Allocator): Inverted => {
  if (!t.ops.every(opInvertible)) return { barrier: true };
  const after = t.ops.reduce(applyOp, before);
  // One allocator for BOTH splice livenessIds and mark counter-op ids.
  const a = alloc ?? fallbackAlloc(t.meta.agent);

  // 1. Invert splices, reverse op order (marks contribute nothing here).
  const spliceInvs: Op[] = [];
  for (let i = t.ops.length - 1; i >= 0; i--) {
    const op = t.ops[i]!;
    if (op.op !== "splice") continue;
    const path = op.path && op.path.length ? op.path : undefined;
    const invS = invertSplice(op as Splice, a);
    spliceInvs.push(path ? { ...invS, path } : invS);
  }
  // 2. D = after with splice inverses applied → live-atom set equals `before`'s.
  const D = spliceInvs.reduce(applyOp, after);
  // 3. Base-diff marks (full-walk in Task 1; "restricted" wired in Task 3).
  const markInvs = diffMarks(before, D, t.ops, a, "full");

  return { barrier: false, tx: { ops: [...spliceInvs, ...markInvs], meta: { ...t.meta, origin: `invert(${t.meta.origin})` } } };
};
```

- [ ] **Step 4: Run the regression — verify it PASSES**

Run: `pnpm -w exec vitest run packages/model/src/invert-basediff.test.ts`
Expected: BOTH tests PASS.

- [ ] **Step 5: Run the full model suite + typecheck**

Run: `pnpm -w exec vitest run packages/model packages/fuzz/src/undo-walk.test.ts && pnpm -w exec tsc -b`
(the `undo-walk` fuzz guards `History` group-undo composition — the rewrite changes intra-transaction op
ordering to splices-then-marks, so composition must be re-proven here, not deferred.)
Expected: all green. Blast radius is confirmed SMALL — `invertMarkOp`/`undoAllocator` have **no symbol
importers**: `mark-invert.test.ts`, `history.test.ts`, and `view-dom/src/marks-gate.test.ts` mention
them only in **prose comments**, and all three test through the public `invert` and assert via
`attributesAt` (the effective-marks contract base-diff preserves). So `mark-invert.test.ts` should pass
UNCHANGED and become a free regression guard for the new code. Update the now-stale prose comments in
those three files (comment-only, no assertion/logic changes). Confirm neither symbol is re-exported from
`packages/model/src/index.ts` (grep — currently they are not), then delete both functions. Do NOT weaken
any ADR-012 winner assertion — if one goes red, the base-diff changed a WINNER, a real regression to
fix, not an assertion to edit.

- [ ] **Step 6: Commit**

```bash
git add packages/model/src/transaction.ts packages/model/src/mark-invert.ts packages/model/src/invert-basediff.test.ts packages/model/src/mark-invert.test.ts
git commit -m "fix(invert): base-diff mark inversion (full-walk) — close multi-mark undo gap"
```

---

### Task 2: Remove the fuzz's one-mark cap

**Files:**
- Modify: `packages/fuzz/src/path-invert-differential.test.ts` (drop the `arbOpDesc` cap; rewrite the stale root-cause comment)

**Interfaces:**
- Consumes: the fixed `invert` from Task 1.
- Produces: an uncapped round-trip corpus (multi-mark bursts now generated).

- [ ] **Step 1: Remove the cap**

Replace the capped `arbOpDesc` (lines ~135-143) with the uncapped array:

```ts
const arbOpDesc: fc.Arbitrary<readonly OpDesc[]> = fc.array(arbOpDescRaw, { minLength: 1, maxLength: 5 });
```

Delete the multi-paragraph "Collapse every mark descriptor after the first…" comment block (lines
~108-134) and replace with a one-line pointer:

```ts
// Multi-mark bursts are now first-class: invert() uses base-diff mark inversion (a mark op that is a
// forward no-op still gets neutralized over its coverage in D), so mark(bold)+delete+mark(bold)
// interleavings round-trip. See docs/superpowers/specs/2026-07-23-invert-mark-basediff-design.md.
```

- [ ] **Step 2: Run the uncapped corpus**

Run: `pnpm -w exec vitest run packages/fuzz/src/path-invert-differential.test.ts`
Expected: PASS (the fix from Task 1 makes multi-mark bursts round-trip). If it fails, the counterexample
is a NEW case the fix missed — return to Task 1's `diffMarks`, do not re-cap.

- [ ] **Step 3: Commit**

```bash
git add packages/fuzz/src/path-invert-differential.test.ts
git commit -m "test(fuzz): remove one-mark cap — base-diff makes multi-mark bursts round-trip"
```

---

### Task 3: Restrict the diff domain + full-walk equivalence oracle

**Files:**
- Modify: `packages/model/src/transaction.ts` (switch `diffMarks` call to `"restricted"`)
- Test: `packages/fuzz/src/invert-domain-equivalence.test.ts` (new — restricted ≡ full over the uncapped corpus)

**Interfaces:**
- Consumes: `diffMarks(before, D, ops, alloc, mode)` (Task 1), `invert`.
- Produces: `invertWith(t, before, alloc, mode)` — a test-visible entry that threads the domain mode, so the oracle can build both inverses from identical inputs. Export it from `@zettel/model` (thin wrapper; production `invert` calls `invertWith(..., "restricted")`).

- [ ] **Step 1: Expose the domain mode on `invert` (internal seam)**

In `transaction.ts`, factor the body into `invertWith(t, before, alloc, mode)` and make `invert`
delegate with `"restricted"`:

```ts
export const invertWith = (t: Transaction, before: Doc, alloc: Allocator | undefined, mode: "full" | "restricted"): Inverted => {
  if (!t.ops.every(opInvertible)) return { barrier: true };
  const after = t.ops.reduce(applyOp, before);
  const a = alloc ?? fallbackAlloc(t.meta.agent);
  const spliceInvs: Op[] = [];
  for (let i = t.ops.length - 1; i >= 0; i--) {
    const op = t.ops[i]!;
    if (op.op !== "splice") continue;
    const path = op.path && op.path.length ? op.path : undefined;
    const invS = invertSplice(op as Splice, a);
    spliceInvs.push(path ? { ...invS, path } : invS);
  }
  const D = spliceInvs.reduce(applyOp, after);
  const markInvs = diffMarks(before, D, t.ops, a, mode);
  return { barrier: false, tx: { ops: [...spliceInvs, ...markInvs], meta: { ...t.meta, origin: `invert(${t.meta.origin})` } } };
};

export const invert = (t: Transaction, before: Doc, alloc?: Allocator): Inverted => invertWith(t, before, alloc, "restricted");
```

Export `invertWith` from `packages/model/src/index.ts`.

- [ ] **Step 2: Write the equivalence differential**

Create `packages/fuzz/src/invert-domain-equivalence.test.ts`: reuse the seed/foldOp machinery pattern
from `path-invert-differential.test.ts`, build a random burst `t`, and assert `apply(after, restricted)`
and `apply(after, full)` produce the SAME dump (both against the same `before`, same allocator seed).

```ts
// (imports + the same seed()/foldOp()/dump() helpers as path-invert-differential.test.ts)
import { invertWith } from "@zettel/model";

test("restricted-domain invert ≡ full-walk invert over the uncapped corpus", () => {
  fc.assert(fc.property(arbOpDesc, (descs) => {
    const before = seed();
    let probe = before; const ops: Op[] = [];
    for (let i = 0; i < descs.length; i++) {
      const r = foldOp(probe, descs[i]!, i); if (!r) continue; ops.push(r.op); probe = r.next;
    }
    if (ops.length === 0) return;
    const t = tx({ origin: "burst", agent: OP_AGENT }, ...ops);
    const after = apply(before, t);
    const full = invertWith(t, before, createAllocator(OP_AGENT, UNDO_ALLOC_START), "full");
    const restricted = invertWith(t, before, createAllocator(OP_AGENT, UNDO_ALLOC_START), "restricted");
    if (full.barrier !== false || restricted.barrier !== false) throw new Error("unexpected barrier");
    const a = dump(apply(after, full.tx)), b = dump(apply(after, restricted.tx));
    if (a !== b) throw new Error(`domain divergence:\n full      =${a}\n restricted=${b}`);
  }), { numRuns: 1500 });
});
```

- [ ] **Step 3: Run the equivalence oracle + the uncapped round-trip + model suite**

Run: `pnpm -w exec vitest run packages/fuzz/src/invert-domain-equivalence.test.ts packages/fuzz/src/path-invert-differential.test.ts packages/model && pnpm -w exec tsc -b`
Expected: all green (restricted matches full; both round-trip). If they diverge, the restriction is too
narrow — widen the domain in `diffDomainFor` (do NOT relax the oracle).

- [ ] **Step 4: Commit**

```bash
git add packages/model/src/transaction.ts packages/model/src/index.ts packages/fuzz/src/invert-domain-equivalence.test.ts
git commit -m "perf(invert): restrict mark-diff domain, pinned ≡ full-walk by a standing differential"
```

---

### Task 4: Island-cell seam test (pin 2) + undo→redo→undo exactness (pin 3)

**Files:**
- Test: `packages/model/src/invert-basediff.test.ts` (extend — add the island-cell + redo cases)

**Interfaces:**
- Consumes: `invert`, `apply`, `tableIsland`/`cellKey` (`@zettel/test-islands`), `History` undo/redo (`@zettel/model`).

- [ ] **Step 1: Add the island-cell mark-undo test (pin 2 — per-slot base-diff seam)**

A path-scoped multi-mark burst inside a table cell round-trips; the diff is against the slot base. Use
the `CELL_PATHS`/`seed` shape from `path-invert-differential.test.ts` but as a deterministic unit test
(fixed burst: `mark bold [1,2)` in cell 0, `delete@2` in cell 0, `mark bold [1,2)` in cell 0). Assert
`dump(apply(after, invert(t, before).tx)) === dump(before)` using the multi-slot dump.

- [ ] **Step 2: Add the undo→redo→undo exactness test (pin 3)**

Drive `History`: commit an edit, `undo`, `redo`, `undo`; assert the doc (and its projection if
convenient) is stable across the cycle — `redo` inverts the undo entry against its stored base and must
reproduce the same result each pass.

```ts
import { emptyHistory, commit, undo, redo, createAllocator } from "@zettel/model";
// ... build a doc + a multi-mark burst tx t against base `d0`; h = commit(emptyHistory("z"), t, d0)
// const u1 = undo(h, apply(d0, t), createAllocator("z", 5000));
// const r1 = redo(u1.history, u1.doc, createAllocator("z", 6000));
// const u2 = undo(r1.history, r1.doc, createAllocator("z", 7000));
// expect(dump(u1.doc)).toBe(dump(u2.doc)); expect(dump(r1.doc)).toBe(dump(apply(d0, t)));
```

Confirm the exact `History` undo/redo signatures against `packages/model/src/history.ts` before writing
(the plan's calls are indicative; match the real return shapes `{ doc, history }`).

- [ ] **Step 3: Run + commit**

Run: `pnpm -w exec vitest run packages/model/src/invert-basediff.test.ts`
Expected: PASS.
```bash
git add packages/model/src/invert-basediff.test.ts
git commit -m "test(invert): island-cell per-slot base-diff seam + undo→redo→undo exactness"
```

---

### Task 5: Two-row undo bench + war-stories entry

**Files:**
- Create: `packages/fuzz/src/invert-bench.ts` (a plain script — not a vitest gate — printing two latency rows)
- Modify: `docs/war-stories.md` (append the lesson)

**Interfaces:**
- Consumes: `invert`, `apply`, doc/mark builders.

- [ ] **Step 1: Write the bench script**

`packages/fuzz/src/invert-bench.ts`: build (a) a large doc (~100k text atoms) with a single bold toggle
transaction, invert it N times, report median ms; (b) a moderate doc with a heavy-mark transaction
(hundreds of overlapping mark ops), invert N times, report median ms. Print two labelled rows. Run via
`pnpm -w exec tsx packages/fuzz/src/invert-bench.ts` (or `node --import tsx`). Confirm `tsx` is available
in the workspace; if not, use a `.test.ts` guarded by `test.skip` that logs timings when run explicitly.

- [ ] **Step 2: Run the bench, capture numbers for the verdict**

Run the script; record both rows. Expected: small-txn/large-doc is O(touched range), not O(doc) — a
few ms; large-txn/heavy-marks scales with mark count. Numbers go in the verdict (Task-6/verdict step).

- [ ] **Step 3: Append the war-stories entry**

Add to `docs/war-stories.md`:

```markdown
## Capping the harness is a bug report (2026-07-23)

The multi-mark undo gap hid behind a deliberate cap in `path-invert-differential.test.ts`: the corpus
generated at most one mark op per burst. The cap was added to keep the fuzz green — which is exactly the
tell. The defect was `invert` drifting from the blessed base-diff design (undo-slice §B) into per-op
telescoping against forward states; a surviving forward-no-op mark widened onto a revived atom that no
inverse neutralized. **Lesson: if you find yourself narrowing the harness to keep it green, you have
found a bug, not a scope boundary. The narrowing should page the architect.** Fixed by restoring the
base-diff (splices-first, then diff `before` vs the splice-undone doc), with the cap removed in the same
slice and a full-walk equivalence differential guarding the shipped local optimization.
```

- [ ] **Step 4: Commit**

```bash
git add packages/fuzz/src/invert-bench.ts docs/war-stories.md
git commit -m "bench(invert): two-row undo latency + war-story (capping the harness = a bug report)"
```

---

## After all tasks
- Final whole-branch review (superpowers:requesting-code-review, most capable model) over `main..HEAD`.
- Verdict: `docs/invert-mark-basediff-verdict.md` — confirm base-diff (not symptom patch), the RED-first
  regression under both allocators, the equivalence oracle, redo exactness, ADR-012 attribution
  unchanged, the two bench rows, and name the island-cell seam test as the weld to the barrier-lift
  slice. Then superpowers:finishing-a-development-branch.
