# Views Slice 1: One List; Mark And Inline-Object Views Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A host passes one list, `views`, of `{ definition, view }` entries; marks and inline objects are drawn by the entries in it, and `view-dom`'s renderer names no mark and no inline-object type.

**Architecture:** The `islands` option becomes `views` and its entries are told apart by `definition.kind`. Every view is a function (the island's `{ render }` object becomes the function itself). The renderer's `MARK_TAGS` table, its `link` anchor and its `mention` chip become entries of an exported `defaultViews` list, which is what a surface uses when the host passes no list. Blocks stay as they are (slice 2).

**Tech Stack:** TypeScript monorepo (`packages/*`), vitest, jsdom.

**Spec:** `docs/superpowers/specs/2026-11-26-schema-design.md` ("Views", "Phases" item 2) as amended by `docs/superpowers/specs/2026-11-28-islands-as-data-design.md`. Approved by Julian on 2026-12-01 as shown in the design artifact ("Proposal: block and mark views passed in"): "I like it".

## Global Constraints

- Work on branch `views-slice-1`. Never commit on `main`. Never push.
- Never run any `pnpm` command. Do not touch any `package.json` or the lockfile.
- Shell: one plain command per call. No `cd` prefix, no `;`, `&&` or pipes, no `node -e`.
- No scripted edits over source (`sed`, `perl`, codemods). Every change is an Edit or Write call; `git mv` / `git rm` for whole files. The Edit tool's `replace_all` within one file is allowed only when every occurrence in that file was read and has the identical form.
- Stage by explicit path. Never `git add -A`, `git add .` or `git add -u`. Check `git diff --cached --stat` before each commit. Leave the untracked `.claude/` directory alone.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Typecheck: `node scripts/typecheck-all.mjs` must print `typecheck-all: clean`. Demos and e2e are not typechecked: edit by reading.
- Suite: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: the same command plus ONE path, no other flags). Baseline at `e9e571b`: 249 files, 2012 passed, 6 skipped, 0 failed.
- The report derives the new totals from the baseline by naming each added, deleted and rewritten test. A file that reports `(0 test)` is a failure.
- No compatibility: `islands`, `builtinIslands` and `IslandView`'s object form are replaced, not kept beside the new names. Delete what the change makes dead. No comments that narrate the change. Less code is better. Cite tests by name.
- Every test that shows a rule holds is also shown red once (say how; restore).
- With no `views` passed, and through `createEditor()` with no options, the DOM a document produces does not change. One test file per kind of rendering proves it by being left untouched.

## Interfaces

```ts
// packages/view-dom/src/islands/island-view.ts (still exported from the package root and the `island-view` subpath)
export type IslandView = (node: IslandNode, ctx: IslandRenderCtx) => HTMLElement;   // was { render }
export interface Island { readonly definition: IslandDef; readonly view: IslandView; readonly fromHtml?: … }   // unchanged otherwise
export interface Mark { readonly definition: MarkDef; readonly view: (value: unknown) => HTMLElement }
export interface InlineObject { readonly definition: InlineObjectDef; readonly view: (props: Readonly<Record<string, unknown>>) => HTMLElement }
export type View = Island | Mark | InlineObject;

// packages/view-dom
export const defaultViews: readonly View[];   // bold, italic, underline, strikethrough, link, code, mention — in that order
mount(el, doc, { schema?, views?: readonly View[], … })      // `islands` is gone
render(tree, opts?: { views?: readonly View[] }); renderInert(…same…); reconcile(root, tree, prev?, opts?: { views? })

// @zettel/editor
createEditor({ views?: readonly View[], schema?, … })        // `islands` is gone
export const builtinViews: readonly View[];                  // [...defaultViews, table, figure, file]; replaces builtinIslands
```

