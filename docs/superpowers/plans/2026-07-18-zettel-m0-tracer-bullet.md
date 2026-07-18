# Zettel M0 Tracer Bullet Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up a runnable, testable vertical slice of the sequence-first editor model — positions with stable IDs, text runs, paragraph markers, identity-based splice, `(positionId, bias)` anchors, a pure projection, and a property-based fuzz harness that asserts rebase-order-independence — so the riskiest M0 assumption starts getting stress-tested immediately.

**Architecture:** A pure-TS core (`@zettel/model`) holds the sequence as an array-of-runs reference store; every position carries a durable `PositionId = (agent, counter)` and runs are pure RLE compression over sequential-counter positions. Edits are identity-based `splice` ops wrapped in immutable transactions with `apply` / `invert` / `compose` / `rebase`. `@zettel/projection` turns a doc into a tree with correction rules; `@zettel/fuzz` generates concurrent transaction pairs and asserts convergence, anchor stability, projection totality, and invariants.

**Tech Stack:** pnpm workspaces, TypeScript (latest, strict), Vitest, fast-check.

## Global Constraints

- **pnpm monorepo**, TypeScript-first. Package scope `@zettel/*`.
- **Latest TypeScript**, pinned to an exact version in the root `package.json` (no `^`).
- **`minimumReleaseAge: 4320`** (3 days, in minutes) set in `pnpm-workspace.yaml` — supply-chain guard against freshly-published versions.
- **TS strict** everywhere (`"strict": true`, plus `noUncheckedIndexedAccess`).
- **`@zettel/model` has zero runtime deps and imports no DOM/framework API.** Ever.
- **No classes where plain data + functions suffice.** `Doc` and `Transaction` are immutable values. The only permitted mutable helper is a test-facing counter allocator.
- **Text is UTF-16**; offsets are code-unit indices. No grapheme APIs in M0.
- **Fixtures build docs from runs, never per-character objects.**
- **Every fuzz counterexample becomes a committed named regression test.**
- Conventional commits; commit at the end of every task.

---

## File Structure

```
pnpm-workspace.yaml          # workspace globs + minimumReleaseAge
package.json                 # root: devDeps (typescript, vitest, fast-check), scripts
tsconfig.base.json           # shared strict compiler options
vitest.config.ts             # root vitest config (workspace projects)

packages/model/
  package.json               # @zettel/model, zero runtime deps
  tsconfig.json
  src/
    ids.ts                   # PositionId, comparison, agent counter allocator
    attrs.ts                 # Attrs type + equality
    runs.ts                  # Run/TextRun/MarkerRun, run-level split/merge helpers
    doc.ts                   # Doc, positionCount, positionAt, offsetOf, materialize
    fixtures.ts              # run-based doc builders for tests
    anchor.ts                # Anchor, Bias, resolveAnchor, anchorAt
    ops.ts                   # Splice, Op, apply-op
    transaction.ts           # Transaction, apply, invert, compose
    rebase.ts                # rebase(tx, over) for splice/splice
    index.ts                 # public exports
    *.test.ts                # co-located unit tests

packages/projection/
  package.json               # @zettel/projection, deps: @zettel/model
  tsconfig.json
  src/
    tree.ts                  # ProjTree node types
    corrections.ts           # empty-document, orphaned-parent rules
    project.ts               # project(doc) -> ProjTree
    index.ts
    *.test.ts

packages/fuzz/
  package.json               # @zettel/fuzz, deps: @zettel/model, @zettel/projection, fast-check
  tsconfig.json
  src/
    arbitraries.ts           # fast-check generators: docs, splices, concurrent pairs
    properties.ts            # convergence / anchor-stability / totality / invariants
    playground.ts            # runnable script to hand-drive the model
    regressions/             # named counterexample tests land here
    *.test.ts
```

---

### Task 1: Workspace scaffold + toolchain

**Files:**
- Create: `pnpm-workspace.yaml`, `package.json`, `tsconfig.base.json`, `vitest.config.ts`
- Create: `packages/model/package.json`, `packages/model/tsconfig.json`, `packages/model/src/index.ts`
- Create: `packages/projection/package.json`, `packages/projection/tsconfig.json`, `packages/projection/src/index.ts`
- Create: `packages/fuzz/package.json`, `packages/fuzz/tsconfig.json`, `packages/fuzz/src/index.ts`
- Test: `packages/model/src/smoke.test.ts`

**Interfaces:**
- Produces: three installable workspace packages; `pnpm -r test` runs Vitest across all.

- [ ] **Step 1: Create workspace + supply-chain guard**

`pnpm-workspace.yaml`:
```yaml
packages:
  - "packages/*"
minimumReleaseAge: 4320
```

- [ ] **Step 2: Root `package.json`** (pin exact TS — check `npm view typescript version` at build time and substitute)

```json
{
  "name": "zettel",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc -b"
  },
  "devDependencies": {
    "typescript": "5.9.2",
    "vitest": "3.2.4",
    "fast-check": "4.3.0"
  }
}
```
> Before committing, run `npm view typescript version`, `npm view vitest version`, `npm view fast-check version` and replace each with the exact current release. No `^`.

- [ ] **Step 3: `tsconfig.base.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "declaration": true,
    "composite": true,
    "verbatimModuleSyntax": true,
    "skipLibCheck": true
  }
}
```

- [ ] **Step 4: Per-package `package.json` + `tsconfig.json`**

`packages/model/package.json`:
```json
{
  "name": "@zettel/model",
  "version": "0.0.0",
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "dependencies": {}
}
```
`packages/model/tsconfig.json`:
```json
{ "extends": "../../tsconfig.base.json", "compilerOptions": { "outDir": "dist", "rootDir": "src" }, "include": ["src"] }
```
`packages/projection/package.json` — same shape, name `@zettel/projection`, `"dependencies": { "@zettel/model": "workspace:*" }`.
`packages/fuzz/package.json` — name `@zettel/fuzz`, `"dependencies": { "@zettel/model": "workspace:*", "@zettel/projection": "workspace:*", "fast-check": "4.3.0" }`.
Each gets the same `tsconfig.json` as model. Each `src/index.ts` starts as `export {};`.

- [ ] **Step 5: `vitest.config.ts`**

```ts
import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["packages/*/src/**/*.test.ts"] } });
```

- [ ] **Step 6: Smoke test** — `packages/model/src/smoke.test.ts`

