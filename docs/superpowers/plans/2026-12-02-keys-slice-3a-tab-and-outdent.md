# Keys slice 3a: Tab, Shift-Tab and every outdent — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan. One task; steps use checkbox (`- [ ]`) syntax.

**Goal:** Indenting and outdenting list items stop being editor code and become commands in the default keymap; the editor's key handling no longer calls `indentItem` or `outdentItem`.

**Architecture:** `mount.ts` asks the keymaps for Tab and Shift-Tab like any other key. Four list commands in `default-keys.ts` replace `indentItem`, `outdentItem`, the Backspace fallback and the empty-item Enter rule. They read the drawn tree through `BlockHandle` (`parent`, `children`) instead of scanning the record, and move several items by building each move against `state.after(ops)`.

**Tech Stack:** TypeScript, vitest (jsdom), Playwright.

**Spec:** `docs/superpowers/specs/2026-11-26-schema-design.md` (phase 3; slices 1, 2a, 2b as built). Proposal approved by Julian 2026-12-02 ("the proposal looks good, the defaultbinding lets fix it in this round").

## Global Constraints

- Shell: plain single commands only. No `cd` prefix, no `;`, `&&`, pipes, no `node -e`. Typecheck: `node scripts/typecheck-all.mjs`. Tests: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: append ONE path, no `-t`). Never run `pnpm`.
- Edit files with Edit/Write only; no scripted sweeps. `git mv`/`git rm` are fine.
- Stage explicit paths; never `git add -A`, `git add .`, `git add -u`. Never push. Commit on `keys-slice-3a` only.
- Every commit message ends with `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Do not dispatch subagents. Do not run Playwright (the controller does).
- Less code is better: delete what a change replaces; report non-test lines added and removed against the base commit.
- Public types are derived from declarations; no `unknown` handed to a host.
- Core (`mount.ts`, `input.ts`) must not gain a block, mark or key name.

## Public surface after this slice (`commands.ts`, re-exported by `@zettel/view-dom` and `@zettel/editor`)

```ts
interface EditorState {
  // ...existing members
  /** This state once `ops` are applied: the same selection, by block id and offset. A command
   *  that moves several blocks builds each move against the result of the last. Throws when a
   *  block of the selection is no longer drawn. */
  after(ops: readonly Op[]): EditorState;
}

/** The blocks the selection touches, in document order, as drawn: the start block, then each
 *  block after it up to and including the end block. Containers are included. */
selectedBlocks(state: EditorState): readonly BlockHandle[]

/** Claims a key and changes nothing. */
const stay: Command   // () => ({})
```

`default-keys.ts`:

```ts
export const indentListItem: Command
export const outdentListItem: Command
export const outdentFirstListItem: Command   // Backspace at the start of a list's first item
export const leaveEmptyListItem: Command     // Enter at a cursor in an empty list item

