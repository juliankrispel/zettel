# Zettel Slice 3 — Islands Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add object content — islands (recursive, slotted) and inline objects (zero-slot atoms) — as single-position atoms in the sequence, with path-scoped editing into slots and a table structural op family, all CRDT-convergent (including the concurrent add-row / delete-column acid test).

**Architecture:** `IslandRun`/`InlineObjectRun` join the `Run` union as one-position atoms, so splice/marks/anchors work around them unchanged. A slot is a full nested `Doc`. Ops gain a routing `path`; `applyOp` walks it to the target slot's `Doc` and applies the op there (a missing island ⇒ dropped op). Marks stay local to the `Doc` they live in — path is on the op, not the anchor. A table island stores `rowIds`/`colIds` as ordered id-lists with cells as a sparse map (absent = empty), so structural ops on different id-lists commute.

**Tech Stack:** pnpm workspaces, TypeScript 7 strict, Vitest, fast-check. Same monorepo.

## Global Constraints

- `@zettel/model` zero runtime deps, no DOM. `@zettel/projection` no DOM. TS strict + `noUncheckedIndexedAccess` + `verbatimModuleSyntax` (cross-module type refs `import type`; the `Doc`↔`MarkOp`↔`Anchor` type cycle already relies on this — new island types must not add a runtime cycle).
- No classes. `Doc`, runs, ops are immutable values. Sequence is truth; islands are the only seams — NO global flattened address space across islands.
- Islands/inline objects occupy exactly ONE position each (like a marker).
- Marks are resolved locally in the `Doc` they live in; path is a routing address on the op, never on the anchor.
- Every fuzz counterexample becomes a committed named regression test. Conventional commits; commit per task. Stage only each task's files (never `git add -A`).

---

## File Structure

```
packages/model/src/
  runs.ts        # MODIFY: IslandRun, InlineObjectRun added to Run; runLength
  props.ts       # CREATE: Props type, SlotId
  doc.ts         # MODIFY: generalize atom handling (marker|island|inline-object) in positionIdAt/offsetOf; materialize sentinel
  fixtures.ts    # MODIFY: island(), inlineObject(); (Task 5) tableIsland()
  ops.ts         # MODIFY: Path/IslandStep; path on Splice/MarkChange; IslandChange; applyOp path routing; applyIslandChange
  islands.ts     # CREATE: IslandStep, Path, table model (TableChange, add/remove row/col builders, cellAt, tableCells, applyTableChange)
  rebase.ts      # MODIFY: same-path vs different-path; island-op passthrough
  index.ts       # MODIFY: export new types/helpers
packages/projection/src/
  tree.ts        # MODIFY: IslandNode, InlineObjectNode
  project.ts     # MODIFY: render islands (recursive slots) + inline objects; table grid
packages/fuzz/src/
  arbitraries.ts # MODIFY: island-bearing base docs; path-scoped + island ops
  properties.ts  # MODIFY: nestedConvergence, tableConvergence; totality over islands
  properties.test.ts # MODIFY: wire new properties
```

---

### Task 1: Island & inline-object atoms in the run model

**Files:**
- Modify: `packages/model/src/runs.ts`, `packages/model/src/doc.ts`, `packages/model/src/fixtures.ts`, `packages/model/src/index.ts`
- Create: `packages/model/src/props.ts`
- Test: `packages/model/src/doc.test.ts` (append), `packages/model/src/islands.test.ts` (create, atoms-only for now)

**Interfaces:**
- Produces: `type Props = Readonly<Record<string, unknown>>`, `type SlotId = string` (props.ts).
- Produces (runs.ts): `interface IslandRun { kind:"island"; id: PositionId; islandType: string; props: Props; slots: Readonly<Record<SlotId, Doc>> }`; `interface InlineObjectRun { kind:"inline-object"; id: PositionId; objectType: string; props: Props }`; `Run = TextRun | MarkerRun | IslandRun | InlineObjectRun`; `runLength` returns 1 for both.
- Produces (fixtures): `island(id, islandType, props?, slots?)`, `inlineObject(id, objectType, props?)`.
- Produces: `materialize` renders island/inline-object as `"￼"`.

- [ ] **Step 1: Write failing tests** — append to `doc.test.ts`

```ts
import { island, inlineObject } from "./fixtures.js";

test("islands and inline objects are single-position atoms", () => {
  const d = doc(text(pid("a", 0), "a"), island(pid("a", 1), "figure"), inlineObject(pid("a", 2), "mention"), text(pid("a", 3), "b"));
  expect(positionCount(d)).toBe(4);
  expect(positionIdAt(d, 1)).toEqual(pid("a", 1)); // island
  expect(positionIdAt(d, 2)).toEqual(pid("a", 2)); // inline object
  expect(offsetOf(d, pid("a", 1))).toBe(1);
  expect(materialize(d)).toBe("a￼￼b");
});
```

- [ ] **Step 2: Run — expect FAIL** (`island`/`inlineObject` undefined).

- [ ] **Step 3: Create `props.ts`**

```ts
export type Props = Readonly<Record<string, unknown>>;
export type SlotId = string;
```

- [ ] **Step 4: Update `runs.ts`**

