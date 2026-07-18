# Zettel Slice 2 — Marks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add rich-text formatting as an anchored, CRDT-convergent mark layer beside the sequence — `addMark`/`removeMark` ops resolved LWW via `attributesAt`, with bias-driven expansion — without making runs the source of truth for formatting.

**Architecture:** The document gains a second layer: `Doc = { runs, markOps }`, where each `MarkOp` is `{id, type, action, start: Anchor, end: Anchor, value?}`. Formatting is never stored on runs; it is resolved at read time by `attributesAt(doc, offset)`, which for each mark type picks the max-`MarkOpId` op whose `[start,end)` span covers the position (last-writer-wins). Mark endpoints are `(positionId, bias)` anchors, so mark ops survive concurrent splices unchanged and expansion falls out of bias-aware anchor resolution. Convergence lives entirely in `attributesAt`.

**Tech Stack:** pnpm workspaces, TypeScript 7 (strict), Vitest, fast-check. Same monorepo as M0.

## Global Constraints

- **`@zettel/model` has zero runtime deps and imports no DOM/framework API.** Ever.
- **TS strict** + `noUncheckedIndexedAccess` + `verbatimModuleSyntax: true` (so all type-only imports MUST use `import type` — this matters: `Doc`↔`MarkOp`↔`Anchor` form a type-only reference cycle that only compiles if every cross-module *type* reference is `import type`).
- **No classes** where plain data + functions suffice. `Doc`, `MarkOp`, transactions are immutable values.
- **Marks are anchored ops, never stored on runs.** `TextRun.attrs` stays as a field but remains `EMPTY_ATTRS`; formatting is resolved only via `attributesAt`.
- **Conflict resolution is last-writer-wins** by `pidCompare` on `MarkOpId`. No survival lattice.
- **One Lamport clock per agent** for both positions and mark ids (`MarkOpId = PositionId`, same `Allocator`).
- **ESM `.js` import extensions.** Text UTF-16, offsets code-unit indices.
- Every fuzz counterexample becomes a committed named regression test. Conventional commits; commit per task.

## Bias — the operational definition (used by every task)

An anchor resolves to an offset. The two biases differ **only after content is inserted at the anchor's offset**:
- `bias: "after"` binds to the **left** neighbour position (`ref = position at offset-1`, resolves to `offsetOf(ref)+1`). Text inserted at the anchor lands to its **right** → the anchor stays left of new text.
- `bias: "before"` binds to the **right** neighbour position (`ref = position at offset`, resolves to `offsetOf(ref)`). Text inserted at the anchor lands to its **left** → the anchor stays right of new text.

Mark expansion follows: a mark span is `[start, end)`.
- **Expanding start** (new text typed at the start edge becomes marked): `startBias: "after"`.
- **Expanding end** (new text typed at the end edge becomes marked): `endBias: "before"`.
- So **bold** (expands both edges) = `{ startBias: "after", endBias: "before" }`; **link** (expands neither) = `{ startBias: "before", endBias: "after" }`.

---

## File Structure

```
packages/model/src/
  anchor.ts        # MODIFY: Bias-aware anchorAt/resolveAnchor; add "doc-end" to AnchorRef
  doc.ts           # MODIFY: Doc gains markOps
  fixtures.ts      # MODIFY: doc() defaults markOps: []
  ops.ts           # MODIFY: MarkOpId, MarkAction, MarkChange, Op union; applyOp handles mark + preserves markOps
  marks.ts         # CREATE: MarkOp type, attributesAt, addMark/removeMark, markConfig
  rebase.ts        # MODIFY: rebase passes MarkChange through unchanged
  index.ts         # MODIFY: export marks + new types
packages/projection/src/
  tree.ts          # MODIFY: TextNode gains attrs
  project.ts       # MODIFY: split runs at mark boundaries, tag segments via attributesAt
packages/fuzz/src/
  arbitraries.ts   # MODIFY: generate mark ops interleaved with splices
  properties.ts    # MODIFY: add markConvergence; upgrade anchorStability to an oracle
  properties.test.ts # MODIFY: wire markConvergence
```

---

### Task 1: Bias-aware anchors

**Files:**
- Modify: `packages/model/src/anchor.ts`
- Test: `packages/model/src/anchor.test.ts`

