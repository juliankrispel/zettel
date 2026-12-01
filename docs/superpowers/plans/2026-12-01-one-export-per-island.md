# One Export Per Island Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An island package exports one object holding its definition and its view; a host passes a list of them once, and passing a view whose definition the schema lacks is an error at mount.

**Architecture:** `Island = { definition, view }` is a type in view-dom. `mount`, `render`, `renderInert` and `reconcile` take `islands` (a list) where they took `views` (a record keyed by type name); the key is the definition's name. `mount` checks at start that every listed island's definition is in its schema. `createEditor` takes `islands` (default: table, figure, file) and, when the host passes no schema, builds one from the default definitions plus the islands' definitions.

**Tech Stack:** TypeScript monorepo (`packages/*`), vitest, jsdom.

**Spec:** `docs/superpowers/specs/2026-11-28-islands-as-data-design.md` — "Step 2e as built" (the open item "one export carrying an island's definition and its view" and the consequence about undo under a schema that does not declare an attribute). Approved by Julian on 2026-12-01 as shown in the design artifact ("Proposal: one export per island"): "that looks good to me".

## Global Constraints

- Work on branch `one-export-per-island`. Never commit on `main`. Never push.
- Never run any `pnpm` command. Do not touch any `package.json` or the lockfile.
- Shell: one plain command per call. No `cd` prefix, no `;`, `&&` or pipes, no `node -e`.
- No scripted edits over source (`sed`, `perl`, codemods). Every change is an Edit or Write call. The Edit tool's `replace_all` within one file is allowed only when every occurrence in that file was read and has the identical form.
- Stage by explicit path. Never `git add -A`, `git add .` or `git add -u`. Check `git diff --cached --stat` before each commit. Leave the untracked `.claude/` directory alone.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Typecheck: `node scripts/typecheck-all.mjs` must print `typecheck-all: clean`. It covers `src` only; demos and e2e are edited by reading.
- Suite: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: the same command plus the path). Baseline at `54c3061`: 250 files, 1982 passed, 6 skipped, 0 failed.
- The report derives the new totals from the baseline by naming each added, deleted and rewritten test. A file that reports `(0 test)` is a failure.
- No compatibility: the `views` option and the `IslandViews` type are deleted, not kept beside `islands`. No re-exports under old names. Delete what the change makes dead. No comments that narrate the change. Less code is better. Cite tests by name.
- Every test that shows a rule holds is also shown red once (say how it was broken, restore).
- What a user sees and can do does not change.

## Interfaces

```ts
// @zettel/view-dom (packages/view-dom/src/islands/island-view.ts, exported from the package root and the island-view subpath)
export interface Island { readonly definition: IslandDef; readonly view: IslandView }   // IslandDef from @zettel/model

mount(el, doc, { schema?, islands?: readonly Island[], … })
render(tree, opts?: { islands?: readonly Island[] })
renderInert(tree, opts?: { islands?: readonly Island[] })
reconcile(root, tree, prev?, opts?: { islands?: readonly Island[] })

// @zettel/island-table: `table: Island` replaces the export `tableView`.
//   definition: defineIsland("table")
// @zettel/island-figure: `figure: Island` replaces `figureView` and `figureDefinition`; `file: Island` replaces `fileView`.
//   figure.definition: defineIsland("figure", { attrs: { width: "number" } });  file.definition: defineIsland("file")
// @zettel/editor
createEditor({ islands?: readonly Island[], schema?, … })   // `views` option deleted; default islands [table, figure, file]
```