```ts
import { expect, test } from "vitest";
test("toolchain runs", () => { expect(1 + 1).toBe(2); });
```

- [ ] **Step 7: Install + run**

Run: `pnpm install && pnpm test`
Expected: install succeeds, 1 test passes.

- [ ] **Step 8: Commit**

```bash
git add -A
git commit -m "chore: scaffold pnpm workspace with @zettel/{model,projection,fuzz}"
```

---

### Task 2: Position IDs

**Files:**
- Create: `packages/model/src/ids.ts`, `packages/model/src/ids.test.ts`

**Interfaces:**
- Produces:
  - `type AgentId = string`
  - `interface PositionId { readonly agent: AgentId; readonly counter: number }`
  - `pid(agent: AgentId, counter: number): PositionId`
  - `pidEquals(a: PositionId, b: PositionId): boolean`
  - `pidCompare(a: PositionId, b: PositionId): number` — total order, agent lexicographic then counter
  - `interface Allocator { readonly agent: AgentId; alloc(n: number): PositionId[] }`
  - `createAllocator(agent: AgentId, start?: number): Allocator` — the one permitted mutable helper (test/authoring ergonomics; never stored in a Doc)

- [ ] **Step 1: Write failing test** — `ids.test.ts`

```ts
import { expect, test } from "vitest";
import { pid, pidEquals, pidCompare, createAllocator } from "./ids.js";

test("pidEquals compares agent and counter", () => {
  expect(pidEquals(pid("a", 1), pid("a", 1))).toBe(true);
  expect(pidEquals(pid("a", 1), pid("a", 2))).toBe(false);
  expect(pidEquals(pid("a", 1), pid("b", 1))).toBe(false);
});

test("pidCompare is a total order: agent then counter", () => {
  expect(pidCompare(pid("a", 5), pid("a", 6))).toBeLessThan(0);
  expect(pidCompare(pid("a", 9), pid("b", 0))).toBeLessThan(0);
  expect(pidCompare(pid("b", 0), pid("a", 9))).toBeGreaterThan(0);
  expect(pidCompare(pid("a", 1), pid("a", 1))).toBe(0);
});

test("allocator hands out sequential ids", () => {
  const alloc = createAllocator("a");
  expect(alloc.alloc(3)).toEqual([pid("a", 0), pid("a", 1), pid("a", 2)]);
  expect(alloc.alloc(2)).toEqual([pid("a", 3), pid("a", 4)]);
});
```

- [ ] **Step 2: Run — expect FAIL** (`Cannot find module './ids.js'`)

Run: `pnpm vitest run packages/model/src/ids.test.ts`

- [ ] **Step 3: Implement `ids.ts`**

```ts
export type AgentId = string;
export interface PositionId { readonly agent: AgentId; readonly counter: number }

export const pid = (agent: AgentId, counter: number): PositionId => ({ agent, counter });

export const pidEquals = (a: PositionId, b: PositionId): boolean =>
  a.agent === b.agent && a.counter === b.counter;

export const pidCompare = (a: PositionId, b: PositionId): number =>
  a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : a.counter - b.counter;

export interface Allocator { readonly agent: AgentId; alloc(n: number): PositionId[] }

export const createAllocator = (agent: AgentId, start = 0): Allocator => {
  let next = start;
  return { agent, alloc: (n) => Array.from({ length: n }, () => pid(agent, next++)) };
};
```

- [ ] **Step 4: Run — expect PASS.** Export from `index.ts`: `export * from "./ids.js";`

- [ ] **Step 5: Commit** — `git commit -am "feat(model): position ids with total order and allocator"`

---

### Task 3: Runs, Doc, and offset arithmetic

**Files:**
- Create: `packages/model/src/attrs.ts`, `packages/model/src/runs.ts`, `packages/model/src/doc.ts`, `packages/model/src/fixtures.ts`
- Test: `packages/model/src/doc.test.ts`

**Interfaces:**
- Consumes: `PositionId`, `pid`, `pidCompare` from `ids.ts`.
- Produces:
  - `type Attrs = Readonly<Record<string, unknown>>`; `attrsEqual(a, b): boolean`
  - `interface TextRun { readonly kind: "text"; readonly startId: PositionId; readonly text: string; readonly attrs: Attrs }`
  - `interface MarkerRun { readonly kind: "marker"; readonly id: PositionId; readonly markerType: string; readonly attrs: Attrs; readonly parent?: PositionId }`
  - `type Run = TextRun | MarkerRun`
  - `runLength(r: Run): number` — text: `text.length`; marker: `1`
  - `interface Doc { readonly runs: readonly Run[] }`
  - `positionCount(doc: Doc): number`
  - `positionIdAt(doc: Doc, offset: number): PositionId` — id of the position at `offset` (0-based)
  - `offsetOf(doc: Doc, id: PositionId): number | null` — leftmost offset of a position, or null if absent
  - `materialize(doc: Doc): string` — text with ` ` sentinel per marker (test/debug view)
  - fixtures: `text(startId, s, attrs?): TextRun`, `marker(id, type, attrs?, parent?): MarkerRun`, `doc(...runs): Doc`

- [ ] **Step 1: Write failing test** — `doc.test.ts`

```ts
import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, marker, doc } from "./fixtures.js";
import { positionCount, positionIdAt, offsetOf, materialize } from "./doc.js";

const d = doc(
  marker(pid("a", 0), "paragraph"),
  text(pid("a", 1), "hi"),
);

test("positionCount sums run lengths (marker = 1, text = code units)", () => {
  expect(positionCount(d)).toBe(3); // marker + 'h' + 'i'
});

test("positionIdAt walks into text runs by code-unit offset", () => {
  expect(positionIdAt(d, 0)).toEqual(pid("a", 0)); // marker
  expect(positionIdAt(d, 1)).toEqual(pid("a", 1)); // 'h'
  expect(positionIdAt(d, 2)).toEqual(pid("a", 2)); // 'i'
});

test("offsetOf finds a position inside a run", () => {
  expect(offsetOf(d, pid("a", 2))).toBe(2);
  expect(offsetOf(d, pid("a", 9))).toBeNull();
});

test("materialize renders text with marker sentinels", () => {
  expect(materialize(d)).toBe(" hi");
});
```

- [ ] **Step 2: Run — expect FAIL.**

- [ ] **Step 3: Implement `attrs.ts`**

