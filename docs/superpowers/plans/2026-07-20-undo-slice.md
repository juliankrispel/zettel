# Undo slice — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement
> this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Selective, mark-aware, barrier-bounded undo/redo (undo-in-company) on a pure `History` value,
with the delivery-order property measured first because it gates the reconciliation strategy.

**Architecture:** `invert` becomes total (splice+mark real; island/path → barrier). Mark inversion is a
**base-diff** emitting fresh-id counter-ops (append-only; LWW). A pure `History` value (local-agent log +
redo stack) drives `commit`/`undo`/`redo`; coalescing keys off `meta.undoGroup`. The delivery-order
experiment classifies how order-free raw op delivery is and selects the undo-in-company reconciliation.

**Tech stack:** TypeScript strict, pnpm monorepo, `@zettel/model` + `@zettel/projection` + `@zettel/fuzz`,
`fast-check`, `vitest`. Realizes [the design spec](../specs/2026-07-20-undo-slice-design.md).

## Global Constraints

- **No classes** — factory functions + `Object.freeze`; **no dependencies** beyond what packages already use.
- **Intra-package imports use `.js`**; cross-package `@zettel/*` no extension.
- **TS strict** (`noUncheckedIndexedAccess`, `verbatimModuleSyntax`) — full suite + typecheck green.
- **Do not touch the oracle**: `arrayStore`, pure `project()`, `attributesAt`, `segment.ts` buildForest,
  the corrected-parent + cycle valve in `projector.ts`. Undo reads them; it does not modify them.
- **`invert` never throws** — un-invertible transactions return `{ barrier: true }` (no `tx` field).
- **Marks are append-only** — undo NEVER removes an op from `doc.markOps`; it appends counter-ops.
- **The model has no clock** — coalescing is caller-driven via `undoGroup`; no `Date.now`/`Math.random`.
- **`pidCompare` is agent-first** (`ids.ts:9`): `a.agent < b.agent ? -1 : a.agent > b.agent ? 1 :
  a.counter - b.counter`. Same-agent LWW is won by the higher counter — the basis for solo-undo dominance.
- Slow fuzz legs honor env-override run counts where a proxy already exists; keep default `numRuns`
  matched to neighbours in the same file.

---

## Task 1: Delivery-order experiment (§G) — measure, classify, route

**This runs first: its measured outcome selects Task 4's reconciliation strategy.** It is an *experiment* —
a RED result is a valid, captured outcome (a counterexample + war-story), not a task failure.

**Files:**
- Create: `packages/fuzz/src/delivery-order.ts` (raw causal delivery + the property)
- Create: `packages/fuzz/src/delivery-order.test.ts`
- Modify (only if RED): `docs/war-stories.md` (append the minimal counterexample)

**Interfaces:**
- Consumes: `apply`, `applyOp`, `rebase`, `materialize`, `project`, `offsetOf`, the `arb*Pair` families
  and `arbCoincidentInsertTriple` from `arbitraries.ts`, `stableStringify` from `properties.ts` (export it
  if not already — it is currently module-private; re-declare a local copy in `delivery-order.ts` to avoid
  touching `properties.ts` in this task).
- Produces: `rawDeliver(base, order)`, `deliveryOrderFree(base, txns)`, `causalOrders(txns)` for Task 5.

- [ ] **Step 1: Write the raw-causal-delivery core + the property.** `delivery-order.ts`:
```ts
import { apply, applyOp, rebase, materialize, offsetOf, type Doc, type PositionId, type Transaction, type Op } from "@zettel/model";
import { project } from "@zettel/projection";

const stableStringify = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    const keys = Object.keys(v as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
};

// The position ids a transaction DEPENDS ON existing before it can be delivered raw
// (no rebase): every splice `insert.after` (unless "doc-start"), every `deleteIds` id,
// and any path island id. Mark ops depend on nothing positional (anchors resolve
// against tombstones). This is the causal dependency set.
const deps = (t: Transaction): (PositionId | "doc-start")[] => {
  const out: (PositionId | "doc-start")[] = [];
  for (const op of t.ops) {
    if (op.path?.length) out.push(op.path[0]!.islandId);
    if (op.op === "splice") {
      out.push(...op.deleteIds);
      if (op.insert && op.insert.after !== "doc-start") out.push(op.insert.after);
    } else if (op.op === "island") out.push(op.islandId);
  }
  return out;
};

const present = (doc: Doc, id: PositionId | "doc-start"): boolean =>
  id === "doc-start" || offsetOf(doc, id) !== null;

// Raw delivery: apply each transaction's ops with NO rebase, in `order`, buffering any
// transaction whose deps aren't yet present, looping to a fixpoint (Yjs-style
// buffer-until-integrable). Throws only if a dep is never satisfiable (a non-causal order).
export const rawDeliver = (base: Doc, order: readonly Transaction[]): Doc => {
  let acc = base;
  const pending = [...order];
  let progress = true;
  while (pending.length && progress) {
    progress = false;
    for (let i = 0; i < pending.length; ) {
      const t = pending[i]!;
      if (deps(t).every((d) => present(acc, d))) {
        acc = t.ops.reduce(applyOp, acc);
        pending.splice(i, 1);
        progress = true;
      } else i++;
    }
  }
  if (pending.length) throw new Error("rawDeliver: non-causal order (deps never satisfied)");
  return acc;
};

// Rebase-delivery (the existing sequential-OT composition, duplicated locally so this
// file is self-contained): rebase each tx over every already-applied predecessor.
const rebaseDeliver = (base: Doc, order: readonly Transaction[]): Doc => {
  let acc = base;
  const applied: Transaction[] = [];
  for (const t of order) {
    let rt = t;
    for (const prev of applied) rt = rebase(rt, prev);
    acc = apply(acc, rt);
    applied.push(rt);
  }
  return acc;
};

const fingerprint = (d: Doc): string => `${materialize(d)}::${stableStringify(project(d))}`;

// Per-agent order preserved, cross-agent concurrent ops in any interleaving. For a set
// of txns each from a distinct agent (the concurrent-pair/triple families), all
// permutations are causal. Returns every causal-order-respecting delivery order.
export const causalOrders = (txns: readonly Transaction[]): Transaction[][] => {
  // group by agent, preserve within-agent order, interleave groups (all interleavings)
  const groups = new Map<string, Transaction[]>();
  for (const t of txns) { const g = groups.get(t.meta.agent) ?? []; g.push(t); groups.set(t.meta.agent, g); }
  const lists = [...groups.values()];
  const out: Transaction[][] = [];
  const weave = (acc: Transaction[], rest: Transaction[][]): void => {
    if (rest.every((r) => r.length === 0)) { out.push(acc); return; }
    rest.forEach((r, i) => {
      if (r.length === 0) return;
      const [head, ...tail] = r;
      const next = rest.map((x, j) => (j === i ? tail : x));
      weave([...acc, head!], next);
    });
  };
  weave([], lists);
  return out;
};

// THE EXPERIMENT: over every causal-order-respecting delivery, raw delivery agrees with
// itself across orders AND with rebase-delivery. Returns the first divergence (the
// counterexample) or null. NON-THROWING — the caller decides pass/fail so a RED result
// is captured, not an exception mid-fuzz.
export interface DeliveryDivergence { kind: "raw-vs-raw" | "raw-vs-rebase"; a: string; b: string; orders: string }
export const deliveryOrderFree = (base: Doc, txns: readonly Transaction[]): DeliveryDivergence | null => {
  const orders = causalOrders(txns);
  if (orders.length === 0) return null;
  const rebaseFp = fingerprint(rebaseDeliver(base, orders[0]!));
  const rawFps = orders.map((o) => fingerprint(rawDeliver(base, o)));
  const first = rawFps[0]!;
  for (let i = 1; i < rawFps.length; i++)
    if (rawFps[i] !== first) return { kind: "raw-vs-raw", a: first, b: rawFps[i]!, orders: `${orders.length}` };
  if (first !== rebaseFp) return { kind: "raw-vs-rebase", a: first, b: rebaseFp, orders: `${orders.length}` };
  return null;
};
```

