# A View Sets Its Own Attributes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An island view changes one of its island's declared attributes with `ctx.setAttr(name, value)`; the figure's private resize event and the editor's listener for it are deleted.

**Architecture:** `IslandRenderCtx` gains `setAttr`. Unlike `slot` and `blocks` it is called after drawing, from the view's event handlers. Under a mount it is a local commit of `setIslandAttr(islandId, name, value, freshId, path)` through the same route as `handle.dispatchRoot` (one undo step, `onCommit`), with the island's path resolved by the mount at call time. With no mount it does nothing.

**Tech Stack:** TypeScript monorepo (`packages/*`), vitest, jsdom.

**Spec:** `docs/superpowers/specs/2026-11-28-islands-as-data-design.md` ("Islands claim paste, as built", limits: the editor's resize listener). Approved by Julian on 2026-12-01 as shown in the design artifact ("Proposal: a view changes its own attributes"): "sounds good".

## Global Constraints

- Work on branch `view-sets-attr`. Never commit on `main`. Never push.
- Never run any `pnpm` command. Do not touch any `package.json` or the lockfile.
- Shell: one plain command per call. No `cd` prefix, no `;`, `&&` or pipes, no `node -e`.
- No scripted edits over source. Every change is an Edit or Write call.
- Stage by explicit path. Never `git add -A`, `git add .` or `git add -u`. Check `git diff --cached --stat` before each commit. Leave the untracked `.claude/` directory alone.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Typecheck: `node scripts/typecheck-all.mjs` must print `typecheck-all: clean`.
- Suite: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: the same command plus ONE path, no other flags). Baseline at `fbbaa07`: 248 files, 1999 passed, 6 skipped, 0 failed.
- The report derives the new totals from the baseline by naming each added, deleted and rewritten test. A file that reports `(0 test)` is a failure.
- No compatibility shims. Delete what the change makes dead. No comments that narrate the change. Less code is better: this step should remove more non-test source than it adds; report the numbers either way. Cite tests by name.
- Every test that shows a rule holds is also shown red once (say how; restore).
- What a user sees when resizing a figure in the editor does not change (drag, arrow keys, focus kept on the handle, one undo step).

## Interfaces

```ts
// packages/view-dom/src/islands/island-view.ts
export interface IslandRenderCtx {
  readonly zid; readonly slot; readonly blocks;   // unchanged
  /** Changes one declared attribute of this island: one local change, one undo step. May be
   *  called at any time after `render`, from the view's own handlers. Throws for a name the
   *  island's definition does not declare. Does nothing where there is no mount to change
   *  (`render`, `renderInert`, bare `reconcile`), and nothing once the island is gone. */
  readonly setAttr: (name: string, value: string | number | boolean) => void;
}
```