```ts
export type Attrs = Readonly<Record<string, unknown>>;
export const EMPTY_ATTRS: Attrs = Object.freeze({});
export const attrsEqual = (a: Attrs, b: Attrs): boolean => {
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.is(a[k], b[k]));
};
```

- [ ] **Step 4: Implement `runs.ts`**

```ts
import type { PositionId } from "./ids.js";
import type { Attrs } from "./attrs.js";

export interface TextRun { readonly kind: "text"; readonly startId: PositionId; readonly text: string; readonly attrs: Attrs }
export interface MarkerRun { readonly kind: "marker"; readonly id: PositionId; readonly markerType: string; readonly attrs: Attrs; readonly parent?: PositionId }
export type Run = TextRun | MarkerRun;

export const runLength = (r: Run): number => (r.kind === "text" ? r.text.length : 1);
```

- [ ] **Step 5: Implement `doc.ts`**

```ts
import { pid, pidEquals, type PositionId } from "./ids.js";
import { runLength, type Run } from "./runs.js";

export interface Doc { readonly runs: readonly Run[] }

export const positionCount = (doc: Doc): number => doc.runs.reduce((n, r) => n + runLength(r), 0);

export const positionIdAt = (doc: Doc, offset: number): PositionId => {
  let acc = 0;
  for (const r of doc.runs) {
    const len = runLength(r);
    if (offset < acc + len) {
      if (r.kind === "marker") return r.id;
      return pid(r.startId.agent, r.startId.counter + (offset - acc));
    }
    acc += len;
  }
  throw new RangeError(`offset ${offset} out of range (count ${acc})`);
};

export const offsetOf = (doc: Doc, id: PositionId): number | null => {
  let acc = 0;
  for (const r of doc.runs) {
    if (r.kind === "marker") {
      if (pidEquals(r.id, id)) return acc;
    } else if (r.startId.agent === id.agent) {
      const d = id.counter - r.startId.counter;
      if (d >= 0 && d < r.text.length) return acc + d;
    }
    acc += runLength(r);
  }
  return null;
};

export const materialize = (doc: Doc): string =>
  doc.runs.map((r) => (r.kind === "text" ? r.text : " ")).join("");
```

- [ ] **Step 6: Implement `fixtures.ts`**

```ts
import type { PositionId } from "./ids.js";
import { EMPTY_ATTRS, type Attrs } from "./attrs.js";
import type { Doc } from "./doc.js";
import type { MarkerRun, Run, TextRun } from "./runs.js";

export const text = (startId: PositionId, s: string, attrs: Attrs = EMPTY_ATTRS): TextRun =>
  ({ kind: "text", startId, text: s, attrs });

export const marker = (id: PositionId, markerType: string, attrs: Attrs = EMPTY_ATTRS, parent?: PositionId): MarkerRun =>
  parent === undefined ? { kind: "marker", id, markerType, attrs } : { kind: "marker", id, markerType, attrs, parent };

export const doc = (...runs: Run[]): Doc => ({ runs });
```

- [ ] **Step 7: Run — expect PASS.** Export all four modules from `index.ts`.

- [ ] **Step 8: Commit** — `git commit -am "feat(model): runs, doc, and offset<->positionId arithmetic"`

---

### Task 4: Anchors

**Files:**
- Create: `packages/model/src/anchor.ts`, `packages/model/src/anchor.test.ts`

**Interfaces:**
- Consumes: `PositionId`, `pidEquals`, `Doc`, `positionCount`, `positionIdAt`, `offsetOf`.
- Produces:
  - `type Bias = "before" | "after"`
  - `type AnchorRef = PositionId | "doc-start"`
  - `interface Anchor { readonly ref: AnchorRef; readonly bias: Bias }`
  - `anchorAt(doc: Doc, offset: number, bias: Bias): Anchor` — `ref` = position immediately left of `offset` (or `"doc-start"` at offset 0)
  - `resolveAnchor(doc: Doc, a: Anchor): number` — offset the anchor currently sits at; if `ref` was deleted, resolves to the nearest surviving position on the `bias` side (deterministic re-anchoring)

- [ ] **Step 1: Write failing test** — `anchor.test.ts`

```ts
import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { anchorAt, resolveAnchor } from "./anchor.js";

const d = doc(text(pid("a", 0), "abc"));

test("anchorAt at offset 0 refers to doc-start", () => {
  expect(anchorAt(d, 0, "before")).toEqual({ ref: "doc-start", bias: "before" });
});

test("anchorAt refers to the position immediately left", () => {
  expect(anchorAt(d, 2, "after")).toEqual({ ref: pid("a", 1), bias: "after" });
});

test("resolveAnchor round-trips within one version", () => {
  for (let o = 0; o <= 3; o++) expect(resolveAnchor(d, anchorAt(d, o, "after"))).toBe(o);
});

test("resolveAnchor re-anchors when ref is gone", () => {
  const deleted = doc(text(pid("a", 0), "ac")); // 'b' (id a:1) removed
  // anchor was (ref a:1, after) meaning 'between b and c' -> now between a and c: offset 1
  expect(resolveAnchor(deleted, { ref: pid("a", 1), bias: "after" })).toBe(1);
});
```

- [ ] **Step 2: Run — expect FAIL.**

- [ ] **Step 3: Implement `anchor.ts`**

```ts
import { pidEquals, type PositionId } from "./ids.js";
import { positionCount, positionIdAt, offsetOf, type Doc } from "./doc.js";

export type Bias = "before" | "after";
export type AnchorRef = PositionId | "doc-start";
export interface Anchor { readonly ref: AnchorRef; readonly bias: Bias }

export const anchorAt = (doc: Doc, offset: number, bias: Bias): Anchor =>
  offset === 0 ? { ref: "doc-start", bias } : { ref: positionIdAt(doc, offset - 1), bias };

export const resolveAnchor = (doc: Doc, a: Anchor): number => {
  if (a.ref === "doc-start") return 0;
  const at = offsetOf(doc, a.ref);
  if (at !== null) return at + 1; // just to the right of the ref position
  // ref deleted: re-anchor to the surviving position that used to neighbour it.
  // Deterministic: the number of surviving positions ordered before the ref.
  return survivorsBefore(doc, a.ref);
};

// Count positions whose id sorts before `ref` in document order among survivors.
// Because the ref carries (agent, counter) and runs are ordered, we walk and count
// positions that lie to the left of where `ref` would have been.
const survivorsBefore = (doc: Doc, ref: PositionId): number => {
  let acc = 0;
  for (const r of doc.runs) {
    if (r.kind === "marker") { acc += 1; continue; }
    // text run: positions a:startCounter..startCounter+len-1
    if (r.startId.agent === ref.agent) {
      const len = r.text.length;
      const startsBefore = r.startId.counter + len <= ref.counter;
      const straddles = r.startId.counter <= ref.counter && ref.counter < r.startId.counter + len;
      if (startsBefore) { acc += len; continue; }
      if (straddles) return acc + (ref.counter - r.startId.counter);
    }
    acc += r.text.length;
  }
  return acc;
};
```
> NOTE (design): `survivorsBefore` is a first-cut deterministic re-anchor. It assumes a single dominant agent's counter monotonicity aligns with document order, which holds for M0's generators (inserts allocate sequential counters at their insertion point). The fuzz harness (Task 9) is expected to surface cases where cross-agent ordering diverges; each becomes a regression test + an ADR refining the rule. This is the intended M0 discovery loop, not a defect to pre-solve.

