# Islands Step 1: Island Views Passed In — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An island's view is an object passed to `mount`, `render`, `renderInert`, `reconcile` and `createEditor`; it declares an editable region with one call, `ctx.slot(key, element)`; the global view registry and every `enumerateHosts` are gone.

**Architecture:** The renderer takes a `views` map and looks the island's type up in it. While drawing one island it hands the view a context bound to that island, whose `slot` call marks an element editable and records it against the island's element. After each reconcile the mount binds the recorded regions of top-level islands, where today it asks each view to find them again in the DOM. The model and projection facets and their registries are not touched; step 2 removes them.

**Tech Stack:** TypeScript monorepo under `packages/`, vitest (jsdom), `tsc -b`.

**Spec:** `docs/superpowers/specs/2026-11-28-islands-as-data-design.md`: section "Views", and under "Steps" the list "Step 1 corrected against the code", which wins where the two disagree. Inventory with every file and line, taken at `2f36e4d`: `/private/tmp/claude-501/-Users-juliankrispel-projects-zettel/7058a50a-248a-4bfc-be64-75f5fd8c1cd5/scratchpad/step1-inventory.md`. Line numbers drift as tasks land; find each site by its symbol.

## Global Constraints

- Branch: `islands-step-1`, created from `main` at `2f36e4d`. Never commit on `main`. Never push.
- Never run any `pnpm` command.
- Shell: one plain command per call. No `cd` prefix, no `;`, `&&` or pipes, no `node -e`. Use the Grep and Read tools for searching and reading.
- No scripted edits over source (no `sed`, `perl`, codemods). Every change is an Edit or Write call.
- Stage by explicit path. Never `git add -A`, `git add .` or `git add -u`. Before every commit run `git diff --cached --stat` and check it lists only this task's files. Leave the untracked `.claude/` directory alone.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Typecheck: `node scripts/typecheck-all.mjs` must print `typecheck-all: clean`. It covers `src` only; `packages/view-dom/demo/*.ts` and `e2e` are not typechecked and the Playwright suites are not run. Edits there are made by reading, and the report says so.
- Suite: `node scripts/with-fresh-tmpdir.mjs npx vitest run`. One file: the same command followed by the path. Baseline on `main`: 249 files, 1899 passed, 6 skipped, 0 failed.
- Every task ends with typecheck clean and the suite at 0 failed. The report states the new totals and derives the change from the baseline by naming each added, deleted or rewritten test. A file that reports `(0 test)` is a failure.
- Do not touch: `defineIslandModel`, `defineIslandProjection` and their registries; `op: "island"`, `IslandChange`; the rule for reusing an island's element (canonical JSON of `props`, `islandPropsSeen` in `render.ts`); which islands get bound regions (top-level only); the value of `data-z-slot` (island id, `|`, slot key) and of `data-z-island`.
- What the user sees and can do in a table cell or a figure caption does not change.
- Delete what a change makes dead in the same task: unused imports, comments that describe removed code, tests whose subject is gone. No "removed" notes.

## Interfaces (the whole public shape of this step)

```ts
// packages/view-dom/src/islands/island-view.ts  (subpath "@zettel/view-dom/island-view")
export interface IslandRenderCtx {
  readonly zid: (id: PositionId) => string;
  readonly renderBlock: (b: ChildNode, map: OffsetMap) => HTMLElement;
  readonly newOffsetMap: () => OffsetMap;
  /** Declares `el` the editable region of this island's slot `key`. */
  readonly slot: (key: string, el: HTMLElement) => void;
}
export interface IslandView {
  readonly render: (node: IslandNode, ctx: IslandRenderCtx) => HTMLElement;
}
export type IslandViews = Readonly<Record<string, IslandView>>;
```

