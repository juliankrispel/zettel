# Islands Step 2c (core paints slots; `ctx.blocks`; the rebuild rule) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A view reaches a slot only through `ctx.slot` (core paints it) or `ctx.blocks` (core lists its live blocks); the figure package then needs no projection code and registers nothing.

**Architecture:** `ctx.slot(key, el)` paints the slot's projected blocks into `el` as well as declaring the region, so `renderBlock` and `newOffsetMap` leave the render context. The island's node carries a reference to its stored slot documents; `ctx.blocks(key)` reads the live block markers of one of them. The renderer's reuse decision becomes: birth data, attributes, and every `ctx.blocks` answer the view got last time, compared by value.

**Tech Stack:** TypeScript monorepo (`packages/*`), vitest, jsdom.

**Spec:** `docs/superpowers/specs/2026-11-28-islands-as-data-design.md` — "Views" (including "When an island's element is rebuilt"), "What core does with slots", and the list "Step 2 corrected against the code" (which wins).

## Global Constraints

- Work on branch `islands-step-2c`. Never commit on `main`. Never push.
- Never run any `pnpm` command.
- Shell: one plain command per call. No `cd` prefix, no `;`, `&&` or pipes, no `node -e`.
- No scripted edits over source (`sed`, `perl`, codemods). Every change is an Edit or Write call. `git rm <path>` may delete a whole tracked file.
- Stage by explicit path. Never `git add -A`, `git add .` or `git add -u`. Check `git diff --cached --stat` before each commit. Leave the untracked `.claude/` directory alone.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Typecheck: `node scripts/typecheck-all.mjs` must print `typecheck-all: clean`. It covers `src` only; demos and e2e are edited by reading and Playwright is never run.
- Suite: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: the same command plus the path). Baseline at `7ff6940`: 251 files, 1949 passed, 6 skipped, 0 failed.
- Each task ends with typecheck clean and 0 failed. The report derives the new totals from the previous ones by naming each added, deleted and rewritten test. A file that reports `(0 test)` is a failure.
- Not in this plan, do not touch: the table's model facet and its `props`, the file card's registration, the test probe island's model registration, `op: "island"`, the two registries as mechanisms, the undo barrier, the `doc` argument of `render`/`renderInert`/`reconcile`, `registerBuiltinIslands`, paste and block insertion, `packages/view-dom/src/mount.ts` (a region's binding already reads a missing slot as an empty document and paints its one implicit block; no task needs to change it — if one seems to, stop and report). Named exceptions: Task 1 changes what the TABLE's projection facet returns (cells under `slots`, no `grid`) and edits the views of the table, figure and test islands; Task 2 deletes the FIGURE's projection registration.
- What a user sees and can do does not change: typing in a table cell or a caption never rebuilds the island's element (focus, caret and a loading image survive); resize, undo, redo; a nested figure in a cell.
- Delete what a change makes dead in the same task. No "removed" notes in code. Less code is better. Cite tests by name in reports, never by line.
- Every test that shows a rule holds is also shown red once (say how it was broken, restore).

## Interfaces (the whole public shape of this plan)

```ts
// @zettel/view-dom/island-view  (after all three tasks)
export interface IslandRenderCtx {
  readonly zid: (id: PositionId) => string;
  /** Paints slot `key` into `el`. By default `el` also becomes the slot's editable region
   *  (what `ctx.slot` does today). `{ editable: false }` only paints: no region is recorded and
   *  `el` is marked non-editable. Call during `render`; a later call is ignored. A slot that
   *  is not stored paints nothing. */
  readonly slot: (key: string, el: HTMLElement, opts?: { readonly editable?: boolean }) => void;
  /** The ids of slot `key`'s live blocks, in document order. [] for a slot that is not stored.
   *  The island's element is rebuilt when an answer this returned would now be different. */
  readonly blocks: (key: string) => readonly PositionId[];
}
// `renderBlock` and `newOffsetMap` are gone from the context.

// @zettel/projection — Task 1
// IslandNode loses `grid`. The table's facet returns every live cell under `slots[cellKey(row, col)]`.

// @zettel/projection — Task 3
// The stored slot documents of a node a reader produced; undefined for a node built by hand.
export const islandSlotDocs: (node: IslandNode) => Readonly<Record<string, Doc>> | undefined;
```

`ctx.slot` REPLACES the element's children with what it paints (`replaceChildren`), so a view adds nothing inside a region before calling it.

The slot documents are NOT a field of the node: a projected tree is plain data that tests compare by value, that two converged peers must agree on, and that may be serialized, and a document holds a mark log whose order differs between converged peers. Both readers record `node → run.slots` in one module-level `WeakMap` in `@zettel/projection`, read through `islandSlotDocs`.

`ctx.blocks` reads stored block MARKERS that are live, in order, from `islandSlotDocs(node)?.[key]` (own property). It does not read the projection: an empty stored slot answers `[]`, not the one implicit block the projection shows; text typed into the slot and nesting of one block under another do not change the answer.

## Review Focus