```ts
import type { PositionId } from "./ids.js";
import type { Attrs } from "./attrs.js";
import type { Props, SlotId } from "./props.js";
import type { Doc } from "./doc.js";

export interface TextRun { readonly kind: "text"; readonly startId: PositionId; readonly text: string; readonly attrs: Attrs }
export interface MarkerRun { readonly kind: "marker"; readonly id: PositionId; readonly markerType: string; readonly attrs: Attrs; readonly parent?: PositionId }
export interface IslandRun { readonly kind: "island"; readonly id: PositionId; readonly islandType: string; readonly props: Props; readonly slots: Readonly<Record<SlotId, Doc>> }
export interface InlineObjectRun { readonly kind: "inline-object"; readonly id: PositionId; readonly objectType: string; readonly props: Props }
export type Run = TextRun | MarkerRun | IslandRun | InlineObjectRun;

export const runLength = (r: Run): number => (r.kind === "text" ? r.text.length : 1);
```
(`import type { Doc }` completes a type-only cycle runs↔doc; keep it `import type`.)

- [ ] **Step 5: Generalize `doc.ts` atom handling**

`positionIdAt`: for any non-text run (marker/island/inline-object) landing at the offset, return `r.id`. `offsetOf`: for any non-text run, compare `r.id` via `pidEquals`. `materialize`: text → `r.text`; marker → `" "`; island/inline-object → `"￼"`. Concretely, replace the marker special-cases with an `isAtom` helper:
```ts
const atomId = (r: Run): PositionId | null => (r.kind === "text" ? null : r.id);
```
`positionIdAt` loop body:
```ts
const len = runLength(r);
if (offset < acc + len) {
  const aid = atomId(r);
  if (aid) return aid;
  return pid((r as TextRun).startId.agent, (r as TextRun).startId.counter + (offset - acc));
}
acc += len;
```
`offsetOf` loop body:
```ts
const aid = atomId(r);
if (aid) { if (pidEquals(aid, id)) return acc; }
else { const t = r as TextRun; if (t.startId.agent === id.agent) { const d = id.counter - t.startId.counter; if (d >= 0 && d < t.text.length) return acc + d; } }
acc += runLength(r);
```
`materialize`:
```ts
export const materialize = (doc: Doc): string =>
  doc.runs.map((r) => (r.kind === "text" ? r.text : r.kind === "marker" ? " " : "￼")).join("");
```

- [ ] **Step 6: Add fixtures** — `fixtures.ts`

```ts
import type { Props, SlotId } from "./props.js";
import type { IslandRun, InlineObjectRun } from "./runs.js";

export const island = (id: PositionId, islandType: string, props: Props = EMPTY_ATTRS, slots: Readonly<Record<SlotId, Doc>> = {}): IslandRun =>
  ({ kind: "island", id, islandType, props, slots });
export const inlineObject = (id: PositionId, objectType: string, props: Props = EMPTY_ATTRS): InlineObjectRun =>
  ({ kind: "inline-object", id, objectType, props });
```
(`EMPTY_ATTRS` is already imported in fixtures.ts; it doubles as an empty frozen Props.)

- [ ] **Step 7: Create `islands.test.ts`** with a splice-around-island test

```ts
import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, island, doc } from "./fixtures.js";
import { materialize } from "./doc.js";
import { applyOp, spliceAt } from "./ops.js";

test("splice inserts around an island without disturbing it", () => {
  const d = doc(text(pid("a", 0), "x"), island(pid("a", 1), "figure"), text(pid("a", 2), "y"));
  const d2 = applyOp(d, spliceAt(d, 1, 0, [text(pid("b", 0), "Z")])); // insert before island
  expect(materialize(d2)).toBe("xZ￼y");
  expect(d2.runs.some((r) => r.kind === "island")).toBe(true);
});
```

- [ ] **Step 8: Update `index.ts`** — `export * from "./props.js";` (island/inlineObject come via `export * from "./fixtures.js"`).

- [ ] **Step 9: Run — expect PASS** (`pnpm test` + `pnpm typecheck`).

- [ ] **Step 10: Commit** — `git add packages/model/src/props.ts packages/model/src/runs.ts packages/model/src/doc.ts packages/model/src/fixtures.ts packages/model/src/islands.test.ts packages/model/src/doc.test.ts packages/model/src/index.ts && git commit -m "feat(model): island + inline-object atoms in the run model"`

---

### Task 2: Projection of islands & inline objects

**Files:**
- Modify: `packages/projection/src/tree.ts`, `packages/projection/src/project.ts`
- Test: `packages/projection/src/project.test.ts` (append)

**Interfaces:**
- Consumes: `Doc`, `IslandRun`, `InlineObjectRun`, `attributesAt`, recursive `project`.
- Produces: `IslandNode { kind:"island"; id; islandType; props; slots: Record<SlotId, ProjTree> }`, `InlineObjectNode { kind:"inline-object"; id; objectType; props }`; `BlockNode.children` becomes `(TextNode | IslandNode | InlineObjectNode)[]`; islands recurse (each slot projected).

- [ ] **Step 1: Write failing test** — append to `project.test.ts`

```ts
import { island, inlineObject } from "@zettel/model";

test("project renders an island with recursively projected slots", () => {
  const inner = doc(marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hi"));
  const d = doc(marker(pid("a", 0), "paragraph"), island(pid("a", 1), "figure", {}, { caption: inner }));
  const block = project(d).children[0]!;
  const isl = block.children.find((c) => c.kind === "island")!;
  expect(isl.islandType).toBe("figure");
  expect(isl.slots.caption.children[0].children[0].text).toBe("hi");
});
```

- [ ] **Step 2: Run — expect FAIL.**

- [ ] **Step 3: Update `tree.ts`**

