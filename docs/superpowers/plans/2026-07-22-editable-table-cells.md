# Editable table cells — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make table cells editable via nested `contenteditable=true` cell bindings inside a `contenteditable=false` `<table>` shell, each lifting path-prefixed ops onto the one outer doc so undo/attribution/convergence stay unified — and lift the model's path-scoped-op undo barrier that makes this possible.

**Architecture:** Model — make path-scoped `splice`/`mark` ops invertible (splice carries `op.path`; mark resolves the slot doc *along the path*, inverts there, re-attaches the path). View — render a `"table"` island as a `ce=false` `<table>` shell whose `<td>` cell hosts are `ce=true` and opaque to the root; extract mount's input loop into one `createBinding(host, ctx)` shared by the root (`pathPrefix []`) and per-cell bindings (`pathPrefix [{islandId, slotId}]`); the root owns the single doc/history/allocator and cells lift path-prefixed ops upward.

**Tech Stack:** TypeScript (ESM, `.js` specifiers), pnpm workspaces, vitest (jsdom unit + fast-check fuzz), Playwright (real-Chromium e2e), esbuild demo bundles.

## Global Constraints

- **The M3.1-hardened flat path must not change behaviour.** The root binding (host === rootEl, `pathPrefix []`) must be byte-for-byte behaviourally identical to today: every existing `@zettel/view-dom` unit AND e2e test stays green after the parameterization (Task 5), with no test edits to accommodate a regression.
- **One authoritative doc/history/allocator, in the root.** Cell bindings never own a doc, history, or allocator. Every cell edit is a path-prefixed op applied to the outer doc through the root's shared `apply`/`commit`/`alloc`. No per-cell history, no second allocator (the unified id clock stays one clock).
- **The view never looks inside a cell host.** The root reconcile renders/keeps each `<td>` cell host but never reconciles its interior; the cell binding is sole writer of its host.
- **Only `splice` and `mark` ops become path-invertible.** `island` (structural table) ops stay non-invertible (a barrier) — structural commands are deferred.
- **This slice's selection type is text-within-one-doc only.** No cross-cell (rectangle) selection is built; the cross-boundary case is *characterized* (measured), not interpreted.
- **Import specifiers end in `.js`.** Run tests with `pnpm -w exec vitest run <path>` (the `pnpm --filter <pkg> test` script is a no-op in this repo). Typecheck a package with `pnpm -w exec tsc -b <pkg-dir>`; the whole workspace with `pnpm -w exec tsc -b`.
- **Marker-id counter spacing:** `text(pid("a", N), "abc")` claims counters `N, N+1, N+2`; later ids on the same agent must start past the previous run's claimed range.

---

### Task 1: Model — lift the barrier for path-scoped SPLICE ops (+ `docAtPath`, `opInvertible`)

**Files:**
- Modify: `packages/model/src/islands.ts` (add `docAtPath`)
- Modify: `packages/model/src/transaction.ts` (`opInvertible`, and thread `op.path` onto the splice inverse in `invert`)
- Test: `packages/model/src/path-invert.test.ts` (create)

**Interfaces:**
- Consumes: `Doc`, `Path`/`IslandStep` (`islands.ts`), `IslandRun` (`runs.ts`), `pidEquals` (`ids.js`), `applyOp`, `Op`, `Splice`, `MarkChange` (`ops.js`).
- Produces:
  - `docAtPath(doc: Doc, path: Path): Doc` — resolve the slot doc reached by walking `path` (each step: find the island run by `islandId`, take `slots[slotId]`, else an empty doc). Empty `path` ⇒ `doc` itself.
  - `opInvertible(op): boolean` === `op.op === "splice" || op.op === "mark"` (path no longer disqualifies).
  - `invert` attaches `op.path` to the inverse of a path-scoped splice.

- [ ] **Step 1: Write the failing test (splice round-trip through a path)**

Create `packages/model/src/path-invert.test.ts`:

```ts
import { expect, test } from "vitest";
import { pid, text, doc } from "./fixtures.js";
import { tableIsland, cellKey, cellAt, docAtPath } from "./islands.js";
import { spliceAt } from "./ops.js";
import { tx, apply, invert, opInvertible } from "./transaction.js";
import type { Path } from "./islands.js";

// A 1x1 table whose single cell holds "AB".
const rowId = pid("r", 0), colId = pid("c", 0);
const cellPath: Path = [{ islandId: pid("t", 0), slotId: cellKey(rowId, colId) }];
const tableDoc = () => doc(
  tableIsland(pid("t", 0), [rowId], [colId], { [cellKey(rowId, colId)]: doc(text(pid("cell", 0), "AB")) }),
);

test("docAtPath resolves the slot doc reached by the path; empty path is the doc itself", () => {
  const d = tableDoc();
  expect(docAtPath(d, [])).toBe(d);
  const slot = docAtPath(d, cellPath);
  expect([...slot.store.runs()].map((r) => (r.kind === "text" ? r.text : "")).join("")).toBe("AB");
});

test("a path-scoped splice op is now invertible", () => {
  const insert = { ...spliceAt(docAtPath(tableDoc(), cellPath), 2, 0, [text(pid("me", 0), "X")]), path: cellPath };
  expect(opInvertible(insert)).toBe(true);
});

test("apply(invert(cell insert)) returns the doc to its exact prior state", () => {
  const before = tableDoc();
  // insert "X" at slot-offset 2 (end of "AB") inside the cell, path-scoped to the outer doc
  const op = { ...spliceAt(docAtPath(before, cellPath), 2, 0, [text(pid("me", 0), "X")]), path: cellPath };
  const t = tx({ origin: "type", agent: "me" }, op);
  const after = apply(before, t);
  // sanity: the cell now reads "ABX"
  const islAfter = [...after.store.runs()].find((r) => r.kind === "island")!;
  expect([...cellAt(islAfter as never, rowId, colId).store.runs()].map((r) => (r.kind === "text" ? r.text : "")).join("")).toBe("ABX");
  const inv = invert(t, before);
  expect(inv.barrier).toBe(false);
  if (inv.barrier === false) {
    const restored = apply(after, inv.tx);
    // structural equality back to `before` — the cell reads "AB" again and the inserted id is a tombstone
    const islBack = [...restored.store.runs()].find((r) => r.kind === "island")!;
    expect([...cellAt(islBack as never, rowId, colId).store.runs()].filter((r) => !r.deleted).map((r) => (r.kind === "text" ? r.text : "")).join("")).toBe("AB");
  }
});

test("a delete inside a cell inverts to a revive (round-trips)", () => {
  const before = tableDoc();
  const slot = docAtPath(before, cellPath);
  const op = { ...spliceAt(slot, 0, 1, []), path: cellPath }; // delete 'A'
  const t = tx({ origin: "del", agent: "me" }, op);
  const after = apply(before, t);
  const islAfter = [...after.store.runs()].find((r) => r.kind === "island")!;
  expect([...cellAt(islAfter as never, rowId, colId).store.runs()].filter((r) => !r.deleted).map((r) => (r.kind === "text" ? r.text : "")).join("")).toBe("B");
  const inv = invert(t, before);
  expect(inv.barrier).toBe(false);
  if (inv.barrier === false) {
    const islBack = [...apply(after, inv.tx).store.runs()].find((r) => r.kind === "island")!;
    expect([...cellAt(islBack as never, rowId, colId).store.runs()].filter((r) => !r.deleted).map((r) => (r.kind === "text" ? r.text : "")).join("")).toBe("AB");
  }
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm -w exec vitest run packages/model/src/path-invert.test.ts`
Expected: FAIL — `docAtPath` undefined; `opInvertible` returns false for a path op; `invert` returns `{barrier:true}`.

- [ ] **Step 3: Add `docAtPath` to `islands.ts`**

Append to `packages/model/src/islands.ts` (it already imports `pidEquals`, `PositionId`, `Doc`, `IslandRun`, and defines `emptyDoc`):

```ts
// Resolve the slot Doc reached by walking `path` (each step: the island run with
// islandId, then its slots[slotId]; a missing island/slot yields an empty doc).
// Empty path returns the doc itself. Mirrors applyOp's own path recursion, read-only.
export const docAtPath = (doc: Doc, path: Path): Doc => {
  let d = doc;
  for (const step of path) {
    const isl = [...d.store.runs()].find((r) => r.kind === "island" && pidEquals(r.id, step.islandId)) as IslandRun | undefined;
    d = isl?.slots[step.slotId] ?? emptyDoc();
  }
  return d;
};
```

- [ ] **Step 4: Lift the barrier for splice in `transaction.ts`**

In `packages/model/src/transaction.ts`:

Replace `opInvertible` (lines ~19-21):

```ts
// Splice and mark ops are invertible — INCLUDING path-scoped ones (a cell edit),
// whose inverse carries the same path (see invert). `island` (structural) ops are
// still non-invertible (a barrier) — structural table undo is a separate slice.
export const opInvertible = (op: Op): boolean => op.op === "splice" || op.op === "mark";
```

Add the `docAtPath` import at the top:

```ts
import { docAtPath } from "./islands.js";
```

