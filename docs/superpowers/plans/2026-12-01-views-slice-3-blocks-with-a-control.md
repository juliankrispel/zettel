# Views Slice 3: Blocks With A Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The task item's checkbox, the details block's summary and toggle, and the ordered list's start number are drawn by their default views, so `view-dom`'s renderer and reconciler name no block type.

**Architecture:** A block view gets a second argument, `ctx`, with `setAttr` (change one of the block's declared attributes) and `text` (name the element that holds the block's own text). Whatever the view puts inside the element it returns belongs to the view: core records those nodes when the view returns and never reads, moves or removes them. The three defaults become ordinary entries of `defaultViews` that emit exactly today's DOM.

**Tech Stack:** TypeScript monorepo (`packages/*`), vitest, jsdom.

**Spec:** `docs/superpowers/specs/2026-11-26-schema-design.md` ("Phase 2, slice 2, as built"). Approved by Julian on 2026-12-01 as shown in the design artifact ("Proposal: views slice 3, blocks with a control"): "Yes".

## Global Constraints

- Work on branch `views-slice-3`. Never commit on `main`. Never push.
- Never run any `pnpm` command. Do not touch any `package.json` or the lockfile.
- Shell: one plain command per call. No `cd` prefix, no `;`, `&&` or pipes, no `node -e`.
- No scripted edits over source (`sed`, `perl`, codemods). Every change is an Edit or Write call; `git mv` / `git rm` for whole files.
- Stage by explicit path. Never `git add -A`, `git add .` or `git add -u`. Check `git diff --cached --stat` before each commit. Leave the untracked `.claude/` directory alone.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Every commit typechecks on its own.
- Typecheck: `node scripts/typecheck-all.mjs` must print `typecheck-all: clean`. Demos and e2e are not typechecked: edit by reading.
- Suite: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: the same command plus ONE path, no other flags). Baseline at `96d6841`: 253 files, 2075 passed, 6 skipped, 0 failed.
- The report derives the new totals from the baseline by naming each added, deleted and rewritten test. A file that reports `(0 test)` is a failure.
- No compatibility layers. Delete what the change makes dead. No comments that narrate the change. Less code is better: this slice should REMOVE more non-test source lines than it adds; report the numbers either way. Cite tests by name.
- Every test that shows a rule holds is also shown red once (say how; restore).
- Types are part of the product: no `any`, no cast in a public signature, no `unknown` handed to a host where a declaration says what the value is.
- With no `views` passed, the DOM of a task item, a details block and an ordered list is exactly what it is today (tags, classes, attributes, child order), and checking a box, toggling details and pasting a copied task behave as today. Existing tests' DOM expectations are not edited, with the two exceptions named under "Interfaces".

## Interfaces

```ts
// packages/view-dom/src/islands/island-view.ts
export interface BlockCtx<A extends AttrTypes = AttrTypes> {
  /** Changes one attribute of this block as one undoable change. Same contract as an island's
   *  `setAttr`: throws for an undeclared name, a value of the wrong type, or a call while the view
   *  is drawing; does nothing where there is no mount (`render`, `renderInert`, bare `reconcile`)
   *  and nothing once this element has left the mount. Inside another change it runs after it. */
  readonly setAttr: <K extends keyof A & string>(name: K, value: AttrValue<A[K]>) => void;
  /** Names the element inside the view's output that holds the block's own text. Not called: the
   *  text goes directly in the returned element. Child blocks always go in the returned element. */
  readonly text: (el: HTMLElement) => void;
}
export interface Block<A …> { readonly definition: BlockDef<A>; view?(attrs: AttrValues<A>, ctx: BlockCtx<A>): HTMLElement }
```