- **Omitted vs passed.** `views` omitted → the entries of `defaultViews` that the surface's schema declares identically (a schema without `underline` simply draws no underline; nothing throws). For `render`/`renderInert`/`reconcile`, which have no schema: all of `defaultViews`. Passed → exactly that list, checked strictly by `mount`: `views: [table]` draws no bold. A host adds with `[...defaultViews, mine]`.
- **A mark with no listed view** draws its text unwrapped. **An inline object with no listed view** is the one-character `￼`, as today. Neither is an error.
- **Mark nesting, stated as a rule the default list reproduces exactly:**
  1. Marks whose definition declares a `value` are the OUTER group. Each is one element shared by adjacent runs carrying the same value (today's `<a>` coalescing, generalised to a stack: at each run, the first level whose value differs closes it and everything inside it). Their order, outermost first, is list order.
  2. Inside them, core's own wrappers, unchanged and not views in this slice: the decoration `<span class>` (coalesced, as today), then `<ins>`/`<del>` for the reading's `inserted`/`deleted`, then the `suggest-insert`/`suggest-delete` wrappers.
  3. Innermost, marks whose definition declares no value, one fresh element per run, in list order outermost first. (`code` is last in `defaultViews`, so it stays innermost.)
  A valued mark's view is called once per coalesced element with the value; a view that is called with a value it rejects still returns an element (the default `link` view returns an `<a>` with no `href` for a blocked scheme, using today's `safeHref`).
- **Inline-object view:** called with the object's props; core sets `contenteditable="false"` on what it returns and treats it as one position, exactly as the mention chip is treated today (read `captureInline`'s mention branch and keep its bookkeeping). The default `mention` view returns today's chip for a string `seat`; for anything else the object is the `￼` placeholder — express that as the view returning `null` (so the view type's return is `HTMLElement | null`) or by a check in the default view's caller, whichever is fewer lines; say which.
- **`mount`'s start-up check, generalised:** every listed entry's definition must be declared by the schema with an equal declaration (compare with `canonicalJson` of the schema's entry against the definition's own fields, as islands are compared today), and no kind+name may be listed twice. Messages keep today's wording with the kind in place of the word `island` (`mount: mark "highlight" is listed but the schema does not declare it: add its definition to the schema, or leave it out of views`; `… is declared differently in the schema`; `… is listed twice`).
- **`createEditor`:** `views` omitted and `schema` omitted → `builtinViews` and the shared `editorSchema`. `views` passed, no schema → a schema built from the default definitions plus the definitions of listed entries the default definitions do not already hold (the default marks and `mention` are in both; build without duplicates, by name and kind). `schema` passed, `views` omitted → the editor passes no `views` to `mount`, so the rule above applies (the default views that schema declares; no islands, as today).
- **`@zettel/test-islands`:** re-exports what tests need; add a `testViews` (or reuse `builtinIslandsForTest` under a new name) if that removes repetition in tests.
- The lookup built once per mount (`viewsByType` in `render.ts`) becomes one internal structure holding islands by name, inline objects by name, and the two ordered mark groups. No new public type beyond those in the code block above.

## Review Focus

1. A host mark: `{ definition: defineMark("highlight", { expands: true }), view: () => document.createElement("mark") }` listed after `defaultViews`, schema declaring it: text marked `highlight` and `bold` draws `<strong><mark>…</mark></strong>`, and text marked `highlight` and `code` draws `<code><mark>…</mark></code>` (list order; a host that wants `code` innermost lists its mark before `code`). Listed BEFORE `defaultViews`: `<mark><strong>…`. Not listed: unwrapped, no error. A valued host mark listed LAST still wraps outside `bold` (rule 1 before rule 3): pin it.
2. A host VALUED mark (`defineMark("comment", { expands: false, value: "string" })`, view returning `<span data-comment=value>`) listed with `link`: three adjacent runs `[link=A, comment=1] [link=A, comment=2] [link=A]` draw ONE `<a>` holding two comment spans then bare text; swap the list order and the nesting swaps. Reconcile after typing in the middle run keeps the text node the caret is in (same node object).
3. `views: [table]` (no defaults): bold text is plain text; a mention is `￼`; nothing throws.
4. A listed mark the schema does not declare, a mark declared with a different `value`, and the same mark listed twice: `mount` throws the three messages and leaves the element untouched.
5a. An inline-object element is OPAQUE to core: a host view returning an element with two child elements each holding text; type on both sides of it and reconcile: the inner text is intact and none of its text nodes was reused as block text. Read `partitionChildren` (reconcile.ts) and `liveInlineLeaves` (mount.ts) first: the survey suspects today's mention chip's inner text node is collected as an ordinary text leaf. If that is a real bug at base, fix it here in the fewest lines and say so.
5. A host inline object (`defineInlineObject("date", { props: { iso: "string" } })`, view returning `<time>`): drawn, non-editable, the caret can sit before and after it, Backspace after it deletes it (one position), and a reconcile after typing next to it reuses the element or rebuilds it — pin which.
6. A link with a blocked scheme (`javascript:`) still draws an `<a>` with no `href`.
7. `renderInert` and `render` with a custom mark view and no mount.