- [ ] **Step 4: Run — expect PASS.** Export from `index.ts`.

- [ ] **Step 5: Commit** — `git commit -am "feat(model): (positionId, bias) anchors with deterministic re-anchoring"`

---

### Task 5: Splice op + apply-op

**Files:**
- Create: `packages/model/src/ops.ts`, `packages/model/src/ops.test.ts`

**Interfaces:**
- Consumes: `PositionId`, `pidEquals`, `Run`, `Doc`, `AnchorRef`, `positionIdAt`, `runLength`.
- Produces:
  - `interface Splice { readonly op: "splice"; readonly deleteIds: readonly PositionId[]; readonly insert?: { readonly after: AnchorRef; readonly content: readonly Run[] } }`
  - `type Op = Splice`
  - `applyOp(doc: Doc, op: Op): Doc`
  - `spliceAt(doc: Doc, offset: number, deleteCount: number, content?: readonly Run[], after?: AnchorRef): Splice` — authoring helper: resolves an offset range to explicit `deleteIds`, sets insert `after` to the position left of `offset`

- [ ] **Step 1: Write failing test** — `ops.test.ts`

```ts
import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { materialize } from "./doc.js";
import { applyOp, spliceAt } from "./ops.js";

test("insert splits a text run and preserves ids", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const op = spliceAt(d, 1, 0, [text(pid("b", 0), "b")]);
  expect(materialize(applyOp(d, op))).toBe("abc");
});

test("delete removes exactly the targeted positions by id", () => {
  const d = doc(text(pid("a", 0), "abc"));
  const op = spliceAt(d, 1, 1); // delete 'b'
  expect(materialize(applyOp(d, op))).toBe("ac");
});

test("delete is idempotent for already-absent ids", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const op: Parameters<typeof applyOp>[1] = { op: "splice", deleteIds: [pid("a", 9)] };
  expect(materialize(applyOp(d, op))).toBe("ac");
});
```

- [ ] **Step 2: Run — expect FAIL.**

- [ ] **Step 3: Implement `ops.ts`**

```ts
import { pid, pidEquals, type PositionId } from "./ids.js";
import { positionIdAt, type Doc } from "./doc.js";
import { runLength, type Run } from "./runs.js";
import type { AnchorRef } from "./anchor.js";

export interface Splice {
  readonly op: "splice";
  readonly deleteIds: readonly PositionId[];
  readonly insert?: { readonly after: AnchorRef; readonly content: readonly Run[] };
}
export type Op = Splice;

const idOfPositionInRun = (r: Run, i: number): PositionId =>
  r.kind === "marker" ? r.id : pid(r.startId.agent, r.startId.counter + i);

// Expand runs to a flat position list, filter deletes, insert content after `after`, re-compress text.
export const applyOp = (doc: Doc, op: Op): Doc => {
  const del = new Set(op.deleteIds.map((p) => `${p.agent}:${p.counter}`));
  const keep = (p: PositionId) => !del.has(`${p.agent}:${p.counter}`);

  type Atom = { id: PositionId; run: Run; index: number };
  const atoms: Atom[] = [];
  for (const r of doc.runs)
    for (let i = 0; i < runLength(r); i++) {
      const id = idOfPositionInRun(r, i);
      if (keep(id)) atoms.push({ id, run: r, index: i });
    }

  const out: Atom[] = [];
  const insert = op.insert;
  const emitInsert = () => {
    if (!insert) return;
    for (const r of insert.content)
      for (let i = 0; i < runLength(r); i++) out.push({ id: idOfPositionInRun(r, i), run: r, index: i });
  };

  if (insert && insert.after === "doc-start") emitInsert();
  for (const a of atoms) {
    out.push(a);
    if (insert && insert.after !== "doc-start" && pidEquals(a.id, insert.after)) emitInsert();
  }

  return recompress(out);
};

const recompress = (atoms: { id: PositionId; run: Run; index: number }[]): Doc => {
  const runs: Run[] = [];
  for (const a of atoms) {
    const last = runs[runs.length - 1];
    if (a.run.kind === "marker") { runs.push(a.run); continue; }
    const ch = a.run.text[a.index]!;
    if (last && last.kind === "text" && last.attrs === a.run.attrs &&
        last.startId.agent === a.id.agent && last.startId.counter + last.text.length === a.id.counter) {
      runs[runs.length - 1] = { ...last, text: last.text + ch };
    } else {
      runs.push({ kind: "text", startId: a.id, text: ch, attrs: a.run.attrs });
    }
  }
  return { runs };
};

export const spliceAt = (
  doc: Doc, offset: number, deleteCount: number,
  content?: readonly Run[], after?: AnchorRef,
): Splice => {
  const deleteIds: PositionId[] = [];
  for (let i = 0; i < deleteCount; i++) deleteIds.push(positionIdAt(doc, offset + i));
  const left: AnchorRef = after ?? (offset === 0 ? "doc-start" : positionIdAt(doc, offset - 1));
  return content && content.length ? { op: "splice", deleteIds, insert: { after: left, content } } : { op: "splice", deleteIds };
};
```

- [ ] **Step 4: Run — expect PASS.** Export from `index.ts`.

- [ ] **Step 5: Commit** — `git commit -am "feat(model): identity-based splice op and apply"`

---

### Task 6: Transactions — apply, invert, compose

**Files:**
- Create: `packages/model/src/transaction.ts`, `packages/model/src/transaction.test.ts`

