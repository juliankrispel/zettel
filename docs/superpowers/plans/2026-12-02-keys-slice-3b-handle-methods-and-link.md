# Keys slice 3b: the handle's named methods and Cmd+K become commands — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan. Two tasks, in order; steps use checkbox (`- [ ]`) syntax.

**Goal:** `MountHandle` loses `toggleList`, `todoList`, `details`, `setBlockType`, `toggleMark` and `link`, and `mount` loses `promptFor` and its Cmd+K rule; each becomes a command a host passes to `handle.run` or binds to a key.

**Architecture:** The four structural methods in `mount.ts` (about 300 lines that name `list-item`, `list`, `details`, `paragraph`) are rewritten as commands in `default-keys.ts` on `BlockHandle`, `selectedBlocks` and `state.after`, as slice 3a did for Tab. Task 1 builds the commands and turns the handle methods into one-line `run` wrappers, so the existing tests prove the commands. Task 2 deletes the wrappers and moves the tests to `run`.

**Tech Stack:** TypeScript, vitest (jsdom), Playwright.

**Spec:** `docs/superpowers/specs/2026-11-26-schema-design.md` (phase 3; "slice 3a, as built" is the model for this slice). Proposal approved by Julian 2026-12-02.

## Global Constraints

- Shell: plain single commands only. No `cd` prefix, no `;`, `&&`, pipes, no `node -e`. Typecheck: `node scripts/typecheck-all.mjs`. Tests: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: append ONE path, no `-t`). Never run `pnpm`.
- Edit files with Edit/Write only; no scripted sweeps. `git mv`/`git rm` are fine.
- Stage explicit paths; never `git add -A`, `git add .`, `git add -u`. Never push. Commit on `keys-slice-3b` only. `git commit` takes the whole index: check `git status` first.
- Every commit message ends with `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Do not dispatch subagents. Do not run Playwright (the controller does).
- Less code is better: delete what a change replaces; report non-test lines added and removed against the base commit.
- Public types are derived from declarations; no `unknown` handed to a host; a block or mark is named by its definition (`BlockDef`, `MarkDef`), not a string.
- Core (`mount.ts`, `input.ts`) must not gain a block, mark or key name.
- If a gate's allowlisted count must move, STOP and report old and new counts.

## Public surface after this slice

`default-keys.ts` (re-exported by `@zettel/view-dom` and `@zettel/editor`):

```ts
export const toggleList: Command        // a list item leaves its list; any other block becomes a bullet item
export const toggleTodoList: Command    // the selected blocks become todo items, unchecked
export const wrapInDetails: Command     // the selected blocks, under their common parent, go inside a new details
export const setBlockType: <A extends AttrTypes>(block: BlockDef<A>) => Command
export const promptLink: (ask?: (current: string | undefined) => string | null) => Command
// defaultBindings gains:  "Mod-k": [promptLink()]
```

`promptLink`'s default `ask` is `(current) => window.prompt("Link URL:", current ?? "")`.

**Removed public surface (Task 2):** `MountHandle.toggleList`, `.todoList`, `.details`, `.setBlockType`, `.toggleMark`, `.link`; the `mount` option `promptFor`. `createEditor` in `@zettel/editor` keeps `bold()`, `italic()`, `underline()`, `strikethrough()`, `code()`, `link(url)`, `toggleList()`, `todoList()`, `details()`, `setBlockType(type)` as one-line calls to `run`; its own `promptFor` option goes (a host passes `promptLink(ask)` in its keymap). If `createEditor` has no way to pass `keys` through to `mount`, STOP and report.

## Decisions (controller's; record disagreements in the report, do not silently diverge)

1. **The document each command produces is today's**, op for op where the drawn tree and the record agree: which blocks are taken (the selected blocks, containers left out, reduced to those with no selected ancestor), joining a compatible list before and folding compatible lists after (`adjacentCompatibleLists`, `mergeListIntoOps` stay the tools for that), a list item leaving its list (later siblings to a new list, an emptied list removed), `checked` added only where a block has none, details refused where the schema does not allow it, one undo step. Several blocks are built one against the result of the last through `state.after`.
2. **Selection after the edit is the selection the person had, by block id and offset, direction kept** (the `kept` helper from 3a). DELIBERATE CHANGE where several blocks are selected: today the selection grows to the first block's start and the last block's end. `wrapInDetails` is the exception and keeps today's result: the new summary text selected.
3. **What counts in `bailed`.** A command returns `{}` where today's method does `bailed++` and nothing else, and null where it returns without counting. `handle.run` counts a bail when its command returns an edit that asks for nothing (`{}`), as a claimed key does. If an existing test needs anything else, STOP and report it.
4. **`setBlockType(block)` takes a definition.** `setBlockType(defaultBlocks["list-item"])` makes bullet items (today's `type === "list-item"` branch). The handle wrapper in Task 1 and `createEditor.setBlockType(type: string)` look the definition up in the schema and do nothing for a name it does not hold; say in the report what today's method does with an unknown name.
5. **Cmd+K.** `promptLink` over a range asks, then returns `setMark(link, url || null)`'s edit, or `{}` when the person cancels; at a cursor or island it returns `{}` (today: prevented, counted as a bail). It reads the current value with `uniformLinkValue`. Core's `tryLink`, its `mod && key === "k"` branch and `promptFor` are deleted. Pin first that a collapsed Cmd+K is prevented and counted, and that a residual `beforeinput` in the same task is still swallowed.
6. **Which surface a wrapper acts on** (the root or a table cell holding the selection) must not change: check what `run` uses against what `toggleList` uses today (`activeBinding()`), and if they differ STOP and report.
7. Delete from `mount.ts` everything only these methods used (`toggleList`, `setBlockType`, `details`, `setSelectedListItems`, `todoList`, its private `selectedBlocks`, `unlistSplitOps`, `contentEndOf`, and any helper left without a caller). `activeMarks`, `ToggleMark`, `TOGGLE_MARKS`, the ArrowLeft rule and the paste fold stay.

## Review Focus

- A selection from a paragraph through two list items into a heading, then each command: which blocks change, and the selection is kept.
- `toggleList` on a nested list item with siblings after it and children under it.
- `toggleTodoList` on a block between two todo lists: one list results.
- `setBlockType(heading)` on a list's only item: the emptied list is removed.
- `wrapInDetails` over blocks with different parents, and where the schema refuses.
- Each command with the selection in a table cell.
- Cmd+K: cancel, empty string (removes the link), a range already linked (the prompt shows its URL).

## Task 1: the commands, with the handle methods as wrappers

**Files:**
- Modify: `packages/view-dom/src/default-keys.ts`, `packages/view-dom/src/mount.ts`, `packages/view-dom/src/index.ts`, `packages/editor/src/index.ts`
- Create: `packages/view-dom/src/block-commands.test.ts`

- [ ] **Step 1: Pin today's behaviour on the base, no source change:** the Review Focus cases (through the handle methods and a real Cmd+K keydown), plus the selection after each method for one and for several blocks. All pass on the base. Commit.
- [ ] **Step 2: Write the five commands.** Bind `"Mod-k": [promptLink()]`. Make `handle.toggleList/todoList/details/setBlockType/toggleMark/link` one-line `run` wrappers; delete the old bodies and helpers (decision 7), `tryLink`, the Cmd+K branch. `promptFor` stays for this task only, passed into the default binding's `ask` in whatever way is smallest; say how in the report.
- [ ] **Step 3: Existing tests are the parity pins.** Do not edit them except where decision 2 changes an asserted selection; list every edit by test name. Anything else red: STOP and report.
- [ ] **Step 4:** `node scripts/typecheck-all.mjs` clean; full suite green. Commit. Report.

## Task 2: delete the wrappers

**Files:**
- Modify: `packages/view-dom/src/mount.ts`, `packages/editor/src/editor.ts`, `packages/view-dom/demo/playground.ts`, and every test that calls a removed method or passes `promptFor`.

- [ ] **Step 1:** Remove the six methods from `MountHandle` and `promptFor` from `mount`'s and `createEditor`'s options. `createEditor`'s methods call `run` (decision 4 for `setBlockType`).
- [ ] **Step 2:** Move each test call site to `handle.run(command)` by hand, changing nothing else in the test; a test of `promptFor` passes `keys` with `promptLink(ask)` instead. Report the number of call sites changed per file.
- [ ] **Step 3:** `node scripts/typecheck-all.mjs` clean; full suite green. Commit separately from Task 1. Report (status, commits, totals, non-test lines added/removed vs the base, deliberate differences, edited tests, anything in the plan that was wrong).
