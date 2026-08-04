# Keypress Fallback Observability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a derived-layer fallback on the keypress path cheap when hit, and impossible to hit — or to stop reporting — silently.

**Architecture:** Three ordered workstreams. (1) Hoist anchor resolution out of `blockMarks`' per-offset loop so a fallback `classify` costs milliseconds. (2) A read-only audit of every keypress-downstream derived layer, producing one exposure-ranked table and stopping there. (3) A `FallbackSink` mirroring the existing `SkipSink`, tier-1 gates asserting zero fallback hits over a shared fuzz corpus, a per-layer positive-control canary so reporting cannot vanish, and an ADR 022 amendment.

**Tech Stack:** TypeScript (Node native type-stripping via tsx), vitest, pnpm workspaces, fast-check for property tests.

## Global Constraints

- **Spec:** `docs/superpowers/specs/2026-08-03-keypress-fallback-observability-design.md`. Every task's requirements implicitly include it.
- **ADR 022 enforcement:** perf gates for derived read-side state spy on **call counts, never wall time**, so a bound "cannot hide behind a fast machine".
- **Never push.** Merging to local `main` is normal slice work; pushing is Julian's call alone (CLAUDE.md).
- **Do not build a two-seat concurrency fixture.** `agent/editor-derives-from-store` owns it. Cite it as a pending corpus member if it has not landed.
- **Unlanded docs are cited by name, never linked.** A link that does not resolve on `main` is a broken promise.
- **Workstream 2 is read-only** except for Workstream 1. Anything else that looks fixable goes in the table, not a commit.
- **Test paths must be reachable by a runner** (`scripts/test-files-are-reachable.test.ts`). Vitest collects `packages/*/src/**/*.test.ts`, `tools/newsprint/web/**/*.test.ts`, `scripts/**/*.test.ts`.
- **Verification commands:** `pnpm -w exec vitest run`, `CI=true pnpm -w typecheck`, `pnpm --dir tools/newsprint build`, `pnpm --dir tools/butler test`, and `scripts/loaded-suite-repro.sh` for load-dependent flakes.

## File Structure

| File | Responsibility |
| --- | --- |
| `packages/marginalia/src/comments.ts` | MODIFY — `blockMarks` hoists anchor resolution out of its offset loop |
| `packages/marginalia/src/block-marks-equivalence.test.ts` | CREATE — differential proof the new `blockMarks` equals the old, plus a call-count gate |
| `docs/superpowers/audits/2026-08-03-keypress-fallback-audit.md` | CREATE — the ranked table; the deliverable of Workstream 2 |
| `packages/model/src/fallback.ts` | CREATE — `Fallback`, `FallbackSink`, `fallbackCollector`; mirrors `skip.ts` |
| `packages/model/src/fallback.test.ts` | CREATE — collector semantics |
| `packages/fuzz/src/op-corpus.ts` | CREATE — the shared, named op corpus |
| `packages/fuzz/src/op-corpus.test.ts` | CREATE — every named member is present and distinct |
| per-layer gate files | CREATE — instantiated from the audit table, one per row (see Task 10) |
| `docs/decisions/022-keypress-derived-state-locality.md` | MODIFY — the amendment |

---

## Workstream 1 — Make the fallback cheap

### Task 1: Hoist anchor resolution out of `blockMarks`

`attributesAt(doc, offset)` rebuilds `retiredSet(doc.markOps)` and calls `resolveAnchor` on **both anchors of every mark op** — on every call. `blockMarks` calls it once per live offset, so a block of N offsets costs N × markOps × 2 `resolveAnchor`. On the roadmap record that was ~20k offsets and made `resolveAnchor` 76.5% of a 711 ms undo.

The resolved range of a mark op does not change while we sweep one block. Resolve every live op once, then sweep integer comparisons. The per-offset winner rule (`pidCompare`, highest wins, `add` publishes its value) is preserved exactly.

**Files:**
- Modify: `packages/marginalia/src/comments.ts` (`blockMarks`, ~line 358)
- Test: `packages/marginalia/src/block-marks-equivalence.test.ts`

**Interfaces:**
- Consumes: `attributesAt`, `retiredSet`, `isLiveClaim`, `resolveAnchor`, `pidCompare` from `@zettel/model`; `MarkOp`, `Doc` types.
- Produces: `blockMarks` keeps its exact signature `(body: Doc, start: number, end: number) => ReplyMarkSpan[]`. No caller changes.

- [ ] **Step 1: Write the failing differential test**

Create `packages/marginalia/src/block-marks-equivalence.test.ts`:

```ts
import { describe, expect, test, vi } from "vitest";
import fc from "fast-check";
import { addMark, apply, doc, marker, pid, spliceAt, text, tx, type Doc } from "@zettel/model";
import * as model from "@zettel/model";
import { __debugBlockMarks } from "./comments.js";

const meta = { origin: "t", agent: "a" } as const;

// A body with several overlapping marks over known offsets. Overlap matters: the winner rule
// (highest pidCompare per type) only has anything to decide where ranges overlap.
const markedBody = (marks: readonly { from: number; to: number; type: string; value?: string }[]): Doc => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefghijklmnop"));
  marks.forEach((m, i) => {
    d = apply(d, tx(meta, addMark(d, m.from, m.to, pid("m", i), m.type, m.value)));
  });
  return d;
};

// THE EQUIVALENCE. The optimisation is only allowed if it is invisible: same spans, same order,
// same values, for every arrangement of overlapping marks.
describe("blockMarks per-run equals blockMarks per-offset", () => {
  test("overlapping marks of the same type resolve to the same winner", () => {
    const d = markedBody([
      { from: 1, to: 9, type: "bold" },
      { from: 5, to: 13, type: "bold" },
      { from: 3, to: 7, type: "link", value: "https://example.com" },
    ]);
    expect(__debugBlockMarks.perRun(d, 1, 17)).toEqual(__debugBlockMarks.perOffset(d, 1, 17));
  });

  test("a mark covering the whole range, and one covering nothing", () => {
    const d = markedBody([{ from: 1, to: 17, type: "bold" }, { from: 4, to: 4, type: "italic" }]);
    expect(__debugBlockMarks.perRun(d, 1, 17)).toEqual(__debugBlockMarks.perOffset(d, 1, 17));
  });

  test("random overlapping arrangements agree", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            from: fc.integer({ min: 1, max: 16 }),
            len: fc.integer({ min: 0, max: 8 }),
            type: fc.constantFrom("bold", "italic", "code"),
          }),
          { minLength: 0, maxLength: 6 },
        ),
        (raw) => {
          const d = markedBody(raw.map((r) => ({ from: r.from, to: Math.min(17, r.from + r.len), type: r.type })));
          expect(__debugBlockMarks.perRun(d, 1, 17)).toEqual(__debugBlockMarks.perOffset(d, 1, 17));
        },
      ),
      { numRuns: 500 },
    );
  });
});

// THE POINT OF THE CHANGE, as a call count rather than a stopwatch (ADR 022): anchor resolution
// happens per mark op, not per offset. Wall time would pass on a fast machine with the bug intact.
test("resolveAnchor is called per mark op, not per offset", () => {
  const spy = vi.spyOn(model, "resolveAnchor");
  const d = markedBody([{ from: 1, to: 9, type: "bold" }, { from: 5, to: 13, type: "italic" }]);
  spy.mockClear();

  __debugBlockMarks.perRun(d, 1, 17);

  // 2 live mark ops x 2 anchors = 4. Sweeping 16 offsets must not multiply that.
  expect(spy.mock.calls.length, "anchor resolution must be hoisted out of the offset loop").toBeLessThanOrEqual(4);
  spy.mockRestore();
});
```

- [ ] **Step 2: Run it and watch it fail for the right reason**

```bash
pnpm -w exec vitest run packages/marginalia/src/block-marks-equivalence.test.ts
```

Expected: FAIL — `__debugBlockMarks` is not exported from `./comments.js`. That is the correct first failure; the export comes next.

- [ ] **Step 3: Implement the per-run resolution and the debug seam**

In `packages/marginalia/src/comments.ts`, keep the existing `blockMarks` body but rename it `blockMarksPerOffset` (it becomes the differential oracle, not dead code — the test above is its only caller). Add above it:

```ts
// One live mark op with its anchors already resolved. Resolving is the expensive half of
// `attributesAt` -- `resolveAnchor` walks the id-hamt -- and a mark's resolved range cannot move
// while we sweep a single block, so it is hoisted out of the offset loop. Measured cause: with the
// resolution inside the loop, `resolveAnchor` was 76.5% of a 711ms undo on the roadmap record.
interface ResolvedMark {
  readonly type: string;
  readonly id: PositionId;
  readonly action: MarkOp["action"];
  readonly value: string | undefined;
  readonly from: number;
  readonly to: number;
}

const resolveLiveMarks = (body: Doc): ResolvedMark[] => {
  const retired = retiredSet(body.markOps);
  const out: ResolvedMark[] = [];
  for (const op of body.markOps) {
    if (!isLiveClaim(op, retired)) continue; // ADR 019: retired by name, or a retirement itself
    const from = resolveAnchor(body, op.start);
    const to = resolveAnchor(body, op.end);
    if (to <= from) continue; // empty range covers no offset; skipping it changes no answer
    out.push({ type: op.type, id: op.id, action: op.action, value: typeof op.value === "string" ? op.value : undefined, from, to });
  }
  return out;
};

// The same span-coalescing sweep as before, reading pre-resolved ranges instead of calling
// `attributesAt` per offset. The winner rule is unchanged and deliberately spelled out rather than
// delegated: highest `pidCompare` per type wins, and only an `add` publishes an attribute.
const blockMarks = (body: Doc, start: number, end: number): ReplyMarkSpan[] => {
  const marks = resolveLiveMarks(body);
  const spans: ReplyMarkSpan[] = [];
  const open = new Map<string, { from: number; value?: string | undefined }>();
  const winner = new Map<string, ResolvedMark>();

  for (let o = start; o < end; o++) {
    winner.clear();
    for (const m of marks) {
      if (o < m.from || o >= m.to) continue;
      const cur = winner.get(m.type);
      if (cur === undefined || pidCompare(m.id, cur.id) > 0) winner.set(m.type, m);
    }
    for (const [type, s] of [...open]) {                       // close spans no longer present
      const w = winner.get(type);
      if (w === undefined || w.action !== "add") {
        spans.push({ type, from: s.from - start, to: o - start, value: s.value });
        open.delete(type);
      }
    }
    for (const [type, w] of winner) {                          // open new spans
      if (w.action !== "add") continue;
      if (!open.has(type)) open.set(type, { from: o, value: w.value });
    }
  }
  for (const [type, s] of open) spans.push({ type, from: s.from - start, to: end - start, value: s.value });
  return spans.sort((a, b) => a.from - b.from || (a.type < b.type ? -1 : 1));
};

// Test-only seam: the equivalence gate needs both implementations side by side. Exported under a
// `__debug` name so it reads as a test affordance at every call site, never as public API.
export const __debugBlockMarks = { perRun: blockMarks, perOffset: blockMarksPerOffset };
```

Add `PositionId`, `MarkOp`, `pidCompare`, `retiredSet`, `isLiveClaim`, `resolveAnchor` to the existing `@zettel/model` import if not already present.

- [ ] **Step 4: Run the equivalence and call-count tests**

```bash
pnpm -w exec vitest run packages/marginalia/src/block-marks-equivalence.test.ts
```

Expected: PASS, all four tests. If the property test fails, the winner rule diverged — compare against `attributesAt` in `packages/model/src/marks.ts:48` rather than adjusting the test.

- [ ] **Step 5: Prove the call-count gate can fail**

Temporarily move `resolveLiveMarks(body)` inside the `for (let o = ...)` loop, re-run, and confirm the `resolveAnchor` test goes red while the equivalence tests stay green. Restore. This proves the gate measures hoisting rather than correctness — they must fail for different reasons.

