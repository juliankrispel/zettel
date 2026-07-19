# Zettel Slice 4 — Corrections & Richer Markers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reconstruct marker hierarchy from parent refs at projection time and render any marker configuration coherently via a deterministic correction rule set, with block-property edits (turn-into, indent) reusing the mark layer for convergence.

**Architecture:** Projection segments the sequence into blocks (each marker opens a block; text/atoms are its inline content), resolves each block's effective `blockType`/`parent` from block-attribute marks at the marker position (falling back to the marker run's fields), and builds a forest via parent links — applying corrections (orphaned-parent, cycle, invalid-nesting) that render weird trees sensibly. Projection stays pure and total; a sibling `corrections(doc)` surfaces optional undoable repair transactions. `turnInto`/`indent` are thin `addMark` wrappers, so the concurrent indent+turn-into+split acid test reduces to mark+mark+splice.

**Tech Stack:** pnpm workspaces, TypeScript 7 strict, Vitest, fast-check.

## Global Constraints

- `@zettel/model` zero runtime deps, no DOM. `@zettel/projection` no DOM. TS strict + `noUncheckedIndexedAccess` + `verbatimModuleSyntax` (cross-module type refs `import type`).
- No classes. Sequence is truth; hierarchy reconstructed at projection time, NEVER stored as a tree. Validity is interpretation — corrections render weird configs, never reject. Three-op algebra only (turn-into/indent are marks, not a 4th op family).
- Projection is PURE (never mutates doc) and TOTAL (never throws on any marker/parent config, including cycles and orphans).
- Corrections may surface repair transactions; they NEVER mutate silently.
- Every fuzz counterexample becomes a committed named regression test. Conventional commits; commit per task; stage only each task's files (never `git add -A`).

## Correction order (deterministic — ADR-worthy)

When resolving a block's corrected parent, apply in this fixed order: **orphaned-parent → cycle → invalid-nesting**. All three failure modes resolve to "promote to root" in this slice. Record this order in an ADR (Task 4).

---

## File Structure

```
packages/model/src/
  marks.ts       # MODIFY: markConfig blockType/parent entries; blockTypeAt/parentAt; turnInto/indent (indent supports "root")
  index.ts       # MODIFY: export new helpers
packages/projection/src/
  tree.ts        # MODIFY: BlockNode gains `inline: InlineNode[]` + `children: BlockNode[]` (rename old inline `children` -> `inline`)
  corrections.ts # MODIFY/REWRITE: containment table + resolveParent (orphaned/cycle/invalid-nesting); parentIsPresent stays
  project.ts     # REWRITE: segment -> resolve effective type/parent -> build corrected forest -> recurse into slots
  repairs.ts     # CREATE: corrections(doc): Repair[]
  index.ts       # MODIFY: export Repair, corrections
packages/fuzz/src/
  arbitraries.ts # MODIFY: nested-marker (weird) base + concurrent block-property edits + split
  properties.ts  # MODIFY: projectionTotalityRich, correctionDeterminism
  properties.test.ts # MODIFY: wire the new property block
```

---

### Task 1: Projection nesting from parent refs

**Files:**
- Modify: `packages/projection/src/tree.ts`, `packages/projection/src/project.ts`, `packages/projection/src/corrections.ts`
- Test: `packages/projection/src/project.test.ts` (append + update existing)

**Interfaces:**
- Consumes: `Doc`, `Run`, `PositionId`, `pidEquals`, `attributesAt`, `Attrs`.
- Produces: `BlockNode { kind:"block"; blockType; id; inline: readonly InlineNode[]; children: readonly BlockNode[] }`; `project` reconstructs the forest from static marker `parent` refs, applying orphaned-parent + cycle corrections (invalid-nesting arrives in Task 3).

- [ ] **Step 1: Update `tree.ts`** — split inline vs block children