1. Typing in a painted region (a caption, a table cell) must not rebuild the island's element: same element object before and after, for a top-level island and for one nested in a slot.
2. A slot that is not stored: `ctx.slot` leaves the region empty when drawn without a mount (`render`, `renderInert`); under a mount the region shows its one empty text block and typing into it creates the slot. `ctx.blocks` answers `[]`.
3. A slot keyed `__proto__` or `constructor`, in `ctx.slot` and in `ctx.blocks`: an ordinary slot when stored, nothing when not.
4. A view that calls `ctx.blocks` for a key on one draw and not the next (or the reverse): the element is rebuilt when an answer it actually got would differ, and never because of a key it did not ask for.
5. `ctx.slot` called twice with one key, or after `render` returned: the first element is cleared of what core painted and stamped; the late call paints nothing.

---

### Task 1: `ctx.slot` paints; `renderBlock` and `newOffsetMap` leave the context

**Files:**
- Modify: `packages/view-dom/src/islands/island-view.ts`, `packages/view-dom/src/render.ts` (`islandRenderCtx`), `packages/projection/src/tree.ts` (`grid` removed), `packages/island-table/src/index.ts` (view and `projectTable`), `packages/island-figure/src/index.ts` (view only), `packages/test-islands/src/probe-island.ts` (its view, if it has one), every test view that calls `ctx.renderBlock` or `ctx.newOffsetMap`
- Test: `packages/view-dom/src/ctx-slot.test.ts`

**Interfaces:**
- Produces: `slot(key, el, opts?)` as in "Interfaces" (without `blocks`, which is Task 3). `renderBlock` and `newOffsetMap` removed from `IslandRenderCtx`.