- `ctx.slot(key, el)` sets `el.contentEditable = "true"`, sets `data-z-slot` to `` `${zid(islandId)}|${key}` ``, and records `{ slotId: key, host: el }` against the island element the view returns. It does not paint; the view paints with `ctx.renderBlock` as today.
- After `view.render` returns, core sets `data-z-island` to `zid(islandId)` on the returned element.
- `mount(rootEl, doc, { views })`, `createEditor({ views })`, and a trailing options argument `{ views }` on `render`, `renderInert` and `reconcile`. Omitted `views` means no island has a view.
- Island packages export `tableView`, `figureView`, `fileView`. `registerTableIsland`, `registerFigureIsland`, `registerFileIsland` register the model and projection facets only.
- `@zettel/test-islands` exports `builtinViewsForTest: IslandViews` (`table`, `figure`, `file`, keyed by each package's type name).

## Review Focus

1. **An island silently drawn as the placeholder.** With no registry, any `mount`/`render`/`reconcile` call not handed `views` draws every island as `￼` and throws nothing. A test whose assertion is about something else then passes without its subject. Task 3 repeats a run with the fallback made to throw and compares the failing names to the baseline of five.
2. **A reused element.** Typing in a cell reuses the table's element, so `render` and `ctx.slot` do not run again. The regions recorded at the first render must still be bound after the second and third commit. Task 2 tests it.
3. **A nested island redrawn by its cell.** A figure inside a table cell is redrawn by the cell's own reconcile when its `props` change. That redraw must find the figure's view and must not try to bind the caption. Task 2 tests it.
4. **A rebuilt element.** Adding a row rebuilds the table. Every cell must be bound to its new element and no binding may stay on a detached one. `mount.table.test.ts` covers it and must stay green unedited apart from passing `views`.
5. **A view that calls `ctx.slot` twice with one key, or with an element outside the element it returns.** The second call for a key replaces the first. An element not inside the returned element is ignored when binding (the mount already drops a host that is not in the root). Task 2 tests both.

---

### Task 1: `views` reaches the renderer; views are exported

**Files:**
- Modify: `packages/view-dom/src/islands/island-registry.ts` (add `IslandViews`), `packages/view-dom/src/render.ts`, `packages/view-dom/src/reconcile.ts`, `packages/view-dom/src/mount.ts`, `packages/view-dom/src/index.ts`, `packages/editor/src/editor.ts`, `packages/island-table/src/index.ts`, `packages/island-figure/src/index.ts`, `packages/island-figure/src/file.ts`, `packages/test-islands/src/index.ts`
- Create: `packages/view-dom/src/views-option.test.ts`

**Interfaces:**
- Produces: `IslandViews`; the `views` option on `mount`, `createEditor`, `render`, `renderInert`, `reconcile`; exports `tableView`, `figureView`, `fileView`, `builtinViewsForTest`. In this task the lookup is `views?.[type] ?? getIslandView(type)`, so every existing caller keeps working.

- [ ] **Step 1: Write the failing tests** in `views-option.test.ts`, using an island type no package registers (`"x-note"`, built with `island(...)` from `@zettel/model`'s fixtures, no slots) and a view `{ render: () => document.createElement("aside") }`:
  - `render(doc, tree, { views })` draws an `<aside>` and that element carries `data-z-island` equal to the island's id as `peer:counter`, though the view did not set it;
  - the same through `reconcile` on an empty root, and through `mount(root, doc, { views })`;
  - `renderInert(doc, tree, { views })` draws it;
  - without `views`, each draws no `<aside>`.
  Run the file. Expected: the `views` cases fail (the option does not exist).
- [ ] **Step 2:** Add `IslandViews` to `island-registry.ts`. Thread `views` from the four entry points to `captureInline`. Before adding a parameter, check the `doc` parameter that already runs down the same chain and arrives in `captureInline` as the unused `_doc`: if no function on the chain reads it, replace it with `views` instead of adding one, and say so in the report. The context's `renderBlock` must pass `views` on, so an island nested in a slot is drawn by the same map. In `captureInline` look up `views?.[inl.islandType] ?? getIslandView(inl.islandType)` and set `data-z-island` on the element `render` returns.
- [ ] **Step 3:** In `mount`, accept `views` and pass it to both `reconcile` calls of every binding (root and cell). In `createEditor`, accept `views` and pass `{ ...builtIn, ...opts.views }` to `mount`, where `builtIn` is the three shipped views unless `registerBuiltinIslands` is `false`.
- [ ] **Step 4:** Export `tableView`, `figureView`, `fileView` as the objects each package passes to `defineIslandView` today (the `defineIslandView` calls stay until Task 3). Remove each view's own `data-z-island` write. Export `builtinViewsForTest` from `@zettel/test-islands`.
- [ ] **Step 5:** Run `views-option.test.ts`. Expected: pass. Typecheck and suite. Expected: 250 files, 1899 plus the new tests, 0 failed. Commit: `Island views can be passed to mount, render and reconcile`.

### Task 2: `ctx.slot` replaces `enumerateHosts`; the host-gone guard goes

**Files:**
- Modify: `packages/view-dom/src/islands/island-registry.ts`, `packages/view-dom/src/render.ts`, `packages/view-dom/src/mount.ts`, `packages/island-table/src/index.ts`, `packages/island-figure/src/index.ts`, `packages/island-figure/src/file.ts`, `packages/view-dom/src/render.test.ts`, `packages/view-dom/src/islands-integration.test.ts`, `packages/island-table/src/spans.test.ts`, `packages/view-dom/src/mount.host-gone.test.ts`
- Create: `packages/view-dom/src/ctx-slot.test.ts`

**Interfaces:**
- Consumes: Task 1's `views` threading.
- Produces: `IslandRenderCtx.slot`; `islandRegions(el: HTMLElement): readonly { slotId: string; host: HTMLElement }[]` exported from `render.ts` for the mount (empty for an element with none); `IslandView` with no `binding` member.

- [ ] **Step 1: Write the failing tests** in `ctx-slot.test.ts`. The view under test is for a type registered nowhere as a view; register a model and projection for it only if the mount cannot otherwise resolve its slot (the probe island's facets in `@zettel/test-islands` are available: `PROBE_TYPE`, `probeIsland(id, body)` with one slot `body`). The view: an `<aside>` holding a `<div>`, painted from `node.slots.body` with `ctx.renderBlock`, and `ctx.slot("body", div)`.
  - **Declared region.** After `render(doc, tree, { views })` the `<div>` has `contenteditable="true"` and `data-z-slot` equal to `` `${peer}:${counter}|body` ``.
  - **Bound region.** After `mount(root, doc, { views })`, `handle.debugCell(key)` for that key is defined, and a `dispatch` through the cell (as `mount.table.test.ts` types into a cell) produces a committed op whose `path` is `[{ islandId, slotId: "body" }]` and whose text appears in the `<div>`.
  - **Reused element (Review Focus 2).** Three such commits in a row: the `<aside>` is the same element each time and the third text appears.
  - **Nested (Review Focus 3).** A figure inside a table cell, mounted with `builtinViewsForTest`; apply an external `setWidth` change addressed to the nested figure by path. Expected: no throw, the figure's element is redrawn with the new width, and `debugCell` for the nested caption's key is undefined.
  - **Twice and outside (Review Focus 5).** A view calling `ctx.slot("body", a)` then `ctx.slot("body", b)` binds `b`; a view calling `ctx.slot` with an element it never attaches gets no binding and no throw.
  Run the file. Expected: fail (`ctx.slot` is not a function).
- [ ] **Step 2:** Add `slot` to `IslandRenderCtx`. In `render.ts` replace the module constant `islandRenderCtx` with a function that builds the context for one island id and one region list; keep region lists in a `WeakMap` keyed by the island element, set next to `islandPropsSeen` after `render` returns; export `islandRegions`.
- [ ] **Step 3:** In `mount.ts` replace `enumerateHostBindings` with a walk of `topLevelIslands()` that finds each island's element as today and reads `islandRegions(el)`, with `prefix = [{ islandId: run.id, slotId }]`. `ensureCells` is otherwise unchanged.
- [ ] **Step 4:** Delete `hostDocOr`, its comment, and its use in `getDoc` and `ensureEditableSlot` (both call `docAtPath` directly); remove imports this leaves unused. In `mount.host-gone.test.ts` delete the test double and the two tests that use it ("a nested island removed by its parent's island change…", "the same host-gone read is ANNOUNCED through onSkip…"); keep the file's first test.
- [ ] **Step 5:** Convert the three views: each editable region becomes `ctx.slot(key, el)` in place of setting `contenteditable` and `data-z-slot` by hand (table: plain cells and each merged inner `<div>`, key = the slot id it uses today; figure: `"caption"`; file card: none). The figure's `media` stays painted read-only with `ctx.renderBlock`. Delete `enumerateTableHosts`, `enumerateFigureHosts`, the file card's `binding`, and `binding` from the view type.
- [ ] **Step 6:** The three tests whose subject is `enumerateHosts` (`render.test.ts` "enumerateHosts cross-capture filter…", `islands-integration.test.ts` "nested figure-in-a-cell: table's enumerateHosts filters out the nested figcaption…", `spans.test.ts` "enumerateHosts: a merged cell keeps every source document independently editable"): rewrite each to assert the same fact through `islandRegions` on the rendered element (which regions the table's element declares, and that a nested figure's caption is not among them); if a rewritten test would repeat one in `ctx-slot.test.ts`, delete it and name it. The neighbouring test "CHARACTERIZATION: mount binds the table's own cell but NOT the nested figure's caption" must stay green unedited.
- [ ] **Step 7:** Search `packages/` (no `node_modules`, `dist`, `*.bundle.js`) for `enumerateHosts`, `hostDocOr` and `\.binding\b` on a view. Expected: zero hits.
- [ ] **Step 8:** Run `ctx-slot.test.ts`, `mount.table.test.ts`, `figure.test.ts`, `islands-integration.test.ts`. Expected: pass. Typecheck and suite, 0 failed; the report derives the totals by test name. Commit: `ctx.slot declares an island's editable regions; enumerateHosts and the host-gone guard removed`.

### Task 3: The registry goes; every caller passes `views`

**Files:**
- Rename: `packages/view-dom/src/islands/island-registry.ts` → `island-view.ts` (types only)
- Modify: `packages/view-dom/package.json` (subpath `./island-view`), `packages/view-dom/src/render.ts`, `packages/view-dom/src/index.ts`, `packages/view-dom/src/mount.ts` (comments), the three island packages, `packages/test-islands/src/index.ts`, `packages/editor/src/editor.ts` (comment), `scripts/island-gates.sh` (prose), `packages/view-dom/demo/figure.ts`, `table.ts`, `spans.ts`, and the test files in inventory section 10 that register views as setup (17 under `packages/view-dom/src`, `packages/island-table/src/spans.test.ts`, `packages/editor/src/editor.islands.test.ts`, `packages/editor/src/block-insertion.engine.test.ts`)

- [ ] **Step 1:** Delete `defineIslandView`, `getIslandView` and the `Map`; the renderer looks up `views?.[type]` only. Remove the `defineIslandView` call from each `register*Island`. Rename the file and the subpath export; fix every import.
- [ ] **Step 2:** Run the suite. Expected: failures in the files that drew a table or figure through the registry. In each, pass `views` (`builtinViewsForTest`, or the one view the test needs) to every `mount`, `render`, `renderInert` and `reconcile` call that draws an island, one Edit per call. Do not add `views` to a call in a test that relies on a type having no view (inventory section 12).
- [ ] **Step 3:** `editor.islands.test.ts` PIN B ("registerTableIsland() is idempotent…"): if its subject was view registration, delete it and name it; if it asserts model registration, keep it.
- [ ] **Step 4:** Demos: pass `views` to each `mount` in `figure.ts`, `table.ts`, `spans.ts`. Not typechecked, not run; say so.
- [ ] **Step 5: The placeholder run (Review Focus 1).** Temporarily add, in `captureInline` right after the `if (view) { … }` block for an island, `throw new Error("PROBE-NOVIEW " + inl.islandType)`. Run the suite. Expected failing tests, exactly these five and no other:
  - `editor.islands.test.ts` "PIN A: an unregistered (unknown) island type renders the ￼ placeholder and never throws, even with registerBuiltinIslands: false"
  - `figure.test.ts` "a non-registered island type still renders the ￼ placeholder (no <figure>)"
  - `mount.composition.test.ts` "composition after an inline island in the same block: a REPLACING composition lands at the right model positions, island untouched"
  - `mount.hidden-region-delete.test.ts` "with no view filter installed nothing is hidden, so nothing is carved"
  - `render.test.ts` "an island type with no registered view facet still renders the ￼ placeholder (unchanged)"
  plus any test added in Tasks 1 and 2 that asserts the no-`views` case, each named. Any other name is a test that lost its subject: fix it by passing `views`, and run again. Remove the throw, confirm with `git diff packages/view-dom/src/render.ts`, and paste the final list in the report.
- [ ] **Step 6:** Reword the comments that describe the registry or `enumerateHosts` (inventory section 11 lists them). Search `packages/` and `scripts/` for `defineIslandView`, `getIslandView`, `island-registry` as a view-dom path, and `IslandViewFacet`. Expected: zero hits (the model and projection files named `island-registry.ts` are not this and stay).
- [ ] **Step 7:** Typecheck and suite. Expected: 0 failed; the report derives the totals by test name. Commit: `Remove the island view registry`.

---

## After the last task

Report for the whole branch: library source lines added and removed (`git diff --shortstat main..HEAD` over `packages/*/src` excluding tests), the view code of the figure package before and after in lines, files and tests before and after, and the public API changes: the `island-registry` subpath and its two functions removed, `IslandViewFacet` renamed and without `binding`, `views` on five entry points, the three view exports, `hostDocOr`'s `island-absent` report from the mount gone. Merging to `main` is Julian's decision; stop and ask.