**Interfaces:**
- Consumes: `Op`, `Splice`, `applyOp`, `Doc`, `positionIdAt`, `offsetOf`, `runLength`, `Run`.
- Produces:
  - `interface TxMeta { readonly origin: string; readonly agent: AgentId; readonly undoGroup?: string }`
  - `interface Transaction { readonly ops: readonly Op[]; readonly meta: TxMeta }`
  - `apply(doc: Doc, tx: Transaction): Doc`
  - `invert(tx: Transaction, before: Doc): Transaction` — produces a tx that undoes `tx` when applied to `apply(before, tx)`
  - `compose(a: Transaction, b: Transaction): Transaction` — `apply(doc, compose(a,b)) === apply(apply(doc,a), b)`
  - `tx(meta: TxMeta, ...ops: Op[]): Transaction`

- [ ] **Step 1: Write failing test** — `transaction.test.ts`

```ts
import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { materialize } from "./doc.js";
import { spliceAt } from "./ops.js";
import { apply, invert, compose, tx } from "./transaction.js";

const meta = { origin: "test", agent: "a" };

test("apply runs ops left to right", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const t = tx(meta, spliceAt(d, 1, 0, [text(pid("b", 0), "b")]));
  expect(materialize(apply(d, t))).toBe("abc");
});

test("invert undoes an insert", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const t = tx(meta, spliceAt(d, 1, 0, [text(pid("b", 0), "b")]));
  const after = apply(d, t);
  expect(materialize(apply(after, invert(t, d)))).toBe("ac");
});

test("invert undoes a delete", () => {
  const d = doc(text(pid("a", 0), "abc"));
  const t = tx(meta, spliceAt(d, 1, 1));
  const after = apply(d, t);
  expect(materialize(apply(after, invert(t, d)))).toBe("abc");
});

test("compose equals sequential application", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const t1 = tx(meta, spliceAt(d, 1, 0, [text(pid("b", 0), "b")]));
  const d1 = apply(d, t1);
  const t2 = tx(meta, spliceAt(d1, 0, 0, [text(pid("b", 1), "X")]));
  expect(materialize(apply(d, compose(t1, t2)))).toBe(materialize(apply(d1, t2)));
});
```

- [ ] **Step 2: Run — expect FAIL.**

- [ ] **Step 3: Implement `transaction.ts`**

```ts
import type { AgentId, PositionId } from "./ids.js";
import { offsetOf, positionIdAt, type Doc } from "./doc.js";
import { runLength, type Run } from "./runs.js";
import { applyOp, type Op, type Splice } from "./ops.js";
import type { AnchorRef } from "./anchor.js";

export interface TxMeta { readonly origin: string; readonly agent: AgentId; readonly undoGroup?: string }
export interface Transaction { readonly ops: readonly Op[]; readonly meta: TxMeta }

export const tx = (meta: TxMeta, ...ops: Op[]): Transaction => ({ ops, meta });

export const apply = (doc: Doc, t: Transaction): Doc => t.ops.reduce(applyOp, doc);

// Invert a single splice against the doc state it was applied to.
const invertSplice = (s: Splice, before: Doc): Splice => {
  // Re-insert whatever was deleted, after the surviving left neighbour of the deleted range.
  const deleted: Run[] = [];
  let after: AnchorRef = "doc-start";
  if (s.deleteIds.length > 0) {
    const firstOff = offsetOf(before, s.deleteIds[0]!);
    after = firstOff && firstOff > 0 ? positionIdAt(before, firstOff - 1) : "doc-start";
    // gather deleted content as single-position runs (recompressed on apply)
    for (const id of s.deleteIds) {
      const off = offsetOf(before, id);
      if (off === null) continue;
      deleted.push(sliceOnePosition(before, off));
    }
  }
  // The inverse: delete the ids we inserted, and re-insert the ids we deleted.
  const insertedIds = s.insert ? idsOf(s.insert.content) : [];
  return {
    op: "splice",
    deleteIds: insertedIds,
    ...(deleted.length ? { insert: { after, content: deleted } } : {}),
  };
};

export const invert = (t: Transaction, before: Doc): Transaction => {
  // Walk forward capturing intermediate states, then invert each op in reverse.
  const states: Doc[] = [before];
  for (const op of t.ops) states.push(applyOp(states[states.length - 1]!, op));
  const inv: Op[] = [];
  for (let i = t.ops.length - 1; i >= 0; i--) inv.push(invertSplice(t.ops[i] as Splice, states[i]!));
  return { ops: inv, meta: { ...t.meta, origin: `invert(${t.meta.origin})` } };
};

export const compose = (a: Transaction, b: Transaction): Transaction => ({
  ops: [...a.ops, ...b.ops],
  meta: { ...a.meta, origin: `compose(${a.meta.origin},${b.meta.origin})` },
});

const idsOf = (runs: readonly Run[]): PositionId[] => {
  const out: PositionId[] = [];
  for (const r of runs)
    for (let i = 0; i < runLength(r); i++)
      out.push(r.kind === "marker" ? r.id : { agent: r.startId.agent, counter: r.startId.counter + i });
  return out;
};

const sliceOnePosition = (doc: Doc, offset: number): Run => {
  let acc = 0;
  for (const r of doc.runs) {
    const len = runLength(r);
    if (offset < acc + len) {
      if (r.kind === "marker") return r;
      const i = offset - acc;
      return { kind: "text", startId: { agent: r.startId.agent, counter: r.startId.counter + i }, text: r.text[i]!, attrs: r.attrs };
    }
    acc += len;
  }
  throw new RangeError("offset out of range");
};
```
> Keep the ops immutable throughout.

- [ ] **Step 4: Run — expect PASS.** Export from `index.ts` (excluding internal helpers).

- [ ] **Step 5: Commit** — `git commit -am "feat(model): transactions with invert and compose"`

---

### Task 7: Rebase (splice over splice)

**Files:**
- Create: `packages/model/src/rebase.ts`, `packages/model/src/rebase.test.ts`

**Interfaces:**
- Consumes: `Transaction`, `Op`, `Splice`, `PositionId`, `pidCompare`, `pidEquals`, `AnchorRef`, `Run`, `runLength`.
- Produces:
  - `rebase(t: Transaction, over: Transaction): Transaction` — transform `t` to apply after `over` such that convergence holds.

- [ ] **Step 1: Write failing test** — the four named cases — `rebase.test.ts`

