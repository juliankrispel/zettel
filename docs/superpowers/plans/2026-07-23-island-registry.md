# defineIsland registry — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cut a three-facet `defineIsland` registry seam so core packages contain no table-specific code, with table ported as one readable reference module — behaviour byte-identical.

**Architecture:** Each core package (`model`/`projection`/`view-dom`) gains a registry keyed by `islandType` with a public `defineIsland<Layer>`/`getIsland<Layer>` pair; every `islandType === "table"` dispatch routes through it. Table's facets (ops/applyChange, project/liveSlots/corrections, render/binding) are collocated in `view-dom/src/islands/table.ts` (written as if it were already `@zettel/island-table`), registered by an explicit `registerTableIsland` call. A tests-only `@zettel/test-islands` package re-exports the registration helper + moved constructors so upstream tests avoid a direct `view-dom` import.

**Tech Stack:** TypeScript (ESM, `.js` specifiers, source-consumed via `main: src/index.ts`), pnpm workspaces, vitest, Playwright.

## Global Constraints

- **Behaviour byte-identical.** The whole `model` + `projection` + `view-dom` + `fuzz` unit suite AND the full real-Chromium e2e suite stay green after every task. The ONLY permitted test edits are: (a) **relocated-import updates** where a moved symbol's path changed, and (b) adding a `registerBuiltinIslandsForTest()` call where a core test now needs the table type registered. **No assertion may change** — a changed assertion is a behaviour regression, fix the code not the test.
- **Explicit registration (Pin 2).** No island type registers as an import side effect. `registerTableIsland(...)` is reached only via an explicit call (view-dom `mount` setup for production; `registerBuiltinIslandsForTest()` for tests).
- **Reference-module purity (Pin 1).** `view-dom/src/islands/table.ts` imports ONLY the public `defineIsland*` seam + public `@zettel/model`/`@zettel/projection`/`@zettel/view-dom` types — never a core-internal path and never a relative `../` escape out of `islands/`. (Held at END state; transitional imports during Tasks 1–2 are allowed and closed by Task 3.)
- **Seam unfrozen.** Every registry export carries an "unstable — do not consume until the figure slice freezes it" note; no README/public doc presents `defineIsland*` as stable.
- **Unknown-island fallback.** An island whose type is unregistered degrades exactly as a non-table island does today (projection skips it / render emits the `￼` placeholder / a structural `op:"island"` on it is a no-op) — never a crash.
- **Import specifiers end in `.js`.** Run tests with `pnpm -w exec vitest run <path>`; typecheck the workspace with `pnpm -w exec tsc -b`; e2e with `pnpm test:e2e` (kill a stale 5599 server first: `lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1`).

---

### Task 1: Model facet — registry + `@zettel/test-islands` + move the structural ops behind the seam

**Files:**
- Create: `packages/model/src/island-registry.ts`; `packages/view-dom/src/islands/table.ts`; `packages/test-islands/` (package.json + `src/index.ts`)
- Modify: `packages/model/src/ops.ts` (dispatch `op:"island"`), `packages/model/src/islands.ts` (remove moved symbols), `packages/model/src/index.ts` (export the registry), and importers of moved symbols
- Test: existing suites (behaviour gate) + a new unknown-island-apply unit test

**Interfaces:**
- Produces:
  ```ts
  // model/src/island-registry.ts — UNSTABLE until the figure slice.
  export interface IslandModelFacet {
    readonly applyChange: (island: IslandRun, change: unknown) => IslandRun;
    readonly fieldTouches: Readonly<Record<string, readonly string[]>>; // op-kind -> props fields it writes (legibility + fuzz metadata)
  }
  const models = new Map<string, IslandModelFacet>();
  export const defineIslandModel = (type: string, facet: IslandModelFacet): void => { models.set(type, facet); };
  export const getIslandModel = (type: string): IslandModelFacet | undefined => models.get(type);
  ```
  - `registerTableIsland(...)` (in `islands/table.ts`) — registers the MODEL facet (extended in Tasks 2–3). `registerBuiltinIslandsForTest()` (in `@zettel/test-islands`) invokes it.