In `invert`, replace the reverse-inversion loop body (lines ~75-79) so path is threaded onto the splice inverse (the mark branch is finished in Task 2 — for now it must at least carry the path too, but the *slot-doc resolution* is Task 2; here, keep the un-pathed mark inversion working for un-pathed ops and leave a path mark producing a still-wrong-but-typed result that Task 2 fixes — SO: gate this task's tests to SPLICE only, and do not add a path-mark test here):

```ts
  for (let i = t.ops.length - 1; i >= 0; i--) {
    const op = t.ops[i]!;
    const path = op.path && op.path.length ? op.path : undefined;
    if (op.op === "mark") {
      // Task 2 finishes the path case (resolve the slot doc along `path`). For an
      // un-pathed mark this is unchanged; for a pathed mark, carrying the path is
      // necessary but not sufficient until Task 2 resolves `before` along it.
      const invs = invertMarkOp((op as MarkChange).markOp, states[i]!, alloc);
      inv.push(...(path ? invs.map((m) => ({ ...m, path })) : invs));
    } else {
      const invS = invertSplice(op as Splice, spliceAllocFor());
      inv.push(path ? { ...invS, path } : invS);
    }
  }
```

- [ ] **Step 5: Run to verify the splice tests pass**

Run: `pnpm -w exec vitest run packages/model/src/path-invert.test.ts`
Expected: PASS (all four tests — they are splice/`docAtPath`/`opInvertible` only).

- [ ] **Step 6: Full model suite + typecheck (guard: un-pathed invert unchanged)**

Run: `pnpm -w exec vitest run packages/model/src && pnpm -w exec tsc -b packages/model`
Expected: PASS + clean. The un-pathed splice/mark inversion is behaviourally unchanged (the `path` branch is only taken when `op.path` is non-empty).

- [ ] **Step 7: Commit**

```bash
git add packages/model/src/islands.ts packages/model/src/transaction.ts packages/model/src/path-invert.test.ts
git commit -m "feat(model): lift the path-scoped-op undo barrier for splices — invertible cell edits carry their path; add docAtPath"
```

---

### Task 2: Model — path-scoped MARK inversion resolves the slot doc along the path

**Files:**
- Modify: `packages/model/src/transaction.ts` (the mark branch of `invert`)
- Test: `packages/model/src/path-invert.test.ts` (append)

**Interfaces:**
- Consumes: `docAtPath` (Task 1), `invertMarkOp` (`mark-invert.js`), `MarkChange`.
- Produces: for a path-scoped mark op, `invert` resolves `before` to the slot doc via `docAtPath(states[i], op.path)`, inverts there, and re-attaches `op.path` to every resulting `MarkChange`.

- [ ] **Step 1: Write the failing test (mark round-trip through a path, incl. boundary expansion)**

Append to `packages/model/src/path-invert.test.ts`:

```ts
import { addMark, attributesAt } from "./marks.js";

test("a path-scoped MARK op inverts along the path and round-trips (bold on cell text)", () => {
  const before = tableDoc(); // cell = "AB"
  const slot = docAtPath(before, cellPath);
  const op = { ...addMark(slot, 0, 2, "bold", pid("me", 0), true), path: cellPath }; // bold "AB" in the cell
  const t = tx({ origin: "bold", agent: "me" }, op);
  const after = apply(before, t);
  // the cell's offset 0 is now bold
  const islAfter = [...after.store.runs()].find((r) => r.kind === "island")!;
  expect(attributesAt(cellAt(islAfter as never, rowId, colId), 0)["bold"]).toBe(true);
  const inv = invert(t, before);
  expect(inv.barrier).toBe(false);
  if (inv.barrier === false) {
    // every inverse op still targets the cell
    for (const m of inv.tx.ops) expect((m as { path?: unknown }).path).toEqual(cellPath);
    const islBack = [...apply(after, inv.tx).store.runs()].find((r) => r.kind === "island")!;
    expect(attributesAt(cellAt(islBack as never, rowId, colId), 0)["bold"]).toBeUndefined(); // bold removed → prior state
  }
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm -w exec vitest run packages/model/src/path-invert.test.ts -t "path-scoped MARK"`
Expected: FAIL — `invertMarkOp` was handed the OUTER doc (`states[i]`), where the cell's slot-space offsets `[0,2)` resolve against the outer run list (the island is one position), so the inverse is wrong / empty, and the round-trip does not restore.

- [ ] **Step 3: Resolve the slot doc along the path in the mark branch**

In `packages/model/src/transaction.ts`, change the mark branch of the `invert` loop to resolve `before` along the path:

```ts
    if (op.op === "mark") {
      // A path-scoped mark's anchors live in the SLOT doc's offset space, and
      // invertMarkOp reads prior mark state from `before` — so `before` must be
      // the slot doc reached by the path, not the outer doc. Resolve it, invert
      // there, then re-attach the path so each inverse op targets the same slot.
      const markBefore = path ? docAtPath(states[i]!, path) : states[i]!;
      const invs = invertMarkOp((op as MarkChange).markOp, markBefore, alloc);
      inv.push(...(path ? invs.map((m) => ({ ...m, path })) : invs));
    } else {
```

- [ ] **Step 4: Run to verify the mark test passes**

Run: `pnpm -w exec vitest run packages/model/src/path-invert.test.ts`
Expected: PASS (all tests, splice + mark).

- [ ] **Step 5: Full model suite + typecheck**

Run: `pnpm -w exec vitest run packages/model/src && pnpm -w exec tsc -b packages/model`
Expected: PASS + clean (un-pathed mark inversion unchanged — `path` is undefined there, so `markBefore === states[i]`).

- [ ] **Step 6: Commit**

```bash
git add packages/model/src/transaction.ts packages/model/src/path-invert.test.ts
git commit -m "feat(model): path-scoped mark inversion resolves the slot doc along the path (boundary-expansion-correct cell mark undo)"
```

---

### Task 3: Fuzz — the barrier-lift differential over path-addressed cell edits

**Files:**
- Create: `packages/fuzz/src/path-invert-differential.test.ts`

**Interfaces:**
- Consumes: `apply`, `invert`, `tx`, `spliceAt`, `addMark`, `docAtPath`, `tableIsland`, `cellKey`, `text`, `doc`, `pid` from `@zettel/model`; a doc deep-equality helper (reuse `@zettel/fuzz`'s existing `stableStringify` if present — grep for it; else compare `materialize` + a full-space run dump).

- [ ] **Step 1: Write the differential**

Create `packages/fuzz/src/path-invert-differential.test.ts`:

```ts
import { test, vi } from "vitest";
import fc from "fast-check";
vi.setConfig({ testTimeout: 30_000 });

import { pid, text, doc, tableIsland, cellKey, docAtPath, spliceAt, addMark, tx, apply, invert, type Doc, type Path } from "@zettel/model";

// A 2-cell table (1 row × 2 cols), each cell seeded with a short text run, so the
// corpus can edit ≥2 distinct cells. Cell docs use distinct agents to avoid id clashes.
const R = pid("r", 0), C0 = pid("c", 0), C1 = pid("c", 1), T = pid("t", 0);
const path0: Path = [{ islandId: T, slotId: cellKey(R, C0) }];
const path1: Path = [{ islandId: T, slotId: cellKey(R, C1) }];
const seed = (): Doc => doc(tableIsland(T, [R], [C0, C1], {
  [cellKey(R, C0)]: doc(text(pid("a", 0), "hello")),
  [cellKey(R, C1)]: doc(text(pid("b", 0), "world")),
}));

// Independent structural dump: full-space run text per cell (live+dead), so equality
// is not read off the same path the op took.
const dump = (d: Doc): string => {
  const isl = [...d.store.runs()].find((r) => r.kind === "island") as { slots: Record<string, Doc> };
  return Object.entries(isl.slots).sort().map(([k, s]) =>
    `${k}=${[...s.store.runs()].map((r) => `${r.kind === "text" ? r.text : ""}:${r.deleted ? "x" : "-"}`).join(",")}`,
  ).join("|");
};

// One random path-scoped op (splice insert, splice delete, or mark) into one of the two cells,
// authored by a per-index agent so ids never clash across a multi-op transaction.
const arbOp = (i: number) => fc.record({
  which: fc.constantFrom(path0, path1),
  kind: fc.constantFrom("insert", "delete", "mark"),
  at: fc.nat({ max: 4 }),
}).map(({ which, kind, at }) => (base: Doc) => {
  const slot = docAtPath(base, which);
  const n = Math.max(1, [...slot.store.runs()].filter((r) => !r.deleted && r.kind === "text").reduce((s, r) => s + (r as { text: string }).text.length, 0));
  const off = at % (n + 1);
  if (kind === "insert") return { ...spliceAt(slot, off, 0, [text(pid(`op${i}`, 0), "Z")]), path: which };
  if (kind === "delete") return off < n ? { ...spliceAt(slot, off, 1, []), path: which } : null;
  return off < n ? { ...addMark(slot, off, Math.min(off + 1, n), "bold", pid(`op${i}`, 0), true), path: which } : null;
});

test("apply(invert(t)) round-trips to the exact prior doc, over random path-addressed cell edits (splice+mark, ≥2 cells, multi-op)", () => {
  fc.assert(
    fc.property(fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 1, maxLength: 4 }), fc.array(arbOp(0), { minLength: 1, maxLength: 4 }), (_seedNoise, opFactories) => {
      let d = seed();
      // Build a transaction of N path-scoped ops (skipping the factories that return null for this state).
      const ops = [];
      let probe = d;
      for (let i = 0; i < opFactories.length; i++) {
        const mk = arbOp(i);
        // arbOp returns an Arbitrary; sample one deterministically via the factory closure isn't possible here —
        // instead just use opFactories[i] which is already a concrete factory from the outer arbitrary.
        const op = opFactories[i]!(probe);
        if (op === null) continue;
        ops.push(op);
        probe = apply(probe, tx({ origin: "op", agent: "z" }, op));
      }
      if (ops.length === 0) return;
      const t = tx({ origin: "burst", agent: "z" }, ...ops);
      const before = d;
      const after = apply(before, t);
      const inv = invert(t, before);
      if (inv.barrier !== false) throw new Error("path-scoped transaction was a barrier — the lift failed");
      const restored = apply(after, inv.tx);
      if (dump(restored) !== dump(before)) {
        throw new Error(`round-trip mismatch:\n before=${dump(before)}\n after =${dump(after)}\n restor=${dump(restored)}`);
      }
    }),
    { numRuns: 1500 },
  );
});
```

Note to implementer: the `arbOp` factory/closure interplay above is illustrative — the load-bearing property is *round-trip equality of the independent `dump()` over a multi-op path-scoped transaction mixing splice and mark across two cells*. If fast-check plumbing needs adjusting to produce concrete op-factories cleanly, do so, but PRESERVE: (a) both splice and mark path-scoped ops appear, (b) ≥2 distinct cells are edited, (c) multi-op transactions occur, (d) equality is via the independent `dump()`, (e) a `{barrier:true}` result fails the test. Prove non-vacuity: temporarily break the mark branch (e.g. drop the `docAtPath` resolution) and confirm the property FAILS, then revert; record the failure message in the report.

- [ ] **Step 2: Run + prove non-vacuity**

Run: `pnpm -w exec vitest run packages/fuzz/src/path-invert-differential.test.ts`
Expected: PASS. Then do the non-vacuity check described above and revert.

- [ ] **Step 3: Commit**

```bash
git add packages/fuzz/src/path-invert-differential.test.ts
git commit -m "test(fuzz): path-scoped-op undo round-trip differential (splice+mark, ≥2 cells, multi-op) — proves the barrier-lift"
```

---

### Task 4: view-dom — render + reconcile a `"table"` island as a `ce=false` shell with `ce=true` cell hosts

**Files:**
- Modify: `packages/view-dom/src/render.ts` (`captureInline` island branch; a `tableCellKey` data attr helper)
- Modify: `packages/view-dom/src/reconcile.ts` (match/keep table shell + cell hosts reference-stable, never descend into cell interiors)
- Test: `packages/view-dom/src/render.test.ts` (append); `packages/view-dom/src/reconcile.test.ts` (append)

**Interfaces:**
- Consumes: `IslandNode` (`@zettel/projection`) — for a table, `islandType === "table"`, `grid: ProjTree[][]`, and `props` carrying `rowIds`/`colIds` (the live dimensions match `grid`'s shape). `cellKey` (`@zettel/model`) is NOT needed in render — the grid is already row-major live cells; but the cell host MUST carry a stable key identifying `(islandId, rowId, colId)` so mount can bind it. Since `IslandNode` exposes `slots` keyed by `cellKey(rowId,colId)` and `grid` is `liveRowIds × liveColIds`, derive each cell's slotId from the island's live row/col ids.
- Produces: a `"table"` island renders as
  ```
  <table data-z-island="<islandId>" contenteditable="false">
    <tr><td contenteditable="true" data-z-cell="<islandId>|<slotId>">…cell interior…</td>…</tr>…
  </table>
  ```
  where the cell interior is the cell's `ProjTree` rendered by the SAME block/inline path (`renderBlock`) as top-level content, but recorded in a **separate per-cell OffsetMap** the root does not own (Task 6 wires the binding; Task 4 may render a static interior for the unit test). The root's own OffsetMap records the table island as **one opaque position** (matching the live projection counting an island as one live offset) — it does NOT record cell interior nodes.

**Note on the grid→slotId mapping:** `IslandNode` (projection `tree.ts`) currently carries `grid` and `props` but not the per-cell `(rowId,colId)`. Add the live row/col id lists to the rendered structure so render can compute `cellKey`. Two options — pick the smaller: (a) read `props.rowIds`/`props.colIds` + the island's `deletedRows`/`deletedCols` off the `IslandNode.props` (they are forwarded verbatim by projection) and recompute live ids in render via the same `liveIds` filter; or (b) have the projection attach `liveRowIds`/`liveColIds` to the `IslandNode` for tables. Prefer (a) (no projection change); confirm `props` carries the TableProps fields by reading `packages/projection/src/segment.ts`'s island branch before implementing.

- [ ] **Step 1: Write the failing render test**

Append to `packages/view-dom/src/render.test.ts`:

```ts
import { tableIsland, cellKey } from "@zettel/model";

test("a table island renders as a ce=false <table> with ce=true cell hosts keyed by islandId|slotId", () => {
  const R = pid("r", 0), C0 = pid("c", 0), C1 = pid("c", 1), T = pid("t", 0);
  const d = doc(
    marker(pid("m", 0), "paragraph"), text(pid("m", 1), "x"),
    tableIsland(T, [R], [C0, C1], {
      [cellKey(R, C0)]: doc(marker(pid("p0", 0), "paragraph"), text(pid("p0", 1), "A")),
      [cellKey(R, C1)]: doc(marker(pid("p1", 0), "paragraph"), text(pid("p1", 1), "B")),
    }),
  );
  const { root } = render(d, project(d));
  const table = root.querySelector("table")!;
  expect(table).not.toBeNull();
  expect(table.getAttribute("contenteditable")).toBe("false");
  const cells = table.querySelectorAll("td");
  expect(cells.length).toBe(2);
  expect(cells[0]!.getAttribute("contenteditable")).toBe("true");
  expect(cells[0]!.getAttribute("data-z-cell")).toBe(`${T.agent}:${T.counter}|${cellKey(R, C0)}`);
  expect(cells[0]!.textContent).toBe("A");
  expect(cells[1]!.getAttribute("data-z-cell")).toBe(`${T.agent}:${T.counter}|${cellKey(R, C1)}`);
  expect(cells[1]!.textContent).toBe("B");
});

test("a non-table island still renders the ￼ placeholder (unchanged)", () => {
  // Build a generic (non-table) island via the existing `island(...)` fixture used elsewhere in this file.
  // Assert its rendered text is the placeholder glyph, i.e. table handling did not capture all islands.
  // (Reuse whatever generic-island fixture project.test.ts uses; assert textContent contains "￼".)
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm -w exec vitest run packages/view-dom/src/render.test.ts -t "table island"`
Expected: FAIL — the table renders as the `￼` placeholder today (no `<table>`).

- [ ] **Step 3: Implement the table render in `render.ts`**

In `captureInline`, before the generic island/inline-object placeholder branch, special-case a `"table"` `IslandNode`: build a `<table contenteditable="false" data-z-island="agent:counter">`, iterate `grid` rows and, per cell, a `<td contenteditable="true" data-z-cell="agent:counter|slotId">` whose interior is built by rendering that cell's `ProjTree` via `renderBlock` into the `<td>` (using a throwaway/dedicated OffsetMap that the ROOT map does not merge — the root records only the table as one opaque inline position). Derive `slotId` per cell from the island's live row/col ids (see the mapping note). Record the table as a single `{node: <table>, len: 1}` inline in the ROOT OffsetMap (one opaque position). Keep the `￼` placeholder for every non-table island.

Reference the exact `IslandNode`/`ProjTree` shapes in `packages/projection/src/tree.ts` and the existing `renderBlock`/`render` in `render.ts`.

- [ ] **Step 4: Run to verify render passes**

Run: `pnpm -w exec vitest run packages/view-dom/src/render.test.ts`
Expected: PASS.

- [ ] **Step 5: Write + pass the reconcile reference-stability test**

Append to `packages/view-dom/src/reconcile.test.ts` a test that: renders a doc with a paragraph + a table, captures the `<td>` cell host elements, reconciles after an edit to the OUTER paragraph (not the table), and asserts each `<td>` (and the `<table>`) is the SAME element instance (reference-stable) and its interior was not rebuilt. Implement the reconcile side so the table shell + cell hosts are matched by `data-z-island`/`data-z-cell` and preserved, and cell interiors are never touched by the root reconcile.

Run: `pnpm -w exec vitest run packages/view-dom/src/reconcile.test.ts && pnpm -w exec vitest run packages/view-dom/src`
Expected: PASS (new tests + the full existing view-dom unit suite — the placeholder path for non-table islands is unchanged, and top-level rendering is unaffected).

- [ ] **Step 6: Typecheck + commit**

```bash
pnpm -w exec tsc -b packages/view-dom
git add packages/view-dom/src/render.ts packages/view-dom/src/reconcile.ts packages/view-dom/src/render.test.ts packages/view-dom/src/reconcile.test.ts
git commit -m "feat(view-dom): render a table island as a ce=false <table> shell with ce=true reference-stable cell hosts (root never descends inside)"
```

---

### Task 5: view-dom — parameterize the input pipeline into `createBinding(host, ctx)` (behaviour-preserving for the root)

**Files:**
- Modify: `packages/view-dom/src/mount.ts` (extract the core loop; `mount` builds the root binding)
- Test: the WHOLE existing `@zettel/view-dom` unit + e2e suite is the gate (no new behaviour)

**Interfaces:**
- Produces (internal): `interface BindingCtx { hostEl: HTMLElement; getDoc(): Doc; project(doc: Doc): ProjTree; pathPrefix: Path; commit(ops: readonly Op[], meta: {...}): void; alloc: Allocator; … }` and `createBinding(ctx): { update(): void; destroy(): void; … }`. The exact shape is the implementer's to define, subject to the constraints below. `mount(rootEl, doc, opts)` constructs the ROOT binding with `pathPrefix []`, `getDoc` returning the outer doc, and `commit` applying to the outer doc + history (i.e. today's behaviour). Public `MountHandle` is unchanged.

**This is a refactor, not a behaviour change.** Extract mount's selection read/write (`readSelectionRange`, `resolveRange`, `writeCaret`, `writeSelection`, `blockKeyOf`, `onSelectionChange`), the `beforeinput` valve, `syncDom`, and the edit/undo/mark tails into a form parameterized by `(hostEl, doc-view, pathPrefix, commit)`, keeping the single doc/history/allocator owned by `mount`. The root binding must reproduce today's behaviour exactly.

- [ ] **Step 1: Establish the green baseline**

Run: `pnpm -w exec vitest run packages/view-dom/src` and `pnpm test:e2e` (kill any stale 5599 server first: `lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1`). Record the counts — this is the regression bar.

- [ ] **Step 2: Extract the binding**

Refactor per the interface above. Keep `rootEl`-specific wiring (making rootEl `contenteditable`, the MutationObserver, the public `MountHandle`) in `mount`; move the per-host loop into `createBinding`. `blockKeyOf` must walk up to the BINDING's host, not always `rootEl`. Selection resolution uses the binding's `getDoc()` + its OffsetMap. `commit` for the root applies to the outer doc + shared history exactly as today.

- [ ] **Step 3: The entire existing suite stays green**

Run: `pnpm -w exec vitest run packages/view-dom/src && pnpm -w exec tsc -b packages/view-dom`
Then e2e: `lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1; pnpm test:e2e`
Expected: EVERY test green, same counts as Step 1. No test file edited to accommodate a change (if a test needs editing, the refactor changed behaviour — fix the refactor, not the test). This is the Task's whole gate.

- [ ] **Step 4: Commit**

```bash
git add packages/view-dom/src/mount.ts
git commit -m "refactor(view-dom): extract the input pipeline into createBinding(host, ctx); root binding is behaviour-identical (pathPrefix [])"
```

---

### Task 6: view-dom — cell bindings: lift path-prefixed ops onto the outer doc

**Files:**
- Modify: `packages/view-dom/src/mount.ts` (create/update/destroy cell bindings when the projection has a table; route edits)
- Test: `packages/view-dom/src/mount.table.test.ts` (create — jsdom)

**Interfaces:**
- Consumes: `createBinding` (Task 5), the table cell hosts + `data-z-cell` keys (Task 4), `cellAt`/`cellKey`/`liveRowIds`/`liveColIds` (`@zettel/model`), `docAtPath` for the slot doc, the shared root doc/history/allocator.
- Produces: on each outer-doc change, `mount` finds table islands in the projection and ensures a cell binding per live cell — `getDoc()` returns `cellAt(island,row,col)` (via `docAtPath`), `pathPrefix = [{islandId, slotId}]`, `commit(ops)` path-prefixes each op and applies to the outer doc through the shared history/allocator, then the root re-syncs and every cell binding `update()`s. Routing: the root binding bails when the selection is inside a cell host; each cell binding acts only for its own host.

- [ ] **Step 1: Write the failing test (cell edit → path-addressed op on the outer doc)**

Create `packages/view-dom/src/mount.table.test.ts` (jsdom). Mount a doc with a 1×1 table; simulate a `beforeinput insertText "X"` with the selection inside the cell host (construct the Range against the cell's text node); assert: (a) the outer doc gained a `splice` in the cell slot (`docAtPath(handle.getDoc(), [{islandId, slotId}])` text now contains "X"); (b) the top-level offset space still counts the table as one position (a top-level caret resolve is unchanged); (c) the cell `<td>` interior re-rendered to show the new text; (d) `handle.escapes?.() ?? 0` is 0. Use the same jsdom beforeinput-dispatch technique the existing `mount.input.test.ts`/`mount.nested.test.ts` use (read them for the exact event/selection setup).

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm -w exec vitest run packages/view-dom/src/mount.table.test.ts`
Expected: FAIL — no cell bindings exist yet; the edit either does nothing or is misrouted to the root doc.

- [ ] **Step 3: Implement cell-binding lifecycle + routing**

In `mount`, after each `syncDom`, walk the projection for `"table"` islands; for each live cell, ensure a cell binding on its `<td>` host (keyed by `data-z-cell`): create on first appearance (over the current slot doc), `update()` on every outer change (hand it the fresh slot doc so it reconciles its host), `destroy()` when the host is gone. The cell binding's `commit(ops)` prefixes each op's `path` with `[{islandId, slotId}]` and applies to the outer doc via the shared `apply`/`commit(history)`/`alloc`, then triggers the root's `syncDom` (so all bindings update). Route `beforeinput`/`selectionchange`: the root ignores events whose selection is inside a cell host; each cell binding handles only its own.

- [ ] **Step 4: Run to verify it passes + per-cell incremental discipline**

Run: `pnpm -w exec vitest run packages/view-dom/src/mount.table.test.ts`
Then add (same file) a **per-cell incremental** test: two cells each with text; edit ONE cell; assert the edited cell binding's `touched` ≤ its dirty blocks and the OTHER cell's host DOM is reference-stable/untouched (the non-vacuity twin), and the caret survives the edited cell reconciling. Run it green.

Run the FULL unit suite: `pnpm -w exec vitest run packages/view-dom/src`
Expected: PASS (no regression to the flat path).

- [ ] **Step 5: Typecheck + commit**

```bash
pnpm -w exec tsc -b packages/view-dom
git add packages/view-dom/src/mount.ts packages/view-dom/src/mount.table.test.ts
git commit -m "feat(view-dom): editable cell bindings — a cell edit lifts a path-prefixed op onto the one outer doc; per-cell incremental discipline"
```

---

### Task 7: Demo page + real-Chromium e2e (undo seam, cross-boundary characterization, convergence)

**Files:**
- Modify: `packages/view-dom/src/mount.ts` (cross-host undo caret restoration — see Step 0)
- Create: `packages/view-dom/demo/table.html`, `packages/view-dom/demo/table.ts` (a SEPARATE demo page — NOT the playground — so it cannot perturb the existing playground e2e suites, per the showDeleted lesson)
- Modify: root `package.json` (`demo:build:table` esbuild script, mirroring `demo:build:playground`), and `playwright.config.ts`'s `webServer.command` to also build the table bundle
- Create: `packages/view-dom/e2e/table.e2e.ts`; extend `packages/view-dom/src/mount.table.test.ts` for the undo-caret unit gate

**Interfaces:**
- Consumes: `mount` + a seeded fixed table doc (a fixture, e.g. 2×2 with short cell text authored by distinct agents). Expose `window.__editor` (escapes/getDoc/undo) as the other demos do, plus a `__apply(remoteOpJson)` hook for the convergence test (apply a second agent's transaction), mirroring the tracer/convergence harness pattern in existing e2e files.

- [ ] **Step 0: FIX cross-host undo caret restoration (surfaced by the Task 6 review — REQUIRED before the undo-seam e2e can pass)**

The shared mount-level `undoStack`/`redoStack` store each `UndoUnit`'s `selBefore`/`selAfter` in the PUSHING binding's offset space (slot-local for a cell edit). `doUndo`/`doRedo` currently restore the selection via the ACTING binding's map (chosen by the current DOM selection), so after the first cross-host undo the offsets are interpreted against the wrong host. Model state reverts correctly (path-scoped inversion converges); only the view caret is wrong. Fix: tag each `UndoUnit` with its owning binding (e.g. the host element or a binding id / the pathPrefix), and on undo/redo route `writeSelection` to THAT binding's `writeSelection`/map (focus the owning host first if needed), not the acting binding's. Add a jsdom unit gate in `mount.table.test.ts`: type in cell A, then in the outer text, then in cell B; undo three times; assert each undo restores the caret into the correct host (cell B, then outer, then cell A) at the right offset, and `getDoc()` matches the expected intermediate doc at each step. Run: `pnpm -w exec vitest run packages/view-dom/src/mount.table.test.ts` green; then the FULL view-dom unit suite green (the flat-path single-binding undo must stay identical — a table-less doc has one binding, so the owning binding IS the root). Typecheck clean.

- [ ] **Step 1: Build the demo page**

Create `table.html` (mounts `#table-editor`, includes a minimal `<style>` for `table`/`td` borders) and `table.ts` (mounts the seeded table doc; exposes `window.__editor`). Add the `demo:build:table` script and extend the Playwright `webServer.command` to build it. Rebuild: `pnpm demo:build:table`.

- [ ] **Step 2: Undo seam e2e (pin 4)**

Create `packages/view-dom/e2e/table.e2e.ts` with a test that (in real Chromium): clicks into cell A, types; clicks a top-level text region, types; clicks cell B, types; then presses Cmd/Ctrl+Z three times and asserts the edits unwind in reverse (B, then outer, then A), each undo landing content correctly, and `window.__editor.escapes() === 0`. (Kill stale 5599 first; run with `pnpm test:e2e table`.)

- [ ] **Step 3: Cross-boundary selection characterization (pin 2)**

Add a test that starts a drag in the outer text and ends inside a cell, then RECORDS the resulting `window.getSelection()` shape (anchor/focus host, whether collapsed, rangeCount) and asserts the OBSERVED shape (documenting that the selection does not span both hosts — captured, not interpreted). Write the observed values into the assertion so a future change is caught.

- [ ] **Step 4: Convergence e2e (pin 6)**

Add a test: two agents edit DIFFERENT cells (local types in cell A; `__apply` a remote transaction editing cell B built + rebased both orders) → the doc converges to the same state regardless of order; then both edit the SAME cell (local + remote path-addressed ops into one slot doc) → converges per the slot's CRDT. Assert the final `getDoc()` (via a stable dump) is order-independent.

- [ ] **Step 5: Full e2e suite green**

Run: `lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1; pnpm test:e2e`
Expected: ALL scenarios green — the new `table.e2e.ts` plus every pre-existing suite (the table demo is a separate page, so playground suites are untouched).

- [ ] **Step 6: Commit**

```bash
git add packages/view-dom/demo/table.html packages/view-dom/demo/table.ts packages/view-dom/e2e/table.e2e.ts package.json playwright.config.ts
git commit -m "feat(view-dom): editable-tables demo page + real-Chromium e2e — undo seam, cross-boundary selection characterization, two-agent convergence"
```

---

### Task 8: Verdict

**Files:**
- Create: `docs/editable-table-cells-verdict.md`

- [ ] **Step 1: Run the whole affected suite for real numbers**

Run: `pnpm -w exec vitest run && pnpm -w exec tsc -b` then `lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1; pnpm test:e2e`. Record unit total, fuzz runs, Playwright count, tsc clean.

- [ ] **Step 2: Write `docs/editable-table-cells-verdict.md`** (house style — honest framing, precise cause attribution, real numbers). Cover: the barrier-lift (splice path-carry + mark slot-doc-along-path, the asymmetry), fuzz round-trip differential; the ce=false shell + ce=true cell hosts (impossible cross-boundary states unrepresentable by construction); the parameterized pipeline (root behaviour-identical, every existing test green); cell edits lifting path-prefixed ops onto the one outer doc (unified undo/attribution/convergence); per-cell incremental discipline; the undo seam; the cross-boundary characterization (the ground truth captured for the future cell-selection slice); two-agent convergence. Name the deferrals (cell selection → `TextSelection | CellSelection`; structural commands; Tab nav; inline islands; insertion UI), each with its cause. Note any review findings and resolutions.

- [ ] **Step 3: Commit**

```bash
git add docs/editable-table-cells-verdict.md
git commit -m "docs(editable-table-cells): verdict — nested cell bindings lift path-prefixed ops onto one doc; undo barrier lifted"
```

---

## Self-Review (completed during planning)

**Spec coverage** (against `docs/superpowers/specs/2026-07-22-editable-table-cells-design.md`):
- §A barrier-lift (splice path-carry; mark along-path; opInvertible; no applyOp/store change) → Tasks 1–2. ✓
- §A gate (fuzz differential, mark-along-a-path + multi-op + ≥2 cells) → Task 3. ✓
- §B render ce=false `<table>` + ce=true cell hosts, non-table islands unchanged, cell hosts reference-stable → Task 4. ✓
- §C parameterize (one pipeline, root pathPrefix []), root owns doc/history/allocator, cell bindings lift path-prefixed ops, selection scoped, routing → Tasks 5–6. ✓
- §D unified history (no per-cell history/allocator) → Tasks 5–6 constraints + Task 3/7 undo. ✓
- Gates: render/reconcile unit → Task 4; cell-edit round-trip + per-cell incremental → Task 6; undo seam + cross-boundary characterization + convergence e2e → Task 7. ✓
- Deferrals named → Task 8 verdict. ✓

**Placeholder scan:** model tasks carry exact code; the fuzz task and the two view-refactor tasks (5, 6) specify precise interfaces, invariants, and complete test *intent* with the load-bearing assertions named — the mount.ts refactor cannot be prescribed as verbatim final code without fabricating a rewrite of a 1554-line invariant-heavy file, so those tasks are specified by interface + gate (the whole existing suite green for Task 5; the named round-trip/incremental assertions for Task 6), which is the honest, reviewable contract. Every command has an expected result.

**Type consistency:** `Path`/`IslandStep` (`{islandId, slotId}`), `docAtPath(doc, path)`, `cellKey(rowId,colId)`, `pathPrefix`, and the `data-z-cell = "agent:counter|slotId"` key are spelled consistently across tasks. `opInvertible` signature unchanged; `invert`'s `Inverted` union unchanged. The cell host key format in render (Task 4) matches the lookup in mount (Task 6).

**Risk notes for the executor:** Task 5 is the highest-risk (touches the M3.1-hardened path); its gate is intentionally "every existing test green, no test edits." Task 4's grid→slotId mapping depends on `IslandNode.props` carrying TableProps — confirm against `segment.ts` before implementing (mapping note in Task 4). Tasks 1–3 (model) are independently landable and testable before any view work begins.