```ts
import type { Attrs, PositionId, Props, SlotId } from "@zettel/model";
export interface TextNode { readonly kind: "text"; readonly text: string; readonly attrs: Attrs }
export interface InlineObjectNode { readonly kind: "inline-object"; readonly id: PositionId; readonly objectType: string; readonly props: Props }
export interface IslandNode { readonly kind: "island"; readonly id: PositionId; readonly islandType: string; readonly props: Props; readonly slots: Readonly<Record<SlotId, ProjTree>> }
export type InlineNode = TextNode | InlineObjectNode | IslandNode;
export interface BlockNode { readonly kind: "block"; readonly blockType: string; readonly id: PositionId; readonly children: readonly InlineNode[] }
export interface ProjTree { readonly kind: "root"; readonly children: readonly BlockNode[] }
```
(`ProjTree` is declared locally here; `Props`/`SlotId` are exported from `@zettel/model` as of Task 1.)

- [ ] **Step 4: Update `project.ts`** — handle island/inline-object runs in the block walk

In the run loop, before the text branch, add:
```ts
if (r.kind === "inline-object") { flush(); ensure().children.push({ kind: "inline-object", id: r.id, objectType: r.objectType, props: r.props }); offset += 1; continue; }
if (r.kind === "island") {
  flush();
  const slots: Record<string, ProjTree> = {};
  for (const [slotId, slotDoc] of Object.entries(r.slots)) slots[slotId] = project(slotDoc);
  ensure().children.push({ kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots });
  offset += 1; continue;
}
```
This requires restructuring `project` so a block accumulates a heterogeneous `children: InlineNode[]` list, flushing pending text segments (`flush()`) before pushing an atom. Full replacement `project.ts`:
```ts
import { attributesAt, attrsEqual, type Doc, type PositionId } from "@zettel/model";
import type { BlockNode, InlineNode, ProjTree, TextNode } from "./tree.js";

const IMPLICIT = { agent: "$implicit", counter: 0 } as const;

export const project = (doc: Doc): ProjTree => {
  type B = { blockType: string; id: PositionId; children: InlineNode[] };
  const blocks: B[] = [];
  const ensure = (): B => {
    if (blocks.length === 0) blocks.push({ blockType: "paragraph", id: IMPLICIT, children: [] });
    return blocks[blocks.length - 1]!;
  };
  let offset = 0;
  for (const r of doc.runs) {
    if (r.kind === "marker" && r.markerType === "paragraph") { blocks.push({ blockType: "paragraph", id: r.id, children: [] }); offset += 1; continue; }
    if (r.kind === "marker") { offset += 1; continue; }
    if (r.kind === "inline-object") { ensure().children.push({ kind: "inline-object", id: r.id, objectType: r.objectType, props: r.props }); offset += 1; continue; }
    if (r.kind === "island") {
      const slots: Record<string, ProjTree> = {};
      for (const [slotId, slotDoc] of Object.entries(r.slots)) slots[slotId] = project(slotDoc);
      ensure().children.push({ kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots });
      offset += 1; continue;
    }
    // text run: split into styled segments by attributesAt
    for (let i = 0; i < r.text.length; i++) {
      const ch = r.text[i]!, attrs = attributesAt(doc, offset++);
      const kids = ensure().children;
      const last = kids[kids.length - 1];
      if (last && last.kind === "text" && attrsEqual(last.attrs, attrs)) kids[kids.length - 1] = { kind: "text", text: last.text + ch, attrs: last.attrs };
      else kids.push({ kind: "text", text: ch, attrs } satisfies TextNode);
    }
  }
  if (blocks.length === 0) blocks.push({ blockType: "paragraph", id: IMPLICIT, children: [] });
  return { kind: "root", children: blocks.map((b) => ({ kind: "block", blockType: b.blockType, id: b.id, children: b.children })) };
};
```
(Delete the old `charAt`/segment helpers; this single-pass version subsumes them. Drop the unused `ProjTree as _` import — `ProjTree` comes from `./tree.js`.)

- [ ] **Step 5: Run — expect PASS**; confirm existing projection + marks tests still pass (text nodes still carry `attrs`; islands/inline objects are new node kinds). `pnpm test` + `pnpm typecheck`.

- [ ] **Step 6: Commit** — `git add packages/projection/src/tree.ts packages/projection/src/project.ts packages/projection/src/project.test.ts && git commit -m "feat(projection): render islands (recursive slots) and inline objects"`

---

### Task 3: Path on ops + applyOp routing into slots

**Files:**
- Modify: `packages/model/src/ops.ts`, `packages/model/src/index.ts`
- Create: `packages/model/src/islands.ts` (path types only in this task)
- Test: `packages/model/src/islands.test.ts` (append)

**Interfaces:**
- Produces (islands.ts): `interface IslandStep { readonly islandId: PositionId; readonly slotId: SlotId }`, `type Path = readonly IslandStep[]`.
- Produces (ops.ts): `readonly path?: Path` added to `Splice` and `MarkChange`; `applyOp` routes non-empty paths into the target slot's `Doc` (recursively), dropping the op if the island is missing.

- [ ] **Step 1: Create `islands.ts`** (types only)

```ts
import type { PositionId } from "./ids.js";
import type { SlotId } from "./props.js";

export interface IslandStep { readonly islandId: PositionId; readonly slotId: SlotId }
export type Path = readonly IslandStep[];
```

- [ ] **Step 2: Write failing tests** — append to `islands.test.ts`