- Moves OUT of `model/islands.ts` INTO `islands/table.ts`: `applyTableChange` (+ its `insertOrdered`/`addDead`/`liveIds`/`hasId` helpers), `TableChange`, `TableProps`, `tableIsland`, and the structural op builders `addRow`/`addColumn`/`removeRow`/`removeColumn`. STAYS in `model/islands.ts` this task (still used by projection/view): `cellKey`, `liveRowIds`, `liveColIds`, `cellAt`, `tableCells`, and the shared `IslandStep`/`Path`/`docAtPath`.

- [ ] **Step 1: Create the `@zettel/test-islands` package**

`packages/test-islands/package.json`:
```json
{
  "name": "@zettel/test-islands",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "dependencies": { "@zettel/view-dom": "workspace:*" }
}
```
`packages/test-islands/tsconfig.json`: `{ "extends": "../../tsconfig.base.json", "compilerOptions": { "outDir": "dist", "rootDir": "src", "types": [] }, "include": ["src"] }`. Add `{ "path": "packages/test-islands" }` to the root `tsconfig.json` `references`. `packages/test-islands/src/index.ts`:
```ts
// Tests-only. Re-exports the table reference module's registration + constructors so
// UPSTREAM core tests (model/projection) don't import @zettel/view-dom directly. The
// model→test-islands→view-dom→model cycle is a DEV/TEST-graph cycle only (core prod
// deps stay acyclic; resolution is source-based via main:src) — pnpm + tsc tolerate it.
export { registerTableIsland as registerBuiltinIslandsForTest } from "@zettel/view-dom";
export { tableIsland, cellKey, addRow, addColumn, removeRow, removeColumn, type TableChange, type TableProps } from "@zettel/view-dom";
```
Add `"@zettel/test-islands": "workspace:*"` to the `devDependencies` of `packages/model/package.json`, `packages/projection/package.json`, `packages/view-dom/package.json`, `packages/fuzz/package.json`. Run `pnpm install`.

- [ ] **Step 2: Verify the dev-cycle is tolerated BEFORE building on it**

Run: `pnpm -w exec tsc -b` and `pnpm -w exec vitest run packages/model/src` (with a throwaway model test that imports `{ tableIsland } from "@zettel/test-islands"`).
Expected: both succeed. If `tsc -b` errors on a project-reference cycle, fall back to the spec's sanctioned relative-test-import approach (import the reference module via a relative path in test files only) and note it in the report. Remove the throwaway test.

- [ ] **Step 3: Create the model registry + the reference module's model facet**

Write `packages/model/src/island-registry.ts` per the interface above; export it from `model/src/index.ts` with a leading `// UNSTABLE: the defineIsland* seam is not frozen until the figure slice — do not consume externally.` comment. Create `packages/view-dom/src/islands/table.ts` with the moved `applyTableChange`/`TableChange`/`TableProps`/`tableIsland`/`addRow`… code and:
```ts
export const registerTableIsland = (): void => {
  defineIslandModel("table", {
    applyChange: (island, change) => applyTableChange(island as IslandRun, change as TableChange),
    fieldTouches: { addRow: ["rowIds"], addColumn: ["colIds"], removeRow: ["deletedRows"], removeColumn: ["deletedCols"] },
  });
  // projection + view facets appended in Tasks 2–3.
};
```
Each structural op builder gets a one-line comment naming the `props` field it touches (why concurrent edits converge). Delete the moved symbols from `model/islands.ts`.

- [ ] **Step 4: Dispatch `op:"island"` apply through the registry (`ops.ts`)**