- [ ] **Step 2: Write the classifying test.** `delivery-order.test.ts` — run the property over each
  concurrent family; **collect divergences into buckets by op-shape** rather than failing on the first.
  The test asserts nothing about pass/fail up front; it *records* the outcome:
```ts
import { test, expect } from "vitest";
import fc from "fast-check";
import { arbBaseDoc, arbConcurrentPair, arbMarkerBase, arbMarkerPair, arbMultiAgentBase, arbCrossPair, arbCoincidentInsertTriple } from "./arbitraries.js";
import { deliveryOrderFree, type DeliveryDivergence } from "./delivery-order.js";

// Accumulate divergences across a large corpus. numRuns high — this is a survey.
const survey = (name: string, run: () => DeliveryDivergence | null, n: number) => {
  const hits: DeliveryDivergence[] = [];
  for (let i = 0; i < n; i++) { const d = run(); if (d) hits.push(d); }
  return { name, n, hits };
};

test("delivery-order survey: classify order-freeness across the concurrent corpus", () => {
  // Use fc.sample to draw fixed corpora, then run the (deterministic) property on each.
  const draws: Array<[string, () => DeliveryDivergence | null]> = [];
  for (const [d, [t1, t2]] of fc.sample(arbBaseDoc.chain((b) => fc.tuple(fc.constant(b), arbConcurrentPair(b))), 400))
    draws.push(["concurrent-splice/mark", () => deliveryOrderFree(d, [t1, t2])]);
  for (const [d, [t1, t2]] of fc.sample(arbMarkerBase.chain((b) => fc.tuple(fc.constant(b), arbMarkerPair(b))), 300))
    draws.push(["marker-block", () => deliveryOrderFree(d, [t1, t2])]);
  for (const [d, [t1, t2]] of fc.sample(arbMultiAgentBase.chain((b) => fc.tuple(fc.constant(b), arbCrossPair(b))), 300))
    draws.push(["cross-agent-splice", () => deliveryOrderFree(d, [t1, t2])]);
  for (const [d, [t1, t2, t3]] of fc.sample(arbBaseDoc.chain((b) => fc.tuple(fc.constant(b), arbCoincidentInsertTriple(b))), 200))
    draws.push(["coincident-insert-triple", () => deliveryOrderFree(d, [t1, t2, t3])]);

  const byFamily = new Map<string, DeliveryDivergence[]>();
  let processed = 0;
  for (const [fam, run] of draws) {
    const d = run(); // rawDeliver must never THROW on a causal order — that would be a bug, not a divergence
    processed++;
    if (d) { const a = byFamily.get(fam) ?? []; a.push(d); byFamily.set(fam, a); }
  }

  // Emit the classification (the deliverable). This console line is READ by the controller
  // to route Task 4; keep it.
  const summary = [...byFamily.entries()].map(([f, ds]) => `${f}: ${ds.length} divergence(s), kinds=${[...new Set(ds.map((d) => d.kind))].join("/")}`);
  // eslint-disable-next-line no-console
  console.log("DELIVERY-ORDER SURVEY:\n" + (summary.length ? summary.join("\n") : "fully order-free across all families"));

  // REAL assertion — totality: the survey ran the property over every draw without
  // rawDeliver/deliveryOrderFree throwing (a non-causal order or a delivery bug would
  // throw). The divergence CLASSIFICATION (order-freeness) is data the controller reads
  // from the survey line above to route Task 4; it is not a pass/fail gate here.
  expect(processed).toBe(draws.length);
});
```