- **Declared check, synchronous, in the render ctx:** the lookup built from `islands` keeps each island's definition beside its view; `setAttr` throws `setAttr: island "<type>" declares no attribute "<name>"` to its caller before anything else. (Read `AttrValue`/the mark value type in `@zettel/model` and use that type for `value` if it is the same set.)
- **Reaching the mount:** by an internal callback the mount hands down with the lookup it already builds once per mount (`viewsByType` / `reconcileWith` in `render.ts` / `reconcile.ts`), NOT by a DOM event (a listener's exception does not reach the caller) and with no new public option on `render`, `renderInert` or `reconcile`. Least code wins; say what you chose.
- **While drawing:** a `setAttr` call made before `render` has returned (the ctx's existing `drawn.done` flag is still false) throws `setAttr: called while drawing`; a view must not commit inside the DOM sync that is drawing it.
- **Re-entry:** a handler can fire during a DOM sync (a `blur` when its element is replaced). Read what `loop.runExclusive` does when entered from inside itself and pin `setAttr`'s behaviour there with a test; it must not corrupt the sync. Report what it does.
- **Finding the path:** from the island's own element (the one `view.render` returned, which the ctx closure can hold once render returns), walk up through ancestor elements carrying `data-z-slot="<islandZid>|<key>"` to the mount root, outermost first; that is the path. An element no longer connected under this mount's root: do nothing. (`enumerateHostBindings` in `mount.ts` shows the mount binds only top-level islands' regions; do not add a document search.) If an existing helper already turns an element into a path, use it.
- **The mount's own name-to-view map** (built in the start-up check loop) and `viewsByType` both need the definition beside the view; keep one form.
- **The mount's side:** resolve the island's path at call time (it may be nested in another island's slot; the caret may be anywhere or nowhere), then commit `setIslandAttr(id, name, value, alloc.alloc(1)[0]!, path)` exactly as `handle.dispatchRoot` does (exclusive section, DOM sync, undo entry, `onCommit`). An island that no longer exists in the document: do nothing. A refused commit throws to the caller of `setAttr`, as any local commit does. If the mount has a read-only / not-editable capability, `setAttr` does nothing there: read `MountCapabilities` and say what you found.
- **The figure** (`packages/island-figure/src/index.ts`): `commit` calls `ctx.setAttr("width", width)`; the `zettel-image-resize` event is gone. Keep `selectFigure()` and the focus restoration unless a test shows one is dead; say which.
- **The editor** (`packages/editor/src/editor.ts`): `resizeImage`, both listener lines, and the imports only it used (`isImageWidth`, `findIslandAt`, `setIslandAttr` if unused) are deleted. Today `resizeImage` also dispatches an `input` event on the root after writing; find out whether anything (tests, other editor code) relies on it, keep that behaviour only if something does, and report.
- `isImageWidth` stays in the figure package if the view still uses it; its export goes if nothing outside imports it.
- A value of the wrong type for the declared attribute (`setAttr("width", "wide")`): report what happens today (refused commit, stored anyway, ignored on read) and pin it with a test; add no validation beyond one line.

## Review Focus

1. Bare `mount` (no editor package) with `[figure]`: an arrow key on the resize handle changes the stored width; one `undo` restores it; `onCommit` fired once.
2. A figure inside a table cell, caret in the root document (and again with no selection at all): the resize lands on that figure.
3. A host island (test-local callout, `tone: "string"`) whose view calls `ctx.setAttr("tone", "warn")` on click: the attribute changes and the view redraws with it; `ctx.setAttr("colour", "red")` throws to the caller and the document is untouched.
4. `render(tree, { islands })` and `renderInert` with no mount: a declared `setAttr` does nothing and does not throw; an undeclared one still throws.
5. A handler kept from an element that has since been rebuilt (the attribute change itself rebuilds the shell) calls `setAttr` again: the change lands on the same island (by id), or is ignored — pin whichever is true; it must not throw or write elsewhere. After a peer deletes the island (`applyExternal`): does nothing.
6. Two mounts on one page each drawing the same document: `setAttr` from a view in mount A commits through A only.
7. A view that calls `ctx.setAttr` inside its `render`: throws, and the mount still comes up (or say exactly what state it is left in). A `setAttr` from a handler that fires during a DOM sync: pinned per "Re-entry".
8. Through `createEditor` with default options: ArrowRight on the figure's resize handle stores a specific width, the image shows it, focus is back on the handle, and one `editor.undo()` restores the earlier width.

Test notes: no test fires `zettel-image-resize` today, so the resize gesture is untested at base. In jsdom `clientWidth` is 0 and `getBoundingClientRect()` is all zeros, so the figure's `clamp` returns 1 for every input: stub `clientWidth` and `getBoundingClientRect` on the elements in the test; do not change `clamp`.

---

### Task 1: `ctx.setAttr`; the resize event goes

**Files:**
- Modify: `packages/view-dom/src/islands/island-view.ts`, `packages/view-dom/src/render.ts`, `packages/view-dom/src/reconcile.ts`, `packages/view-dom/src/mount.ts`, `packages/island-figure/src/index.ts`, `packages/editor/src/editor.ts`
- Test: `packages/view-dom/src/ctx-set-attr.test.ts` (new; Review Focus 1–7), `packages/editor/src/editor.islands.test.ts` (Review Focus 8)

- [ ] **Step 1: Tests first** for Review Focus 1–8 and the wrong-type case.
- [ ] **Step 2: Run; record red.**
- [ ] **Step 3: The ctx member, the declared check, the route to the mount, the mount's commit.**
- [ ] **Step 4: The figure calls it; the editor's listener and dead imports are deleted.**
- [ ] **Step 5: Sweep.** `git grep -n -E "zettel-image-resize|resizeImage" -- packages`: no hit. `git grep -n "\"figure\"" -- packages/editor/src ":(exclude)*.test.ts"`: no hit. Comments (`island-view.ts` header, `render.ts` ctx comment, the figure header) say what is true now.
- [ ] **Step 6: Typecheck, full suite, commit.** Report `git diff --numstat` for non-test source against the base. Subject: `A view sets its own attributes; the figure's resize event is gone`

---

After Task 1: review, then the branch report and the merge question to Julian. Do not merge or push without his answer.