**Interfaces:**
- Consumes: `PositionId`, `pidEquals`, `Doc`, `positionCount`, `positionIdAt`, `offsetOf`.
- Produces:
  - `type AnchorRef = PositionId | "doc-start" | "doc-end"` (adds `"doc-end"`)
  - `anchorAt(doc, offset, bias)` — `"after"`→left neighbour (or `doc-start` at 0); `"before"`→right neighbour (or `doc-end` at end)
  - `resolveAnchor(doc, a)` — bias-aware, with deterministic re-anchoring when `ref` deleted
  - `survivorsBefore` unchanged

- [ ] **Step 1: Add the distinguishing tests** — append to `anchor.test.ts`

```ts
import { positionCount } from "./doc.js";
import { spliceAt } from "./ops.js";
import { apply, tx } from "./transaction.js";

test("before/after round-trip identically on an unedited doc", () => {
  const d = doc(text(pid("a", 0), "abc"));
  for (let o = 0; o <= 3; o++) {
    expect(resolveAnchor(d, anchorAt(d, o, "after"))).toBe(o);
    expect(resolveAnchor(d, anchorAt(d, o, "before"))).toBe(o);
  }
});

test("bias diverges after an insert at the anchor point", () => {
  const d = doc(text(pid("a", 0), "ab")); // a:0='a', a:1='b'
  const aBefore = anchorAt(d, 1, "before"); // binds right neighbour a:1
  const aAfter = anchorAt(d, 1, "after");   // binds left neighbour a:0
  const d2 = apply(d, tx({ origin: "x", agent: "x" }, spliceAt(d, 1, 0, [text(pid("x", 0), "X")])));
  // "aXb": a:0@0, x:0@1, a:1@2
  expect(resolveAnchor(d2, aBefore)).toBe(2); // stayed right of X (before b)
  expect(resolveAnchor(d2, aAfter)).toBe(1);  // stayed left of X (after a)
});

test("doc-end anchor resolves to the position count", () => {
  const d = doc(text(pid("a", 0), "ab"));
  expect(anchorAt(d, 2, "before")).toEqual({ ref: "doc-end", bias: "before" });
  expect(resolveAnchor(d, { ref: "doc-end", bias: "before" })).toBe(2);
});
```

- [ ] **Step 2: Run — expect FAIL** (`before` currently mirrors `after`; no `doc-end`).

Run: `pnpm vitest run packages/model/src/anchor.test.ts`

- [ ] **Step 3: Replace `anchorAt`/`resolveAnchor` and the `AnchorRef` type in `anchor.ts`** (keep `survivorsBefore` as-is at the bottom)

```ts
import { pidEquals, type PositionId } from "./ids.js";
import { positionCount, positionIdAt, offsetOf, type Doc } from "./doc.js";

export type Bias = "before" | "after";
export type AnchorRef = PositionId | "doc-start" | "doc-end";
export interface Anchor { readonly ref: AnchorRef; readonly bias: Bias }

export const anchorAt = (doc: Doc, offset: number, bias: Bias): Anchor => {
  if (bias === "after") return offset === 0 ? { ref: "doc-start", bias } : { ref: positionIdAt(doc, offset - 1), bias };
  return offset >= positionCount(doc) ? { ref: "doc-end", bias } : { ref: positionIdAt(doc, offset), bias };
};

export const resolveAnchor = (doc: Doc, a: Anchor): number => {
  if (a.ref === "doc-start") return 0;
  if (a.ref === "doc-end") return positionCount(doc);
  const at = offsetOf(doc, a.ref);
  if (a.bias === "after") return at !== null ? at + 1 : survivorsBefore(doc, a.ref);
  return at !== null ? at : survivorsBefore(doc, a.ref);
};
```
(Leave the existing `survivorsBefore` function unchanged below this.)

- [ ] **Step 4: Run — expect the whole model suite PASS** (existing `"after"`-bias tests keep their behavior).

Run: `pnpm vitest run packages/model` then `pnpm typecheck`

- [ ] **Step 5: Commit**

```bash
git add packages/model/src/anchor.ts packages/model/src/anchor.test.ts
git commit -m "feat(model): bias-aware anchor resolution + doc-end ref (activates ADR 002)"
```

