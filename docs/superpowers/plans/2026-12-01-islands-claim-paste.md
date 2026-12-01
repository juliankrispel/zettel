# Islands Claim Paste Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Paste builds an island by asking the listed islands; `view-dom` names no island type; the unused insertion module leaves the editor package.

**Architecture:** `Island` gains one optional member, `fromHtml(el, ctx)`. The HTML paste builder asks each listed island, in list order, before its own tag rules; the first non-null answer is placed after an empty host paragraph. A pasted markdown image is handed to the same hook as an `<img>` element. The table's and figure's builders move from `packages/view-dom/src/clipboard-html.ts` and `input.ts` into their island packages.

**Tech Stack:** TypeScript monorepo (`packages/*`), vitest, jsdom.

**Spec:** `docs/superpowers/specs/2026-11-28-islands-as-data-design.md` ("One export per island, as built"). Approved by Julian on 2026-12-01 in chat: `fromHtml` only, no `create` member, and `packages/editor/src/block-insertion.ts` deleted ("yes that sounds good").

## Global Constraints

- Work on branch `islands-claim-paste`. Never commit on `main`. Never push.
- Never run any `pnpm` command. Do not touch any `package.json` or the lockfile.
- Shell: one plain command per call. No `cd` prefix, no `;`, `&&` or pipes, no `node -e`.
- No scripted edits over source. Every change is an Edit or Write call; `git rm` / `git mv` for whole files.
- Stage by explicit path. Never `git add -A`, `git add .` or `git add -u`. Check `git diff --cached --stat` before each commit. Leave the untracked `.claude/` directory alone.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Typecheck: `node scripts/typecheck-all.mjs` must print `typecheck-all: clean`.
- Suite: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: the same command plus ONE path). Baseline at `592772f`: 250 files, 1993 passed, 6 skipped, 0 failed.
- The report derives the new totals from the baseline by naming each added, deleted and rewritten test (deleted files: by file and count). A file that reports `(0 test)` is a failure.
- No compatibility shims, no re-exports under old names. Delete what the change makes dead. No comments that narrate the change. Less code is better. Cite tests by name.
- Every test that shows a rule holds is also shown red once (say how; restore).
- With the built-in islands listed, what a paste produces on screen does not change. One stored difference is accepted: a figure pasted from markdown is stored as `figure.fromHtml` stores one (see Interfaces).

## Interfaces

```ts
// packages/view-dom/src/islands/island-view.ts
export interface PasteCtx {
  readonly alloc: Allocator;
  slot(nodes: Iterable<Node>): Doc;   // pasted HTML nodes -> a slot document, by the paste builder's own rules (today's private `Builder.slot`)
}
export interface Island {
  readonly definition: IslandDef;
  readonly view: IslandView;
  readonly fromHtml?: (el: HTMLElement, ctx: PasteCtx) => IslandRun | null;
}
```

- **Where core asks.** One private method on the builder, `claim(el, parent): boolean`, called for EVERY `HTMLElement` at the point the builder decides "block or loose inline": in `blocks()` before the `BLOCK_TAGS` test, and in the list walk's `visit` before its own `BLOCK_TAGS` test (today that walk handles `ASIDE`, `DIV`, `BLOCKQUOTE`, `PRE` and text blocks itself and only sends `FIGURE`/`IMG`/`TABLE` to `element`). So a host's island can claim any element, including a custom tag, at block level; elements inside inline content are not asked. Also asked: the image in today's "a `<p>`/`<address>` holding only an `<img>`" case, with that image. On a claim, pending loose inline is flushed first. First non-null answer in list order wins: core pushes an empty `paragraph` block under the current parent (in a list: a `list-item` of that list, as the list walk does for a figure today — read it and keep what it does), then the run, and counts one inserted position.
- **`ctx.slot` carries the islands.** The nested builder behind `PasteCtx.slot` is given the same islands, so a figure inside a pasted table cell is a figure. One exported helper in `clipboard-html.ts` builds the `PasteCtx` (name it `pasteCtx`), used by the HTML builder and by the markdown image path.
- **When nobody claims**, core's tag rules apply, naming HTML tags only: `FIGURE` → its `<figcaption>` children as blocks, else the image's `alt` as a paragraph, else nothing; `IMG` → its `alt` as a paragraph, else nothing; `TABLE` → each cell's children read as blocks, in document order (my call: a bare `mount` with no islands should not turn a table into one run-on paragraph); a table with no cells → one paragraph of its inline text, as today. `Builder.figure` and `Builder.table` are deleted.
- **`table.fromHtml`** (packages/island-table): claims a `TABLE` with at least one row and one column; returns null otherwise. Body is today's `Builder.table` grid walk (rowspan/colspan placement; a spanning cell's content at its top-left position), built with the package's own `tableIsland` and `cellKey`, cells from `ctx.slot(cell.childNodes)`.
- **`figure.fromHtml`** (packages/island-figure): claims an `IMG`, or a `FIGURE` containing one, whose `src` matches today's asset pattern in `Builder.figure`; returns null otherwise. Stored exactly as today's HTML paste stores it: props `{ asset, alt? }` (no `alt` when empty), slots `{ caption: ctx.slot(figcaption children or []), media: doc() }`.
- **Markdown image** (`packages/view-dom/src/input.ts`, `case "image"`): build `<img>` with `src` and `alt`, ask the listed islands as above; unclaimed → a paragraph holding the alt text (an empty paragraph when alt is empty). The literal `"figure"` leaves `input.ts`. This makes the markdown-image path need `document`: check whether any test reaches it without a DOM (`packages/view-dom/src/trial-clock.test.ts` is the one test file that calls paste planning directly) and report; do not add a DOM shim.
- **Markdown export is unaffected:** `packages/markdown/src/from-doc.ts` reads only the figure's `asset` and `alt` props (an absent `alt` exports as empty), so the stored difference does not change export. Pin with one round-trip test if none exists: markdown image → paste → export gives the same line.
- **`scripts/schema-is-explicit.test.ts`:** remove `insertionSiteAt` from its checked list and `blockInsertionOps` from its comment; `planEdit` and `htmlContent` stay checked and must still pass it (read what it requires of their signatures before widening them).
- **Threading.** The listed islands reach `htmlContent` and the markdown paste from `mount` through `planEdit`. Implementer's choice of form, least code; no new public type beyond `PasteCtx`. `render`/`reconcile` are untouched.
- **Deleted:** `packages/editor/src/block-insertion.ts`, `block-insertion.test.ts`, `block-insertion.engine.test.ts`, and their export line in `packages/editor/src/index.ts`. If `cellKey`/`tableIsland` lose their last importer outside the table package they stay exported (hosts build tables with them).
- `@zettel/test-islands` re-exports what tests need; tests that paste a table or figure must list the island (and use a schema that declares it), or assert the unclaimed fallback on purpose.