export const defaultBindings = {
  // ...existing bindings
  Tab: [indentListItem, stay],
  "Shift-Tab": [outdentListItem, stay],
  Backspace: [joinListItem, outdentFirstListItem, joinAfterDetails],
  "Shift-Backspace": [joinListItem, outdentFirstListItem, joinAfterDetails],
  Enter: [leaveEmptyListItem, splitListItem, leaveQuote, splitInQuote, splitQuote, splitInDetails],
} satisfies Record<string, readonly Command[]>;
export const defaultKeys: readonly Keymap[] = [keymap(defaultBindings)];
```

A host drops a default key with `keymap({ ...defaultBindings, Tab: [], "Shift-Tab": [] })`.

**Removed public surface:** `MountCapabilities.indent`. A surface with no nesting passes a keymap without Tab and Shift-Tab; the browser then moves focus, as `indent: false` does today.

## Decisions (controller's; record disagreements in the report, do not silently diverge)

1. **Behaviour of the four commands is today's**, item for item: which items move (the selected list items reduced to those with no selected list-item ancestor), document order for indent and reverse order for outdent, the sub-list joined or created (keeping `list` vs `ordered-list`), trailing siblings following an outdented item, an emptied list removed, one undo step. `indentListItem`/`outdentListItem` return null when the selection holds no list item (then `stay` claims) and `{}` when it holds some but none can move. Both count in `bailed`, as today.
2. **Selection after the edit is the selection the person had, by block id and offset, direction kept**, for one item and for many. DELIBERATE CHANGE for several items: today the selection grows to span the first item's start to the last item's end. No caret arithmetic (`caretShift`) survives.
3. **Tab during composition:** keymap commands are not asked while composing, as for every key, and an unclaimed Tab is not prevented. DELIBERATE CHANGE (today Tab indents mid-composition). Pin it.
4. **`leaveEmptyListItem` must be reached in exactly the cases the core rule is reached today** (an empty list item with a list parent, at a cursor), ahead of `splitListItem`. If the keymaps are not asked on some path where the core rule fires today (see how Enter asks them only for a split intent, and skips them when `carveFor` is defined), stop and report NEEDS_CONTEXT with the case.
5. **`after`** applies the ops as the existing `advanceProbe` does (same clock, same hint recording) and draws handles for the result with the surface's own filter (`showBlock`). Its handles are built lazily. A one-item Tab must call `after` zero times; k items, at most k − 1. Gate that with a counted test (count projections or `after` calls, not time).
6. **ArrowLeft at the start of a list item stays in core.** Out of scope.
7. `toggleList`, `todoList`, `setBlockType`, `details` and the helpers only they use stay in `mount.ts` (slice 3b). Delete from `mount.ts` everything only Tab, Shift-Tab, the Backspace fallback and the Enter rule used: the Tab branch, `indentItem`, `outdentItem`, `indentOne`, `outdentOne`, `selectedRootItems`, and anything else left without a caller.
8. `"Tab"` and `"Shift-Tab"` leave the `undispatched` set in `mount.ts` and the refused-keys table in `commands.test.ts`.

## Review Focus

- A selection that starts in a paragraph and ends in a list (and the reverse): only the list items move; the selection is kept.
- Tab on the first item of a list with a later item also selected: the first is skipped, the later one moves.
- Shift-Tab on a nested item with siblings after it: they become its children, in order; the emptied sub-list is removed.
- A numbered list: sub-lists and continuations stay numbered.
- A list item under a container the reading made up (no id) or beside a hidden block: nothing throws; state what happens.

## Task 1: Tab, Shift-Tab and outdent as commands

**Files:**
- Modify: `packages/view-dom/src/commands.ts`, `packages/view-dom/src/default-keys.ts`, `packages/view-dom/src/mount.ts`, `packages/view-dom/src/index.ts`, `packages/editor/src/index.ts`
- Modify (tests): `packages/view-dom/src/commands.test.ts`, `packages/view-dom/src/mount.capabilities.test.ts`, and any gate whose allowlisted count moves (`scripts/whole-record-allowlist.ts`, `sel-rebuilders.scan.gate.test.ts`): STOP and report the old and new counts before changing a gate.
- Create: `packages/view-dom/src/indent.test.ts`

- [ ] **Step 1: Pin today's behaviour first, on the base commit, with no source change.** In `indent.test.ts`, driving real `keydown`/`beforeinput` events with default keys, write tests that pass on the base for: Tab in a paragraph (prevented, document unchanged, `bailed` +1); Tab during composition (record what happens); Backspace at the start of a list's first item; Enter in an empty list item at a cursor; the five Review Focus cases; the selection after a one-item and a three-item Tab and Shift-Tab. Existing files (`mount.list-indent.test.ts`, `mount.list-outdent.test.ts`, `mount.list-multiselect.test.ts`, `mount.outdent-children.test.ts`, `mount.listdepth.test.ts`, `mount.list-edges.test.ts`) are parity pins: do not edit them except where decision 2 or 3 changes an assertion, and list every such edit in the report.
- [ ] **Step 2: Run the file; all pass on the base. Commit the pins.**
- [ ] **Step 3: Add `after`, `selectedBlocks`, `stay`** with unit tests in `commands.test.ts` (`after`: handles reflect the applied ops; selection kept by id; throws when a selection block is no longer drawn. `selectedBlocks`: cursor, range within one block, range across a list and a paragraph, selected island).
- [ ] **Step 4: Write the four commands and `defaultBindings`; route Tab and Shift-Tab through the keymaps; delete the core rules and helpers (decision 7); delete `capabilities.indent`** and rewrite its tests in `mount.capabilities.test.ts` with `keys`.
- [ ] **Step 5: Update the pins that decisions 2 and 3 change; add the counted gate (decision 5); add a test that `keymap({ ...defaultBindings, Tab: [], "Shift-Tab": [] })` leaves Tab unprevented.**
- [ ] **Step 6: `node scripts/typecheck-all.mjs` clean; `node scripts/with-fresh-tmpdir.mjs npx vitest run` all pass.**
- [ ] **Step 7: Commit in reviewable pieces. Write the report** (status, commits, test totals, non-test lines added/removed vs the base, every deliberate behaviour difference found, every edit to an existing test, anything in the plan that was wrong).