Replace the `applyTableChange(runs[idx] …)` call with:
```ts
  if (op.op === "island") {
    const runs = [...doc.store.runs()];
    const idx = runs.findIndex((r) => r.kind === "island" && pidEquals(r.id, op.islandId));
    if (idx < 0) return doc;
    const facet = getIslandModel((runs[idx] as IslandRun).islandType);
    if (!facet) return doc; // unregistered island type: structural op is a no-op (fallback)
    const updatedIsland = facet.applyChange(runs[idx] as IslandRun, op.change);
    return { store: doc.store.replaceRun(op.islandId, updatedIsland), markOps: doc.markOps };
  }
```
Remove the now-unused `applyTableChange` import from `ops.ts`.

- [ ] **Step 5: Wire registration + update importers**

In `view-dom`'s public entry / `mount` setup, call `registerTableIsland()` once (idempotent — `defineIsland*` is a map set) so a `mount` consumer gets tables. Update every importer of a moved symbol (`model` tests, `@zettel/fuzz`, `view-dom` `mount`/demo, `editor` if any) to import from `@zettel/test-islands` (tests/fuzz) or `@zettel/view-dom`'s `registerTableIsland` (production). Add `registerBuiltinIslandsForTest()` in the setup of core tests that build table docs.

- [ ] **Step 6: Add the unknown-island-apply fallback test**

A unit test (in `@zettel/model`, no registration) applying an `op:"island"` to a doc whose island has an unregistered `islandType` returns the doc unchanged (no throw).

- [ ] **Step 7: Green + typecheck + commit**

Run: `pnpm -w exec vitest run packages/model/src packages/fuzz/src packages/view-dom/src` and `pnpm -w exec tsc -b`.
Expected: all green (only relocated-import + registration edits); tsc clean.
```bash
git add -A && git commit -m "refactor(island-registry): model facet — defineIslandModel seam, op:island dispatch, table structural ops moved to the reference module; @zettel/test-islands breaks the dev cycle"
```

---

### Task 2: Projection facet — `project`/`liveSlots`/`corrections` behind the seam

**Files:**
- Create: `packages/projection/src/island-registry.ts`
- Modify: `packages/projection/src/segment.ts` + `projector.ts` (grid dispatch), `packages/projection/src/repairs.ts` (`liveSlots` dispatch), `packages/projection/src/index.ts` (export registry), `packages/view-dom/src/islands/table.ts` (add projection facet)

