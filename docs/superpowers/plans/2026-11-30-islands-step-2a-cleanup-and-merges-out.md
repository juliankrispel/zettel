# Islands Step 2a (small fixes, dead code, merged cells out) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Land the first two slices of islands step 2: fix two defects the later slices would trip on, delete island code nothing calls, and remove merged table cells.

**Architecture:** Deletion and two small fixes. No new mechanism. Tables keep their `props` shape (row and column id lists, liveness registers) and `op: "island"` stays; only the merge part of the table goes. Later slices (2b onward) build on a smaller table package.

**Tech Stack:** TypeScript monorepo (`packages/*`), vitest, jsdom.

**Spec:** `docs/superpowers/specs/2026-11-28-islands-as-data-design.md` — sections "Merged cells", "Smaller fixes that ride along", and the list "Step 2 corrected against the code" (which wins where it disagrees with earlier sections). Inventory with file and line for every site: `/private/tmp/claude-501/-Users-juliankrispel-projects-zettel/7058a50a-248a-4bfc-be64-75f5fd8c1cd5/scratchpad/step2-inventory.md` (sections 1, 6, 10, 13).

## Global Constraints

- Work on branch `islands-step-2`. Never commit on `main`. Never push.
- Never run any `pnpm` command.
- Shell: one plain command per call. No `cd` prefix, no `;`, `&&` or pipes, no `node -e`.
- No scripted edits over source (`sed`, `perl`, codemods). Every change is an Edit or Write call. Deleting a whole file with `git rm <path>` is allowed.
- Stage by explicit path. Never `git add -A`, `git add .` or `git add -u`. Check `git diff --cached --stat` before each commit. Leave the untracked `.claude/` directory alone.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Typecheck: `node scripts/typecheck-all.mjs` must print `typecheck-all: clean`. It covers `src` only; demos and `e2e` are not typechecked and Playwright is never run.
- Suite: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: the same command plus the path). Baseline at `87dd09e`: 251 files, 1915 passed, 6 skipped, 0 failed.
- Each task ends with typecheck clean and 0 failed. The report derives the new totals from the previous ones by naming each added, deleted and rewritten test, and each deleted test file. A file that reports `(0 test)` is a failure.
- Not in this plan, do not touch: `op: "island"`, `IslandChange`, `defineIslandModel`, `defineIslandProjection`, the two registries, `applyChange`, `invertChange`, `project`, `liveSlots`, `corrections`, the undo barrier, row and column operations and their liveness registers, the figure, the file card, `ctx.slot`, the views' painting, the `doc` argument of `render`/`renderInert`/`reconcile`.
- What a user sees and can do in an unmerged table cell or a figure caption does not change.
- Delete what a change makes dead in the same task: imports, types, comments that describe removed code, tests whose subject is gone. No "removed" notes in code.
- Cite tests by name in reports, never by line.

## Review Focus

1. A slot keyed `__proto__` (or `constructor`, `toString`): written, read back, serialized and loaded, it is an ordinary slot holding its own document. It must not read `Object.prototype`'s member, and must not vanish on load.
2. One transaction that inserts an island and adds a mark inside one of its slots: commit succeeds, undo removes the island, redo brings back island and mark. No throw at any point, no half-committed loop.
3. A pasted HTML table with `rowspan`/`colspan`: every cell's text arrives, in a plain grid, in a position a reader would expect (the spanning cell's text in its top-left position; covered positions empty). No cell text is lost and no merge is created.
4. A record or transaction that still carries merge data (a `merges` array in table `props`, or a `mergeCells` change arriving from a peer): must not throw; the table draws as a plain grid.
5. A source-text or count-based test that passed only because merge code existed (for example a test that greps a file for a symbol, or counts builders): must be found and fixed, not left vacuous.

---

### Task 1: Own-property slot lookups, and undo of "insert an island and mark inside it"