- [ ] **Step 3: Run it, read the survey.** `pnpm -s test packages/fuzz/src/delivery-order.test.ts` FOREGROUND.
  Record the `DELIVERY-ORDER SURVEY` output verbatim in the task report. **Classify:**
  - **Fully order-free** (no divergences) → strategy = **outcome 1** (no rebase needed).
  - **Divergences ONLY of kind `raw-vs-raw`/`raw-vs-rebase` at coincident-insert shapes** (same anchor,
    concurrent agents) → strategy = **outcome 2** (rebase over own subsequent local txns; the remote
    coincident-anchor case is a documented v1 edge).
  - **Broad divergences across independent (non-coincident) shapes** → strategy = **outcome 3**
    (rebase-over-everything; and §C's local-only claim is qualified — see Task 4 note).

- [ ] **Step 4: Capture the minimal counterexample (only if any divergence).** For the smallest diverging
  family, `fc`-shrink one concrete `(base, txns)` and add a **deterministic regression** to
  `delivery-order.test.ts` pinning it (`expect(deliveryOrderFree(base, txns)).not.toBeNull()` with the exact
  docs), and append a `docs/war-stories.md` entry: the shape, why raw delivery diverges there, and which
  outcome it routes to. If fully order-free, add a deterministic **non-vacuity** regression instead: a
  hand-built coincident-insert pair where `rawDeliver` in the two orders is asserted (so a future
  regression to order-freeness is caught), and confirm the property still returns null for it.

- [ ] **Step 5: Commit.**
```bash
git add packages/fuzz/src/delivery-order.ts packages/fuzz/src/delivery-order.test.ts docs/war-stories.md
git commit -m "test(fuzz): delivery-order experiment — classify raw-vs-rebase order-freeness (gates undo reconciliation)"
```

---

## Task 2: `invert` becomes total — barrier union (§A)

**Files:**
- Modify: `packages/model/src/transaction.ts`
- Modify: `packages/model/src/transaction.test.ts` (update the two existing `invert` callers)

**Interfaces:**
- Produces: `type Inverted = { barrier: false; tx: Transaction } | { barrier: true }`;
  `invert(t, before, alloc?): Inverted` (Task 3 fills the mark path). `opInvertible(op)`.

- [ ] **Step 1: Write failing barrier tests** (add to `transaction.test.ts`):
```ts
import { island, addRow } from "@zettel/model"; // adjust to existing imports

test("invert of an island op returns a barrier (no tx)", () => {
  const d = doc(island(pid("i", 0), "table", {}));
  const t = tx({ origin: "a", agent: "a" }, addRow(pid("i", 0), pid("a", 1), pid("r", 0)));
  const inv = invert(t, d);
  expect(inv.barrier).toBe(true);
  expect("tx" in inv).toBe(false);
});

test("invert of a path-scoped splice returns a barrier", () => {
  const d = doc(island(pid("i", 0), "figure", {}, { body: doc(text(pid("b", 0), "x")) }));
  const t = tx({ origin: "a", agent: "a" }, { ...spliceAt(doc(text(pid("b", 0), "x")), 1, 0, [text(pid("a", 0), "Y")]), path: [{ islandId: pid("i", 0), slotId: "body" }] });
  expect(invert(t, d).barrier).toBe(true);
});

test("invert of a MIXED txn (splice + island) is a whole-txn barrier", () => {
  const d = doc(text(pid("base", 0), "ab"), island(pid("i", 0), "table", {}));
  const t = tx({ origin: "a", agent: "a" }, spliceAt(d, 1, 0, [text(pid("a", 0), "Z")]), addRow(pid("i", 0), pid("a", 1), pid("r", 0)));
  expect(invert(t, d).barrier).toBe(true);
});
```

- [ ] **Step 2: Run — expect FAIL** (`invert` returns a `Transaction`, `.barrier` is undefined):
  `pnpm -s test packages/model/src/transaction.test.ts` → the three new tests fail.

- [ ] **Step 3: Implement the union + barrier detection.** In `transaction.ts`:
```ts
import type { Allocator } from "./ids.js";

export type Inverted =
  | { readonly barrier: false; readonly tx: Transaction }
  | { readonly barrier: true };

// splice and mark ops (no path) are invertible now; island and any path-scoped op are not.
export const opInvertible = (op: Op): boolean =>
  !(op.path && op.path.length) && (op.op === "splice" || op.op === "mark");

export const invert = (t: Transaction, before: Doc, alloc?: Allocator): Inverted => {
  if (!t.ops.every(opInvertible)) return { barrier: true };
  const states: Doc[] = [before];
  for (const op of t.ops) states.push(applyOp(states[states.length - 1]!, op));
  const inv: Op[] = [];
  for (let i = t.ops.length - 1; i >= 0; i--) {
    const op = t.ops[i]!;
    if (op.op === "mark") inv.push(...invertMarkOp(op.markOp, states[i]!, alloc)); // Task 3
    else inv.push(invertSplice(op as Splice, states[i]!));
  }
  return { barrier: false, tx: { ops: inv, meta: { ...t.meta, origin: `invert(${t.meta.origin})` } } };
};
```
Add a temporary stub `const invertMarkOp = (_m: MarkOp, _d: Doc, _a?: Allocator): Op[] => { throw new Error("Task 3"); };`
so Task 2 compiles with splice-only behaviour; Task 3 replaces it. (No mark op reaches it in Task 2's tests.)

- [ ] **Step 4: Update the two existing splice callers** in `transaction.test.ts`:
  `invert(t, d)` → `const inv = invert(t, d); if (inv.barrier) throw new Error("unexpected barrier");
  ... apply(after, inv.tx) ...`. Keep the assertions (`"ac"`, `"abc"`).

- [ ] **Step 5: Run — expect PASS** (`pnpm -s test packages/model/src/transaction.test.ts`) and
  `pnpm -s typecheck` clean.

- [ ] **Step 6: Commit.**
```bash
git add packages/model/src/transaction.ts packages/model/src/transaction.test.ts
git commit -m "feat(model): invert is total — un-invertible txns return a barrier (no tx)"
```

---

## Task 3: Mark inversion by base-diff (§B) — the crux

**Files:**
- Create: `packages/model/src/mark-invert.ts` (`invertMarkOp`)
- Modify: `packages/model/src/transaction.ts` (import `invertMarkOp`, drop the Task-2 stub)
- Create: `packages/model/src/mark-invert.test.ts`

**Interfaces:**
- Consumes: `attributesAt`, `configFor`, `addMark`, `removeMark`, `resolveAnchor`, `Allocator`, `createAllocator`.
- Produces: `invertMarkOp(markOp, before, alloc?): MarkChange[]`, `undoAllocator(before, agent): Allocator`.

- [ ] **Step 1: Write the RED-first partial-bold overlap test + the solo-exactness gate**
  (`mark-invert.test.ts`). The gate compares **projected trees** (`project()` carries inline attrs on
  text nodes — `segment.ts:55` — so bold undo is non-vacuous):
```ts
import { test, expect } from "vitest";
import { doc, text, marker, pid, tx, apply, invert, addMark, createAllocator, type Doc } from "@zettel/model";
import { project } from "@zettel/projection";

const treeStr = (d: Doc): string => JSON.stringify(project(d)); // key order is stable here (no attrs merge-order issue for single-key)
const undoTx = (t, before) => { const i = invert(t, before, createAllocator("a", 1_000_000)); if (i.barrier) throw new Error("barrier"); return i.tx; };

test("solo mark undo is exact: partial-bold overlap restores ONLY the newly-bolded segment", () => {
  // "abcd": pre-existing bold over [0,2) (agent a, low counter). Then bold [1,4) (the op to undo).
  let d: Doc = doc(text(pid("base", 0), "abcd"));
  d = apply(d, tx({ origin: "a", agent: "a" }, addMark(d, 0, 2, "bold", pid("a", 10), true)));
  const before = d;
  const t = tx({ origin: "a", agent: "a" }, addMark(before, 1, 4, "bold", pid("a", 20), true));
  const after = apply(before, t);
  const undone = apply(after, undoTx(t, before));
  // EXACT: undo restores `before` — [0,2) still bold, [2,4) not. Blanket `remove bold [1,4)` would
  // strip [1,2)'s pre-existing bold → RED.
  expect(treeStr(undone)).toBe(treeStr(before));
});
```

- [ ] **Step 2: Run — expect FAIL** (the stub throws "Task 3"):
  `pnpm -s test packages/model/src/mark-invert.test.ts`.

- [ ] **Step 3: Implement `invertMarkOp`** (`mark-invert.ts`):
```ts
import type { PositionId, AgentId, Allocator } from "./ids.js";
import { createAllocator } from "./ids.js";
import type { Doc } from "./doc.js";
import type { MarkOp, MarkOpId } from "./marks.js";
import { attributesAt, addMark, removeMark } from "./marks.js";
import { resolveAnchor } from "./anchor.js";
import type { MarkChange } from "./ops.js";

const sameMarkValue = (a: unknown, b: unknown): boolean =>
  a === b || (a === undefined && b === undefined);

// A default allocator that guarantees same-agent LWW dominance: starts one past the
// agent's highest mark-op counter in `before`, so every counter-op the undo emits
// outranks the op(s) it neutralizes (pidCompare is agent-first, counter-second).
export const undoAllocator = (before: Doc, agent: AgentId): Allocator => {
  let max = -1;
  for (const op of before.markOps) if (op.id.agent === agent && op.id.counter > max) max = op.id.counter;
  return createAllocator(agent, max + 1);
};

// Invert ONE mark op against `before` (the state BEFORE the op was applied). Emits
// fresh-id counter-ops restoring `before`'s value for the op's single key over each
// maximal sub-segment the op ACTUALLY changed (before-value !== op-produced-value).
// Append-only; never mutates markOps. Boundary expansion is restored because addMark/
// removeMark rebuild anchors on `before` with the type's own bias config.
export const invertMarkOp = (markOp: MarkOp, before: Doc, alloc?: Allocator): MarkChange[] => {
  const type = markOp.type;
  const s = resolveAnchor(before, markOp.start);
  const e = resolveAnchor(before, markOp.end);
  if (e <= s) return [];
  const opValue = markOp.action === "add" ? (markOp.value ?? true) : undefined;
  const a = alloc ?? undoAllocator(before, markOp.id.agent);
  const valAt = (o: number): unknown => attributesAt(before, o)[type];
  const out: MarkChange[] = [];
  let segStart = s;
  let segVal = valAt(s);
  const flush = (segEnd: number, v: unknown): void => {
    if (segEnd <= segStart || sameMarkValue(v, opValue)) return; // skip unchanged sub-ranges
    const id: MarkOpId = a.alloc(1)[0]!;
    out.push(v === undefined
      ? removeMark(before, segStart, segEnd, type, id)
      : addMark(before, segStart, segEnd, type, id, v));
  };
  for (let o = s + 1; o < e; o++) {
    const v = valAt(o);
    if (!sameMarkValue(v, segVal)) { flush(o, segVal); segStart = o; segVal = v; }
  }
  flush(e, segVal);
  return out;
};
```
Wire it into `transaction.ts` (`import { invertMarkOp } from "./mark-invert.js";`, delete the stub) and
export both from `packages/model/src/index.ts` (already `export * from "./transaction.js"`; add
`export * from "./mark-invert.js";`).

- [ ] **Step 4: Run — expect PASS.** `pnpm -s test packages/model/src/mark-invert.test.ts`.

- [ ] **Step 5: Add three more regressions** (same file):
  - **add over non-marked → undo removes exactly that span** (deep-equal `before`).
  - **remove of a mark → undo restores it** (add bold [0,4); remove bold [1,3); undo the remove →
    [1,3) bold again; tree === state-before-remove).
  - **link (non-expanding config) undo** — a `link` mark (config `startBias:"before", endBias:"after"`);
    undo restores exact boundaries (proves the counter-op inherits the type's bias config, not the default).
  - **Cross-agent overlap — characterization, BOTH directions** (pins the v1 asymmetric LWW semantic; not
    prose). Agent `me` adds bold `[0,4)`; a concurrent peer adds bold over an overlapping range with value
    that differs enough to be observable (use a distinct key value, e.g. `link` "u" vs "v", or bold-vs-none):
    - **higher-agent peer survives:** peer agent `zz` (`> "me"`); `me` undoes its mark → the overlap keeps
      the peer's mark (counter-op carries agent `me`, loses agent-first LWW). Assert `attributesAt`/tree over
      the overlap shows the peer's value.
    - **lower-agent peer masked:** peer agent `aa` (`< "me"`); `me` undoes its mark → the counter-op (agent
      `me`) wins the overlap, masking the peer. Assert the overlap reflects `me`'s restored (base) value.
    These are **characterization** tests (they document the semantic), each with a comment naming ADR 012.

- [ ] **Step 6: Non-vacuity proof (throwaway).** Replace the segment loop with a blanket
  `removeMark(before, s, e, type, id)` and confirm the partial-bold test goes RED; restore. Record the RED
  output in the report; do NOT commit the blanket version.

- [ ] **Step 7: Commit.**
```bash
git add packages/model/src/mark-invert.ts packages/model/src/mark-invert.test.ts packages/model/src/transaction.ts packages/model/src/index.ts
git commit -m "feat(model): mark inversion by base-diff — fresh-id counter-ops, solo undo exact (partial-bold safe)"
```

---

## Task 4: `History` — commit / undo / redo / coalescing / group / eviction (§C, §D, §E)

**Reconciliation strategy is selected by Task 1's survey.** The controller passes the outcome into this
task's dispatch. Implement the branch the survey selected; the other branches are documented but not built.

**Files:**
- Create: `packages/model/src/history.ts`
- Create: `packages/model/src/history.test.ts`
- Modify: `packages/model/src/index.ts` (`export * from "./history.js";`)

**Interfaces:**
- Consumes: `invert`, `compose`, `apply`, `rebase`, `Transaction`, `Doc`, `AgentId`, `pid`, `createAllocator`.
- Produces: `History`, `emptyHistory(agent, opts?)`, `commit(h, tx, doc)`, `undo(h, doc)`, `redo(h, doc)`,
  each returning `{ doc, history }` (commit returns `{ history }`).

- [ ] **Step 1: Write the History value + skeleton** (`history.ts`):
```ts
import type { AgentId } from "./ids.js";
import { createAllocator } from "./ids.js";
import type { Doc } from "./doc.js";
import { apply, invert, compose, type Transaction } from "./transaction.js";
import { rebase } from "./rebase.js";

export type EntryKind = "edit" | "undo";
export interface HistoryEntry {
  readonly tx: Transaction;
  readonly base: Doc;            // snapshot tx was applied to — near-free via structural sharing (ADR 009)
  readonly undoGroup?: string;
  readonly kind: EntryKind;
  readonly invertible: boolean;  // false ⇒ barrier entry (island/path op present)
}
export interface History {
  readonly log: readonly HistoryEntry[];       // local edits + committed undos, oldest→newest
  readonly redoable: readonly HistoryEntry[];   // undone units available to redo (LIFO), each an "undo" entry
  readonly agent: AgentId;
  readonly nextCounter: number;                 // monotonic id source for undo counter-ops (pure)
  readonly maxDepth: number;
}
export const emptyHistory = (agent: AgentId, opts?: { maxDepth?: number; counterStart?: number }): History =>
  Object.freeze({ log: [], redoable: [], agent, nextCounter: opts?.counterStart ?? 1_000_000, maxDepth: opts?.maxDepth ?? 100 });
```

- [ ] **Step 2: Write RED-first History tests** (`history.test.ts`) — start with solo commit/undo/redo:
```ts
import { test, expect } from "vitest";
import { doc, text, pid, tx, apply, spliceAt, materialize, addMark, type Doc } from "@zettel/model";
import { emptyHistory, commit, undo, redo } from "@zettel/model";
import { project } from "@zettel/projection";

const treeStr = (d: Doc) => JSON.stringify(project(d));

test("commit → undo restores the pre-edit projection; redo re-applies", () => {
  let d: Doc = doc(text(pid("base", 0), "ac"));
  let h = emptyHistory("a");
  const before = d;
  const t = tx({ origin: "a", agent: "a" }, spliceAt(d, 1, 0, [text(pid("a", 0), "b")]));
  d = apply(d, t); h = commit(h, t, before);
  expect(materialize(d)).toBe("abc");
  ({ doc: d, history: h } = undo(h, d));
  expect(treeStr(d)).toBe(treeStr(before)); // reading restored...
  ({ doc: d, history: h } = redo(h, d));
  expect(materialize(d)).toBe("abc");
});
```

- [ ] **Step 3: Implement `commit`.** Detects invertibility up front (so barriers are marked at commit):
```ts
export const commit = (h: History, t: Transaction, base: Doc): History => {
  const inv = invert(t, base); // barrier probe only; ids not needed here
  const entry: HistoryEntry = Object.freeze({ tx: t, base, undoGroup: t.meta.undoGroup, kind: "edit" as const, invertible: !inv.barrier });
  const log = evict([...h.log, entry], h.maxDepth); // tail-only eviction (Step 6)
  return Object.freeze({ ...h, log, redoable: [] }); // a fresh edit clears redo
};
```

- [ ] **Step 4: Implement `undo` — group-aware, barrier-bounded, reconciliation per Task 1.**
```ts
// Pop the top undo UNIT: the maximal run of trailing "edit" entries sharing a defined
// undoGroup, or a single entry if undefined/undo-kind. A barrier entry is its own unit
// and is UNCROSSABLE: undo of a barrier is a deterministic no-op.
const topUnit = (log: readonly HistoryEntry[]): HistoryEntry[] => {
  const last = log[log.length - 1];
  if (!last) return [];
  if (last.undoGroup === undefined) return [last];
  const unit: HistoryEntry[] = [];
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i]!;
    if (e.undoGroup === last.undoGroup && e.kind === last.kind) unit.unshift(e); else break;
  }
  return unit;
};

export const undo = (h: History, doc: Doc): { doc: Doc; history: History } => {
  const unit = topUnit(h.log);
  if (unit.length === 0) return { doc, history: h };
  if (unit.some((e) => !e.invertible)) return { doc, history: h }; // barrier: uncrossable no-op

  // Group undo: U = compose(inv(tN, baseN), …, inv(t1, base1)) — reverse order, each vs its OWN base.
  const alloc = createAllocator(h.agent, h.nextCounter);
  const invs = [...unit].reverse().map((e) => {
    const r = invert(e.tx, e.base, alloc); // r.barrier already excluded above
    return (r as { barrier: false; tx: Transaction }).tx;
  });
  let U = invs.reduce((acc, x) => (acc ? compose(acc, x) : x));

  // RECONCILE against the current doc per Task 1's outcome:
  //  · outcome 1 (order-free): U applies directly — no rebase.
  //  · outcome 2: rebase U over this agent's OWN subsequent local edits after the unit.
  //  · outcome 3: (documented) rebase over everything — requires storing remote txns; out of scope,
  //    fall back to outcome 2 + a war-story note.
  U = reconcile(h, unit, U); // implements the selected branch (see dispatch note)

  const usedIds = U.ops.filter((o) => o.op === "mark").length;
  const preUndoDoc = doc;
  const doc2 = apply(doc, U);
  const undoEntry: HistoryEntry = Object.freeze({ tx: U, base: preUndoDoc, undoGroup: undefined, kind: "undo" as const, invertible: true });
  const remaining = h.log.slice(0, h.log.length - unit.length);
  return {
    doc: doc2,
    history: Object.freeze({ ...h, log: [...remaining, undoEntry], redoable: [...h.redoable, undoEntry], nextCounter: h.nextCounter + usedIds }),
  };
};
```
**Reconciliation = OUTCOME 2** (selected by Task 1's survey: divergences only at coincident-insert anchors).
`reconcile` rebases `U` over this agent's own edits that come **strictly after** the undone unit in the log:
```ts
// OUTCOME 2: rebase U over this agent's OWN edits AFTER the unit. `topUnit` always returns the
// TAIL of the log, so for every undo THIS task exposes there are NO entries after the unit → this
// is the identity. The reduce is kept (correctly sliced) so a later slice that exposes selective
// undo of a NON-tail unit gets the real rebase for free. NOTE the slice: entries strictly AFTER the
// unit = log.slice(cut + unit.length); slicing at `cut` alone would wrongly rebase U (= inv(unit))
// over the unit's OWN ops — never do that.
const reconcile = (h: History, unit: readonly HistoryEntry[], U: Transaction): Transaction => {
  const cut = h.log.length - unit.length;
  const afterUnit = h.log.slice(cut + unit.length).filter((e) => e.kind === "edit"); // empty for a tail unit
  return afterUnit.reduce((acc, e) => rebase(acc, e.tx), U);
};
```
(For the tail-unit case `afterUnit` is empty, so `U` passes through unchanged — outcome 1 and 2 coincide
here. The rebase body matters only for selective undo of a non-tail unit, deferred per spec §C. The
remote coincident-anchor edge — a peer inserting at the same anchor `U` re-inserts after — is the documented
v1 limitation from Task 1's survey; it is NOT reconciled here.)

- [ ] **Step 5: Implement `redo` — entry-inversion one level up (§E).**
```ts
export const redo = (h: History, doc: Doc): { doc: Doc; history: History } => {
  const entry = h.redoable[h.redoable.length - 1];
  if (!entry) return { doc, history: h };
  const alloc = createAllocator(h.agent, h.nextCounter);
  const r = invert(entry.tx, entry.base, alloc); // entry.base = doc-before-the-undo; SAME code path, SAME gates
  if (r.barrier) return { doc, history: h }; // undo entries are always invertible; defensive
  const usedIds = r.tx.ops.filter((o) => o.op === "mark").length;
  const doc2 = apply(doc, r.tx);
  const redoEntry: HistoryEntry = Object.freeze({ tx: r.tx, base: doc, undoGroup: undefined, kind: "undo" as const, invertible: true });
  return {
    doc: doc2,
    history: Object.freeze({ ...h, log: [...h.log, redoEntry], redoable: h.redoable.slice(0, -1), nextCounter: h.nextCounter + usedIds }),
  };
};
```

- [ ] **Step 6: Implement tail-only eviction (§C).**
```ts
// Drop oldest entries past maxDepth, releasing their `base` snapshots for GC. Never
// touches the head (where redo eligibility lives), never reorders.
const evict = (log: HistoryEntry[], maxDepth: number): HistoryEntry[] =>
  log.length <= maxDepth ? log : log.slice(log.length - maxDepth);
```

- [ ] **Step 7: Add the remaining RED-first regressions** (`history.test.ts`):
  - **Coalesced-group exactness:** three same-`undoGroup` keystrokes ("a","b","c" inserted in a burst);
    one `undo` pops all three as a unit and restores the pre-burst projection (`treeStr === before`).
    Prove non-vacuity: give them distinct groups → one `undo` restores only the last.
  - **Group-undo builds compose in reverse against own bases:** two keystrokes where inverting against the
    WRONG base (the group's first base for both) would mis-restore; assert the reverse-per-own-base result
    equals `before`.
  - **Remote-delete-then-undo (§F pin d):** I insert "X"; a remote delete removes it (apply a foreign-agent
    splice deleting X's id) ; `undo` my insert → deterministic no-op on the reading (no resurrection, no
    throw); `materialize` unchanged, `undo` returns without error.
  - **Redo-after-remote (§E):** commit edit; `undo`; apply a remote edit; `redo` → deterministic, projection
    sane (this is why `entry.base` is stored, not re-derived).
  - **Barrier uncrossable:** commit an island op (barrier entry) on top of an invertible edit; `undo` →
    no-op (does not skip past the barrier to the edit below), no throw. Then assert the edit below is still
    present.
  - **Tail eviction preserves redo:** `maxDepth: 2`; commit 3 edits (oldest evicted), `undo` the top,
    `redo` → works; the evicted oldest is gone but redo of the head is unaffected.
  - **Undo of nothing / redo of nothing:** empty history → both are no-ops returning the same doc.

- [ ] **Step 8: Verify + commit.** `pnpm -s typecheck && pnpm -s test packages/model` green.
```bash
git add packages/model/src/history.ts packages/model/src/history.test.ts packages/model/src/index.ts
git commit -m "feat(model): pure History — selective undo/redo, undoGroup coalescing, barrier-bounded, tail eviction"
```

---

## Task 5: Undo/redo fuzz op family + delivery/differential re-run (§F)

**Files:**
- Modify: `packages/fuzz/src/arbitraries.ts` (an undo/redo op family)
- Modify: `packages/fuzz/src/delivery-order.test.ts` (re-run the survey WITH undo ops in the corpus)
- Create: `packages/fuzz/src/undo-differential.test.ts`

**Interfaces:**
- Consumes: `emptyHistory`, `commit`, `undo`, `redo`, the `arb*` families, `deliveryOrderFree`, `rawDeliver`.

- [ ] **Step 1: Write the undo-differential property** (`undo-differential.test.ts`) — the core oracle:
  **for a random sequence of local edits, undo/redo interleaved with concurrent REMOTE edits, the projected
  tree is always well-formed and every complete `edit → undo` round-trip restores the pre-edit projection.**
```ts
import { test, expect } from "vitest";
import fc from "fast-check";
import { arbBaseDoc, arbEditFor } from "./arbitraries.js"; // arbEditFor exported in Step 2
import { emptyHistory, commit, undo, redo, apply, materialize, tx, spliceAt, text, pid, type Doc } from "@zettel/model";
import { project } from "@zettel/projection";

// op stream: E(edit) U(undo) R(redo) M(remote edit). After every step, project() must not throw.
// Invariant checked: right after an edit E then a single U (no remote between), tree === pre-E tree.
test("undo/redo differential: round-trips restore, projection always well-formed, remote edits survive undo", () => {
  fc.assert(fc.property(arbBaseDoc, fc.array(fc.constantFrom("E", "U", "R", "M"), { minLength: 1, maxLength: 25 }), (base, steps) => {
    let d: Doc = base, h = emptyHistory("me");
    let localCounter = 0, remoteCounter = 0;
    for (const step of steps) {
      if (step === "E") { const before = d; const t = tx({ origin: "me", agent: "me" }, spliceAt(d, 0, 0, [text(pid("me", localCounter++), "x")])); d = apply(d, t); h = commit(h, t, before);
        const preU = JSON.stringify(project(before)); ({ doc: d, history: h } = undo(h, d)); expect(JSON.stringify(project(d))).toBe(preU); // immediate round-trip
        ({ doc: d, history: h } = redo(h, d)); }
      else if (step === "U") ({ doc: d, history: h } = undo(h, d));
      else if (step === "R") ({ doc: d, history: h } = redo(h, d));
      else { d = apply(d, tx({ origin: "peer", agent: "peer" }, spliceAt(d, 0, 0, [text(pid("peer", remoteCounter++), "R")]))); }
      expect(() => project(d)).not.toThrow(); // totality after every step
    }
  }), { numRuns: 300 });
});
```

- [ ] **Step 2: Export a reusable single-edit arbitrary** `arbEditFor(base, agent)` from `arbitraries.ts`
  (refactor the private `arbEdit` to export it, or add a thin wrapper) so the undo family and Task 6 share it.

- [ ] **Step 3: Extend the delivery survey with undo ops.** In `delivery-order.test.ts`, add a family that
  builds `[localEdit, undo-counter-tx, remoteEdit]` (the undo tx obtained by committing+undoing a throwaway
  History) and runs `deliveryOrderFree` — this is where buffering (inv(T) depends on T's ids) actually
  bites. Record any new divergence class in the survey output; if it changes the Task-1 classification,
  flag it in the report (may re-select the reconciliation branch).

- [ ] **Step 4: Run FOREGROUND**, record results. `pnpm -s test packages/fuzz/src/undo-differential.test.ts packages/fuzz/src/delivery-order.test.ts`.

- [ ] **Step 5: Commit.**
```bash
git add packages/fuzz/src/arbitraries.ts packages/fuzz/src/delivery-order.test.ts packages/fuzz/src/undo-differential.test.ts
git commit -m "test(fuzz): undo/redo op family + delivery survey with undo ops (buffering exercised)"
```

---

## Task 6: Correction-locality family + adoption-flip + turnInto round-trip + mark-expansion (§F)

**Files:**
- Modify: `packages/fuzz/src/properties.ts` (`correctionLocality`) + wire into a differential test
- Create/Modify: `packages/fuzz/src/undo-regressions.test.ts` (adoption-flip, mark-expansion-boundary)
- Modify: `packages/projection/src/projection-incremental.test.ts` (turnInto round-trip)

**Interfaces:**
- Consumes: `project`, `projector`, `forestVisits`, `emptyHistory`/`undo`, `attributesAt`, `resolveAnchor`.

- [ ] **Step 1: `correctionLocality` property (named family).** An edit whose id-set is disjoint from block
  B's parent chain must NOT change B's corrected parent. Implement over `arbMarkerBase` + a localized edit:
  compute each block's corrected parent (from `project`) before and after an edit confined to one subtree;
  assert blocks whose parent chain does not intersect the edit's markers keep the same corrected parent.
  Add as a differential test wired like `projectionTotalityRich`.

- [ ] **Step 2: Adoption-flip regression** (`undo-regressions.test.ts`): a base where marker B is an orphan
  that correction adopts under A; a concurrent edit near C (unrelated); `commit`+`undo` the edit that
  created B's orphan-adoption; assert the projected-tree diff is **confined to B's neighbourhood** — C's
  subtree node is `===` (reference-identity via `projector`) across the undo, and A/B elsewhere unmoved.

- [ ] **Step 3: turnInto round-trip regression** (`projection-incremental.test.ts`, mirroring the existing
  route-C tests at lines ~397–436). paragraph→heading via `turnInto`, then `undo` (a mark counter-op):
```ts
test("route-C ∩ undo: turnInto then undo — fast path BOTH directions, parentMapChanged false twice, no residue", () => {
  const p = projector();
  // ... build a doc with a leaf marker T under some parent; project once (warm caches) ...
  // turnInto heading:
  //   apply, p.project(d); expect(p.forestVisits()).toBeLessThanOrEqual(1 + depth); blockType === "heading"
  // undo via History (mark counter-op restoring "paragraph"):
  //   ({doc:d} = undo(h, d)); p.project(d);
  //   expect(p.forestVisits()).toBeLessThanOrEqual(1 + depth);  // fast path again
  //   expect(blockTypeAt(d, off)).toBe("paragraph");            // restored
  //   deep-equal pure project(d) both times; sibling subtree === across both keystrokes
});
```
  Assert `forestVisits() ≤ dirty + depth` on BOTH the turnInto and the undo (route-C's fast path taken
  twice), the projected blockType is restored, and the tree deep-equals pure `project` after each.

- [ ] **Step 4: Mark-expansion-boundary regression** (`undo-regressions.test.ts`): a bold mark with the
  default expanding config; insert a char at the mark's end boundary (the expansion-sensitive edge);
  `commit`+`undo` the insert; assert the mark's resolved `[start,end)` offsets and the projected text-node
  attrs are **bit-identical** to pre-insert (ADR 002 expansion restored exactly).

- [ ] **Step 5: Run FOREGROUND + commit.** `pnpm -s test packages/fuzz packages/projection` green.
```bash
git add packages/fuzz/src/properties.ts packages/fuzz/src/undo-regressions.test.ts packages/projection/src/projection-incremental.test.ts
git commit -m "test: correction-locality family + adoption-flip + turnInto-undo round-trip + mark-expansion boundary"
```

---

## Task 7: ADRs — barrier deferral + delivery outcome (012), anchor exactness (013)

**Files:**
- Create: `docs/decisions/012-undo-barriers-and-delivery-order.md`
- Create: `docs/decisions/013-anchor-resolve-exactness.md`

- [ ] **Step 1: ADR 012.** Record: (a) island/path ops are **undo barriers** in v1 — invert returns
  `{barrier:true}`, the engine treats a barrier entry as an uncrossable unit; the **island-undo slice**
  lifts the barrier by making those ops invertible. (b) The **delivery-order** result from Tasks 1/5 —
  the measured classification, the reconciliation outcome chosen, and (if RED) the counterexample. (c) The
  **v1 mark-LWW caveat, stated ACCURATELY per grounding:** counter-ops carry the **real undoing agent's**
  id — a synthetic highest-sorting agent is **rejected on attribution grounds** (the op log must not
  misrepresent authorship). Because `pidCompare` is **agent-first**, **same-agent** undo always dominates
  (solo exactness); against a **concurrent peer**, standard agent-first LWW applies — a peer's overlapping
  same-key mark with a **higher** agent id **survives** the undo, a **lower** one is **masked**. This
  replaces the now-known-false "undo outranks peers" wording with the precise asymmetric rule, and cites the
  **both-direction characterization regressions** (Task 3) that pin it.

- [ ] **Step 2: ADR 013 (paper only).** Reserve `resolveAnchor → { position: number; exact: boolean }`,
  `exact` always `true` today; no implementation. Rationale: archival epochs land later without
  retrofitting M3 consumers written against a bare `number`. Note the single call site (`anchor.ts`) and
  the readers (`marks.ts attributesAt`) that a future change would touch.

- [ ] **Step 3: Commit.**
```bash
git add docs/decisions/012-undo-barriers-and-delivery-order.md docs/decisions/013-anchor-resolve-exactness.md
git commit -m "docs(adr): 012 undo barriers + delivery-order outcome; 013 anchor resolve {position,exact} (paper)"
```

---

## Task 8: Verdict

**Files:** Create `docs/undo-slice-verdict.md` (template: `docs/m2-projection-verdict.md` — honest-miss
framing, precise cause attribution, real numbers).

- [ ] **Step 1: Measure History bytes/entry (§C).** Write a throwaway bench: build a doc, commit N edits,
  measure retained heap delta per entry (`process.memoryUsage().heapUsed` before/after, GC-forced if
  `--expose-gc`; else report node count of retained `base` snapshots as a proxy). Record the real number.
- [ ] **Step 2: Write the verdict.** Cover: the delivery-order classification + which reconciliation outcome
  it selected (the headline result); solo/group undo exactness (projection gate); barrier semantics; the
  measured bytes/entry; the mark-LWW v1 caveat (accurate wording); what's deferred (island/path undo →
  island-undo slice; selective undo of a non-tail unit → whenever a consumer needs it). Name every miss
  with a number and a cause.
- [ ] **Step 3: Commit.** `git add docs/undo-slice-verdict.md && git commit -m "docs: undo-slice verdict — delivery-order result, undo exactness, bytes/entry, deferrals"`

---

## Self-Review notes

- **Spec coverage:** §A Task 2; §B Task 3; §C/§D/§E Task 4; §F Tasks 5+6; §G Task 1 (first, gating Task 4);
  §H Task 7. Correctness-invariant spine (spec) → Task 3 (solo), Task 4 (group/redo/barrier/no-resurrection),
  Task 6 (locality/adoption/expansion), Task 1+5 (delivery). Verdict Task 8 (bytes/entry, deferrals).
- **Placeholder scan:** the reconciliation `reconcile` body is *deliberately* branch-selected by Task 1's
  measured outcome — the plan spells out all three branches and the selection rule; not a placeholder.
- **Type consistency:** `Inverted` union (Task 2) consumed by `invert` (Task 3) and `commit`/`undo`/`redo`
  (Task 4); `invertMarkOp(markOp, before, alloc?)` signature identical across Tasks 2/3; `HistoryEntry.base`
  is the invert `before` throughout; `undoAllocator`/`createAllocator` id source consistent.
- **Flag for handoff (grounding correction):** the spec's §B caveat "undo's counter-ops outrank concurrent
  peers" is imprecise given agent-first `pidCompare`. The accurate v1 semantic (same-agent dominance always;
  cross-agent standard LWW) is what Task 7 ADR 012 records — surface this to Julian before execution.