```ts
import { addMark, attributesAt } from "./marks.js";
import type { Path } from "./islands.js";

const withSlot = () => {
  const inner = doc(text(pid("s", 0), "abc"));
  return doc(text(pid("a", 0), "x"), island(pid("a", 1), "figure", {}, { body: inner }));
};

test("a path-scoped splice edits inside a slot, not the parent", () => {
  const d = withSlot();
  const path: Path = [{ islandId: pid("a", 1), slotId: "body" }];
  const op = { ...spliceAt((d.runs[1] as any).slots.body, 1, 0, [text(pid("b", 0), "Z")]), path };
  const d2 = applyOp(d, op);
  const body = (d2.runs[1] as any).slots.body;
  expect(materialize(body)).toBe("aZbc");
  expect(materialize(d2)).toBe("x￼"); // parent unchanged
});

test("an op whose island was deleted is a no-op", () => {
  const d = withSlot();
  const path: Path = [{ islandId: pid("z", 9), slotId: "body" }]; // no such island
  const op = { ...spliceAt(doc(text(pid("s", 0), "abc")), 0, 0, [text(pid("b", 0), "Z")]), path };
  expect(applyOp(d, op)).toEqual(d); // dropped
});
```

- [ ] **Step 3: Run — expect FAIL** (`path` not handled).

- [ ] **Step 4: Update `ops.ts`** — add `path?` and routing

Add `import type { Path } from "./islands.js";` and `import { pidEquals } from "./ids.js";` (already imported). Add `readonly path?: Path;` to `Splice` and `MarkChange`. Wrap `applyOp`:
```ts
export const applyOp = (doc: Doc, op: Op): Doc => {
  const path = op.path ?? [];
  if (path.length > 0) {
    const [step, ...rest] = path;
    const idx = doc.runs.findIndex((r) => r.kind === "island" && pidEquals(r.id, step!.islandId));
    if (idx < 0) return doc; // island deleted -> drop
    const isl = doc.runs[idx] as IslandRun;
    const slot = isl.slots[step!.slotId] ?? { runs: [], markOps: [] };
    const newSlot = applyOp(slot, { ...op, path: rest });
    const runs = doc.runs.slice();
    runs[idx] = { ...isl, slots: { ...isl.slots, [step!.slotId]: newSlot } };
    return { ...doc, runs };
  }
  // ---- path empty: existing Slice-2 body (mark branch, then splice branch) ----
};
```
Import `IslandRun` type from `./runs.js`.

- [ ] **Step 5: Update `index.ts`** — `export * from "./islands.js";`

- [ ] **Step 6: Run — expect PASS** (`pnpm test` + `pnpm typecheck`).

- [ ] **Step 7: Commit** — `git add packages/model/src/islands.ts packages/model/src/ops.ts packages/model/src/index.ts packages/model/src/islands.test.ts && git commit -m "feat(model): path-scoped ops routing into island slots"`

---

### Task 4: Path-aware helpers + rebase + nested convergence

**Files:**
- Modify: `packages/model/src/ops.ts` (helpers), `packages/model/src/marks.ts` (helpers), `packages/model/src/rebase.ts`
- Test: `packages/model/src/islands.test.ts` (append)

**Interfaces:**
- Produces: `spliceAt(doc, offset, delete, content?, after?, path?)`, `addMark(...args, path?)`, `removeMark(...args, path?)` — optional trailing `path` (default `[]`) that stamps the op.
- Produces: `rebase` — ops on different paths pass through unchanged; only same-path ops transform.

- [ ] **Step 1: Write failing convergence tests** — append to `islands.test.ts`

```ts
import { tx, apply } from "./transaction.js";
import { rebase } from "./rebase.js";

const meta = (a: string) => ({ origin: a, agent: a });
const bodyOf = (d: any) => materialize((d.runs.find((r: any) => r.kind === "island")).slots.body);

test("concurrent edits in the SAME slot converge", () => {
  const base = doc(island(pid("a", 0), "figure", {}, { body: doc(text(pid("s", 0), "abcd")) }));
  const p = [{ islandId: pid("a", 0), slotId: "body" }];
  const slot = (base.runs[0] as any).slots.body;
  const t1 = tx(meta("a"), { ...spliceAt(slot, 0, 0, [text(pid("a", 1), "X")]), path: p });
  const t2 = tx(meta("b"), { ...spliceAt(slot, 4, 0, [text(pid("b", 1), "Y")]), path: p });
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  expect(bodyOf(left)).toBe(bodyOf(right));
  expect(bodyOf(left)).toBe("XabcdY");
});

test("edits in DIFFERENT slots converge and don't interfere", () => {
  const base = doc(island(pid("a", 0), "cols", {}, { l: doc(text(pid("l", 0), "L")), r: doc(text(pid("r", 0), "R")) }));
  const t1 = tx(meta("a"), { ...spliceAt(doc(text(pid("l", 0), "L")), 1, 0, [text(pid("a", 1), "1")]), path: [{ islandId: pid("a", 0), slotId: "l" }] });
  const t2 = tx(meta("b"), { ...spliceAt(doc(text(pid("r", 0), "R")), 1, 0, [text(pid("b", 1), "2")]), path: [{ islandId: pid("a", 0), slotId: "r" }] });
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  const slots = (d: any) => { const s = (d.runs[0] as any).slots; return [materialize(s.l), materialize(s.r)]; };
  expect(slots(left)).toEqual(slots(right));
  expect(slots(left)).toEqual(["L1", "R2"]);
});
```

- [ ] **Step 2: Run — expect FAIL** (helpers lack `path`; rebase mishandles different-path).

- [ ] **Step 3: Add `path` to `spliceAt` (ops.ts)**