```ts
import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { materialize } from "./doc.js";
import { spliceAt } from "./ops.js";
import { apply, tx, type Transaction } from "./transaction.js";
import { rebase } from "./rebase.js";

const meta = (agent: string) => ({ origin: agent, agent });

// convergence oracle: both orders must land on the same string
const converges = (base: ReturnType<typeof doc>, t1: Transaction, t2: Transaction) => {
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  expect(materialize(left)).toBe(materialize(right));
  return materialize(left);
};

test("disjoint splices converge", () => {
  const base = doc(text(pid("base", 0), "hello"));
  const t1 = tx(meta("a"), spliceAt(base, 0, 0, [text(pid("a", 0), "X")]));
  const t2 = tx(meta("b"), spliceAt(base, 5, 0, [text(pid("b", 0), "Y")]));
  expect(converges(base, t1, t2)).toBe("XhelloY");
});

test("coincident inserts converge and order by agent tiebreak", () => {
  const base = doc(text(pid("base", 0), "ab"));
  const t1 = tx(meta("a"), spliceAt(base, 1, 0, [text(pid("a", 0), "1")]));
  const t2 = tx(meta("b"), spliceAt(base, 1, 0, [text(pid("b", 0), "2")]));
  expect(converges(base, t1, t2)).toBe("a12b"); // agent 'a' < 'b'
});

test("insert into a concurrently deleted range survives", () => {
  const base = doc(text(pid("base", 0), "abc"));
  const t1 = tx(meta("a"), spliceAt(base, 0, 3)); // delete all
  const t2 = tx(meta("b"), spliceAt(base, 1, 0, [text(pid("b", 0), "X")]));
  expect(converges(base, t1, t2)).toBe("X");
});

test("overlapping deletes remove the intersection once", () => {
  const base = doc(text(pid("base", 0), "abcd"));
  const t1 = tx(meta("a"), spliceAt(base, 0, 3)); // abc
  const t2 = tx(meta("b"), spliceAt(base, 1, 3)); // bcd
  expect(converges(base, t1, t2)).toBe("");
});
```

- [ ] **Step 2: Run — expect FAIL.**

- [ ] **Step 3: Implement `rebase.ts`**

```ts
import { pidCompare, pidEquals, type PositionId } from "./ids.js";
import { runLength, type Run } from "./runs.js";
import type { AnchorRef } from "./anchor.js";
import type { Op, Splice } from "./ops.js";
import type { Transaction } from "./transaction.js";

const key = (p: PositionId) => `${p.agent}:${p.counter}`;
const firstId = (content: readonly Run[]): PositionId => {
  const r = content[0]!;
  return r.kind === "marker" ? r.id : r.startId;
};
const lastId = (content: readonly Run[]): PositionId => {
  const r = content[content.length - 1]!;
  return r.kind === "marker" ? r.id : { agent: r.startId.agent, counter: r.startId.counter + r.text.length - 1 };
};

const rebaseSplice = (s: Splice, over: Splice): Splice => {
  const removedByOver = new Set(over.deleteIds.map(key));

  // 1. Deletes are identity-based and idempotent: drop ids `over` already removed.
  const deleteIds = s.deleteIds.filter((p) => !removedByOver.has(key(p)));

  // 2. Insert anchor: if `over` also inserted at the same anchor, tiebreak.
  let insert = s.insert;
  if (insert && over.insert && anchorEq(insert.after, over.insert.after)) {
    const mine = firstId(insert.content);
    const theirs = firstId(over.insert.content);
    if (pidCompare(mine, theirs) > 0) {
      // I lose the tiebreak: re-anchor after `over`'s inserted block.
      insert = { ...insert, after: lastId(over.insert.content) };
    }
  }
  // 3. If my anchor position was deleted by `over`, the apply's re-anchoring
  //    (via survivorsBefore) handles placement; anchor id stays stable, so no rewrite needed.
  return insert ? { op: "splice", deleteIds, insert } : { op: "splice", deleteIds };
};

const anchorEq = (a: AnchorRef, b: AnchorRef): boolean =>
  a === "doc-start" || b === "doc-start" ? a === b : pidEquals(a, b);

export const rebase = (t: Transaction, over: Transaction): Transaction => {
  // Fold all of `over`'s ops into one effective splice view per op of `t`.
  let ops: Op[] = [...t.ops];
  for (const o of over.ops)
    ops = ops.map((op) => rebaseSplice(op as Splice, o as Splice));
  return { ops, meta: { ...t.meta, origin: `rebase(${t.meta.origin})` } };
};
```
> NOTE (design, expected to evolve): step 3 leans on Task 4's `resolveAnchor`/`survivorsBefore` re-anchoring at apply time rather than rewriting the anchor here. Whether that keeps convergence in all interleavings is exactly the open question the fuzz harness exists to answer. When Task 9 finds a divergent interleaving, shrink it, add it under `packages/fuzz/src/regressions/` as a named test, fix `rebaseSplice`, and record the rule in a new ADR. Do not pre-harden beyond the four cases above.

- [ ] **Step 4: Run — expect the four named tests PASS.** Export `rebase` from `index.ts`.

- [ ] **Step 5: Commit** — `git commit -am "feat(model): splice-over-splice rebase (first cut, four named cases green)"`

---

### Task 8: Projection + corrections

**Files:**
- Create: `packages/projection/src/tree.ts`, `packages/projection/src/corrections.ts`, `packages/projection/src/project.ts`
- Test: `packages/projection/src/project.test.ts`

**Interfaces:**
- Consumes (from `@zettel/model`): `Doc`, `Run`, `PositionId`, `pidEquals`.
- Produces:
  - `interface TextNode { readonly kind: "text"; readonly text: string }`
  - `interface BlockNode { readonly kind: "block"; readonly blockType: string; readonly id: PositionId; readonly children: readonly TextNode[] }`
  - `interface ProjTree { readonly kind: "root"; readonly children: readonly BlockNode[] }`
  - `project(doc: Doc): ProjTree` — segments text by paragraph markers; applies corrections; never throws
  - Corrections applied: **empty-document** (no content → one implicit empty paragraph) and **orphaned-parent** (marker whose `parent` id is absent → treated as root-level).

- [ ] **Step 1: Write failing test** — `project.test.ts`