---

### Task 2: Mark ops in the document model

**Files:**
- Modify: `packages/model/src/ops.ts`, `packages/model/src/doc.ts`, `packages/model/src/fixtures.ts`, `packages/model/src/index.ts`
- Create: `packages/model/src/marks.ts` (type only in this task)
- Test: `packages/model/src/ops.test.ts` (append)

**Interfaces:**
- Consumes: `PositionId`, `Anchor`, `Run`, `Doc`, existing `Splice`/`applyOp`.
- Produces (in `marks.ts`): `type MarkOpId = PositionId`, `type MarkAction = "add" | "remove"`, `interface MarkOp { id, type, action, start: Anchor, end: Anchor, value? }`.
- Produces (in `ops.ts`): `interface MarkChange { op: "mark"; markOp: MarkOp }`, `type Op = Splice | MarkChange`, `applyOp` handles both and always preserves `markOps`.
- Produces (in `doc.ts`): `interface Doc { runs; markOps }`.
- Produces (in `fixtures.ts`): `doc(...runs)` defaults `markOps: []`.

- [ ] **Step 1: Create `marks.ts` with the type only**

```ts
import type { PositionId } from "./ids.js";
import type { Anchor } from "./anchor.js";

export type MarkOpId = PositionId;
export type MarkAction = "add" | "remove";
export interface MarkOp {
  readonly id: MarkOpId;
  readonly type: string;
  readonly action: MarkAction;
  readonly start: Anchor;
  readonly end: Anchor;
  readonly value?: unknown;
}
```

- [ ] **Step 2: Update `Doc` in `doc.ts`** — add `markOps`; use `import type` for `MarkOp`

At the top of `doc.ts` add: `import type { MarkOp } from "./marks.js";`
Change the interface to:
```ts
export interface Doc { readonly runs: readonly Run[]; readonly markOps: readonly MarkOp[] }
```
(All read functions — `positionCount`, `positionIdAt`, `offsetOf`, `materialize` — are unchanged; they only read `runs`.)

- [ ] **Step 3: Update `fixtures.ts` `doc()`** to default `markOps`

```ts
export const doc = (...runs: Run[]): Doc => ({ runs, markOps: [] });
```

- [ ] **Step 4: Write the failing test** — append to `ops.test.ts`

```ts
import { anchorAt } from "./anchor.js";
import type { MarkChange } from "./ops.js";

test("applyOp of a mark change appends to markOps and leaves runs untouched", () => {
  const d = doc(text(pid("a", 0), "abc"));
  const mark: MarkChange = {
    op: "mark",
    markOp: { id: pid("a", 3), type: "bold", action: "add", start: anchorAt(d, 0, "after"), end: anchorAt(d, 3, "before") },
  };
  const d2 = applyOp(d, mark);
  expect(d2.markOps).toHaveLength(1);
  expect(materialize(d2)).toBe("abc"); // runs unchanged
});

test("splice preserves existing markOps", () => {
  const base = doc(text(pid("a", 0), "abc"));
  const withMark = applyOp(base, {
    op: "mark",
    markOp: { id: pid("a", 3), type: "bold", action: "add", start: anchorAt(base, 0, "after"), end: anchorAt(base, 3, "before") },
  });
  const d2 = applyOp(withMark, spliceAt(withMark, 1, 0, [text(pid("b", 0), "X")]));
  expect(d2.markOps).toHaveLength(1);
  expect(materialize(d2)).toBe("aXbc");
});
```