```ts
export const spliceAt = (doc: Doc, offset: number, deleteCount: number, content?: readonly Run[], after?: InsertRef, path?: Path): Splice => {
  // ... existing body building deleteIds/left ...
  const base = content && content.length ? { op: "splice" as const, deleteIds, insert: { after: left, content } } : { op: "splice" as const, deleteIds };
  return path && path.length ? { ...base, path } : base;
};
```

- [ ] **Step 4: Add `path` to `addMark`/`removeMark` (marks.ts)**

Append an optional `path?: Path` param (import `type { Path }` from `./islands.js`); stamp the returned `MarkChange` with `path` when provided:
```ts
export const addMark = (doc: Doc, from: number, to: number, type: string, id: MarkOpId, value?: unknown, path?: Path): MarkChange => {
  const c = configFor(type);
  const markOp: MarkOp = value === undefined ? { id, type, action: "add", start: anchorAt(doc, from, c.startBias), end: anchorAt(doc, to, c.endBias) } : { id, type, action: "add", start: anchorAt(doc, from, c.startBias), end: anchorAt(doc, to, c.endBias), value };
  const base = { op: "mark" as const, markOp };
  return path && path.length ? { ...base, path } : base;
};
```
(and the analogous `path` addition to `removeMark`.)

- [ ] **Step 5: Update `rebase.ts`** — path equality gates transformation

```ts
const samePath = (a?: Path, b?: Path): boolean => {
  const x = a ?? [], y = b ?? [];
  return x.length === y.length && x.every((s, i) => pidEquals(s.islandId, y[i]!.islandId) && s.slotId === y[i]!.slotId);
};

export const rebase = (t: Transaction, over: Transaction): Transaction => {
  let ops: Op[] = [...t.ops];
  for (const o of over.ops) {
    ops = ops.map((op) => {
      if (op.op === "mark" || op.op === "island") return op; // marks/island ops rebase trivially
      if (o.op === "mark" || o.op === "island" || !samePath(op.path, o.path)) return op; // different sequence -> independent
      return rebaseSplice(op, o);
    });
  }
  return { ops, meta: { ...t.meta, origin: `rebase(${t.meta.origin})` } };
};
```
Import `type { Path }` and `pidEquals`.

- [ ] **Step 6: Run — expect PASS** (`pnpm test` + `pnpm typecheck`).

- [ ] **Step 7: Commit** — `git add packages/model/src/ops.ts packages/model/src/marks.ts packages/model/src/rebase.ts packages/model/src/islands.test.ts && git commit -m "feat(model): path-aware edit helpers + rebase different-path independence"`

---

### Task 5: Table island model

**Files:**
- Modify: `packages/model/src/islands.ts`, `packages/model/src/fixtures.ts`, `packages/model/src/index.ts`
- Test: `packages/model/src/islands.test.ts` (append)

**Interfaces:**
- Produces: `cellKey(rowId, colId): SlotId`; `tableIsland(id, rowIds, colIds, cells?): IslandRun` (props `{ rowIds, colIds }`, slots = cells map); `cellAt(island, rowId, colId): Doc` (empty default); `tableCells(island): { rowId, colId, doc }[]` over `rowIds × colIds`.

- [ ] **Step 1: Write failing test** — append to `islands.test.ts`

```ts
import { tableIsland, cellAt, cellKey, tableCells } from "./islands.js";

test("table island exposes reachable cells over rowIds x colIds", () => {
  const t = tableIsland(pid("t", 0), [pid("r", 0)], [pid("c", 0), pid("c", 1)], {
    [cellKey(pid("r", 0), pid("c", 0))]: doc(text(pid("x", 0), "A")),
  });
  expect(materialize(cellAt(t, pid("r", 0), pid("c", 0)))).toBe("A");
  expect(materialize(cellAt(t, pid("r", 0), pid("c", 1)))).toBe(""); // absent -> empty
  expect(tableCells(t)).toHaveLength(2); // 1 row x 2 cols
});
```

- [ ] **Step 2: Run — expect FAIL.**

- [ ] **Step 3: Append to `islands.ts`**

```ts
import { pidEquals, type PositionId } from "./ids.js";
import type { Doc } from "./doc.js";
import type { IslandRun } from "./runs.js";
import type { SlotId } from "./props.js";

const EMPTY_DOC: Doc = { runs: [], markOps: [] };
const pk = (p: PositionId) => `${p.agent}:${p.counter}`;
export const cellKey = (rowId: PositionId, colId: PositionId): SlotId => `${pk(rowId)}|${pk(colId)}`;

export interface TableProps { readonly rowIds: readonly PositionId[]; readonly colIds: readonly PositionId[] }

export const tableIsland = (
  id: PositionId, rowIds: readonly PositionId[], colIds: readonly PositionId[],
  cells: Readonly<Record<SlotId, Doc>> = {},
): IslandRun => ({ kind: "island", id, islandType: "table", props: { rowIds, colIds }, slots: cells });

export const cellAt = (island: IslandRun, rowId: PositionId, colId: PositionId): Doc =>
  island.slots[cellKey(rowId, colId)] ?? EMPTY_DOC;

export const tableCells = (island: IslandRun): { rowId: PositionId; colId: PositionId; doc: Doc }[] => {
  const { rowIds, colIds } = island.props as unknown as TableProps;
  const out: { rowId: PositionId; colId: PositionId; doc: Doc }[] = [];
  for (const rowId of rowIds) for (const colId of colIds) out.push({ rowId, colId, doc: cellAt(island, rowId, colId) });
  return out;
};
```