- [ ] **Step 1: Write the failing tests** in `ctx-slot.test.ts` (reuse its `asideView` fixture style; draw with `render`/`renderInert`, no mount, unless stated):
  - `ctx.slot paints the slot: a view that only declares a region gets the slot's blocks inside it` — a view whose render is `ctx.slot("body", el)` and nothing else; the stored `body` slot holds two paragraphs; `el` has two block children with those texts.
  - `ctx.slot with editable:false paints without declaring a region` — the element has the blocks, `contenteditable="false"`, no `data-z-slot`; `islandRegions(islandEl)` does not list it; under a mount no binding exists for it (typing target check the way the figure's media test does today).
  - `a slot that is not stored paints nothing without a mount, and shows one empty block under a mount` — both halves; under the mount, typing in the region creates the slot (read the doc back).
  - `a slot keyed __proto__ is painted when stored and empty when not`.
  - `a second ctx.slot with the same key clears what the first painted` — first element: no children, no `contenteditable`, no `data-z-slot`.
  - `ctx.slot after render returned paints nothing`.
  - `an island nested in a painted slot is drawn with the caller's views` (a figure inside a cell, or the existing nested fixture): the nested island's element exists inside the region.
  - `typing in a painted region does not rebuild the island` — under a mount, capture the island element, dispatch a text insert into the slot by path, same element object after (compare with `===` into a boolean).
- [ ] **Step 2: Run; record red.**
- [ ] **Step 3: Implement.** In `islandRenderCtx`, `slot` paints `node.slots[key]` (own property) into `el` with a throwaway offset map and index 0, exactly as the views' own `renderSlot` helpers do today, replacing `el`'s children, before stamping; it needs the node, so the context is built with it. Remove `renderBlock` and `newOffsetMap` from the interface and the context. In the figure view and every test view, delete the painting code and helpers (`renderSlot`); the figure's read-only media becomes `ctx.slot(MEDIA, media, { editable: false })`.
  The TABLE: today its projection facet returns `slots: {}` and a `grid` of projected cells, so `node.slots` holds no cell. Change `projectTable` to return every live cell under `slots[cellKey(rowId, colId)]`, projected from the stored cell or, for an unwritten cell, the same invented empty cell document as today (so an unwritten cell still shows its one block without a mount: no table test changes for that reason); drop `grid` from what it returns and from `IslandNode` in `tree.ts` (only the table view reads it). The table view loops over the live row and column ids it already derives from `props` and calls `ctx.slot(cellKey(rowId, colId), td)`; the `grid` loop, the `${r}:${c}` fallback key and the per-cell map go. Tests that assert on `node.grid` assert on `node.slots` instead; list each.
- [ ] **Step 4: Typecheck, suite.** A view test that asserted on `ctx.renderBlock` being present is rewritten or deleted (name it).
- [ ] **Step 5: Commit.** Subject: `ctx.slot paints the slot; views no longer render blocks themselves`

---

### Task 2: The figure registers nothing

**Files:**
- Modify: `packages/island-figure/src/index.ts`, `packages/editor/src/editor.ts` (the `registerFigureIsland` call), `packages/test-islands/src/index.ts`, every other caller of `registerFigureIsland`
- Test: `packages/view-dom/src/figure.test.ts`, `packages/view-dom/src/render.test.ts`, `packages/projection` tests that name the figure facet, others found by grep

**Interfaces:**
- Consumes: Task 1.
- Produces: `registerFigureIsland`, `projectFigure`, `liveFigureSlots`, the figure's `emptyDoc`/`slotDoc` helpers are deleted. A figure is read by core's fallback: every stored slot under its key.

- [ ] **Step 1: Write the failing tests.**
  - In `packages/projection` (new test or an existing figure one): `a figure is projected with no registration: its stored slots under their keys, its attrs, and nothing for a slot it does not store` — with the projection registry NOT holding `figure` (do not call any register function for it), for both readers.
  - `a figure whose caption is not stored: empty region without a mount; one empty block under a mount; typing creates the caption` (`figure.test.ts`).
  - `repairs reach a figure's stored slots with no registration` — a caption slot holding invalid nesting is repaired the same as before (find the existing figure/corrections test and keep its fact).
- [ ] **Step 1b: Read every caller of `getIslandProjection`** (`segment.ts`, `projector.ts`, two in `repairs.ts`) and state in the report what each does for a type with no facet, and that it equals what the figure's facet did for stored slots. The one known difference is an unwritten slot (the facet invented an empty document; the fallback has nothing).
- [ ] **Step 2: Run; record red** (they pass or fail for the right reason: state which, since the fallback exists today; where a test is already green before the change, prove it red by breaking the fallback).
- [ ] **Step 3: Implement.** Delete the facet, its helpers and `registerFigureIsland`; remove its calls (`createEditor`, `registerBuiltinIslandsForTest`, demos, tests). Tests that expected a block inside an unwritten caption or media WITHOUT a mount now expect an empty region (the spec names two figure tests and one render test); each is listed in the report with its old and new assertion.
- [ ] **Step 4: Sweep.** `git grep` `registerFigureIsland`, `projectFigure`, `liveFigureSlots`: no hits outside historical docs. Comments in the figure package and elsewhere that describe a figure registration are corrected.
- [ ] **Step 5: Typecheck, suite, commit.** Report `wc -l packages/island-figure/src/index.ts` before and after. Subject: `The figure registers nothing: core's fallback reads it`

---

### Task 3: `ctx.blocks` and the rebuild rule

**Files:**
- Modify: `packages/projection/src/segment.ts`, `packages/projection/src/projector.ts`, `packages/projection/src/index.ts` (export `islandSlotDocs`), `packages/view-dom/src/islands/island-view.ts`, `packages/view-dom/src/render.ts`
- Test: `packages/view-dom/src/ctx-blocks.test.ts` (new), a projection test for `islandSlotDocs`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces: `islandSlotDocs`, `ctx.blocks`, and the reuse rule, as in "Interfaces". If `@zettel/model` has no function that lists a document's live block marker ids in order, add one small exported function there (`liveBlockIds(doc: Doc): PositionId[]`) and say so in the report; if one exists, use it.

- [ ] **Step 1: Write the failing tests.** A test view `listView`: `render` asks `ctx.blocks("items")` and draws one `<li data-id>` per id; it also declares `ctx.slot("note", el)`.
  - `ctx.blocks returns the slot's live block ids in order` — three blocks stored; one deleted → two; the deleted one revived → three, same order.
  - `ctx.blocks ignores text and nesting in the slot` — text typed into a row block and one block re-parented under another: same answer.
  - `an empty stored slot answers [] and a slot that is not stored answers []`; `a slot keyed __proto__` both ways.
  - `the island is rebuilt when a ctx.blocks answer changes` — under a mount and under bare `reconcile`: a path splice adding a block to `items` gives a NEW island element with one more `<li>`; proven red by making the reuse key ignore blocks.
  - `the island is not rebuilt when a slot it did not ask about changes` — a splice into `note` (text) and a splice adding a block to a third slot the view never read: same element.
  - `a view that stops asking is no longer rebuilt for that key` — a view whose render asks `ctx.blocks("items")` only when `node.props.list === true`.
  - `props or attrs changing still rebuilds` (keep the existing reuse tests green unedited; name them).
  - Projection: `islandSlotDocs(node) is the island run's own slots object` for both readers (`=== run.slots` into a boolean), warm as well as cold for the incremental one (after an edit to one slot, the new node answers the NEW slots object), including for a type with a registered projection facet (the table) and for an island nested in a slot; `undefined` for a hand-built node; and `two projections of converged documents still compare equal` (a tree holding an island, projected from two docs that applied the same two concurrent marks in opposite orders, `toEqual` each other).
- [ ] **Step 2: Run; record red.**
- [ ] **Step 3: Implement.** Both readers record the node they emit for an island (the final object, after `attrs` is added) against `r.slots` in one shared `WeakMap`; wherever the incremental reader reuses an island node it produced earlier, the entry made then is still right, because a changed slot replaces the island run and so the node. In `render.ts`: the context's `blocks(key)` reads `islandSlotDocs(node)?.[key]` (own property), records `key → answer` for this draw, and returns the ids; the per-element memory becomes the props-and-attrs string plus those recorded answers; the reuse check recomputes each remembered key's answer from the NEW node and compares by value. One WeakMap entry per element, not two.
- [ ] **Step 4: Typecheck, suite, commit.** Subject: `ctx.blocks lists a slot's live blocks; an island is rebuilt when an answer changes`

---

After Task 3: whole-branch review, then the branch report and the merge question to Julian. Do not merge or push without his answer.