- `mount` throws at start, before it draws or binds anything: `mount: island "<name>" is not in the schema` when `schema.data.islands` has no own entry for a listed island's definition name, and `mount: island "<name>" is listed twice` for a repeated name. A schema island with no listed view is NOT an error: it is drawn as the placeholder, as today. `render`, `renderInert` and `reconcile` have no schema and check nothing.
- `createEditor`: with no `schema` option, the schema is `createSchema({ name: "zettel-default", version: 1, textBlock: "paragraph", use: [defaultDefinitions, ...islands.map((i) => i.definition)] })` (read how `editorSchema` is built today and keep its name/version/textBlock). With a `schema` option the host's schema is used as given and the mount's check applies. `editorSchema` stays exported as the schema of the default islands; `editorDefinitions` is deleted if nothing imports it.
- The lookup from type name to view is built once per mount (not per reconcile). `render`/`renderInert`/`reconcile` called directly build it per call or accept a prebuilt internal form: implementer's choice, least code, with no new public type.
- `@zettel/test-islands`: `testSchema` keeps declaring the probe and the islands; tests that passed `views: { table: tableView, … }` pass `islands: [table, …]`. The probe has a definition and no view; it is in the schema only.

## Review Focus

1. A listed island whose definition the schema lacks (the figure's `Island` with `defaultSchema`): `mount` throws the message above and leaves the element untouched. Through `createEditor({ schema: defaultSchema })` with the default islands: the same throw. (Before: the figure drew, and undo of a resize leaked the width onto neighbouring text.)
2. `createEditor({ islands: [] })`: a document holding a table, a figure and a file card draws three placeholders; the schema it built declares no figure; nothing throws.
3. `createEditor({ islands: [table] })`: the table is drawn and editable; a figure in the document is a placeholder.
4. An island nested in another island's slot (a figure in a table cell) is drawn by the same list.
5. A host-defined island (a test-local `{ definition: defineIsland("callout", { attrs: { tone: "string" } }), view }`) passed to `createEditor` with no schema: drawn, its attribute set with `setIslandAttr` shows on the node, and undo restores the earlier value without touching neighbouring text.

---

### Task 1: `islands` replaces `views`

**Files:**
- Modify: `packages/view-dom/src/islands/island-view.ts`, `packages/view-dom/src/render.ts`, `packages/view-dom/src/reconcile.ts`, `packages/view-dom/src/mount.ts` (the option, the start-up check, the two render/reconcile calls and whatever threads `views` between bindings), `packages/view-dom/src/index.ts`, `packages/view-dom/src/block-text.ts` (comment), `packages/island-table/src/index.ts`, `packages/island-figure/src/index.ts`, `packages/island-figure/src/file.ts`, `packages/editor/src/editor.ts`, `packages/editor/src/index.ts`, `packages/test-islands/src/index.ts`, demos `packages/view-dom/demo/figure.ts`, `packages/view-dom/demo/table.ts`, `packages/view-dom/e2e/tracer.e2e.ts`, and the about 30 test files that pass `views` (`git grep -c -E "\bviews\b" -- packages`)
- Rename: `packages/view-dom/src/views-option.test.ts` → `islands-option.test.ts` (`git mv`)

- [ ] **Step 1: Tests first.** In `islands-option.test.ts` (rewritten from the `views` tests, same facts under the new option) add `mount throws when a listed island is not in the schema`, `mount throws when an island is listed twice`, `a schema island with no listed view is drawn as the placeholder`. In `packages/editor/src/editor.islands.test.ts`: Review Focus 1 (editor half), 2, 3, 5, and `with no schema option the editor's schema declares exactly the listed islands`. Review Focus 4 in the existing nested-figure test.
- [ ] **Step 2: Run; record red.**
- [ ] **Step 3: view-dom.** The type, the option on the four functions, the lookup, the mount check. `IslandViews` deleted.
- [ ] **Step 4: Island packages and the editor.** The three `Island` exports; the old view and definition exports deleted; `createEditor` as in "Interfaces".
- [ ] **Step 5: Every caller**, by hand: tests, test-islands, demos and e2e by reading.
- [ ] **Step 6: Sweep.** `git grep` across `packages` for `IslandViews`, `\bviews\b` as an option or parameter name, `tableView`, `figureView`, `fileView`, `figureDefinition`, `editorDefinitions`: no hit except local variable names inside the island packages' own modules. Comments and package header notes say what is true now.
- [ ] **Step 7: Typecheck, full suite, commit.** Report `git diff --numstat` for non-test source. Subject: `One export per island: hosts pass islands, and a view without its definition is refused`

---

After Task 1: review, then the branch report and the merge question to Julian. Do not merge or push without his answer.