- [ ] **Step 4: Run — expect PASS.** Export via existing `export * from "./islands.js"`.

- [ ] **Step 5: Commit** — `git add packages/model/src/islands.ts packages/model/src/islands.test.ts && git commit -m "feat(model): table island model (ordered id-lists + sparse cell map)"`

---

### Task 6: Island op family + add-row/delete-column convergence

**Files:**
- Modify: `packages/model/src/ops.ts`, `packages/model/src/islands.ts`, `packages/model/src/index.ts`
- Test: `packages/model/src/islands.test.ts` (append)

**Interfaces:**
- Produces (islands.ts): `type TableChange` = `{ kind:"addRow"|"addColumn"; id: PositionId; after: PositionId | "start" } | { kind:"removeRow"|"removeColumn"; id: PositionId }`; `applyTableChange(island, change): IslandRun`; builders `addRow/removeRow/addColumn/removeColumn(islandId, ..., path?): IslandChange`.
- Produces (ops.ts): `interface IslandChange { op:"island"; path?: Path; islandId: PositionId; change: TableChange }`; `Op = Splice | MarkChange | IslandChange`; `applyOp` handles the island branch (find island by id, `applyTableChange`).

- [ ] **Step 1: Write the failing convergence regression** — append to `islands.test.ts`

```ts
import { addRow, removeColumn, tableIsland, cellKey, tableCells } from "./islands.js";

test("concurrent add-row + delete-column converge (acid test)", () => {
  const base = doc(tableIsland(pid("t", 0), [pid("r", 0)], [pid("c", 0), pid("c", 1)], {
    [cellKey(pid("r", 0), pid("c", 0))]: doc(text(pid("x", 0), "A")),
    [cellKey(pid("r", 0), pid("c", 1))]: doc(text(pid("x", 1), "B")),
  }));
  const t1 = tx(meta("a"), addRow(pid("t", 0), pid("r", 1), pid("r", 0)));           // add row r1 after r0
  const t2 = tx(meta("b"), removeColumn(pid("t", 0), pid("c", 1)));                  // delete col c1
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  const grid = (d: any) => {
    const isl = d.runs[0];
    return { rows: (isl.props.rowIds as any[]).map((p) => p.counter), cols: (isl.props.colIds as any[]).map((p) => p.counter), cells: tableCells(isl).length };
  };
  expect(grid(left)).toEqual(grid(right));
  expect(grid(left)).toEqual({ rows: [0, 1], cols: [0], cells: 2 }); // 2 rows x 1 col
});
```

- [ ] **Step 2: Run — expect FAIL** (`addRow`/`removeColumn`/island op unhandled).

- [ ] **Step 3: Append to `islands.ts`** — TableChange, applyTableChange, builders

```ts
import type { IslandChange } from "./ops.js"; // type-only cycle islands<->ops

export type TableChange =
  | { readonly kind: "addRow" | "addColumn"; readonly id: PositionId; readonly after: PositionId | "start" }
  | { readonly kind: "removeRow" | "removeColumn"; readonly id: PositionId };

// deterministic ordered insert: place `id` after `after`, skipping subsequent ids that sort greater
const insertOrdered = (list: readonly PositionId[], id: PositionId, after: PositionId | "start"): PositionId[] => {
  const out = list.slice();
  let i = after === "start" ? 0 : out.findIndex((p) => pidEquals(p, after)) + 1;
  if (after !== "start" && i === 0) i = out.length; // after not found -> append
  while (i < out.length && pidCompare(out[i]!, id) > 0) i++;
  out.splice(i, 0, id);
  return out;
};
const removeId = (list: readonly PositionId[], id: PositionId): PositionId[] => list.filter((p) => !pidEquals(p, id));

export const applyTableChange = (island: IslandRun, c: TableChange): IslandRun => {
  const p = island.props as unknown as TableProps;
  if (c.kind === "addRow") return { ...island, props: { ...p, rowIds: insertOrdered(p.rowIds, c.id, c.after) } };
  if (c.kind === "addColumn") return { ...island, props: { ...p, colIds: insertOrdered(p.colIds, c.id, c.after) } };
  if (c.kind === "removeRow") return { ...island, props: { ...p, rowIds: removeId(p.rowIds, c.id) } };
  return { ...island, props: { ...p, colIds: removeId(p.colIds, c.id) } };
};

const change = (islandId: PositionId, c: TableChange, path?: Path): IslandChange =>
  path && path.length ? { op: "island", islandId, change: c, path } : { op: "island", islandId, change: c };
export const addRow = (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): IslandChange => change(islandId, { kind: "addRow", id, after }, path);
export const addColumn = (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path): IslandChange => change(islandId, { kind: "addColumn", id, after }, path);
export const removeRow = (islandId: PositionId, id: PositionId, path?: Path): IslandChange => change(islandId, { kind: "removeRow", id }, path);
export const removeColumn = (islandId: PositionId, id: PositionId, path?: Path): IslandChange => change(islandId, { kind: "removeColumn", id }, path);
```
Add `pidCompare` to the ids import.

- [ ] **Step 4: Update `ops.ts`** — IslandChange in the union + applyOp branch