- [ ] **Step 6: Full verification**

```bash
pnpm -w exec vitest run && CI=true pnpm -w typecheck && pnpm --dir tools/newsprint build
```

Expected: all green. `tools/newsprint/web/thread-cache.test.ts` and `keypress-replay.test.ts` are the ones most likely to notice a behaviour change; if either fails, the change is not equivalent.

- [ ] **Step 7: Commit**

```bash
git add packages/marginalia/src/comments.ts packages/marginalia/src/block-marks-equivalence.test.ts
git commit -m "perf(marginalia): resolve mark anchors per op, not per offset

blockMarks called attributesAt per live offset, and attributesAt rebuilds
retiredSet and re-resolves BOTH anchors of EVERY mark op on every call. A block
of N offsets therefore cost N x markOps x 2 resolveAnchor -- ~20k offsets on the
roadmap record, making resolveAnchor 76.5% of a 711ms undo.

A mark's resolved range cannot move while one block is swept, so resolution is
hoisted out of the loop. The winner rule (highest pidCompare per type, only an
add publishes) is unchanged and now spelled out at the sweep rather than
delegated.

Pinned two ways, which fail for different reasons: a differential property test
(500 random overlapping arrangements) proving the new sweep equals the old
per-offset one, and a call-count gate asserting resolveAnchor runs per mark op
rather than per offset. Proven by moving the resolution back inside the loop:
the count gate goes red, the equivalence stays green."
```

### Task 2: Measure the fallback, and record the number

The point of Task 1 is a cost class change. Record it, because the audit table's "fallback cost class" column for `threads.ts` depends on it.

**Files:**
- Create (temporary, deleted in Step 4): `tools/newsprint/web/classify-bench.mts`

- [ ] **Step 1: Write the benchmark**

Create `tools/newsprint/web/classify-bench.mts`:

```ts
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { apply, spliceAt, text as textRun } from "@zettel/model";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";
import { classify, debugResetThreadCacheForTest } from "./threads.ts";

const DIR = "/Users/juliankrispel/projects/zettel/docs/roadmap.zettel", TX = join(DIR, "txns");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
  const p = join(d, n);
  return statSync(p).isDirectory() ? walk(p) : p.endsWith(".json") ? [p] : [];
});
const txns = walk(TX).map((p) => ({ name: p.slice(TX.length + 1), json: readFileSync(p, "utf8") }));
const doc0 = loadDoc(readFileSync(join(DIR, "base.json"), "utf8"), txns, () => {}, () => {});
console.log(`record: ${txns.length} txns, ${doc0.store.liveLength()} live positions`);

const id = (i: number) => ({ agent: "bench/seat", counter: 900000 + i });

// A COLD classify -- the cache reset forces the fallback, which is the path Task 1 changed.
const times: number[] = [];
for (let i = 0; i < 5; i++) {
  const d = apply(doc0, { ops: [spliceAt(doc0, 50, 0, [textRun(id(i), "x")])] } as never);
  debugResetThreadCacheForTest();
  const t0 = performance.now();
  classify(d);
  times.push(performance.now() - t0);
}
console.log(`FALLBACK classify: ${times.map((t) => t.toFixed(1)).join(", ")} ms`);
```

- [ ] **Step 2: Run it**

```bash
cd /Users/juliankrispel/projects/zettel && node --import tsx tools/newsprint/web/classify-bench.mts
```

Expected: a fallback classify well under 100 ms (it was ~700 ms). Record the actual number — it is the audit table's `threads.ts` cost class.

- [ ] **Step 3: If it is still hundreds of milliseconds, stop and report**

Do not proceed to Workstream 2. Re-profile: the remaining cost is elsewhere in `readThreads`/`readReplies`, and the audit's premise (that a cheap fallback is achievable per layer) needs revisiting before the table is worth building.

- [ ] **Step 4: Delete the benchmark and commit nothing**

```bash
rm tools/newsprint/web/classify-bench.mts
```

It is a measuring instrument, not a test. Leaving it in the tree would trip the reachable-test gate's spirit and rot. The number lives in the audit table.

---

## Workstream 2 — The audit

### Task 3: Build the exposure-ranked table

**Read-only.** No source file is modified in this task. Anything that looks fixable is a table row, not a commit — the table's value as a planning input depends on it describing the world, not the world mid-change.

**Files:**
- Create: `docs/superpowers/audits/2026-08-03-keypress-fallback-audit.md`

**Interfaces:**
- Consumes: the cost number from Task 2.
- Produces: the table that scopes every per-layer task in Workstream 3.

- [ ] **Step 1: Enumerate candidate layers**

```bash
cd /Users/juliankrispel/projects/zettel
grep -rln "prevLineage\|changedChunks\|lineage" --include="*.ts" packages/*/src tools/newsprint/web | grep -v node_modules | grep -v "\.test\."
```

Start from that list plus these, which the grep does not catch because they memoize on other keys: `tools/newsprint/web/attribution.ts` (`createAttributionIndexCache`, keyed on `files.length`), `packages/marginalia/src/comments.ts` (`readThreads`/`readReplies`), `tools/newsprint/web/main.ts` (`recomputeMentionSeats`).