**Interfaces:**
- Produces:
  ```ts
  // projection/src/island-registry.ts — UNSTABLE until the figure slice.
  export interface IslandProjectionFacet {
    readonly project: (island: IslandRun, projectSlot: (d: Doc) => ProjTree) => IslandNode; // build the projected node (grid for table)
    readonly liveSlots: (island: IslandRun) => { slotId: string; slotDoc: Doc }[];           // for corrections recursion
    readonly corrections: (island: IslandRun) => Repair[];                                    // table: [] today (spans later)
  }
  export const defineIslandProjection / getIslandProjection // mirror the model registry
  ```
  `project` receives a `projectSlot` callback (the layer's own `project`/`projectPure`) so the facet stays free of a hard `@zettel/projection` internal import — it builds the grid by calling `projectSlot` per cell.

- [ ] **Step 1: Create the projection registry** (mirror Task 1's model registry; export with the unstable note).

- [ ] **Step 2: Add the projection facet to `islands/table.ts`**

Move the table grid-build logic (currently the `islandType === "table"` branch in `segment.ts`: `rowIds = liveRowIds(r), colIds = liveColIds(r)`, `grid = rowIds.map(rowId => colIds.map(colId => projectSlot(r.slots[cellKey(rowId,colId)] ?? emptyDoc)))`) into `project`; move `repairs.ts`'s table branch of `liveSlots` into `liveSlots`; `corrections: () => []` (with the comment: *the merged-cells cases live here when spans land; correction policy is versioned format semantics*). Extend `registerTableIsland` to `defineIslandProjection("table", …)`. (This facet still imports `cellKey`/`liveRowIds`/`liveColIds` from `@zettel/model` — transitional; closed in Task 3.)

- [ ] **Step 3: Dispatch in `segment.ts`, `projector.ts`, `repairs.ts`**

Replace each `if (r.islandType === "table") { …grid… }` with `const facet = getIslandProjection(r.islandType); node = facet ? facet.project(r, project /* or projectPure */) : <the generic non-grid island node>;`. Replace `repairs.ts`'s `liveSlots` table branch with `getIslandProjection(r.islandType)?.liveSlots(r) ?? Object.entries(r.slots).map(…)`. The non-table (unregistered) path must stay byte-identical to today (the generic `{ …slots }` island node; no grid).

- [ ] **Step 4: Register in the test helper + green + commit**

Ensure `registerBuiltinIslandsForTest()` now also covers the projection facet (it calls `registerTableIsland`, which registers all facets defined so far). Run `pnpm -w exec vitest run packages/projection/src packages/view-dom/src packages/fuzz/src` + `tsc -b`; all green.
```bash
git add -A && git commit -m "refactor(island-registry): projection facet — grid project/liveSlots/corrections behind defineIslandProjection; segment/projector/repairs dispatch"
```

---

### Task 3: View facet — render + facet-owned host discovery; move the remaining helpers; core goes table-free

**Files:**
- Create: `packages/view-dom/src/island-registry.ts`
- Modify: `packages/view-dom/src/render.ts` (table render dispatch), `packages/view-dom/src/mount.ts` (cell lifecycle via the binding facet — NO `data-z-cell` in core), `packages/view-dom/src/index.ts`, `packages/view-dom/src/islands/table.ts` (add view facet; absorb the remaining moved helpers), `packages/model/src/islands.ts` (remove `cellKey`/`liveRowIds`/`liveColIds`/`cellAt`/`tableCells`), and remaining importers

**Interfaces:**
- Produces:
  ```ts
  // view-dom/src/island-registry.ts — UNSTABLE until the figure slice.
  export interface IslandViewFacet {
    readonly render: (node: IslandNode, ctx: IslandRenderCtx) => HTMLElement; // the DOM shell; emits its own host attrs
    readonly binding?: {
      // Host discovery is a FACET, not a core convention: the facet knows its own host
      // attribute (table: data-z-cell) and how to turn a host into a slot Path. Core mount
      // only ever asks the facet — it never queries data-z-cell.
      readonly enumerateHosts: (islandEl: HTMLElement, islandId: PositionId) => { host: HTMLElement; slotPath: Path }[];
    };
  }
  export const defineIslandView / getIslandView // mirror the others
  ```

- [ ] **Step 1: Create the view registry** (mirror; unstable note).

- [ ] **Step 2: Move the table render + binding into `islands/table.ts`**

Move `render.ts`'s `islandType === "table"` DOM build (the `<table data-z-island ce=false>` + `<td data-z-cell ce=true>` shell, emitting `data-z-cell` HERE) into the view facet's `render`. Move `mount.ts`'s cell-host discovery (`rootEl.querySelectorAll("[data-z-cell]")` + `parseCellKey` → slotPath) into `binding.enumerateHosts` (it owns the `data-z-cell` selector + the `agent:counter|slotId` parse). Move the remaining table helpers (`cellKey`/`liveRowIds`/`liveColIds`/`cellAt`/`tableCells`) from `model/islands.ts` into `islands/table.ts`. Extend `registerTableIsland` to `defineIslandView("table", …)`.

- [ ] **Step 3: Dispatch in `render.ts` and `mount.ts`**

`render.ts`: replace the table branch with `const facet = getIslandView(node.islandType); return facet ? facet.render(node, ctx) : <the ￼ placeholder>`. `mount.ts`: the cell-binding lifecycle (`ensureCells`/`refreshCellLayer`) enumerates hosts via `getIslandView(islandType)?.binding?.enumerateHosts(islandEl, islandId)` — core `mount` contains NO `data-z-cell` string and no `cellKey`/`docAtPath`-of-cell logic beyond the generic `slotPath` the facet returns. Everything else in the cell-binding machinery (createBinding over the host + slotPath, the shared doc/history) stays.

- [ ] **Step 4: Update remaining importers; close Pin 1**

Update every remaining importer of a moved helper (`@zettel/fuzz` `cellKey`/`liveRowIds`/`tableIsland`; the `view-dom/demo/table.ts` demo; any test) to `@zettel/test-islands` (tests/fuzz) or the reference module's public exports (demo). `islands/table.ts` now imports ONLY the public `defineIsland*` seam + public types.

- [ ] **Step 5: Green + e2e + grep gates + commit**

Run the full unit suite (`pnpm -w exec vitest run`), `tsc -b`, and the full e2e (`lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1; pnpm test:e2e`) — all green.
Then the **core-is-table-free** grep gate (must print nothing):
```bash
rg -n '"table"|islandType *=== *"table"|data-z-cell|\b(cellKey|liveRowIds|liveColIds|tableIsland|applyTableChange|TableChange|TableProps)\b' \
  packages/model/src packages/projection/src packages/view-dom/src \
  --glob '!**/islands/**' --glob '!**/*.test.ts'
```
And the **reference-module purity** grep (must print nothing — no core-internal or relative escape):
```bash
rg -n 'from "\.\./|/src/(?!index)|internal' packages/view-dom/src/islands/table.ts
```
```bash
git add -A && git commit -m "refactor(island-registry): view facet — render + facet-owned host discovery (no data-z-cell in core); remaining table helpers moved; core is table-free"
```

---

### Task 4: Figure paper-check + gates-as-checks + unfrozen notes

**Files:**
- Create: `packages/view-dom/src/islands/figure.papertest.ts`; `scripts/island-gates.sh` (or a vitest test wrapping the greps)
- Modify: registry exports (confirm unstable notes)

- [ ] **Step 1: Write the compile-only figure paper-check**

`figure.papertest.ts` registers a HYPOTHETICAL `figure` island (ADR 004 paper design) — a `media` slot + an editable `caption` slot, NO structural ops, NO grid — via `defineIslandModel/Projection/View("figure", …)`. It is **typechecked, never run**. It must exercise the two table-shape risks: `project` returns a NON-grid `IslandNode` (media + caption slots, no `grid`), and `binding.enumerateHosts` returns a generic `{host, slotPath}` for the caption slot (slot-host-generic, not cell-flavoured). Add a top-of-file comment: *compile-only; proves the seam is not table-shaped; never imported by runtime code.* Ensure it's inside `view-dom`'s `tsc` include so `tsc -b` typechecks it, but excluded from vitest (name `.papertest.ts`, add to vitest exclude).

- [ ] **Step 2: Run it through the typechecker**

Run: `pnpm -w exec tsc -b`.
Expected: clean — `figure.papertest.ts` compiles. If it does NOT (e.g. `project`'s return type is a closed grid-only union, or `binding` is cell-typed), the seam is table-shaped: widen the facet types (in Tasks 1–3's registry interfaces) until figure compiles, re-run the whole suite green, and note the widening in the report. This is the slice's core insurance — do not weaken figure to fit a narrow seam.

- [ ] **Step 3: Gates as a runnable check**

Create `scripts/island-gates.sh` running: the core-is-table-free grep, the reference-purity grep (both from Task 3), and a check that no registry export is registered as an import side effect (grep the reference module has no top-level `registerTableIsland()` call — only a function definition). Each grep must be empty ⇒ exit 0. Confirm every registry export (`defineIslandModel/Projection/View`) carries the "unstable until the figure slice" note.

Run: `bash scripts/island-gates.sh` → exit 0.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "test(island-registry): figure compile-only paper-check (seam is not table-shaped) + island-gates.sh (core-table-free, reference purity, explicit registration)"
```

---

### Task 5: Verdict — with the legibility read-through

**Files:**
- Create: `docs/island-registry-verdict.md`

- [ ] **Step 1: Run the whole suite for real numbers**

`pnpm -w exec vitest run && pnpm -w exec tsc -b && bash scripts/island-gates.sh` then `lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1; pnpm test:e2e`. Record unit total, e2e count, tsc clean, gates pass.

- [ ] **Step 2: Write `docs/island-registry-verdict.md`** (house style, real numbers). Cover: the three-facet seam (model/projection/view registries + dispatch); table as the single readable reference module (the moves; behaviour byte-identical, only relocated-import edits); the `@zettel/test-islands` dev-cycle resolution; the figure paper-check compiling (seam not table-shaped) with any widening it forced; facet-owned host discovery (no `data-z-cell` in core); the grep gates (core table-free, reference purity, explicit registration, seam-unfrozen); the unknown-island fallback. **Include the legibility read-through:** read `islands/table.ts` top to bottom and state, honestly, whether a userland dev could understand the whole extension — its ops (with field-touch comments showing *why* it converges), projection, render, binding — without reading core. Name the scheduled follow-ups and the one carried debt (`data-z-cell` → `data-z-slot` rename) assigned to the figure slice.

- [ ] **Step 3: Commit**

```bash
git add docs/island-registry-verdict.md && git commit -m "docs(island-registry): verdict — table is a readable reference module behind a three-facet defineIsland seam; core table-free; behaviour-identical"
```

---

## Self-Review (completed during planning)

**Spec coverage** (against `docs/superpowers/specs/2026-07-23-island-registry-design.md`):
- Three per-layer registries + dispatch → Tasks 1 (model), 2 (projection), 3 (view). ✓
- Reference module `islands/table.ts` collocated + `registerTableIsland` explicit call → Tasks 1–3 (built up), purity closed in Task 3. ✓
- `@zettel/test-islands` dev-cycle resolution (emit-less, dev-dep) → Task 1 Steps 1–2 (with the relative-import fallback named). ✓
- Facet-owned host discovery, no `data-z-cell` in core (review #2) → Task 3 Steps 2–3 + the grep gate. ✓
- Figure compile-only paper-check (review #1) → Task 4 Steps 1–2. ✓
- Seam-unfrozen notes (review #a) → registry exports (Tasks 1–3) + Task 4 Step 3. ✓
- Pin-1 purity grep incl. relative `../` escapes (review #b) → Task 3 Step 5. ✓
- Corrections-as-versioned-format-semantics doctrine → Task 2 Step 2 comment. ✓
- Unknown-island fallback → Task 1 Step 6 (apply), Tasks 2–3 dispatch (project/render), a unit test. ✓
- Behaviour-identity gate (only relocated-import + registration edits) → every task's green gate. ✓
- Legibility read-through → Task 5 Step 2. ✓

**Placeholder scan:** registry interfaces + grep gates + package.json + the `op:"island"` dispatch are given as complete code; the multi-file *moves* + the `segment`/`projector`/`render`/`mount` dispatch rewrites are specified by exact source-site + move-list + the resulting dispatch shape + the behaviour-identity/grep gates — a 1500-line `mount.ts` and cross-file symbol moves cannot honestly be prescribed as verbatim final code, so those tasks are specified by site + interface + gate, which is the reviewable contract (same posture as the createBinding refactor).

**Type consistency:** `defineIslandModel/Projection/View` + `getIsland<Layer>` + `IslandModelFacet`/`IslandProjectionFacet`/`IslandViewFacet` spelled consistently; `registerTableIsland` (no-arg, registers all facets defined so far) and `registerBuiltinIslandsForTest` (re-export) consistent across tasks; the move-lists partition cleanly (Task 1: applyTableChange/builders/tableIsland/TableChange/TableProps; Task 3: cellKey/liveRowIds/liveColIds/cellAt/tableCells) with no symbol moved twice; `data-z-cell` emitted by the render facet and queried by the binding facet, both in the reference module.

**Risk notes:** Tasks 1 and 3 are the heaviest (new package + moves + dispatch; view + mount host-discovery + final moves). Task 1 Step 2 verifies the dev-cycle is tolerated BEFORE building on it (the spec's named failure mode). Task 4's figure paper-check may force widening the Task 1–3 facet types — that's the point; budget for a re-green.