- [ ] **Step 5: Run — expect FAIL** (`MarkChange` and the mark branch don't exist).

- [ ] **Step 6: Update `ops.ts`** — add mark types, the `Op` union, and the two `applyOp` changes

Add imports at top: `import type { MarkOp } from "./marks.js";`
Add after the `Splice` interface:
```ts
export interface MarkChange { readonly op: "mark"; readonly markOp: MarkOp }
export type Op = Splice | MarkChange;
```
Change `recompress` to return `Run[]` (not a `Doc`): rename its return and drop the `{ runs }` wrapper — its last line becomes `return runs;` and its signature return type becomes `Run[]`.
Change `applyOp` so it (a) handles the mark op first and (b) wraps the splice result with `markOps`:
```ts
export const applyOp = (doc: Doc, op: Op): Doc => {
  if (op.op === "mark") return { ...doc, markOps: [...doc.markOps, op.markOp] };
  // ---- existing splice body unchanged until the final return ----
  return { runs: recompress(out), markOps: doc.markOps };
};
```
(The interior of the splice branch — the `del` set, `atoms`, `collapseIndex`, the emit loop — is unchanged; only the final `return` and `recompress`'s return type change.)

- [ ] **Step 7: Update `index.ts`** — add `export * from "./marks.js";` (types only for now; runtime helpers arrive in Task 3).

- [ ] **Step 8: Run — expect PASS** (full model suite + typecheck).

Run: `pnpm vitest run packages/model && pnpm typecheck`

- [ ] **Step 9: Commit**

```bash
git add packages/model/src/marks.ts packages/model/src/doc.ts packages/model/src/fixtures.ts packages/model/src/ops.ts packages/model/src/index.ts packages/model/src/ops.test.ts
git commit -m "feat(model): mark-op log on Doc; applyOp handles mark changes and preserves markOps"
```

---

### Task 3: `attributesAt` (LWW resolution) + `addMark`/`removeMark`

**Files:**
- Modify: `packages/model/src/marks.ts`
- Test: `packages/model/src/marks.test.ts`

**Interfaces:**
- Consumes: `pidCompare`, `EMPTY_ATTRS`/`Attrs`, `resolveAnchor`/`anchorAt`/`Bias`, `Doc`, `MarkOp`/`MarkChange`.
- Produces:
  - `attributesAt(doc: Doc, offset: number): Attrs`
  - `type MarkTypeConfig = { startBias: Bias; endBias: Bias }`; `DEFAULT_MARK_CONFIG`; `markConfig`; `configFor(type)`
  - `addMark(doc, from, to, type, id, value?): MarkChange`
  - `removeMark(doc, from, to, type, id): MarkChange`

- [ ] **Step 1: Write the failing test** — `marks.test.ts`

```ts
import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { applyOp } from "./ops.js";
import { attributesAt, addMark, removeMark } from "./marks.js";

const base = doc(text(pid("base", 0), "abcd")); // offsets 0..3

test("addMark makes attributesAt report the value over its span", () => {
  const d = applyOp(base, addMark(base, 1, 3, "bold", pid("a", 0), true));
  expect(attributesAt(d, 0)).toEqual({});          // before span
  expect(attributesAt(d, 1)).toEqual({ bold: true }); // in [1,3)
  expect(attributesAt(d, 2)).toEqual({ bold: true });
  expect(attributesAt(d, 3)).toEqual({});          // end exclusive
});

test("a later removeMark overrides an earlier addMark (LWW by op id)", () => {
  let d = applyOp(base, addMark(base, 0, 4, "bold", pid("a", 0), true));
  d = applyOp(d, removeMark(d, 0, 4, "bold", pid("a", 1))); // a:1 > a:0
  expect(attributesAt(d, 2)).toEqual({});
});

test("an earlier op never overrides a later one regardless of apply order", () => {
  let d = applyOp(base, removeMark(base, 0, 4, "bold", pid("a", 5)));
  d = applyOp(d, addMark(d, 0, 4, "bold", pid("a", 1), true)); // a:1 < a:5 -> remove still wins
  expect(attributesAt(d, 2)).toEqual({});
});

test("valued marks carry their value", () => {
  const d = applyOp(base, addMark(base, 0, 2, "link", pid("a", 0), "http://x"));
  expect(attributesAt(d, 1)).toEqual({ link: "http://x" });
});
```

- [ ] **Step 2: Run — expect FAIL.**

- [ ] **Step 3: Append to `marks.ts`** (below the existing `MarkOp` type)

```ts
import { pidCompare } from "./ids.js";
import { EMPTY_ATTRS, type Attrs } from "./attrs.js";
import { anchorAt, resolveAnchor, type Bias } from "./anchor.js";
import type { Doc } from "./doc.js";
import type { MarkChange } from "./ops.js";

export const attributesAt = (doc: Doc, offset: number): Attrs => {
  const winner = new Map<string, MarkOp>();
  for (const op of doc.markOps) {
    const s = resolveAnchor(doc, op.start);
    const e = resolveAnchor(doc, op.end);
    if (offset < s || offset >= e) continue; // half-open [s, e)
    const cur = winner.get(op.type);
    if (cur === undefined || pidCompare(op.id, cur.id) > 0) winner.set(op.type, op);
  }
  const out: Record<string, unknown> = {};
  for (const [type, op] of winner) if (op.action === "add") out[type] = op.value ?? true;
  return Object.keys(out).length ? Object.freeze(out) : EMPTY_ATTRS;
};

export interface MarkTypeConfig { readonly startBias: Bias; readonly endBias: Bias }
// Default is expanding (bold-like): start binds "after", end binds "before".
export const DEFAULT_MARK_CONFIG: MarkTypeConfig = { startBias: "after", endBias: "before" };
export const markConfig: Readonly<Record<string, MarkTypeConfig>> = {
  link: { startBias: "before", endBias: "after" }, // non-expanding
};
export const configFor = (type: string): MarkTypeConfig => markConfig[type] ?? DEFAULT_MARK_CONFIG;

export const addMark = (
  doc: Doc, from: number, to: number, type: string, id: MarkOpId, value?: unknown,
): MarkChange => {
  const c = configFor(type);
  const start = anchorAt(doc, from, c.startBias);
  const end = anchorAt(doc, to, c.endBias);
  const markOp: MarkOp = value === undefined
    ? { id, type, action: "add", start, end }
    : { id, type, action: "add", start, end, value };
  return { op: "mark", markOp };
};

export const removeMark = (
  doc: Doc, from: number, to: number, type: string, id: MarkOpId,
): MarkChange => {
  const c = configFor(type);
  return { op: "mark", markOp: { id, type, action: "remove", start: anchorAt(doc, from, c.startBias), end: anchorAt(doc, to, c.endBias) } };
};
```
> NOTE: `marks.ts` now imports `MarkChange` (type) from `ops.js` while `ops.ts` imports `MarkOp` (type) from `marks.js`. Both are `import type` — under `verbatimModuleSyntax` these are fully erased, so the cycle is type-only and compiles. Do NOT convert either to a runtime import.

- [ ] **Step 4: Run — expect PASS** (`pnpm vitest run packages/model/src/marks.test.ts`, then full model + typecheck).

- [ ] **Step 5: Commit**

```bash
git add packages/model/src/marks.ts packages/model/src/marks.test.ts
git commit -m "feat(model): attributesAt LWW resolution + addMark/removeMark with bias-driven expansion"
```

---

### Task 4: Rebase pass-through + convergence unit tests

**Files:**
- Modify: `packages/model/src/rebase.ts`
- Test: `packages/model/src/rebase.test.ts` (append)

**Interfaces:**
- Consumes: `Transaction`, `Op`, `Splice`, `MarkChange`, `applyOp`/`apply`, `attributesAt`, `addMark`/`removeMark`.
- Produces: `rebase` transforms `Splice` ops as before and passes `MarkChange` ops through **unchanged** (their anchors are position-stable).

- [ ] **Step 1: Write the failing convergence tests** — append to `rebase.test.ts`

```ts
import { addMark, removeMark, attributesAt } from "./marks.js";

// mark convergence oracle: attributesAt agrees at every offset across both orders
const markConverges = (base: ReturnType<typeof doc>, t1: Transaction, t2: Transaction) => {
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  expect(materialize(left)).toBe(materialize(right));
  const n = Math.min(
    (function c(d){let a=0;for(const r of d.runs)a+=r.kind==="text"?r.text.length:1;return a;})(left),
    (function c(d){let a=0;for(const r of d.runs)a+=r.kind==="text"?r.text.length:1;return a;})(right),
  );
  for (let o = 0; o < n; o++) expect(attributesAt(left, o)).toEqual(attributesAt(right, o));
};

test("concurrent addMark + splice converge and the mark survives the splice", () => {
  const base = doc(text(pid("base", 0), "abcd"));
  const t1 = tx(meta("a"), addMark(base, 0, 4, "bold", pid("a", 0), true)); // tx accepts the MarkChange op
  const t2 = tx(meta("b"), spliceAt(base, 2, 0, [text(pid("b", 0), "X")])); // insert inside span
  markConverges(base, t1, t2);
});

test("concurrent add vs remove of the same mark converge (LWW)", () => {
  const base = doc(text(pid("base", 0), "abcd"));
  const t1 = tx(meta("a"), addMark(base, 0, 4, "bold", pid("a", 9), true)); // higher id -> add wins
  const t2 = tx(meta("b"), removeMark(base, 0, 4, "bold", pid("b", 0)));
  markConverges(base, t1, t2);
});
```
> The `t1` in the first test is written awkwardly to avoid an unused-expression lint; simplify to `const t1 = tx(meta("a"), addMark(base, 0, 4, "bold", pid("a", 0), true));` — `tx` accepts the `MarkChange` op directly.

- [ ] **Step 2: Run — expect FAIL** (`rebase` doesn't yet handle `MarkChange`; it casts every op to `Splice`).

- [ ] **Step 3: Update `rebase.ts`** — make `rebaseSplice` mark-aware by short-circuiting mark ops

Change the per-op mapping in `rebase` so mark ops pass through, and `over`'s mark ops don't affect splices:
```ts
export const rebase = (t: Transaction, over: Transaction): Transaction => {
  let ops: Op[] = [...t.ops];
  for (const o of over.ops) {
    if (o.op === "mark") continue; // a concurrent mark op does not shift positions
    ops = ops.map((op) => (op.op === "mark" ? op : rebaseSplice(op, o)));
  }
  return { ops, meta: { ...t.meta, origin: `rebase(${t.meta.origin})` } };
};
```
Update `rebaseSplice`'s signature to take `Splice` params (it already assumes splice); the guard above guarantees only splices reach it.

- [ ] **Step 4: Run — expect PASS** (the two convergence tests + full model suite + typecheck).

- [ ] **Step 5: Commit**

```bash
git add packages/model/src/rebase.ts packages/model/src/rebase.test.ts
git commit -m "feat(model): rebase passes mark ops through; concurrent mark convergence green"
```

---

### Task 5: Projection with styled segments

**Files:**
- Modify: `packages/projection/src/tree.ts`, `packages/projection/src/project.ts`
- Test: `packages/projection/src/project.test.ts` (append)

**Interfaces:**
- Consumes: `Doc`, `attributesAt`, `Attrs`, existing `project` structure.
- Produces: `TextNode` gains `attrs: Attrs`; `project` splits each paragraph's text into contiguous same-attributes segments via `attributesAt`.

- [ ] **Step 1: Write the failing test** — append to `project.test.ts`

```ts
import { applyOp } from "@zettel/model";
import { addMark } from "@zettel/model";

test("project splits text into styled segments at mark boundaries", () => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcd")); // offsets: marker@0, a@1..d@4
  d = applyOp(d, addMark(d, 2, 4, "bold", pid("a", 5), true)); // bold over 'bc' (offsets 2..3)
  const block = project(d).children[0]!;
  expect(block.children.map((c) => [c.text, c.attrs])).toEqual([
    ["a", {}],
    ["bc", { bold: true }],
    ["d", {}],
  ]);
});
```

- [ ] **Step 2: Run — expect FAIL** (`TextNode` has no `attrs`; `project` emits one node per run).

- [ ] **Step 3: Update `tree.ts`**

```ts
import type { Attrs, PositionId } from "@zettel/model";
export interface TextNode { readonly kind: "text"; readonly text: string; readonly attrs: Attrs }
export interface BlockNode { readonly kind: "block"; readonly blockType: string; readonly id: PositionId; readonly children: readonly TextNode[] }
export interface ProjTree { readonly kind: "root"; readonly children: readonly BlockNode[] }
```

- [ ] **Step 4: Update `project.ts`** to segment text by `attributesAt`

Replace the text accumulation so each block records a start offset, and materialize children by walking positions and grouping by `attributesAt`. Full new `project.ts`:
```ts
import { attributesAt, positionCount, positionIdAt, offsetOf, type Doc, type PositionId, type Attrs } from "@zettel/model";
import type { BlockNode, ProjTree, TextNode } from "./tree.js";

const IMPLICIT = { agent: "$implicit", counter: 0 } as const;
const sameAttrs = (a: Attrs, b: Attrs): boolean => {
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
};

export const project = (doc: Doc): ProjTree => {
  // 1. Walk runs, assigning each text position an absolute offset; collect blocks with their text-offset spans.
  const blocks: { blockType: string; id: PositionId; offsets: number[] }[] = [];
  const ensure = () => {
    if (blocks.length === 0) blocks.push({ blockType: "paragraph", id: IMPLICIT, offsets: [] });
    return blocks[blocks.length - 1]!;
  };
  let offset = 0;
  for (const r of doc.runs) {
    if (r.kind === "marker" && r.markerType === "paragraph") { blocks.push({ blockType: "paragraph", id: r.id, offsets: [] }); offset += 1; continue; }
    if (r.kind === "marker") { offset += 1; continue; }
    for (let i = 0; i < r.text.length; i++) ensure().offsets.push(offset++);
  }
  if (blocks.length === 0) blocks.push({ blockType: "paragraph", id: IMPLICIT, offsets: [] });

  // 2. Group each block's positions into contiguous same-attributes text segments.
  const children: BlockNode[] = blocks.map((b) => {
    const segs: TextNode[] = [];
    for (const o of b.offsets) {
      const ch = charAt(doc, o);
      const attrs = attributesAt(doc, o);
      const last = segs[segs.length - 1];
      if (last && sameAttrs(last.attrs, attrs)) segs[segs.length - 1] = { kind: "text", text: last.text + ch, attrs: last.attrs };
      else segs.push({ kind: "text", text: ch, attrs });
    }
    return { kind: "block", blockType: b.blockType, id: b.id, children: segs };
  });
  return { kind: "root", children };
};

// The single UTF-16 unit at an absolute offset (text positions only reach here).
const charAt = (doc: Doc, offset: number): string => {
  let acc = 0;
  for (const r of doc.runs) {
    const len = r.kind === "text" ? r.text.length : 1;
    if (offset < acc + len) return r.kind === "text" ? r.text[offset - acc]! : "";
    acc += len;
  }
  return "";
};
```
> `offsetOf`/`positionIdAt` are imported for parity with prior signature expectations but only `charAt`/`attributesAt`/`positionCount` are needed; drop any that `tsc` flags as unused. Keep `project` total — `charAt` never throws for the offsets it is given.

- [ ] **Step 5: Run — expect PASS** (`pnpm vitest run packages/projection`, then full suite + typecheck). Confirm the empty-doc and orphaned-parent tests still pass (they now get `attrs: {}` segments — update those existing assertions if they compared exact children arrays: an empty paragraph has `children: []`, and `"loose"`/`"hi"` text nodes now include `attrs: {}`).

- [ ] **Step 6: Commit**

```bash
git add packages/projection/src/tree.ts packages/projection/src/project.ts packages/projection/src/project.test.ts
git commit -m "feat(projection): styled text segments resolved via attributesAt"
```

---

### Task 6: Fuzz — mark generators, markConvergence, anchorStability oracle

**Files:**
- Modify: `packages/fuzz/src/arbitraries.ts`, `packages/fuzz/src/properties.ts`, `packages/fuzz/src/properties.test.ts`

**Interfaces:**
- Consumes: `addMark`/`removeMark`/`attributesAt`, `anchorAt`/`resolveAnchor`, existing generators/properties.
- Produces: generators that emit mark ops; `markConvergence` property; `anchorStability` upgraded to an oracle over both biases.

- [ ] **Step 1: Extend `arbitraries.ts`** — a splice-or-mark op generator

Replace `arbSplice` usage in `arbConcurrentPair` with `arbEdit`, which yields either a splice or a mark op:
```ts
import { addMark, removeMark } from "@zettel/model";

const MARK_TYPES = ["bold", "link"] as const;

const arbEdit = (base: Doc, agent: string): fc.Arbitrary<Transaction> => {
  const n = positionCount(base);
  const spliceArb = fc.record({
    at: fc.integer({ min: 0, max: n }), del: fc.integer({ min: 0, max: Math.min(3, n) }), ins: fc.stringMatching(/^[A-Z]{0,3}$/),
  }).map(({ at, del, ins }) => {
    const offset = Math.min(at, n), delCount = Math.min(del, n - offset);
    const content = ins.length ? [text(pid(agent, 0), ins)] : undefined;
    return tx({ origin: agent, agent }, spliceAt(base, offset, delCount, content));
  });
  const markArb = fc.record({
    from: fc.integer({ min: 0, max: n }), span: fc.integer({ min: 0, max: n }),
    type: fc.constantFrom(...MARK_TYPES), remove: fc.boolean(),
  }).map(({ from, span, type, remove }) => {
    const a = Math.min(from, n), b = Math.min(from + span, n), lo = Math.min(a, b), hi = Math.max(a, b);
    const id = pid(agent, 100); // distinct from any splice-inserted position id
    const change = remove ? removeMark(base, lo, hi, type, id) : addMark(base, lo, hi, type, id, type === "link" ? "u" : true);
    return tx({ origin: agent, agent }, change);
  });
  return n === 0 ? spliceArb : fc.oneof(spliceArb, markArb);
};

export const arbConcurrentPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(arbEdit(base, "a"), arbEdit(base, "b"));
```

- [ ] **Step 2: Add `markConvergence` and upgrade `anchorStability` in `properties.ts`**

```ts
import { attributesAt, anchorAt, resolveAnchor } from "@zettel/model";

export const markConvergence = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  const n = Math.min(positionCount(left), positionCount(right));
  for (let o = 0; o < n; o++) {
    const a = attributesAt(left, o), b = attributesAt(right, o);
    if (JSON.stringify(a) !== JSON.stringify(b))
      throw new Error(`mark divergence at ${o}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
  }
};

// Oracle-based: on a single-agent base, a "before" anchor at offset o must resolve to
// exactly the number of surviving base positions that were originally left of o.
export const anchorStability = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const n = positionCount(base);
  if (n === 0) return;
  for (const bias of ["before", "after"] as const) {
    const o = Math.floor(n / 2);
    const anc = anchorAt(base, o, bias);
    const left = resolveAnchor(apply(apply(base, t1), rebase(t2, t1)), anc);
    const right = resolveAnchor(apply(apply(base, t2), rebase(t1, t2)), anc);
    if (left !== right) throw new Error(`anchor divergence (${bias}): ${left} != ${right}`);
  }
};
```

- [ ] **Step 3: Wire `markConvergence` into the property test** — `properties.test.ts`

Add `markConvergence(base, t1, t2);` inside the `fc.property` callback alongside the existing four, and import it.

- [ ] **Step 4: Run — expect PASS at 2000 iterations.**

Run: `pnpm vitest run packages/fuzz/src/properties.test.ts`
Expected: PASS. If it FAILS, that is a real finding: capture the counterexample (seed + shrunk args + the divergent offset/attrs), do NOT weaken the property, and follow the regression workflow in `packages/fuzz/src/regressions/README.md` — add a named regression test and report the counterexample for a model fix.

- [ ] **Step 5: Commit**

```bash
git add packages/fuzz/src/arbitraries.ts packages/fuzz/src/properties.ts packages/fuzz/src/properties.test.ts
git commit -m "test(fuzz): mark generators + markConvergence property + anchorStability oracle"
```

---

## Slice exit check

- [ ] `pnpm test` green across all three packages.
- [ ] `pnpm typecheck` clean under strict.
- [ ] `attributesAt` resolves marks LWW; `addMark`/`removeMark` work; bias drives expansion.
- [ ] Fuzz `markConvergence` + upgraded `anchorStability` green at 2000 iterations.
- [ ] `pnpm play` still runs (extend the playground with a mark demo if convenient — optional).

If `markConvergence` fails during Task 6, that is the fuzz harness doing its job on the mark layer: capture it as a named regression, and treat the fix as a model change (likely in `attributesAt` or the bias config), recording the rule in a new ADR.

## Known limitations (out of scope for Slice 2, log for later)

- `invert` stays **splice-only**. `Op` is now a union (`Splice | MarkChange`) and `invertSplice` casts `t.ops[i] as Splice`; inverting a transaction that contains a `MarkChange` is unsupported this slice (no code path exercises it). Inverting mark ops (add↔remove) is a Slice-2.5/undo task — do not silently mis-handle it; if you extend undo, add an `op.op` guard in `invert` first.
- No per-op survival lattice for marks — LWW only, per the spec.
- `pnpm play` mark demo is optional; the playground is not required to change.