**Files:**
- Modify: `packages/model/src/ops.ts` (path step lookup), `packages/model/src/islands.ts` (`docAtPath`), `packages/model/src/resolve-island.ts` (`findIslandAt`), `packages/model/src/serialize.ts` (slot write and slot read), `packages/model/src/mark-invert.ts` (`diffMarks`)
- Test: `packages/model/src/resolve-island.test.ts`, `packages/model/src/serialize.test.ts`, `packages/model/src/history.test.ts` (or the file where history's commit/undo of marks in slots is already tested; follow the existing fixtures)

**Interfaces:**
- Consumes: nothing from other tasks.
- Produces: no signature changes.

- [ ] **Step 1: Write the failing tests**

In `resolve-island.test.ts`, three tests, for an island whose `slots` is `{ body: emptyDoc() }` only:
- `docAtPath(doc, [{ islandId, slotId: "__proto__" }])` returns a doc with `liveLength() === 0` (an unwritten slot), and the same for `"constructor"` and `"toString"`. Today `"constructor"` returns `Object`, not a doc: assert `typeof result.store.liveLength === "function"`.
- `findIslandAt(doc, [{ islandId, slotId: "constructor" }], someId)` returns `undefined` and does not throw.
- A path splice into slot `"__proto__"` (text "hi") through `apply` produces no skip, and afterwards `docAtPath(..., "__proto__")` has live length 2, while `({}).body` and `Object.prototype` are untouched (`Object.getPrototypeOf(island.slots) === Object.prototype` or `null`, and `({} as any).store === undefined`).

In `serialize.test.ts`, one test: a doc holding an island with a slot keyed `"__proto__"` containing text "hi" round-trips (`docFromJSON(JSON.parse(JSON.stringify(docToJSON(d))))` using the file's existing round-trip helper) and the slot is still there with the same text.

In the history test file, one test named `undo of a transaction that inserts an island and marks inside its slot removes the island and does not throw`: one transaction with two ops — a splice inserting an island run whose `body` slot holds a paragraph marker and the text "ab", then a mark (`bold`) over that text addressed with `path: [{ islandId, slotId: "body" }]`. Commit through `History` (as the neighbouring tests do), then `undo`, then `redo`. Assert: no throw; after undo the doc has no live island; after redo the island is live and the mark reads back on the slot text.

- [ ] **Step 2: Run them and record the red output**

Run each file. Expected: the `constructor`/`__proto__` tests fail (wrong value or lost slot); the history test throws `IslandAbsentError` from `diffMarks` → `docAtPath`. If a test passes before any change, say so in the report and keep it only if you can show, by breaking the code it guards, that it can fail.

- [ ] **Step 3: Fix the slot lookups**

Every read of `slots[key]` where `key` comes from a path or a record uses an own-property check (`Object.hasOwn(slots, key) ? slots[key] : undefined`). Every place that BUILDS a slots record from untrusted keys (the path step in `ops.ts` that writes the updated slot back, `serialize.ts` on read and on write) must produce a record in which `"__proto__"` is an own data property: build with `Object.fromEntries(...)` or `Object.defineProperty`, not `obj[key] = value` and not object spread of a literal `{ [key]: value }` onto `{}` if that loses the key (check: `{ ...a, ["__proto__"]: v }` creates an own property; `a["__proto__"] = v` does not). Sites: `ops.ts` path branch, `islands.ts` `docAtPath`, `resolve-island.ts` `findIslandAt`, `serialize.ts` both directions. Grep `\.slots\[` across `packages/*/src` (non-test) and list in the report every hit and whether its key is trusted (a literal or a view's own key) or not.

- [ ] **Step 4: Fix `diffMarks`**

In `mark-invert.ts`, where the mark inverse reads the slot document before the transaction: an island that does not exist in the before-document means there is nothing to restore for marks under that path, so that op contributes no inverse mark ops. Use `findIslandAt`/a non-throwing walk, not a `try/catch` around `docAtPath`. The inverse of the inserting splice already removes the island.

- [ ] **Step 5: Run the tests, typecheck, suite**

All new tests pass. Typecheck clean. Suite: 251 files, 1915 + the tests you added, 6 skipped, 0 failed.

- [ ] **Step 6: Commit**

Subject: `Slot keys are own-property lookups; undo of insert-island-and-mark-inside no longer throws`

---

### Task 2: Delete island code nothing calls

**Files:**
- Modify: `packages/model/src/island-registry.ts`, `packages/island-table/src/index.ts`, `packages/island-figure/src/index.ts`, `packages/island-figure/src/file.ts`, `packages/test-islands/src/probe-island.ts`, `packages/model/src/scoped-reading.ts`, `packages/editor-core/src/txn-loop.ts`, `packages/view-dom/src/mount.ts`, `packages/editor/src/editor.ts`
- Test: whichever tests name a removed member

**Interfaces:**
- Produces: `IslandModelFacet` keeps exactly `applyChange` and `invertChange`. `observeIds` loses its `resolveAgainst` option.

- [ ] **Step 1: Prove each candidate has no caller**

For each of `fieldTouches`, `idsInChange`, `mintedIdsInChange`, `idsInProps` on `IslandModelFacet`: grep the name across `packages` and `scripts`. A candidate is dead when every hit is a declaration, an implementation handed to `defineIslandModel`, or a test of that implementation. Note `propsIds` and `propsHigh` in `high-clock.ts` are NOT these and stay. Record the hit list per name in the report. If any has a live reader, leave that member and say so.

- [ ] **Step 2: Delete the dead facet members**

Remove the four members from the facet type, their implementations in the table, figure, file and probe packages (including helper functions and types only they used, for example `idsInTableChange`, `mintedIdsInTableChange`, `idsInTableProps`, `fieldTouches` tables), and their doc comments. For tests: a test whose subject is one of these functions is deleted; a test that proves "the clock walk never calls a facet" by making `idsInProps` throw has lost its subject (there is nothing left to call) and is deleted. Name each in the report.

- [ ] **Step 3: Delete `resolveAgainst`**

Remove the deprecated `resolveAgainst` option of `observeIds` at its three declarations (`txn-loop.ts`, `mount.ts`, `editor.ts`), the place it is ignored, and comments about it. Fix or delete tests that pass it.

- [ ] **Step 4: Delete reading scopes nothing reads**

In `scoped-reading.ts`, the inventory lists scopes that are written but have no subscriber: `thread:<id>`, `islands`, `liveness`, `liveness:<id>`, `marks:<type>`, `marks:retirement`, `record`. The only `scopedReading` subscriptions are `block:<id>`, `island-membership`, `structure`, `marks`, `sequence`. For each candidate, grep its literal and the code that produces it; delete the production of a scope only when nothing in non-test source reads or subscribes to it. Then prove it by running the suite. A test that asserts a deleted scope is emitted is deleted or narrowed to the scopes that remain. If removing a scope would mean restructuring `touchedReadingScopes` beyond deleting lines, leave that scope and report it.

- [ ] **Step 5: Typecheck, suite, commit**

Typecheck clean; 0 failed; totals derived by name. Report `git diff --numstat` for non-test source.

Subject: `Delete island facet members, the resolveAgainst option and reading scopes nothing reads`

---

### Task 3: Merged cells out

**Files:**
- Modify: `packages/island-table/src/index.ts`, `packages/view-dom/src/clipboard-html.ts`, `packages/test-islands/src/index.ts`, `packages/fuzz/src/arbitraries.ts`, root `package.json` (`demo:build:spans` script), `playwright.config.ts` (the spans build in the webServer command)
- Delete: `packages/island-table/src/spans.test.ts`, `packages/fuzz/src/table-spans-differential.test.ts`, `packages/view-dom/demo/spans.ts`, `packages/view-dom/demo/spans.html`, `e2e/spans.e2e.ts`
- Test: `packages/view-dom/src/mount.dispatch.test.ts`, `packages/view-dom/src/render.test.ts`, `packages/view-dom/src/mount.paste.test.ts`, `packages/island-table/src/liveness.test.ts`, `packages/island-table/src/clock.test.ts`, `packages/fuzz/src/allocator-props-ids.test.ts`, `packages/fuzz/src/table-liveness-convergence.test.ts`, `packages/model/src/serialize-gates.test.ts`

**Interfaces:**
- Removed from `@zettel/island-table`: `mergeCells`, `unmergeCells`, `reviveMerge`, `Merge`, `EffectiveMerge`, `ResolveNote`, `resolveMerges`, `isMergeDead`, and the `merges`, `deletedMerges`, `mergeLiveness` fields of `TableProps`. Removed from `@zettel/test-islands`: their re-exports.
- Kept: `tableIsland`, `cellKey`, `addRow`, `addColumn`, `removeRow`, `removeColumn`, `reviveRow`, `reviveColumn`, `tableView`, `registerTableIsland`, with unchanged signatures (if `tableIsland` takes a merges argument today, that parameter is removed and its callers updated).

- [ ] **Step 1: Write the failing tests**

In `mount.paste.test.ts`, one test named `a pasted HTML table with rowspan and colspan arrives as a plain grid with every cell's text`: paste `<table><tr><td rowspan="2">A</td><td>B</td></tr><tr><td>C</td></tr><tr><td colspan="2">D</td></tr></table>` through the same helper the existing rich-HTML paste test uses. Assert on the resulting table island: 3 rows, 2 columns; no `merges` key in `props` at all (`"merges" in props === false`); cell text by position is row 0 `A`,`B`; row 1 empty,`C`; row 2 `D`,empty. (A covered position is an empty or unwritten cell.)

In `packages/island-table/src/liveness.test.ts` (or a new small test beside it), one test named `a mergeCells change from an older peer is a no-op and reports no throw`: apply `{ op: "island", islandId, change: { kind: "mergeCells", id: pid("m", 0), row: 0, col: 0, rowSpan: 2, colSpan: 2 } }` (build the object literally; the builder is gone) to a 2×2 table through `apply` with a skip sink. Assert no throw, and the table's `props` deep-equals what it was. And one named `a table whose props still carry a merges array renders as a plain grid`: build `tableIsland(...)`, then a copy of the run with `props: { ...props, merges: [{ id: pid("m",0), row: 0, col: 0, rowSpan: 2, colSpan: 2 }], mergeLiveness: {} }`; render with `{ views: { table: tableView } }`; assert 4 `<td>` and none with a `rowspan` or `colspan` attribute.

- [ ] **Step 2: Run and record red**

The paste test fails (a `merges` array is built). The stale-props test fails (spans are drawn). The older-peer test may already pass or fail depending on today's reducer; record which.

- [ ] **Step 3: Remove merges from the table package**

Delete everything the inventory's section 6 lists in `island-table/src/index.ts`: the three `TableProps` fields, `Merge`, the merge kinds of `TableChange`, the `mergeCells` and merge-liveness branches of the reducer and of the inverse, the three builders, `isMergeDead`, the resolver block (`EffectiveMerge`, `ResolveNote`, `rangesOverlap`, `rectsIntersect`, `Survivor`, `resolveMerges`), and the view's merged-cell branch (anchors, covered cells, inner `<div>` regions): every live cell becomes one `<td>` declared with `ctx.slot(slotId, td)`, as the unmerged branch does today. The reducer's handling of an unknown `change.kind` must leave the island unchanged and not throw (check what it does today for an unknown kind and keep that; if it throws, make it return the island unchanged, because a merge change from an older peer is now an unknown kind).

- [ ] **Step 4: Paste becomes a plain grid**

In `clipboard-html.ts`, the HTML table import: place each cell's content at the grid position the HTML puts it (a `rowspan`/`colspan` cell occupies its top-left position; the positions it covers stay empty), build no `merges`, and stop reading `[data-z-slot]` inner regions that existed only for merged cells if nothing else needs them (check the copy side: with one region per `<td>` the cell's own content is the cell). Keep the occupancy bookkeeping only as far as it is needed to put later cells of a row in the right column.

- [ ] **Step 5: Tests, fuzz, demo, e2e**

- Delete the five files listed under Delete, the `demo:build:spans` script and the spans part of the Playwright webServer command (read both first; if the webServer command is one string that builds several demos, remove only the spans build). Remove `packages/view-dom/demo/spans.bundle.js` only if git tracks it (`git ls-files packages/view-dom/demo`).
- `mount.dispatch.test.ts`: delete the tests whose subject is a merge (five by the inventory: merge, covered slot editable, merge/unmerge rebind, and neighbours; decide by reading each test's name and body). `render.test.ts`: delete "a merged table cell declares one region per source document…" (find by its title).
- `liveness.test.ts`, `clock.test.ts`, `allocator-props-ids.test.ts`, `table-liveness-convergence.test.ts`, `serialize-gates.test.ts`: remove merge cases only; keep row and column cases untouched. In `serialize-gates.test.ts` a fixture that is a spans table becomes a plain table only if the test's subject is not the merge data itself; otherwise delete that test.
- `fuzz/src/arbitraries.ts`: remove the table-spans arbitrary and any generator of merge changes; fix what imported them.
- `test-islands/src/index.ts`: drop the merge re-exports.
- Reword comments that mention merges or spans in `render.ts`, `mount.ts`, `txn-loop.ts` (inventory section 6 lists lines) so they are true.
- Grep `merge|Merge|rowspan|colspan|rowSpan|colSpan|spans` across `packages`, `e2e`, `scripts`, root config (excluding `node_modules`); every remaining hit must be unrelated to table merges (for example sumtree leaf spans, `differential-spans.test.ts`, git-merge wording, `mergeAttrs`) or the paste code reading HTML attributes. List the remaining hits by file with a one-word reason.

- [ ] **Step 6: Typecheck, suite, commit**

Typecheck clean; 0 failed. Derive totals by naming every deleted file (with its test count from the previous run's per-file output), every deleted test and every added test. Report `git diff --numstat` for non-test source and the line count of `island-table/src/index.ts` before and after (`wc -l`).

Subject: `Remove merged table cells`

---

After Task 3: whole-branch review, then the branch report and the merge question to Julian. Do not merge or push without his answer.