---

### Task 1: one list, and every view is a function (no behaviour change)

**Files:**
- Modify: `packages/view-dom/src/islands/island-view.ts`, `render.ts`, `reconcile.ts`, `mount.ts`, `index.ts`, `clipboard-html.ts` and `input.ts` (they receive the islands for paste), `packages/island-table/src/index.ts`, `packages/island-figure/src/index.ts`, `packages/island-figure/src/file.ts`, `packages/editor/src/editor.ts`, `packages/editor/src/index.ts`, `packages/test-islands/src/index.ts`, demos under `packages/view-dom/demo`, and every test that passes `islands:` or builds `view: { render` (`git grep -c -E "\bislands\b|view: \{ render|\.view\.render" -- packages`)
- Rename: `packages/view-dom/src/islands-option.test.ts` → `views-option.test.ts` (`git mv`)

- [ ] **Step 1:** `IslandView` becomes the function; `Island.view` is called directly. Island packages and every test-local island updated.
- [ ] **Step 2:** The option `islands` → `views` on `mount`, `render`, `renderInert`, `reconcile`, `createEditor`; `builtinIslands` → `builtinViews`. In this task the list still holds islands only and `View = Island`; error messages say `views` where they said `islands`. `defaultViews` is not introduced yet: `views` omitted means no islands, as today.
- [ ] **Step 3:** Sweep: `git grep -n -E "\bislands\b" -- packages ":(exclude)*.test.ts"` shows only prose about islands as things, the `schema.data.islands` record, and local variable names holding islands; no option, parameter or export by that name. `git grep -n -E "view: \{ render|\.view\.render|builtinIslands" -- packages`: no hit.
- [ ] **Step 4:** Typecheck, full suite (totals equal the baseline: no test added or removed), commit. Subject: `One list of views; an island's view is a function`

### Task 2: mark and inline-object views

**Files:**
- Modify: `packages/view-dom/src/islands/island-view.ts` (the `Mark`, `InlineObject`, `View` types), `packages/view-dom/src/render.ts` (`MARK_TAGS`, `wrapMarks`, `linkOf`, the anchor coalescing in `captureInline`, the mention branch), `packages/view-dom/src/mount.ts` (the check), `packages/view-dom/src/index.ts`, `packages/editor/src/editor.ts` and `index.ts`, `packages/test-islands/src/index.ts`
- Create: `packages/view-dom/src/default-views.ts` (the seven entries; imports the definitions from `@zettel/model`'s default definitions — read how `defaultDefinitions` exposes them and export what is needed from the model with the fewest new names)
- Test: `packages/view-dom/src/views-option.test.ts`, `packages/view-dom/src/mark-views.test.ts` (new), `packages/view-dom/src/inline-object-views.test.ts` (new), `packages/editor/src/editor.islands.test.ts`

**Interfaces:** Consumes Task 1's `views` option and function views. Produces everything in the "Interfaces" section above.

- [ ] **Step 1: Tests first** for Review Focus 1–7 and the `createEditor` rules.
- [ ] **Step 2: Run; record red.**
- [ ] **Step 3:** The types, `defaultViews`, the internal lookup, the two mark groups and the coalescing stack, the inline-object branch.
- [ ] **Step 4:** `mount`'s generalised check; `createEditor` and `builtinViews`.
- [ ] **Step 5:** Tests that pass `views: [...]` and assert on mark or mention DOM now pass `[...defaultViews, …]`; say how many files changed for that reason.
- [ ] **Step 6: Sweep.** `git grep -n -E "\"(bold|italic|underline|strikethrough|link|mention|seat)\"" -- packages/view-dom/src/render.ts packages/view-dom/src/reconcile.ts`: no hit (they live in `default-views.ts`). List what `mount.ts`, `input.ts` and `clipboard-html.ts` still name (commands and paste: phase 3) without changing it.
- [ ] **Step 7: Typecheck, full suite, commit.** Report `git diff --numstat` for non-test source against the task's base. Subject: `Marks and inline objects are drawn by the listed views`

---

After Task 2: whole-branch review, then the branch report and the merge question to Julian. Do not merge or push without his answer.