```ts
import type { Attrs, PositionId, Props, SlotId } from "@zettel/model";
export interface TextNode { readonly kind: "text"; readonly text: string; readonly attrs: Attrs }
export interface InlineObjectNode { readonly kind: "inline-object"; readonly id: PositionId; readonly objectType: string; readonly props: Props }
export interface IslandNode { readonly kind: "island"; readonly id: PositionId; readonly islandType: string; readonly props: Props; readonly slots: Readonly<Record<SlotId, ProjTree>>; readonly grid?: readonly (readonly ProjTree[])[] }
export type InlineNode = TextNode | InlineObjectNode | IslandNode;
export interface BlockNode { readonly kind: "block"; readonly blockType: string; readonly id: PositionId; readonly inline: readonly InlineNode[]; readonly children: readonly BlockNode[] }
export interface ProjTree { readonly kind: "root"; readonly children: readonly BlockNode[] }
```

- [ ] **Step 2: Write failing tests** — append to `project.test.ts` (and UPDATE existing tests that read a block's inline content via `.children` — those now read `.inline`; e.g. the Slice-2 styled-segment test, the Slice-3 island tests, the grid test all change `block.children` → `block.inline` for inline content, while nested BLOCKS use `.children`)

```ts
test("nests markers under their parent", () => {
  // list(L) > item(I1)"a", item(I2)"b"
  const d = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "a"),
    marker(pid("a", 3), "list-item", {}, pid("a", 0)), text(pid("a", 4), "b"),
  );
  const root = project(d);
  expect(root.children).toHaveLength(1);           // just the list at root
  const list = root.children[0]!;
  expect(list.blockType).toBe("list");
  expect(list.children.map((b) => b.inline[0] && (b.inline[0] as any).text)).toEqual(["a", "b"]);
});

test("orphaned parent re-homes the block to root (does not throw)", () => {
  const d = doc(marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "x"));
  const root = project(d);
  expect(root.children).toHaveLength(1);           // promoted to root
  expect(root.children[0]!.inline[0] && (root.children[0]!.inline[0] as any).text).toBe("x");
});

test("a parent cycle does not throw and flattens to root", () => {
  const d = doc(
    marker(pid("a", 0), "list-item", {}, pid("a", 1)),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
  );
  expect(() => project(d)).not.toThrow();
  expect(project(d).children).toHaveLength(2);      // cycle broken -> both at root
});
```

- [ ] **Step 3: Rewrite `corrections.ts`** — parent resolution (orphaned + cycle; invalid-nesting stubbed until Task 3)

```ts
import { pidEquals, type PositionId } from "@zettel/model";

export interface RawBlock { readonly id: PositionId; readonly blockType: string; readonly parent: PositionId | undefined }

// Resolve a block's corrected parent id (or undefined = root).
// Order: orphaned-parent -> cycle. (invalid-nesting added in Task 3.)
export const resolveParent = (block: RawBlock, byId: ReadonlyMap<string, RawBlock>): PositionId | undefined => {
  const key = (p: PositionId) => `${p.agent}:${p.counter}`;
  let p = block.parent;
  if (p === undefined) return undefined;
  if (!byId.has(key(p))) return undefined; // orphaned -> root
  // cycle: walk up; if we revisit `block`, break to root
  const seen = new Set<string>([key(block.id)]);
  let cur: PositionId | undefined = p;
  while (cur) {
    if (seen.has(key(cur))) return undefined; // cycle -> root
    seen.add(key(cur));
    cur = byId.get(key(cur))?.parent;
  }
  return p;
};
```

- [ ] **Step 4: Rewrite `project.ts`** — segment, resolve, build forest, recurse into slots

```ts
import { attributesAt, attrsEqual, cellKey, type Doc, type PositionId, type TableProps } from "@zettel/model";
import type { BlockNode, InlineNode, ProjTree, TextNode } from "./tree.js";
import { resolveParent, type RawBlock } from "./corrections.js";

const IMPLICIT = { agent: "$implicit", counter: 0 } as const;
const key = (p: PositionId) => `${p.agent}:${p.counter}`;

export const project = (doc: Doc): ProjTree => {
  // 1. Segment into raw blocks with inline content; capture each block marker's offset.
  type Raw = { id: PositionId; markerType: string; parent: PositionId | undefined; inline: InlineNode[] };
  const raws: Raw[] = [];
  const ensure = (): Raw => {
    if (raws.length === 0) raws.push({ id: IMPLICIT, markerType: "paragraph", parent: undefined, inline: [] });
    return raws[raws.length - 1]!;
  };
  let offset = 0;
  for (const r of doc.runs) {
    if (r.kind === "marker") {
      const attrs = attributesAt(doc, offset);
      const blockType = typeof attrs["blockType"] === "string" ? (attrs["blockType"] as string) : r.markerType;
      const parentAttr = attrs["parent"];
      const parent = parentAttr === "root" ? undefined : (parentAttr as PositionId | undefined) ?? r.parent;
      raws.push({ id: r.id, markerType: blockType, parent, inline: [] });
      offset += 1; continue;
    }
    if (r.kind === "inline-object") { ensure().inline.push({ kind: "inline-object", id: r.id, objectType: r.objectType, props: r.props }); offset += 1; continue; }
    if (r.kind === "island") {
      let slots: Record<string, ProjTree> = {};
      let grid: ProjTree[][] | undefined;
      if (r.islandType === "table") {
        const { rowIds, colIds } = r.props as unknown as TableProps;
        grid = rowIds.map((rowId) => colIds.map((colId) => project(r.slots[cellKey(rowId, colId)] ?? { runs: [], markOps: [] })));
      } else for (const [slotId, slotDoc] of Object.entries(r.slots)) slots[slotId] = project(slotDoc);
      ensure().inline.push(grid ? { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots, grid } : { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots });
      offset += 1; continue;
    }
    // text: styled segments
    for (let i = 0; i < r.text.length; i++) {
      const ch = r.text[i]!, a = attributesAt(doc, offset++);
      const inl = ensure().inline;
      const last = inl[inl.length - 1];
      if (last && last.kind === "text" && attrsEqual(last.attrs, a)) inl[inl.length - 1] = { kind: "text", text: last.text + ch, attrs: last.attrs };
      else inl.push({ kind: "text", text: ch, attrs: a } satisfies TextNode);
    }
  }
  if (raws.length === 0) raws.push({ id: IMPLICIT, markerType: "paragraph", parent: undefined, inline: [] });

  // 2. Correct parents.
  const byId = new Map<string, RawBlock>(raws.map((b) => [key(b.id), { id: b.id, blockType: b.markerType, parent: b.parent }]));
  const correctedParent = new Map<string, PositionId | undefined>();
  for (const b of raws) correctedParent.set(key(b.id), resolveParent({ id: b.id, blockType: b.markerType, parent: b.parent }, byId));

  // 3. Build forest in document order.
  const nodeOf = new Map<string, BlockNode & { _children: BlockNode[] }>();
  const nodes = raws.map((b) => { const n = { kind: "block" as const, blockType: b.markerType, id: b.id, inline: b.inline, children: [] as BlockNode[], _children: [] as BlockNode[] }; nodeOf.set(key(b.id), n); return n; });
  const roots: BlockNode[] = [];
  for (const n of nodes) {
    const cp = correctedParent.get(key(n.id));
    if (cp && nodeOf.has(key(cp))) nodeOf.get(key(cp))!._children.push(n);
    else roots.push(n);
  }
  // freeze _children into children
  const finalize = (n: BlockNode & { _children: BlockNode[] }): BlockNode => ({ kind: "block", blockType: n.blockType, id: n.id, inline: n.inline, children: n._children.map((c) => finalize(c as BlockNode & { _children: BlockNode[] })) });
  return { kind: "root", children: roots.map((n) => finalize(n as BlockNode & { _children: BlockNode[] })) };
};
```
> The `_children` scratch field is stripped by `finalize`; only the readonly `BlockNode` shape escapes. This keeps `project` pure (no doc mutation) while building the tree in one pass + a link step.

- [ ] **Step 5: Run — expect PASS** (new nesting tests + updated existing tests). `pnpm test` + `pnpm typecheck`. Update every existing projection assertion that read inline content via `block.children` to `block.inline` (grep `.children[0]!.children`, `.children.map((c) => c.text`, etc. in `project.test.ts` and fix).

- [ ] **Step 6: Commit** — `git add packages/projection/src/tree.ts packages/projection/src/project.ts packages/projection/src/corrections.ts packages/projection/src/project.test.ts && git commit -m "feat(projection): reconstruct marker nesting from parent refs (orphaned + cycle corrections)"`

---

### Task 2: Block-attribute marks — turnInto / indent

**Files:**
- Modify: `packages/model/src/marks.ts`, `packages/model/src/index.ts`
- Test: `packages/model/src/marks.test.ts` (append)

**Interfaces:**
- Consumes: `attributesAt`, `anchorAt`, `offsetOf`, `addMark`, `markConfig`, `MarkChange`, `Path`.
- Produces:
  - `markConfig` gains `blockType` and `parent` entries (`{ startBias: "before", endBias: "after" }`).
  - `blockTypeAt(doc, markerOffset): string | undefined` (mark override only — projection falls back to the run type).
  - `parentAt(doc, markerOffset): PositionId | "root" | undefined`.
  - `turnInto(doc, markerId, blockType, id, path?): MarkChange` — `addMark` over `[markerOffset, markerOffset+1)` with type `"blockType"`.
  - `indent(doc, markerId, parent, id, path?): MarkChange` — `parent: PositionId | "root"`, type `"parent"`.

- [ ] **Step 1: Write failing test** — `marks.test.ts` (append)

```ts
import { turnInto, indent, blockTypeAt, parentAt } from "./marks.js";
import { marker } from "./fixtures.js";
import { offsetOf } from "./doc.js";

test("turnInto overrides a marker's block type via a mark", () => {
  const d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi"));
  const d2 = applyOp(d, turnInto(d, pid("a", 0), "heading", pid("a", 3)));
  expect(blockTypeAt(d2, offsetOf(d2, pid("a", 0))!)).toBe("heading");
});

test("indent sets a marker's parent via a mark; 'root' clears it", () => {
  const d = doc(marker(pid("a", 0), "list-item"), marker(pid("a", 1), "list-item"));
  const withParent = applyOp(d, indent(d, pid("a", 1), pid("a", 0), pid("a", 3)));
  expect(parentAt(withParent, offsetOf(withParent, pid("a", 1))!)).toEqual(pid("a", 0));
  const rooted = applyOp(withParent, indent(withParent, pid("a", 1), "root", pid("a", 4)));
  expect(parentAt(rooted, offsetOf(rooted, pid("a", 1))!)).toBe("root");
});

test("concurrent turnInto resolves last-writer-wins", () => {
  const base = doc(marker(pid("a", 0), "paragraph"));
  const t1 = applyOp(base, turnInto(base, pid("a", 0), "heading", pid("a", 5)));
  const t2 = applyOp(t1, turnInto(t1, pid("a", 0), "quote", pid("a", 2))); // lower id -> heading (a:5) still wins
  expect(blockTypeAt(t2, offsetOf(t2, pid("a", 0))!)).toBe("heading");
});
```

- [ ] **Step 2: Run — expect FAIL.**

- [ ] **Step 3: Append to `marks.ts`**

```ts
import { offsetOf } from "./doc.js";
import type { PositionId } from "./ids.js";

// (add to the existing markConfig object literal)
//   blockType: { startBias: "before", endBias: "after" },
//   parent: { startBias: "before", endBias: "after" },

export const blockTypeAt = (doc: Doc, markerOffset: number): string | undefined => {
  const v = attributesAt(doc, markerOffset)["blockType"];
  return typeof v === "string" ? v : undefined;
};
export const parentAt = (doc: Doc, markerOffset: number): PositionId | "root" | undefined => {
  const v = attributesAt(doc, markerOffset)["parent"];
  if (v === "root") return "root";
  if (v && typeof v === "object" && "agent" in (v as object)) return v as PositionId;
  return undefined;
};

export const turnInto = (doc: Doc, markerId: PositionId, blockType: string, id: MarkOpId, path?: Path): MarkChange => {
  const off = offsetOf(doc, markerId);
  if (off === null) throw new RangeError("turnInto: marker not found");
  return addMark(doc, off, off + 1, "blockType", id, blockType, path);
};
export const indent = (doc: Doc, markerId: PositionId, parent: PositionId | "root", id: MarkOpId, path?: Path): MarkChange => {
  const off = offsetOf(doc, markerId);
  if (off === null) throw new RangeError("indent: marker not found");
  return addMark(doc, off, off + 1, "parent", id, parent, path);
};
```
> `markConfig`'s `blockType`/`parent` biases (`{before, after}`) make the span cover exactly `[markerOffset, markerOffset+1)` and hug the marker under surrounding edits. `offsetOf` is already imported in marks.ts? If not, add it. `turnInto`/`indent` throw only when the caller passes a bad markerId (programmer error), not on document state.

- [ ] **Step 4: Run — expect PASS** (`pnpm test` + `pnpm typecheck`). Export the four helpers from `index.ts` (via existing `export * from "./marks.js"` — confirm they're exported).

- [ ] **Step 5: Commit** — `git add packages/model/src/marks.ts packages/model/src/index.ts packages/model/src/marks.test.ts && git commit -m "feat(model): block-attribute marks — turnInto/indent + blockTypeAt/parentAt"`

---

### Task 3: Invalid-nesting correction + containment table

**Files:**
- Modify: `packages/projection/src/corrections.ts`, `packages/projection/src/project.test.ts`

**Interfaces:**
- Produces: `CONTAINMENT` table; `resolveParent` extended so a block whose corrected parent cannot contain it (per the table) is promoted to root, after the orphaned/cycle checks.

- [ ] **Step 1: Write failing test** — append to `project.test.ts`

```ts
test("invalid nesting promotes the block to root", () => {
  // a heading parented under a paragraph (paragraph is a leaf, cannot contain blocks)
  const d = doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "p"),
    marker(pid("a", 2), "heading", {}, pid("a", 0)), text(pid("a", 3), "h"),
  );
  const root = project(d);
  expect(root.children).toHaveLength(2);           // heading promoted to root, not nested under paragraph
  expect(root.children.map((b) => b.blockType)).toEqual(["paragraph", "heading"]);
});

test("valid nesting is preserved (list-item under list)", () => {
  const d = doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "x"));
  const root = project(d);
  expect(root.children).toHaveLength(1);
  expect(root.children[0]!.children).toHaveLength(1); // list-item nested under list
});
```

- [ ] **Step 2: Run — expect FAIL** (invalid nesting currently nests wrongly).

- [ ] **Step 3: Extend `corrections.ts`** with the containment table + check

```ts
// Which block types may contain which. Absent key => leaf (contains no blocks).
// "root" is the implicit top level.
export const CONTAINMENT: Readonly<Record<string, readonly string[]>> = {
  root: ["paragraph", "heading", "list", "blockquote"],
  list: ["list-item"],
  "list-item": ["paragraph", "list"],
  blockquote: ["paragraph", "heading", "list"],
};

const canContain = (parentType: string, childType: string): boolean =>
  (CONTAINMENT[parentType] ?? []).includes(childType);
```
Extend `resolveParent`: after the orphaned + cycle checks resolve a surviving parent `p`, look up the parent block's type and apply the containment check:
```ts
// ... after cycle check, before `return p`:
const parentBlock = byId.get(key(p));
if (parentBlock && !canContain(parentBlock.blockType, block.blockType)) return undefined; // invalid nesting -> root
return p;
```

- [ ] **Step 4: Run — expect PASS** (`pnpm test` + `pnpm typecheck`).

- [ ] **Step 5: Commit** — `git add packages/projection/src/corrections.ts packages/projection/src/project.test.ts && git commit -m "feat(projection): invalid-nesting correction via a containment table"`

---

### Task 4: Repair transactions + the indent/turn-into/split acid test

**Files:**
- Create: `packages/projection/src/repairs.ts`, `docs/decisions/003-correction-order.md`
- Modify: `packages/projection/src/index.ts`
- Test: `packages/projection/src/repairs.test.ts` (create), `packages/model/src/marks.test.ts` (append acid test) OR a new `packages/projection/src/nasty.test.ts`

**Interfaces:**
- Consumes: `Doc`, `attributesAt`, `resolveParent`, `indent`, `Transaction`, `tx`.
- Produces: `interface Repair { readonly reason: string; readonly markerId: PositionId; readonly tx: Transaction }`; `corrections(doc: Doc): Repair[]` — for each block whose corrected parent differs from its effective parent, a repair `tx` that `indent`s the marker to the corrected target (`"root"` or the surviving parent). Pure — reads the doc, returns transactions, never applies them.

- [ ] **Step 1: Write failing tests** — `repairs.test.ts`

```ts
import { expect, test } from "vitest";
import { pid, marker, text, doc, apply } from "@zettel/model";
import { corrections } from "./repairs.js";
import { project } from "./project.js";

test("corrections reports a repair for an orphaned parent", () => {
  const d = doc(marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "x"));
  const reps = corrections(d);
  expect(reps).toHaveLength(1);
  expect(reps[0]!.reason).toBe("orphaned-parent");
  // applying the repair makes the doc project the same, now with no fired correction
  const repaired = apply(d, reps[0]!.tx);
  expect(corrections(repaired)).toHaveLength(0);
  expect(project(repaired).children).toHaveLength(1);
});

test("a well-formed doc reports no repairs", () => {
  const d = doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "x"));
  expect(corrections(d)).toEqual([]);
});
```

- [ ] **Step 2: Run — expect FAIL.**

- [ ] **Step 3: Write `repairs.ts`**

```ts
import { attributesAt, indent, tx, type Doc, type PositionId, type Transaction } from "@zettel/model";
import { resolveParent, type RawBlock } from "./corrections.js";

export interface Repair { readonly reason: string; readonly markerId: PositionId; readonly tx: Transaction }
const key = (p: PositionId) => `${p.agent}:${p.counter}`;

export const corrections = (doc: Doc): Repair[] => {
  // rebuild raw blocks (marker id, effective type, effective parent) in document order
  const raws: RawBlock[] = [];
  let offset = 0;
  for (const r of doc.runs) {
    if (r.kind === "marker") {
      const a = attributesAt(doc, offset);
      const blockType = typeof a["blockType"] === "string" ? (a["blockType"] as string) : r.markerType;
      const pv = a["parent"];
      const parent = pv === "root" ? undefined : (pv as PositionId | undefined) ?? r.parent;
      raws.push({ id: r.id, blockType, parent });
    }
    offset += r.kind === "text" ? r.text.length : 1;
  }
  const byId = new Map(raws.map((b) => [key(b.id), b]));
  const out: Repair[] = [];
  let n = 0;
  for (const b of raws) {
    if (b.parent === undefined) continue;
    const corrected = resolveParent(b, byId);
    if (corrected === undefined || !equalPid(corrected, b.parent)) {
      const reason = !byId.has(key(b.parent)) ? "orphaned-parent" : cycleOrInvalid(b, byId);
      out.push({ reason, markerId: b.id, tx: tx({ origin: "$repair", agent: "$repair" }, indent(doc, b.id, corrected ?? "root", pid("$repair", n++))) });
    }
  }
  return out;
};

const equalPid = (a: PositionId, b: PositionId) => a.agent === b.agent && a.counter === b.counter;
const cycleOrInvalid = (b: RawBlock, byId: ReadonlyMap<string, RawBlock>): string => {
  // walk parent chain: if it revisits b -> cycle; else invalid-nesting
  const seen = new Set([key(b.id)]);
  let cur = b.parent;
  while (cur) { if (seen.has(key(cur))) return "cycle"; seen.add(key(cur)); cur = byId.get(key(cur))?.parent; }
  return "invalid-nesting";
};
```

- [ ] **Step 4: Write `docs/decisions/003-correction-order.md`** (terse ADR: correction order orphaned → cycle → invalid-nesting, all resolve to root-promotion; `corrections(doc)` surfaces undoable repair txs; projection stays pure).

- [ ] **Step 5: Write the acid test** — `packages/projection/src/nasty.test.ts`

```ts
import { expect, test } from "vitest";
import { pid, marker, text, doc, spliceAt, turnInto, indent, tx, compose, apply, rebase, type Transaction } from "@zettel/model";
import { project } from "./project.js";

const meta = (a: string) => ({ origin: a, agent: a });
const shape = (d: ReturnType<typeof doc>) =>
  project(d).children.map((b) => `${b.blockType}(${b.children.length})[${b.inline.map((i: any) => i.text ?? "").join("")}]`).join(",");

// Apply concurrent txs (all from `base`) in `order`, rebasing each over the composed prefix already applied.
const applyAll = (base: ReturnType<typeof doc>, order: Transaction[]): ReturnType<typeof doc> => {
  let d = base;
  const applied: Transaction[] = [];
  for (const t of order) {
    const rebased = applied.length ? rebase(t, applied.reduce((acc, a) => compose(acc, a))) : t;
    d = apply(d, rebased);
    applied.push(rebased);
  }
  return d;
};

test("concurrent indent + turn-into + split converge to the same projected tree", () => {
  const base = doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "x"));
  const t1 = tx(meta("a"), turnInto(base, pid("a", 1), "heading", pid("a", 10))); // turn the item into a heading
  const t2 = tx(meta("b"), indent(base, pid("a", 1), "root", pid("b", 10)));      // move it to root
  const t3 = tx(meta("c"), spliceAt(base, 3, 0, [marker(pid("c", 0), "list-item", {}, pid("a", 0))])); // split: new item
  const orderA = applyAll(base, [t1, t2, t3]);
  const orderB = applyAll(base, [t3, t2, t1]);
  expect(() => project(orderA)).not.toThrow();
  expect(() => project(orderB)).not.toThrow();
  expect(shape(orderA)).toBe(shape(orderB));
});
```
> The three ops (a `blockType` mark, a `parent` mark, and a marker-inserting splice) target different mark types / a disjoint splice, so they commute; `applyAll` still exercises the real rebase path. If the shapes diverge, that is a genuine finding — do NOT weaken the assertion; capture it and fix the model/projection.

- [ ] **Step 6: Update `packages/projection/src/index.ts`** — `export { corrections } from "./repairs.js"; export type { Repair } from "./repairs.js";`

- [ ] **Step 7: Run — expect PASS** (`pnpm test` + `pnpm typecheck`).

- [ ] **Step 8: Commit** — `git add packages/projection/src/repairs.ts packages/projection/src/nasty.test.ts packages/projection/src/repairs.test.ts packages/projection/src/index.ts docs/decisions/003-correction-order.md && git commit -m "feat(projection): repair transactions + concurrent indent/turn-into/split convergence"`

---

### Task 5: Fuzz — weird trees + correction determinism

**Files:**
- Modify: `packages/fuzz/src/arbitraries.ts`, `packages/fuzz/src/properties.ts`, `packages/fuzz/src/properties.test.ts`

**Interfaces:**
- Produces: generators for docs with nested markers (including orphans/cycles) + concurrent block-property edits; `projectionTotalityRich` and `correctionDeterminism` properties.

- [ ] **Step 1: Extend `arbitraries.ts`** — a nested-marker base + block-property edit generators

```ts
import { turnInto, indent } from "@zettel/model";

// A base doc with a few markers whose parents are randomly wired (often weird).
export const arbMarkerBase: fc.Arbitrary<Doc> = fc.array(
  fc.record({ type: fc.constantFrom("paragraph", "heading", "list", "list-item", "blockquote"), parentIdx: fc.integer({ min: -1, max: 3 }), t: fc.stringMatching(/^[a-z]{0,3}$/) }),
  { minLength: 1, maxLength: 4 },
).map((specs) => {
  const runs: any[] = []; let c = 0;
  const markerIds: PositionId[] = specs.map((_, i) => pid("m", i));
  specs.forEach((s, i) => {
    const parent = s.parentIdx >= 0 && s.parentIdx < specs.length && s.parentIdx !== i ? markerIds[s.parentIdx] : undefined;
    runs.push(marker(markerIds[i]!, s.type, {}, parent));
    if (s.t) { runs.push(text(pid("t", c), s.t)); c += s.t.length; }
  });
  return doc(...runs);
});

const arbBlockEdit = (agent: string, base: Doc): fc.Arbitrary<Transaction> => {
  const markerIds = base.runs.filter((r) => r.kind === "marker").map((r: any) => r.id);
  if (markerIds.length === 0) return fc.constant(tx({ origin: agent, agent }, spliceAt(base, 0, 0, [text(pid(agent, 0), "Z")])));
  return fc.record({ mi: fc.nat({ max: markerIds.length - 1 }), kind: fc.constantFrom("turn", "indent"), bt: fc.constantFrom("paragraph", "heading", "list-item"), pi: fc.integer({ min: -1, max: markerIds.length - 1 }) })
    .map(({ mi, kind, bt, pi }) => {
      const mid = markerIds[mi]!;
      const change = kind === "turn"
        ? turnInto(base, mid, bt, pid(agent, 20))
        : indent(base, mid, pi < 0 ? "root" : markerIds[pi]!, pid(agent, 21));
      return tx({ origin: agent, agent }, change);
    });
};

export const arbMarkerPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(arbBlockEdit("a", base), arbBlockEdit("b", base));
```

- [ ] **Step 2: Add properties in `properties.ts`**

```ts
import { project } from "@zettel/projection";

export const projectionTotalityRich = (base: Doc, t1: Transaction, t2: Transaction): void => {
  for (const d of [base, apply(base, t1), apply(base, t2), apply(apply(base, t1), rebase(t2, t1)), apply(apply(base, t2), rebase(t1, t2))])
    try { project(d); } catch (e) { throw new Error(`projection threw on marker doc: ${(e as Error).message}`); }
};

// Same doc -> identical corrected tree; and both rebase orders yield the same projected tree.
const treeString = (d: Doc): string => JSON.stringify(project(d), (_k, v) => v);
export const correctionDeterminism = (base: Doc, t1: Transaction, t2: Transaction): void => {
  if (treeString(base) !== treeString(base)) throw new Error("projection not deterministic"); // sanity
  const l = treeString(apply(apply(base, t1), rebase(t2, t1)));
  const r = treeString(apply(apply(base, t2), rebase(t1, t2)));
  if (l !== r) throw new Error(`projected-tree divergence:\n L=${l}\n R=${r}`);
};
```

- [ ] **Step 3: Wire a property block in `properties.test.ts`**

```ts
import { arbMarkerBase, arbMarkerPair } from "./arbitraries.js";
import { projectionTotalityRich, correctionDeterminism } from "./properties.js";

test("marker/correction properties hold over concurrent block-property edits", () => {
  fc.assert(fc.property(arbMarkerBase.chain((base) => arbMarkerPair(base).map((pair) => ({ base, pair }))),
    ({ base, pair: [t1, t2] }) => { projectionTotalityRich(base, t1, t2); correctionDeterminism(base, t1, t2); }),
    { numRuns: 2000 });
});
```

- [ ] **Step 4: Run — expect PASS at 2000.** If it FAILS (likely: a projected-tree divergence from a block-attribute-mark or correction interaction), capture the counterexample, do NOT weaken the property, add a named regression, fix the model/projection, record an ADR.

- [ ] **Step 5: Commit** — `git add packages/fuzz/src/arbitraries.ts packages/fuzz/src/properties.ts packages/fuzz/src/properties.test.ts && git commit -m "test(fuzz): weird-marker generators + projection totality + correction determinism"`

---

## Slice exit check

- [ ] `pnpm test` green across all three packages; `pnpm typecheck` clean.
- [ ] Projection reconstructs marker nesting from parent refs; orphaned/cycle/invalid-nesting render sensibly and never throw.
- [ ] `turnInto`/`indent` are block-attribute marks; concurrent block-property edits converge (LWW).
- [ ] `corrections(doc)` surfaces undoable repair transactions; projection stays pure.
- [ ] The concurrent indent + turn-into + split acid test converges to one projected tree and never throws.
- [ ] Fuzz `projectionTotalityRich` + `correctionDeterminism` green at 2000.

## Known limitations (log, out of scope)

- Containment table is a minimal starter set; full schema authoring is later (facets).
- Cycle/invalid-nesting corrections promote to root (not to nearest valid ancestor) — a simpler-but-total rendering.
- Repairs are surfaced, not auto-applied; nested/block-mark invert still guarded (undo slice).
- Human-sampled correction "reasonableness" verdict is Slice 5.