```ts
import { expect, test } from "vitest";
import { pid, text, marker, doc } from "@zettel/model";
import { project } from "./project.js";

test("segments text under paragraph markers", () => {
  const d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi"),
                marker(pid("a", 3), "paragraph"), text(pid("a", 4), "yo"));
  const tree = project(d);
  expect(tree.children.map((b) => b.children.map((c) => c.text).join(""))).toEqual(["hi", "yo"]);
});

test("empty document projects one implicit paragraph", () => {
  expect(project(doc()).children).toHaveLength(1);
  expect(project(doc()).children[0]!.children).toEqual([]);
});

test("leading text with no marker gets an implicit paragraph", () => {
  const d = doc(text(pid("a", 0), "loose"));
  expect(project(d).children[0]!.children[0]!.text).toBe("loose");
});

test("orphaned parent does not throw and lands at root", () => {
  const d = doc(marker(pid("a", 0), "paragraph", {}, pid("z", 99)), text(pid("a", 1), "x"));
  expect(() => project(d)).not.toThrow();
  expect(project(d).children).toHaveLength(1);
});
```

- [ ] **Step 2: Run — expect FAIL.**

- [ ] **Step 3: Implement `tree.ts`, then `project.ts`** (corrections inlined for M0; `corrections.ts` holds the predicates)

`tree.ts`:
```ts
import type { PositionId } from "@zettel/model";
export interface TextNode { readonly kind: "text"; readonly text: string }
export interface BlockNode { readonly kind: "block"; readonly blockType: string; readonly id: PositionId; readonly children: readonly TextNode[] }
export interface ProjTree { readonly kind: "root"; readonly children: readonly BlockNode[] }
```

`corrections.ts`:
```ts
import { offsetOf, pidEquals, type Doc, type PositionId } from "@zettel/model";
// orphaned-parent: parent id not present anywhere in the doc as a marker.
export const parentIsPresent = (doc: Doc, parent: PositionId): boolean =>
  doc.runs.some((r) => r.kind === "marker" && pidEquals(r.id, parent));
```

`project.ts`:
```ts
import type { Doc, PositionId } from "@zettel/model";
import type { BlockNode, ProjTree, TextNode } from "./tree.js";

const IMPLICIT = { agent: "$implicit", counter: 0 } as const;

export const project = (doc: Doc): ProjTree => {
  const blocks: { blockType: string; id: PositionId; text: string }[] = [];
  const ensureBlock = () => {
    if (blocks.length === 0) blocks.push({ blockType: "paragraph", id: IMPLICIT, text: "" });
    return blocks[blocks.length - 1]!;
  };
  for (const r of doc.runs) {
    if (r.kind === "marker" && r.markerType === "paragraph") {
      blocks.push({ blockType: "paragraph", id: r.id, text: "" });
    } else if (r.kind === "text") {
      ensureBlock().text += r.text;
    }
    // other marker types: ignored at M0 (slice 4 handles nesting)
  }
  if (blocks.length === 0) blocks.push({ blockType: "paragraph", id: IMPLICIT, text: "" });
  const children: BlockNode[] = blocks.map((b) => ({
    kind: "block", blockType: b.blockType, id: b.id,
    children: b.text ? [{ kind: "text", text: b.text } satisfies TextNode] : [],
  }));
  return { kind: "root", children };
};
```
> `parentIsPresent`/orphaned-parent becomes load-bearing at slice 4 (nesting); at M0 it is exercised only to prove projection totality on orphaned refs. Keep it exported.

- [ ] **Step 4: Run — expect PASS.** Export `project` and tree types from `packages/projection/src/index.ts`.

- [ ] **Step 5: Commit** — `git commit -am "feat(projection): paragraph projection with empty-doc + orphaned-parent totality"`

---

### Task 9: Fuzz harness — generators + properties

**Files:**
- Create: `packages/fuzz/src/arbitraries.ts`, `packages/fuzz/src/properties.ts`, `packages/fuzz/src/properties.test.ts`

**Interfaces:**
- Consumes: all of `@zettel/model` and `project` from `@zettel/projection`; `fast-check`.
- Produces:
  - `arbBaseDoc: fc.Arbitrary<Doc>` — random docs built from run fixtures (paragraph markers + text), ids from a single "base" agent.
  - `arbConcurrentPair(base: Doc): fc.Arbitrary<[Transaction, Transaction]>` — two splices from distinct agents against `base`.
  - property functions: `convergence`, `anchorStability`, `projectionTotality`, `invariants` — each `(base, t1, t2) => void` that throws on violation.

- [ ] **Step 1: Write the property test** — `properties.test.ts`

```ts
import { test } from "vitest";
import fc from "fast-check";
import { arbBaseDoc, arbConcurrentPair } from "./arbitraries.js";
import { convergence, anchorStability, projectionTotality, invariants } from "./properties.js";

test("M0 properties hold over concurrent splice pairs", () => {
  fc.assert(
    fc.property(
      arbBaseDoc.chain((base) => arbConcurrentPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        convergence(base, t1, t2);
        anchorStability(base, t1, t2);
        projectionTotality(base, t1, t2);
        invariants(base, t1, t2);
      },
    ),
    { numRuns: 2000 }, // raised toward 100k in Task/Slice 5
  );
});
```

- [ ] **Step 2: Run — expect FAIL** (`Cannot find module './arbitraries.js'`).

- [ ] **Step 3: Implement `arbitraries.ts`**

```ts
import fc from "fast-check";
import { pid, text, marker, doc, spliceAt, tx, positionCount, positionIdAt, type Doc, type Transaction } from "@zettel/model";

// Build a base doc: alternating paragraph markers and short text, ids from agent "base".
export const arbBaseDoc: fc.Arbitrary<Doc> = fc
  .array(fc.record({ isMarker: fc.boolean(), s: fc.stringMatching(/^[a-z]{0,4}$/) }), { minLength: 0, maxLength: 6 })
  .map((parts) => {
    const runs = [] as Parameters<typeof doc>;
    let c = 0;
    for (const p of parts) {
      if (p.isMarker) runs.push(marker(pid("base", c++), "paragraph"));
      else if (p.s.length) { runs.push(text(pid("base", c), p.s)); c += p.s.length; }
    }
    return doc(...runs);
  });

const arbSplice = (base: Doc, agent: string): fc.Arbitrary<Transaction> => {
  const n = positionCount(base);
  return fc.record({
    at: fc.integer({ min: 0, max: n }),
    del: fc.integer({ min: 0, max: Math.min(3, n) }),
    ins: fc.stringMatching(/^[A-Z]{0,3}$/),
  }).map(({ at, del, ins }) => {
    const offset = Math.min(at, n);
    const delCount = Math.min(del, n - offset);
    const content = ins.length ? [text(pid(agent, 0), ins)] : undefined;
    return tx({ origin: agent, agent }, spliceAt(base, offset, delCount, content));
  });
};

export const arbConcurrentPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(arbSplice(base, "a"), arbSplice(base, "b"));
```