- **What the view returns inside its element is the view's.** When the view returns, core records as view-owned every node inside the returned element EXCEPT the text host named by `ctx.text` and that host's ancestors (a `WeakSet`, as inline-object elements are recorded). The text host is where typing happens: input inside it is handled and its text is checked like any block's. Core's own content (text, mark wrappers, islands, the caret filler, child blocks) goes AFTER the view-owned nodes of the element it is placed in. A view-owned node is never read as document text, never moved or removed by reconcile, is skipped by the divergence walk (`liveInlineLeaves`), and an input event whose target is inside one is ignored by the mount (today's `isCardPartEvent`). On replacement of the block's element view-owned nodes stay behind with the old element.
- **The rule "a block view must return an empty element" is gone** (the throw and its tests; rewrite them to pin that content in the returned element survives and is not read as text). Marks keep their empty-element rule.
- **`ctx.text(el)`**: `el` must be inside the returned element (throw `block view "<name>": ctx.text takes an element inside the one it returns` when the view has returned and it is not); the text host is kept against the block's element (replacing `summaryOf` and `inlineHostForBlock`).
- **`ctx.setAttr`** for a block: read how the island route works (`viewsByType(views, setAttr)` callback, `loop.runExclusive`, `slotPath` for a block inside an island's slot) and how today's `toggleTaskCheckbox` in mount.ts writes `checked`; reuse the model's existing way to write a block attribute. One route for both kinds if that is fewer lines.
- **Reuse rule (changed, and simpler):** what an element was built from is the block type plus the canonical JSON of the FITTING attributes the view was handed. Same key → the element stays and the view is NOT called. Different key → the view is called and its element replaces the old one; text, islands and child blocks move across (slice 2's path), view-owned nodes stay behind. The `outerHTML` comparison and the view call on every visit are deleted. Reason: a control's listener closes over the attributes it was drawn with, so an element kept across an attribute change would write stale values. Permitted expectation changes, and no others:
  - slice 2's "checking a task and changing an ordered list's start keep the li / ol element" → the element is replaced, the caret's text node and the selection survive, child blocks keep their elements;
  - slice 2's "changing an attribute the view ignores keeps the element" → it is replaced (an attribute the entry does not DECLARE still keeps it);
  - the empty-element tests (above);
  - a test that holds a reference to a task's `<li>`, an `<ol>` or a checkbox ACROSS a change of `checked` or `start` may re-query the element; what it asserts about the DOM's content may not change. List each by name.
- **Default views** (in `default-views.ts`, emitting today's DOM exactly — read `taskCheckbox`, `refreshTaskCheckbox`, `inlineHostForBlock`, `syncOrderedListStart` and copy every class and attribute, including `data-z-checked`, `z-task-list-item`, `data-z-task-checkbox`, `aria-label`, `data-z-card-part`, `data-z-details-toggle`, `contenteditable="false"`):
  - `list-item`: `<li>`; when `attrs.checked` is a boolean, the checkbox first, whose click calls `preventDefault` and `ctx.setAttr("checked", !checked)`.
  - `details`: `<details>` holding `<summary>` with the toggle button; `ctx.text(summary)`; a click on the summary outside the toggle is prevented (today's core `onClick` branch).
  - `ordered-list`: `<ol>`, with `start` when `attrs.start` is a safe integer.
- **Deleted from core:** `taskStateOf`, `taskCheckbox`, `refreshTaskCheckbox` and its fast-path condition, `inlineHostForBlock`, `summaryOf`, `syncOrderedListStart`, `DETAILS_TOGGLE_ATTR`, `CARD_PART_ATTR` as a core concept (the default details view may still write the attribute on its toggle, because paste strips `[data-z-card-part]` from copied HTML: say so in one comment), mount's `onClick` checkbox and summary branches, and `toggleTaskCheckbox` if nothing else calls it (say what does).
- **Left as is, and listed in the report without change:** `needsBr`'s `list-item`/`details` test in `captureInline`; the `selectionchange` normalisation in mount.ts that looks for `LI` and `data-z-task-checkbox` (generalise it to "the caret sits in a block element before a view-owned node" ONLY if that is fewer lines and its existing tests pass untouched); `selection.ts`'s `DETAILS`/`SUMMARY`; everything in `clipboard-html.ts` and `input.ts`; the editing commands in mount.ts.

## Review Focus

1. Types: in `view(defineBlock("callout", { attrs: { collapsed: "boolean" } }), (attrs, ctx) => …)`, `ctx.setAttr("collapsed", true)` compiles; `ctx.setAttr("collapsed", "yes")` and `ctx.setAttr("open", true)` are type errors (`@ts-expect-error` in `view-types.test.ts`).
2. A host block with a control: a view that appends a `<button>` and calls `ctx.setAttr` on click. Through `mount`: the click changes the attribute as ONE undoable change (undo restores, redo reapplies); the redraw shows the new state; typing in the block before and after works; the button's text is never read as document text (divergence oracle stays clean; `blockTextOf` unchanged).
2a. Stale closure: a view whose button calls `ctx.setAttr("collapsed", !attrs.collapsed)` and draws nothing for `collapsed`; two clicks toggle the attribute twice (re-query the button between clicks).
2b. A peer's change (`applyExternal`) to `checked` while a composition is active in that item, using the harness in `mount.composition.test.ts`: report what happens to the composing text node and the selection, and whether the redraw is deferred until the composition ends. Pin what is true; do not make it pass by changing core. If the composing text node is moved to a new element mid-composition, say so prominently in the report.
3. Typing through `mount` inside a `ctx.text` host inserts text (the host is not treated as a control). `ctx.text(inner)`: the block's text lands in `inner`, child blocks in the outer element; caret mapping (`domPointToOffset`/`offsetToDomPoint`) round-trips inside `inner`; `ctx.text` with an element outside the output throws.
4. `ctx.setAttr` contract: undeclared name throws; wrong type throws; called while drawing throws; under bare `render` it does nothing; after the element left the mount it does nothing; a block inside a table cell (island slot) writes to the right block.
5. Defaults unchanged: the existing task, details and ordered-list test files pass with expectations untouched (name the files); checking a box through a real click on the default view's checkbox writes `checked` and is undoable; a copied checked task pastes checked.
6. Replacement on check: the rewritten slice-2 test (see "Reuse rule"); a task item with a nested list keeps the nested list's elements.
7. A view-owned node between renders: reconcile after typing never removes or reorders the host block's button; a view-owned node is not swept as stale inline content.
8. Retype with controls both ways (task item ↔ paragraph, details ↔ paragraph): slice 2's tests pass untouched.
9. A peer's change to `checked` (`applyExternal`) redraws the box.

---

### Task 1: a block view owns its controls and writes its attributes

**Files:**
- Modify: `packages/view-dom/src/islands/island-view.ts`, `default-views.ts`, `render.ts`, `reconcile.ts`, `mount.ts`, `index.ts`, `packages/editor/src/index.ts`
- Test: `packages/view-dom/src/block-ctx.test.ts` (new), `block-views.test.ts`, `view-types.test.ts`

- [ ] **Step 1: Tests first** for Review Focus 1–4, 6, 7, 9 with a host block; record red.
- [ ] **Step 2:** `BlockCtx`, view-owned nodes, `ctx.text`, core content placed after view-owned nodes; the empty-element rule for blocks removed. Typecheck, suite, commit (`WIP:` allowed only if it typechecks).
- [ ] **Step 3:** `ctx.setAttr` for blocks through the mount. Typecheck, suite, commit.
- [ ] **Step 4:** The three default views; delete the core code they replace. Review Focus 5 and 8 hold with untouched tests. Typecheck, suite.
- [ ] **Step 5: Sweep.** `git grep -n -E "\"(list-item|ordered-list|details)\"|SUMMARY|taskStateOf|taskCheckbox|inlineHostForBlock|summaryOf|syncOrderedListStart|CARD_PART_ATTR|DETAILS_TOGGLE_ATTR" -- packages/view-dom/src/render.ts packages/view-dom/src/reconcile.ts`: the only hit allowed is `needsBr`'s line; report the output. List what mount.ts, selection.ts, clipboard-html.ts and input.ts still name.
- [ ] **Step 6: Typecheck, full suite, commit.** Report `git diff --numstat` for non-test source against the task's base. Subject: `A block view owns its controls and writes its attributes`

---

After Task 1: whole-branch review, then the branch report and the merge question to Julian. Do not merge or push without his answer.