Add `import type { IslandChange } from ...` — actually define `IslandChange` in ops.ts to avoid confusion:
```ts
import type { TableChange } from "./islands.js";
export interface IslandChange { readonly op: "island"; readonly path?: Path; readonly islandId: PositionId; readonly change: TableChange }
export type Op = Splice | MarkChange | IslandChange;
```
In `applyOp`, after routing and the mark branch, add before the splice body:
```ts
if (op.op === "island") {
  const idx = doc.runs.findIndex((r) => r.kind === "island" && pidEquals(r.id, op.islandId));
  if (idx < 0) return doc;
  const runs = doc.runs.slice();
  runs[idx] = applyTableChange(doc.runs[idx] as IslandRun, op.change);
  return { ...doc, runs };
}
```
Import `applyTableChange` from `./islands.js` (runtime import — islands.ts's `applyTableChange` doesn't import runtime from ops.ts, only the `IslandChange` *type*; so ops.ts→islands.ts runtime is one-way, no runtime cycle).

- [ ] **Step 5: Run — expect PASS** (acid test converges). `pnpm test` + `pnpm typecheck`.

- [ ] **Step 6: Commit** — `git add packages/model/src/islands.ts packages/model/src/ops.ts packages/model/src/index.ts packages/model/src/islands.test.ts && git commit -m "feat(model): island op family (add/remove row/column) + add-row/delete-column convergence"`

---

### Task 7: Projection of table grids

**Files:**
- Modify: `packages/projection/src/tree.ts`, `packages/projection/src/project.ts`
- Test: `packages/projection/src/project.test.ts` (append)

**Interfaces:**
- Produces: for an `islandType === "table"` island, `IslandNode` carries a `grid: ProjTree[][]` (rows × cols of projected cell trees) in addition to `slots`; non-table islands keep `slots` only.

- [ ] **Step 1: Write failing test** — append to `project.test.ts`

```ts
import { tableIsland, cellKey } from "@zettel/model";

test("project renders a table island as a grid of projected cells", () => {
  const t = tableIsland(pid("t", 0), [pid("r", 0)], [pid("c", 0), pid("c", 1)], {
    [cellKey(pid("r", 0), pid("c", 0))]: doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "A")),
  });
  const d = doc(marker(pid("p", 0), "paragraph"), t);
  const isl = project(d).children[0]!.children.find((c) => c.kind === "island")!;
  expect(isl.grid).toHaveLength(1);        // 1 row
  expect(isl.grid[0]).toHaveLength(2);     // 2 cols
  expect(isl.grid[0][0].children[0].children[0].text).toBe("A");
  expect(isl.grid[0][1].children).toEqual([]); // empty cell -> empty paragraph
});
```

- [ ] **Step 2: Run — expect FAIL.**

- [ ] **Step 3: Update `tree.ts`** — `IslandNode` gains optional `grid`

```ts
import type { /* existing */ } from "@zettel/model";
export interface IslandNode { readonly kind: "island"; readonly id: PositionId; readonly islandType: string; readonly props: Props; readonly slots: Readonly<Record<SlotId, ProjTree>>; readonly grid?: readonly (readonly ProjTree[])[] }
```

- [ ] **Step 4: Update `project.ts`** — build the grid for table islands