- [ ] **Step 4: Implement `properties.ts`**

```ts
import { apply, rebase, materialize, resolveAnchor, anchorAt, positionCount, offsetOf, type Doc, type Transaction } from "@zettel/model";
import { project } from "@zettel/projection";

export const convergence = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  if (materialize(left) !== materialize(right))
    throw new Error(`divergence:\n  L=${JSON.stringify(materialize(left))}\n  R=${JSON.stringify(materialize(right))}`);
};

export const anchorStability = (base: Doc, t1: Transaction, t2: Transaction): void => {
  if (positionCount(base) === 0) return;
  const a = anchorAt(base, Math.floor(positionCount(base) / 2), "after");
  const left = resolveAnchor(apply(apply(base, t1), rebase(t2, t1)), a);
  const right = resolveAnchor(apply(apply(base, t2), rebase(t1, t2)), a);
  if (left !== right) throw new Error(`anchor divergence: ${left} != ${right}`);
};

export const projectionTotality = (base: Doc, t1: Transaction, t2: Transaction): void => {
  for (const d of [base, apply(base, t1), apply(base, t2), apply(apply(base, t1), rebase(t2, t1))]) {
    try { project(d); } catch (e) { throw new Error(`projection threw: ${(e as Error).message}`); }
  }
};

export const invariants = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const d = apply(apply(base, t1), rebase(t2, t1));
  // every text run has non-empty text; no zero-length runs left after recompress
  for (const r of d.runs)
    if (r.kind === "text" && r.text.length === 0) throw new Error("empty text run survived recompress");
};
```

- [ ] **Step 5: Run — expect PASS** (2000 runs). If it FAILS, that is a *real finding* — go to Task 10.

Run: `pnpm vitest run packages/fuzz/src/properties.test.ts`

- [ ] **Step 6: Commit** — `git commit -am "feat(fuzz): concurrent-splice generators + convergence/anchor/totality/invariant properties"`

---

### Task 10: Counterexample workflow + playground

**Files:**
- Create: `packages/fuzz/src/regressions/README.md`, `packages/fuzz/src/regressions/.gitkeep`
- Create: `packages/fuzz/src/playground.ts`
- Modify: root `package.json` (add `"play": "tsx packages/fuzz/src/playground.ts"` and `tsx` devDep — pin exact)

**Interfaces:**
- Produces: a documented loop for turning a fuzz failure into a committed regression test, and a hand-runnable playground so a human can drive the model.

- [ ] **Step 1: Write `regressions/README.md`**

```markdown
# Regression corpus
Every fuzz counterexample lands here as a named `*.test.ts` with a comment explaining
the interleaving it captures and the ADR that resolved it. Never delete these.

Workflow when Task 9 fails:
1. Copy fast-check's `Counterexample` seed/args from the failure output.
2. Create `NNN-short-name.test.ts` reconstructing that exact base + t1 + t2.
3. Assert the property that failed. Confirm it FAILS (red).
4. Fix `rebase.ts`/`anchor.ts`; confirm the new test + `pnpm test` all pass (green).
5. Write `docs/decisions/NNN-<rule>.md` recording the bias/tiebreak rule you settled.
```

- [ ] **Step 2: Write a first regression test proving the workflow** — `regressions/001-coincident-insert-tiebreak.test.ts`

```ts
import { expect, test } from "vitest";
import { pid, text, doc, spliceAt, tx, apply, rebase, materialize } from "@zettel/model";

// Captures: two agents insert at the same anchor; agent-id tiebreak must be order-independent.
test("regression 001: coincident-insert tiebreak converges", () => {
  const base = doc(text(pid("base", 0), "ab"));
  const t1 = tx({ origin: "a", agent: "a" }, spliceAt(base, 1, 0, [text(pid("a", 0), "1")]));
  const t2 = tx({ origin: "b", agent: "b" }, spliceAt(base, 1, 0, [text(pid("b", 0), "2")]));
  const l = materialize(apply(apply(base, t1), rebase(t2, t1)));
  const r = materialize(apply(apply(base, t2), rebase(t1, t2)));
  expect(l).toBe(r);
  expect(l).toBe("a12b");
});
```

- [ ] **Step 3: Write `playground.ts`** — a hand-driven demo the human can read/tweak

```ts
import { pid, text, marker, doc, spliceAt, tx, apply, rebase, materialize } from "@zettel/model";
import { project } from "@zettel/projection";

const base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hello"));
const alice = tx({ origin: "alice", agent: "alice" }, spliceAt(base, 6, 0, [text(pid("alice", 0), " world")]));
const bob = tx({ origin: "bob", agent: "bob" }, spliceAt(base, 1, 5)); // delete "hello"

console.log("base:      ", JSON.stringify(materialize(base)));
console.log("alice⊕bob: ", JSON.stringify(materialize(apply(apply(base, alice), rebase(bob, alice)))));
console.log("bob⊕alice: ", JSON.stringify(materialize(apply(apply(base, bob), rebase(alice, bob)))));
console.log("tree:      ", JSON.stringify(project(apply(base, alice)), null, 2));
```

- [ ] **Step 4: Run both**

Run: `pnpm vitest run packages/fuzz/src/regressions && pnpm play`
Expected: regression test passes; playground prints matching left/right materializations.

- [ ] **Step 5: Commit** — `git commit -am "feat(fuzz): regression-corpus workflow + hand-driven playground"`

---

## Slice exit check (end of tracer bullet)

- [ ] `pnpm test` green across all three packages.
- [ ] `pnpm typecheck` clean under strict.
- [ ] `pnpm play` prints identical left/right materializations.
- [ ] Fuzz property runs 2000 iterations clean (raising to 100k, triples, marks, islands, and the full nasty-case corpus is Slices 2–5, each its own plan).

If the fuzz property fails during Task 9, that is the tracer bullet doing its job: capture it via the Task 10 workflow before proceeding. A red fuzz run here is success, not failure — it means the risk is real and now visible.