**Boundary:** reachable from `dispatch` / `onInput` / `doUndo` through to paint, including decoration and marginalia providers. **The external-apply path (SSE arrival, `main.ts`'s `refresh()` → `client.integrate` → `editor.applyExternal`) is a first-class entry point** — a remote transaction is a keypress from elsewhere. Bench harnesses and test-only code are out.

- [ ] **Step 2: For each layer, answer the four columns**

For each candidate, read the source and record:

1. **Fast-path coverage** — which edit shapes does the incremental path recognise? Quote the guard condition. (Example, `threads.ts`: `liveDelta > 0 && liveDelta === fullDelta` insertion, `liveDelta < 0 && fullDelta === 0` deletion, `liveDelta > 0 && fullDelta === 0` revive.)
2. **Fallback cost class** — O(1), O(change), or O(record)? State how you determined it: read, measured, or inferred. Do not guess silently.
3. **Names its clients** — does a header comment name the known clients of the fallback, per ADR 022? Check with:
   ```bash
   grep -rln "known clients\|clients of that path\|reaches here" --include="*.ts" packages/*/src tools/newsprint/web | grep -v node_modules
   ```
   Preliminary result: `sumtree.ts`, `projector.ts`, `mount.ts` comply; `threads.ts`, `store.ts`, `array-store.ts`, `island-comment/index.ts` do not.
4. **Gate present** — is there a call-count test proving the fallback is not hit? Search for the layer's name in `*.test.ts` and check whether the assertion counts calls or measures time.

- [ ] **Step 3: Rank by exposure**

`reachable × fallback cost class × ungated`, with one informal tiebreak: **prior-incident sites float to the top regardless of formula.** `threads.ts` is row 1 by any weighting — it held both of the 2026-08-03 defects.

- [ ] **Step 4: Write the audit document**

Create `docs/superpowers/audits/2026-08-03-keypress-fallback-audit.md` with: a one-paragraph statement of method and boundary; the ranked table; a short "notes" section for anything found that is fixable but deliberately not fixed (with enough detail to act on later); and an explicit line recording that the external-apply path is a separate row **today**, and collapses into the same row once ADR 023's derive-from-Store work lands.

- [ ] **Step 5: Commit the table**

```bash
git add docs/superpowers/audits/2026-08-03-keypress-fallback-audit.md
git commit -m "audit: keypress-downstream derived layers and their fallbacks

One row per layer: fast-path shape coverage, fallback cost class, whether it
names its fallback clients per ADR 022, and whether a call-count gate exists.
Ranked by reachable x cost class x ungated, with prior-incident sites floated to
the top -- threads.ts is row 1, having held both of today's defects.

Read-only by design: nothing here was fixed while being measured, so the table
describes the world rather than the world mid-change."
```

### Task 4: STOP — the table goes to Julian before any Workstream 3 scoping

- [ ] **Step 1: Present the table**

Post the ranked table with a one-line reading of what it shows. State plainly which layers have an O(record) fallback with no gate and no named clients — those are the ones Workstream 3 will instrument.

- [ ] **Step 2: Wait**

**Do not begin Task 5 until Julian has read the table and confirmed the Workstream 3 scope.** The spec makes this a hard gate: Workstream 3 is scoped *by* the table and cannot be scoped before it. Proceeding would make the table decorative.

---

## Workstream 3 — Make fallbacks observable

*Tasks 5–8 are mechanism and do not depend on the table. Tasks 9–10 are instantiated per table row and must not start before Task 4's gate clears.*

### Task 5: The `FallbackSink`

Mirrors `packages/model/src/skip.ts` deliberately — ADR 021 already settled that a quiet omission must become "a counted, surfaced skip". A fallback is the same category of silence, so it gets the same seam rather than a new concept.

**Files:**
- Create: `packages/model/src/fallback.ts`
- Create: `packages/model/src/fallback.test.ts`
- Modify: `packages/model/src/index.ts` (export the new module)

**Interfaces:**
- Produces: `interface Fallback { readonly layer: string; readonly reason: string }`, `type FallbackSink = (f: Fallback) => void`, `fallbackCollector(): { sink: FallbackSink; count(): number; byLayer(): ReadonlyMap<string, number>; all(): readonly Fallback[] }`. Every later task consumes these exact names.

- [ ] **Step 1: Write the failing test**

Create `packages/model/src/fallback.test.ts`:

```ts
import { expect, test } from "vitest";
import { fallbackCollector } from "./fallback.js";

test("a collector counts fallbacks and keeps them per layer", () => {
  const c = fallbackCollector();
  expect(c.count()).toBe(0);

  c.sink({ layer: "threads", reason: "unlisted-shape" });
  c.sink({ layer: "threads", reason: "mark-log-changed" });
  c.sink({ layer: "sumtree", reason: "revive-splice" });

  expect(c.count()).toBe(3);
  expect(c.byLayer().get("threads")).toBe(2);
  expect(c.byLayer().get("sumtree")).toBe(1);
  expect(c.all().map((f) => f.reason)).toEqual(["unlisted-shape", "mark-log-changed", "revive-splice"]);
});

// A gate asserts zero. It must be able to distinguish "nothing happened" from "nothing was
// reported" -- which is why every layer also gets a positive control (Task 9).
test("an untouched collector reports zero for an unknown layer rather than throwing", () => {
  const c = fallbackCollector();
  expect(c.byLayer().get("never-ran")).toBeUndefined();
  expect(c.count()).toBe(0);
});
```

- [ ] **Step 2: Run it and watch it fail**

```bash
pnpm -w exec vitest run packages/model/src/fallback.test.ts
```

Expected: FAIL — cannot resolve `./fallback.js`.

- [ ] **Step 3: Implement**

Create `packages/model/src/fallback.ts`:

```ts
// Where a recompute-from-scratch path announces itself.
//
// ADR 021 settled that a reader's omission must be "a counted, surfaced skip, never a quiet one".
// A fallback is the same category of silence -- the system doing something expensive and
// unintended without saying so -- so it gets the same seam rather than a new one. See
// `skip.ts`, whose shape this mirrors on purpose.
//
// ADR 022, as amended: a recompute-from-scratch path must not only NAME its known clients in a
// header comment, it must COUNT its invocations through a sink a test can observe. The comment
// is a claim; this is the assertion that goes red when the claim stops being true.

export interface Fallback {
  /** The derived layer that fell back, e.g. "threads", "sumtree". */
  readonly layer: string;
  /** Why the fast path declined, e.g. "unlisted-shape", "mark-log-changed". */
  readonly reason: string;
}

/** Injectable everywhere it is accepted, exactly as `SkipSink` already is. */
export type FallbackSink = (fallback: Fallback) => void;

export interface FallbackCollector {
  readonly sink: FallbackSink;
  readonly count: () => number;
  readonly byLayer: () => ReadonlyMap<string, number>;
  readonly all: () => readonly Fallback[];
}

export const fallbackCollector = (): FallbackCollector => {
  const all: Fallback[] = [];
  const byLayer = new Map<string, number>();
  return {
    sink: (f) => {
      all.push(f);
      byLayer.set(f.layer, (byLayer.get(f.layer) ?? 0) + 1);
    },
    count: () => all.length,
    byLayer: () => byLayer,
    all: () => all,
  };
};
```

Export it from `packages/model/src/index.ts` alongside the existing `skip.js` export:

```ts
export * from "./fallback.js";
```

- [ ] **Step 4: Run the tests**

```bash
pnpm -w exec vitest run packages/model/src/fallback.test.ts && CI=true pnpm -w typecheck
```

Expected: PASS, 2 tests; typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add packages/model/src/fallback.ts packages/model/src/fallback.test.ts packages/model/src/index.ts
git commit -m "feat(model): a FallbackSink, so a recompute-from-scratch path cannot be silent

Mirrors skip.ts on purpose. ADR 021 settled that a reader's omission must be a
counted, surfaced skip rather than a quiet one; a fallback is the same category
of silence -- the system doing something expensive and unintended without saying
so -- so it gets the same seam rather than a new concept.

No layer reports through it yet; that is scoped by the audit table."
```

### Task 6: The shared op corpus

One corpus, in `packages/fuzz`, so gates share it rather than each inventing one. It carries this week's found shapes as **named members**, which makes it the regression suite too: every future incident grows it by one named entry.

**Files:**
- Create: `packages/fuzz/src/op-corpus.ts`
- Create: `packages/fuzz/src/op-corpus.test.ts`

**Interfaces:**
- Produces: `interface CorpusMember { readonly name: string; readonly apply: (d: Doc) => Doc; readonly pending?: string }` and `export const OP_CORPUS: readonly CorpusMember[]`. Task 9's gates iterate `OP_CORPUS`.

- [ ] **Step 1: Write the failing test**

Create `packages/fuzz/src/op-corpus.test.ts`:

```ts
import { expect, test } from "vitest";
import { OP_CORPUS } from "./op-corpus.js";

// The corpus doubles as the regression suite: every shape that has ever cost us an incident is a
// named member, so a future regression is a named red test rather than a rediscovery.
test("this week's found shapes are named members", () => {
  const names = OP_CORPUS.map((m) => m.name);
  expect(names).toContain("typing");
  expect(names).toContain("backspace");
  expect(names).toContain("undo-revive");
  expect(names).toContain("paste");
  expect(names).toContain("multi-range");
});

test("member names are unique, so a gate failure names exactly one shape", () => {
  const names = OP_CORPUS.map((m) => m.name);
  expect(new Set(names).size).toBe(names.length);
});

// A pending member is declared but not runnable -- it names a fixture another branch owns. It must
// be visible (so it is not forgotten) and skipped (so it cannot fake a pass).
test("pending members declare who owns the fixture they are waiting on", () => {
  for (const m of OP_CORPUS) {
    if (m.pending === undefined) continue;
    expect(m.pending, `${m.name} must say what it waits on`).toMatch(/\S/);
  }
});
```

- [ ] **Step 2: Run it and watch it fail**

```bash
pnpm -w exec vitest run packages/fuzz/src/op-corpus.test.ts
```

Expected: FAIL — cannot resolve `./op-corpus.js`.

- [ ] **Step 3: Implement the corpus**

Create `packages/fuzz/src/op-corpus.ts`:

```ts
// THE SHARED OP CORPUS.
//
// One corpus, so every fallback gate exercises the same shapes instead of each inventing its own
// and each missing a different one. It is also the regression suite: every shape that has cost us
// an incident is a NAMED member, so the next regression arrives as a red test naming the shape
// rather than as a rediscovery in a profiler.
//
// Adding to this list is the standing response to an incident. Name the shape, add the member.

import { apply, positionIdAt, revive, spliceAt, text as textRun, tx, type Doc } from "@zettel/model";

const meta = { origin: "corpus", agent: "corpus/seat" } as const;
const id = (n: number) => ({ agent: "corpus/seat", counter: 800_000 + n });

export interface CorpusMember {
  readonly name: string;
  readonly apply: (d: Doc) => Doc;
  /**
   * Set when this member cannot run yet because it needs a fixture another branch owns. A pending
   * member is declared rather than invented, so the gap is visible instead of quietly absent --
   * and a gate skips it rather than faking a pass.
   */
  readonly pending?: string;
}

export const OP_CORPUS: readonly CorpusMember[] = [
  {
    name: "typing",
    apply: (d) => apply(d, tx(meta, spliceAt(d, 1, 0, [textRun(id(1), "x")]))),
  },
  {
    name: "backspace",
    apply: (d) => apply(d, tx(meta, spliceAt(d, 1, 1, undefined, undefined, undefined, id(2)))),
  },
  {
    // 2026-08-03: undo of a delete is a REVIVE (live grows, full unchanged). It matched neither
    // whitelisted shape and cost ~700ms per undo on the roadmap record.
    name: "undo-revive",
    apply: (d) => {
      const target = [positionIdAt(d, 1)];
      const deleted = apply(d, tx(meta, spliceAt(d, 1, 1, undefined, undefined, undefined, id(3))));
      return apply(deleted, tx(meta, revive(deleted, target, id(4))));
    },
  },
  {
    name: "paste",
    apply: (d) => apply(d, tx(meta, spliceAt(d, 1, 0, [textRun(id(5), "pasted text")]))),
  },
  {
    // Delete then insert in one document version -- the shape a replace-selection produces.
    name: "multi-range",
    apply: (d) => {
      const cut = apply(d, tx(meta, spliceAt(d, 1, 3, undefined, undefined, undefined, id(6))));
      return apply(cut, tx(meta, spliceAt(cut, 1, 0, [textRun(id(7), "zz")])));
    },
  },
  {
    // The two-seat concurrency fixture is owned by ADR 023 (branch
    // `agent/editor-derives-from-store`). Declared here so the gap is visible; DO NOT build a
    // second one. When that branch lands, replace `pending` with a real `apply` that calls THEIR
    // fixture by name.
    name: "two-seat-duel",
    apply: (d) => d,
    pending: "ADR 023's two-seat concurrency fixture (branch agent/editor-derives-from-store)",
  },
];
```

`text` comes from `@zettel/model` directly — `packages/model/src/index.ts` re-exports `./fixtures.js`, and the other fuzz files already import it that way. There is no `@zettel/model/fixtures` subpath; do not invent one. Note the name is `text`, not `textRun` (aliased above only to avoid shadowing).

- [ ] **Step 4: Run the tests**

```bash
pnpm -w exec vitest run packages/fuzz/src/op-corpus.test.ts && CI=true pnpm -w typecheck
```

Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/fuzz/src/op-corpus.ts packages/fuzz/src/op-corpus.test.ts
git commit -m "test(fuzz): one shared op corpus, with this week's shapes as named members

Every fallback gate exercises the same shapes instead of each inventing its own
and each missing a different one. The corpus doubles as the regression suite:
typing, backspace, undo-revive, paste and multi-range are named members, so the
next regression is a red test naming the shape rather than a rediscovery in a
profiler. Adding a member is the standing response to an incident.

two-seat-duel is declared PENDING rather than built: ADR 023's branch owns that
fixture, and a second one would be the duplicate the coordination note forbids."
```

### Task 7: Cross-branch coordination — record both obligations

Two obligations that must not fall between two sessions. They are recorded in *this* plan and must also be named in the ADR 023 branch's plan.

**Files:**
- Modify: `docs/superpowers/plans/2026-08-03-keypress-fallback-observability.md` (this file — check the boxes)

- [x] **Step 1: Confirm the ADR 023 branch's plan names the reciprocal obligation**

```bash
git -C /Users/juliankrispel/projects/zettel log --oneline main..agent/editor-derives-from-store
git -C /Users/juliankrispel/projects/zettel show agent/editor-derives-from-store --stat | head -20
```

If that branch has a plan document, confirm it names: (a) whichever branch lands second reconciles the ADR 021/022/023 cross-references, and (b) this plan's `two-seat-duel` corpus member depends on their fixture. If it does not, say so to Julian rather than editing another branch's plan from here.

**FINDING:** `agent/editor-derives-from-store` does NOT explicitly name the reciprocal obligation as described above. The spec acknowledges that "When the Duel slice arrives it extends that fixture rather than birthing its own, and the roadmap's Duel line should be repointed at it when the record is corrected" — but does not name the obligation that whichever branch lands second reconciles the ADR 021/022/023 cross-references.

- [x] **Step 2: Record the link-upgrade obligation**

When `agent/editor-derives-from-store` merges to `main`, the spec's ADR 023 **citation** becomes a **link**:

```bash
# Run only after that branch has landed on main:
test -f docs/decisions/023-editor-derives-from-store.md && \
  echo "ADR 023 has landed — upgrade the citation in docs/superpowers/specs/2026-08-03-keypress-fallback-observability-design.md to a real link"
```

The norm is: unlanded docs are cited by name, never linked. The corollary is an obligation, not a preference — without this step the breadcrumb fossilises as a permanent "see also, not here".

**STATUS:** ADR 023 has NOT landed on main yet, so the citation remains as-is (by name, not linked). Link upgrade is deferred until ADR 023 lands.

- [x] **Step 3: Record the merge-order obligation**

Whichever of this branch and `agent/editor-derives-from-store` lands **second** owns reconciling the ADR 021 / 022 / 023 cross-references. Determine which landed second with:

```bash
git -C /Users/juliankrispel/projects/zettel log --oneline --merges -5 main
```

**STATUS:** Merge order is TBD; both branches remain unlanded on main.

- [x] **Step 4: Commit the checked boxes**

```bash
git add docs/superpowers/plans/2026-08-03-keypress-fallback-observability.md
git commit -m "chore: record cross-branch obligations with agent/editor-derives-from-store"
```

### Task 8: Amend ADR 022

**Files:**
- Modify: `docs/decisions/022-keypress-derived-state-locality.md`

- [ ] **Step 1: Add the amendment**

Append to the Decision section, after the existing "Any derived layer that still has a recompute-from-scratch path must name the known clients..." paragraph:

```markdown
### Amendment 2026-08-03 — name it, and count it

Naming the known clients of a recompute-from-scratch path is necessary and not sufficient. A path
must also **count its invocations through a sink a test can observe** (`FallbackSink`,
`packages/model/src/fallback.ts`). A comment is a claim; the sink is what makes the claim fail
loudly when it stops being true.

Two gates per layer, because one cannot police the other:

- a **negative gate** asserting zero fallbacks across the shared op corpus (`packages/fuzz/src/op-corpus.ts`), and
- a **positive control** that deliberately forces that layer's fallback and asserts the sink saw it.

The negative gate alone cannot detect a deleted reporting call — zero reported and zero occurred are
indistinguishable from its side, which is the same silence this ADR exists to prevent, reappearing
one level up in the gates themselves.

**Corollary — accidental unreachability only.** If no input at any level reaches a fallback and
nobody meant it that way, it is dead code and is **deleted, not instrumented**. An unreachable
fallback wearing a sink is ceremony.

Deliberately pre-built machinery is the exception, with house precedent that has already paid off
(`reconcileOverLive` sat unreachable for weeks and became the selective-undo reconciler). Such a path
must (1) declare itself as deliberate — an existing self-description counts — (2) take the sink
anyway, and (3) carry a positive control at whatever level can construct one, unit-level included.
No control at any level means it is speculation, not future-proofing, and it goes. **Future-proofing
must be observable too.**

**Instrumentation applies only where a fast path EXISTS.** A layer that is unconditionally O(record)
has nothing to fall back from; a sink there reports "always", which is a fact rather than an alarm,
and a zero-hit gate on it could only ever fail. Those layers are build-a-fast-path roadmap rows.

### Rationale: a comment is unfalsifiable, a counter is not

An earlier draft argued the header-comment requirement had proved itself — that its absence predicted
both 2026-08-03 defect sites. **The audit refuted that**, verified against commit dates:
`sumtree.ts`'s doctrine line and ADR 022 entered in the same commit (`473d18c`); `main.ts`'s and
`editor-core/store.ts`'s came in `490fb9c`, the mention-refresh fix; of three layers called
compliant exactly one is, the other two having matched a grep on 2026-07-20 and 2026-07-21 comments
about unrelated things; and both defects were one file counted twice.

What survived is a better marker: **every layer with a call-count gate has a bounded, tested fast
path; every layer without one carries record-wide work nobody has measured.** A header comment
asserts something no test can contradict. A counter through a sink can be contradicted by a red
test. That is the argument for this amendment.

**Required validation for any discrimination claim.** A claim that a test discriminates must be
demonstrated, not asserted: invert the rule under test and report which tests go red. This standard
caught a 500-run property test that would have passed under a wrong winner rule, and then caught its
replacement, which still could not fail. A test that appears to pin a rule and structurally cannot is
worse than none, because it invites future readers to trust it.

**Severity rubric for reviewers facing this call.** *A weak test is a minor; a test that advertises a
guarantee it structurally cannot deliver is not.* The first costs coverage. The second costs trust,
because a future reader takes it as proof and stops looking. When a reviewer must choose a severity
for an under-powered test, that is the line.

**Corpus admission standard.** A member of the shared op corpus ships with its observed delta —
live/full length before and after, measured against a real doc — or it does not ship. A member is
what it does, not what it is named; every gate built on the corpus inherits any gap between the two.
```

- [ ] **Step 2: Verify links resolve**

```bash
cd /Users/juliankrispel/projects/zettel
test -f packages/model/src/fallback.ts && test -f packages/fuzz/src/op-corpus.ts && echo "both referenced paths exist"
```

Expected: both exist (Tasks 5 and 6 created them). An ADR referencing a file that does not exist is the fossilised-breadcrumb failure in a different costume.

- [ ] **Step 3: Commit**

```bash
git add docs/decisions/022-keypress-derived-state-locality.md
git commit -m "docs(adr-022): amendment — a fallback must count itself, not just name its clients

A comment is a claim; a sink is an assertion that goes red when the claim stops
being true. Two gates per layer, because a zero-hits gate cannot detect its own
deleted reporting call -- zero reported and zero occurred look identical from its
side. Corollary: a fallback whose positive control cannot be constructed is dead
code and gets deleted rather than instrumented.

Rationale, corrected: an earlier draft claimed the naming requirement's absence
predicted both defect sites. The audit refuted that against commit dates. What
survives is the call-count-gate correlation -- a comment asserts what no test can
contradict; a counter can be contradicted by a red test."
```

### Task 9: Instrument and gate one layer — the per-row template

**Do not start before Task 4's gate clears.** Repeat this task once per audit-table row that has a fallback, **in the table's exposure order**. The worked example below is `threads.ts`, which is row 1 by any weighting. For every other row, substitute the layer's own file, layer name, and fallback reasons — do not copy `threads` literals.

**Files (per row, `threads.ts` shown):**
- Modify: `tools/newsprint/web/threads.ts`
- Test: `tools/newsprint/web/thread-cache.test.ts`

**Interfaces:**
- Consumes: `Fallback`, `FallbackSink`, `fallbackCollector` (Task 5); `OP_CORPUS` (Task 6).
- Produces: a module-level sink injector per layer, `debugSetFallbackSinkForTest(sink: FallbackSink): () => void`, returning a restore function. Every layer uses this exact name so the gates read identically.

- [ ] **Step 1: Write the negative gate and the positive control**

Append to `tools/newsprint/web/thread-cache.test.ts`:

```ts
import { fallbackCollector } from "@zettel/model";
import { OP_CORPUS } from "../../../packages/fuzz/src/op-corpus.js";
import { debugSetFallbackSinkForTest } from "./threads.ts";

// NEGATIVE GATE: no corpus shape may reach the fallback.
test("no op-corpus shape sends threads to a full read", () => {
  for (const member of OP_CORPUS) {
    if (member.pending !== undefined) continue; // declared, not yet runnable -- see op-corpus.ts
    const c = fallbackCollector();
    const restore = debugSetFallbackSinkForTest(c.sink);
    try {
      const { doc: d } = threadedRecord(4);
      classify(d);                    // prime, as a real session has
      classify(member.apply(d));
      expect(c.byLayer().get("threads") ?? 0, `corpus shape "${member.name}" reached the threads fallback`).toBe(0);
    } finally {
      restore();
      debugResetThreadCacheForTest();
    }
  }
});

// POSITIVE CONTROL: the gate above cannot tell "nothing happened" from "nothing was reported", so
// deleting the reporting call would turn it green. This forces the fallback and insists it is
// heard. A mark-log change is the documented fallback cause and needs no internal API to reach.
test("a forced threads fallback reports through the sink", () => {
  const c = fallbackCollector();
  const restore = debugSetFallbackSinkForTest(c.sink);
  try {
    const { doc: d, handles } = threadedRecord(4);
    classify(d);
    const withNewMark = /* a transaction that changes markOps -- see Step 3 */ d;
    classify(withNewMark);
    expect(c.count(), "a forced fallback must be reported, or the negative gate proves nothing").toBeGreaterThanOrEqual(1);
    expect(c.byLayer().get("threads")).toBeGreaterThanOrEqual(1);
    expect(c.all()[0]!.reason, "the report must name why the fast path declined").toMatch(/\S/);
    void handles;
  } finally {
    restore();
    debugResetThreadCacheForTest();
  }
});
```

Replace the `withNewMark` placeholder with a real mark-adding transaction before running — `pureEditFromPrevious` returns `null` whenever `d.markOps !== previous.markOps`, so adding any mark forces the fallback. Use the same `c.comment(...)` call `threadedRecord` already uses to create a thread; the resulting doc has a different `markOps` identity.

- [ ] **Step 2: Run both and watch them fail**

```bash
pnpm -w exec vitest run tools/newsprint/web/thread-cache.test.ts
```

Expected: FAIL — `debugSetFallbackSinkForTest` is not exported from `./threads.ts`.

- [ ] **Step 3: Instrument the layer**

In `tools/newsprint/web/threads.ts`, add near the existing `debugSetThreadReaderForTest`:

```ts
// ADR 022 as amended: this layer has a recompute-from-scratch path, so it must COUNT its
// invocations through an observable sink, not merely name its clients above. Module-level and
// injectable, matching `debugSetThreadReaderForTest` next to it.
let fallbackSink: FallbackSink = () => {};

export const debugSetFallbackSinkForTest = (sink: FallbackSink): (() => void) => {
  const previous = fallbackSink;
  fallbackSink = sink;
  return () => { fallbackSink = previous; };
};
```

Then, in `classify`, report on the one path that does a full read:

```ts
export const classify = (d: Doc): ThreadClassification => {
  const cached = cacheEntryFor(d);
  if (cached) {
    previousThreadEntry = cached;
    return cached.classification;
  }

  const insertion = previousThreadEntry ? pureEditFromPrevious(d, previousThreadEntry) : null;
  if (previousThreadEntry && insertion)
    return remember(d, translateClassification(d, previousThreadEntry, insertion), previousThreadEntry.anchorMarksByHandle);

  // The fallback announces itself. `reason` distinguishes the causes a gate would want to tell
  // apart: no previous entry at all (a cold start, legitimate) versus a previous entry the edit
  // shape did not match (an unlisted shape, the defect class).
  fallbackSink({
    layer: "threads",
    reason: previousThreadEntry === null ? "cold-start" : "unlisted-shape-or-mark-change",
  });
  return remember(d, classifyViews(threadReader(d).map(viewOf)));
};
```

Import `type FallbackSink` from `@zettel/model`.

- [ ] **Step 4: Run both tests**

```bash
pnpm -w exec vitest run tools/newsprint/web/thread-cache.test.ts
```

Expected: PASS. If the negative gate fails, a corpus shape genuinely reaches the fallback — that is a finding, not a test bug. Report it rather than loosening the assertion.

- [ ] **Step 5: Prove the positive control catches a deleted reporting call**

Comment out the `fallbackSink({...})` call, re-run, and confirm the **positive control** goes red while the negative gate stays green. Restore. This is the whole point of the pair: it demonstrates that the negative gate alone would have passed by silence.

- [ ] **Step 6: If the positive control cannot be constructed, delete the fallback**

If no input at any level — including internal APIs — reaches this layer's fallback, it is dead code. Delete the fallback branch, delete the sink call, and record the deletion in the audit table's notes. Do not instrument it: an unreachable fallback wearing a sink is ceremony.

- [ ] **Step 7: Full verification and commit**

```bash
pnpm -w exec vitest run && CI=true pnpm -w typecheck && pnpm --dir tools/newsprint build
git add tools/newsprint/web/threads.ts tools/newsprint/web/thread-cache.test.ts
git commit -m "feat(threads): the fallback reports itself, and two gates keep it honest

Negative gate: no shared-corpus shape reaches the full read. Positive control: a
forced fallback must be heard. The pair closes both directions -- the fallback
cannot fire silently, and the reporting cannot vanish silently, which the
negative gate alone could never detect (zero reported and zero occurred are
indistinguishable from its side).

Proven by commenting out the report: the positive control goes red, the negative
gate stays green."
```

### Task 10: Sweep the remaining table rows

- [ ] **Step 1: Repeat Task 9 per remaining row, in exposure order**

One commit per layer. A layer whose positive control cannot be constructed gets its fallback deleted per Task 9 Step 6, and the deletion recorded in the audit table's notes.

- [ ] **Step 2: Final verification, including under load**

```bash
cd /Users/juliankrispel/projects/zettel
pnpm -w exec vitest run && CI=true pnpm -w typecheck && pnpm --dir tools/newsprint build && pnpm --dir tools/butler test
zsh scripts/loaded-suite-repro.sh
```

Expected: green idle **and** under 12-hog contention. A green idle run alone is not evidence for anything load-dependent — that is what the repro script exists to say.

- [ ] **Step 3: Report completion with numbers**

State: the fallback cost before and after, how many layers were instrumented, how many fallbacks were deleted as dead code, and any corpus shape that legitimately reaches a fallback (a finding for the next slice, not a failure to hide).

---

## Self-Review

**Spec coverage.** Workstream 1 → Tasks 1–2. Workstream 2 (boundary incl. external-apply, four columns, exposure ranking, read-only, stop-at-table) → Tasks 3–4. Workstream 3: `FallbackSink` → Task 5; shared corpus with named members and the pending duel entry → Task 6; negative gates + positive controls + dead-code corollary → Tasks 9–10; ADR 022 amendment incl. the "compliance predicted the defect sites" sentence → Task 8. Cross-branch coordination (link upgrade, merge order) → Task 7. Success criteria 1–6 all map to a task.

**Placeholder scan.** One deliberate, flagged inline: Task 9 Step 1's `withNewMark`, which cannot be written concretely until the implementer sees `threadedRecord`'s current return shape — Step 1 states exactly what to substitute and why (`markOps` identity change forces the fallback). Everything else carries runnable code.

**Type consistency.** `FallbackSink` / `Fallback` / `fallbackCollector` (Task 5) are used verbatim in Tasks 8, 9, 10. `OP_CORPUS` / `CorpusMember` / `pending` (Task 6) are used verbatim in Task 9's negative gate. `debugSetFallbackSinkForTest` returns a restore function in both its definition (Task 9 Step 3) and both call sites (Task 9 Step 1). `__debugBlockMarks.perRun` / `.perOffset` (Task 1 Step 3) match their uses in Task 1 Step 1.