In the island branch, after projecting slots, add:
```ts
let grid: ProjTree[][] | undefined;
if (r.islandType === "table") {
  const { rowIds, colIds } = r.props as unknown as { rowIds: PositionId[]; colIds: PositionId[] };
  grid = rowIds.map((rowId) => colIds.map((colId) => project(r.slots[`${rowId.agent}:${rowId.counter}|${colId.agent}:${colId.counter}`] ?? { runs: [], markOps: [] })));
}
ensure().children.push(grid ? { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots, grid } : { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots });
```
(Reuse the model's `cellKey` if exported; otherwise inline the key as shown.)

- [ ] **Step 5: Run — expect PASS**; existing island projection test still passes (non-table islands have no `grid`). `pnpm test` + `pnpm typecheck`.

- [ ] **Step 6: Commit** — `git add packages/projection/src/tree.ts packages/projection/src/project.ts packages/projection/src/project.test.ts && git commit -m "feat(projection): render table islands as a grid of projected cells"`

---

### Task 8: Fuzz — islands, nested convergence, table convergence

**Files:**
- Modify: `packages/fuzz/src/arbitraries.ts`, `packages/fuzz/src/properties.ts`, `packages/fuzz/src/properties.test.ts`

**Interfaces:**
- Produces: generators that build a base doc containing an editable island (a slot + a small table), emit path-scoped splices into the slot and `island` structural ops on the table; `nestedConvergence` and `tableConvergence` properties; projection-totality extended to islands.

- [ ] **Step 1: Extend `arbitraries.ts`** — an island-bearing base + island edit generators

```ts
import { island, tableIsland, addRow, addColumn, removeRow, removeColumn, cellKey, type Path } from "@zettel/model";

// A base doc holding one editable-slot island and one small table island.
export const arbIslandBase: fc.Arbitrary<Doc> = fc.constant(
  doc(
    island(pid("base", 0), "figure", {}, { body: doc(text(pid("bodybase", 0), "abcd")) }),
    tableIsland(pid("base", 1), [pid("row", 0)], [pid("col", 0), pid("col", 1)], {
      [cellKey(pid("row", 0), pid("col", 0))]: doc(text(pid("cell", 0), "A")),
    }),
  ),
);

const arbSlotEdit = (agent: string): fc.Arbitrary<Transaction> =>
  fc.record({ at: fc.integer({ min: 0, max: 4 }), ins: fc.stringMatching(/^[A-Z]{1,2}$/) }).map(({ at, ins }) => {
    const bodyGuess = doc(text(pid("bodybase", 0), "abcd"));
    const path: Path = [{ islandId: pid("base", 0), slotId: "body" }];
    return tx({ origin: agent, agent }, { ...spliceAt(bodyGuess, Math.min(at, 4), 0, [text(pid(agent, 0), ins)]), path });
  });

const arbTableEdit = (agent: string): fc.Arbitrary<Transaction> =>
  fc.oneof(
    fc.constant(tx({ origin: agent, agent }, addRow(pid("base", 1), pid(agent, 50), pid("row", 0)))),
    fc.constant(tx({ origin: agent, agent }, addColumn(pid("base", 1), pid(agent, 51), pid("col", 0)))),
    fc.constant(tx({ origin: agent, agent }, removeColumn(pid("base", 1), pid("col", 1)))),
    fc.constant(tx({ origin: agent, agent }, removeRow(pid("base", 1), pid("row", 0)))),
  );

export const arbIslandPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(fc.oneof(arbSlotEdit("a"), arbTableEdit("a")), fc.oneof(arbSlotEdit("b"), arbTableEdit("b")));
```

- [ ] **Step 2: Add `nestedConvergence`, `tableConvergence`, and island totality in `properties.ts`**

```ts
import { tableCells, project as _p } from "@zettel/model"; // tableCells from model
import { project } from "@zettel/projection";

// Deep materialize: parent text + every slot's text, recursively — a total content fingerprint.
const deepMaterialize = (d: Doc): string =>
  d.runs.map((r) => r.kind === "text" ? r.text : r.kind === "island"
    ? `[${Object.entries(r.slots).sort().map(([k, s]) => `${k}:${deepMaterialize(s)}`).join(",")}]` : "￼").join("");

export const nestedConvergence = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const left = deepMaterialize(apply(apply(base, t1), rebase(t2, t1)));
  const right = deepMaterialize(apply(apply(base, t2), rebase(t1, t2)));
  if (left !== right) throw new Error(`nested divergence:\n L=${left}\n R=${right}`);
};

export const tableConvergence = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const grid = (d: Doc) => {
    const isl = d.runs.find((r) => r.kind === "island" && r.islandType === "table");
    if (!isl || isl.kind !== "island") return "no-table";
    const { rowIds, colIds } = isl.props as unknown as { rowIds: { agent: string; counter: number }[]; colIds: { agent: string; counter: number }[] };
    return `${rowIds.map((p) => `${p.agent}:${p.counter}`).join(",")}|${colIds.map((p) => `${p.agent}:${p.counter}`).join(",")}|${tableCells(isl).length}`;
  };
  const l = grid(apply(apply(base, t1), rebase(t2, t1)));
  const r = grid(apply(apply(base, t2), rebase(t1, t2)));
  if (l !== r) throw new Error(`table divergence: ${l} != ${r}`);
};

export const islandTotality = (base: Doc, t1: Transaction, t2: Transaction): void => {
  for (const d of [base, apply(base, t1), apply(base, t2), apply(apply(base, t1), rebase(t2, t1))])
    try { project(d); } catch (e) { throw new Error(`projection threw on island doc: ${(e as Error).message}`); }
};
```

- [ ] **Step 3: Wire a second property block in `properties.test.ts`**

```ts
import fc from "fast-check";
import { arbIslandBase, arbIslandPair } from "./arbitraries.js";
import { nestedConvergence, tableConvergence, islandTotality } from "./properties.js";

test("island properties hold over concurrent nested + structural edits", () => {
  fc.assert(
    fc.property(arbIslandBase.chain((base) => arbIslandPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => { nestedConvergence(base, t1, t2); tableConvergence(base, t1, t2); islandTotality(base, t1, t2); }),
    { numRuns: 2000 },
  );
});
```

- [ ] **Step 4: Run — expect PASS at 2000 iterations.**

Run: `pnpm vitest run packages/fuzz/src/properties.test.ts`
Expected: PASS. If it FAILS, that is a real finding (the likely culprit is same-list coincident structural inserts, `insertOrdered`'s first-cut ordering, or nested-edit interaction with a deleted island): capture the counterexample, do NOT weaken the property, add a named regression under `packages/fuzz/src/regressions/`, fix the model (`insertOrdered`/`rebase`/`applyOp` routing), and record an ADR.

- [ ] **Step 5: Commit** — `git add packages/fuzz/src/arbitraries.ts packages/fuzz/src/properties.ts packages/fuzz/src/properties.test.ts && git commit -m "test(fuzz): island generators + nested + table convergence + island totality"`

---

## Slice exit check

- [ ] `pnpm test` green across all three packages; `pnpm typecheck` clean.
- [ ] Islands/inline objects are one-position atoms; splice/marks/anchors unaffected.
- [ ] Path-scoped splice/mark edit slots; ops into a deleted island drop; nested edits converge.
- [ ] Table structural ops converge, including the concurrent add-row/delete-column acid test.
- [ ] Projection renders islands (recursive slots) and table grids, total over all island configs.
- [ ] Fuzz `nestedConvergence` + `tableConvergence` + island totality green at 2000 iterations.

## Known limitations (log, out of scope)

- `insertOrdered` same-list coincident-insert ordering is a first cut (skip-while-greater by id); the fuzz may surface a divergent interleaving → regression + refine (mirrors the M0 cross-agent re-anchoring pattern). The acid test (different id-lists) is exact.
- `invert`/`compose` remain top-level splice-only; path-scoped and island ops are not invertible yet (undo slice).
- Removed-row/column cells are left as unreachable garbage (compaction, not correctness).
- Selection envelopment / focus traversal / nested-surface coordination are M4 UI.