## Review Focus

1. Paste `<table>` with `islands: []`: each cell's content as its own block, in order, nothing throws. With `[table]`: a table with the same cells as before this change (including a rowspan/colspan source), and a figure inside a cell is a figure when `[table, figure]` are listed.
2. A host island claiming `<aside data-tone>` (test-local `callout` with `fromHtml`): pasted HTML containing that aside between two paragraphs yields paragraph, host paragraph + callout, paragraph; the aside's inner content is not also pasted as text. The same aside pasted with the caret in a list item is claimed too. A custom tag (`<my-callout>`) is claimed.
3. Two listed islands both claim the same element: the first in the list wins; the second is not asked (spy).
4. `<p><img src="assets/<64 hex>.png"></p>` with `[figure]`: one figure, no stray empty paragraph beyond the host; with `[]`: the alt text as a paragraph.
5. Markdown paste `![alt](assets/<64 hex>.png)` with `[figure]`: a figure stored with props `{asset, alt}` and slots `caption`, `media`; with `[]`: the alt paragraph. Inside a list item (the `intoList` path) the same.
6. A `fromHtml` that returns a run whose island type the schema does not declare: say what happens (refused commit / drawn placeholder) and pin it with a test; do not add a guard unless it is one line.

---

### Task 1: paste asks the islands; the insertion module goes

**Files:**
- Modify: `packages/view-dom/src/islands/island-view.ts`, `packages/view-dom/src/clipboard-html.ts`, `packages/view-dom/src/input.ts`, `packages/view-dom/src/mount.ts`, `packages/view-dom/src/index.ts` (export `PasteCtx`), `packages/island-table/src/index.ts`, `packages/island-figure/src/index.ts`, `packages/editor/src/index.ts`, `packages/test-islands/src/index.ts` if needed, and the paste tests (`git grep -l -E "htmlContent|planEdit|paste" -- "packages/**/*.test.ts"`)
- Modify: `scripts/schema-is-explicit.test.ts`
- Delete: `packages/editor/src/block-insertion.ts`, `packages/editor/src/block-insertion.test.ts` (5 tests), `packages/editor/src/block-insertion.engine.test.ts` (4 tests) — counts by grep of `test(`/`it(`; confirm from the runner

- [ ] **Step 1: Tests first** for Review Focus 1–6, in the existing paste test files (HTML: beside the current table/figure paste tests; mounted: `packages/view-dom/src/mount.paste.test.ts`; island-specific grids in `packages/island-table/src/table.test.ts`).
- [ ] **Step 2: Run; record red.**
- [ ] **Step 3: The seam.** `PasteCtx`, `Island.fromHtml`, the ask in `element`, the unclaimed tag rules, threading from `mount`.
- [ ] **Step 4: The islands.** `table.fromHtml`, `figure.fromHtml`; delete `Builder.figure`, `Builder.table`; markdown image through the hook.
- [ ] **Step 5: Delete the insertion module** and its export; fix whatever imported it.
- [ ] **Step 6: Sweep.** `git grep -n -E "\"table\"|\"figure\"|\"file\"" -- packages/view-dom/src ":(exclude)*.test.ts"`: no hit. `git grep -n -E "block-insertion|insertionSiteAt|blockInsertionOps" -- packages scripts`: no hit. Comments say what is true now.
- [ ] **Step 7: Typecheck, full suite, commit.** Report `git diff --numstat` for non-test source against the base. Subject: `Paste asks the listed islands; view-dom names no island type`

---

After Task 1: review, then the branch report and the merge question to Julian. Do not merge or push without his answer.
