# Keys slice 2b: Enter

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan. One task.

**Goal:** What Enter does in a list item, a quote and a details becomes commands in the default keymap, built from one operation, `split`, that a host can use for its own blocks.

**Architecture:** `commands.ts` gains `split`. `default-keys.ts` gains the Enter commands, bound to `Enter`. In `mount.ts` the `insertParagraph` beforeinput asks the keymaps first; the context fold for `split` intents (the list-item, blockquote and details branches) goes, and with it whatever of `planEdit`'s split case no caller reaches any more. Core keeps the plain split as the last resort, Enter inside a code block, and (until slice 3 lifts Tab) the empty list item's outdent.

**Spec:** `docs/superpowers/specs/2026-11-26-schema-design.md`, "Commands and keys", "Phase 3, slice 1, as built", "Phase 3, slice 2a, as built".

## Global Constraints

- Less code is better: delete what this replaces; report `git diff --numstat` for non-test source. Target: non-test source does not grow.
- Types: no `unknown`, `any` or cast in a public signature; a block's attributes are typed from its definition, as `toggleMark` types a mark from its `MarkDef`.
- New core code names no block type. `default-keys.ts` is where `list-item`, `blockquote`, `details`, `paragraph` and the headings are named.
- Behaviour with the default keys is unchanged except where this plan says so. These pass untouched: `mount.list.test.ts`, `mount.listsplit.test.ts`, `mount.list-edges.test.ts`, `mount.list-indent.test.ts`, `mount.list-outdent.test.ts`, `mount.list-multiselect.test.ts`, `mount.listdepth.test.ts`, `mount.outdent-children.test.ts`, `mount.todo.test.ts`, `mount.blockquote.test.ts`, `mount.details.test.ts`, `mount.fence-enter.test.ts`, `mount.gboard.test.ts`, `mount.input.test.ts`, `mount.backspace.test.ts`, `mount.forwarddelete.test.ts`, `mount.undo.test.ts`, `mount.composition.test.ts`, `mount.table.test.ts`, `mount.paste.test.ts`, `mount.hidden-region-delete.test.ts`, `mount.showblock-insert.test.ts`, `reading-migration.test.ts`, `reading-probe-chain.test.ts`, `join.test.ts`, `commands.test.ts`, everything under `packages/editor/src` and `packages/view-dom/e2e`.
- Allowed test changes: in `mount.capabilities.test.ts`, only the tests of `inheritQuoteContextOnSplit` (see Behaviour); in `input.test.ts`, only deleting tests of `planEdit` branches this slice deletes (list each by name).
- Do not touch Tab, `indentItem`, `outdentItem`, `outdentOne`, paste (its `sibling` / `container` / `into` / `tail` fold and `planEdit`'s paste case stay exactly as they are), Backspace, Delete.
- Shell and process rules are in the dispatch.

## Interfaces

```ts
// commands.ts
// Splits at the selection: a range is deleted first, then what follows the caret in its block
// moves into a new block, and the caret lands at that block's start. The new block is the
// schema's text block at the top level unless `as` says otherwise. Null for an island selection.
export const split: <A extends AttrTypes = {}>(state: EditorState, as?: {
  readonly block: BlockDef<A>;                    // the model's block definition type (find its real name)
  readonly attrs?: Partial<AttrValues<A>>;        // set on the new block
  readonly parent?: BlockHandle;                  // the new block's parent; omitted: the top level
  readonly takeChildren?: boolean;                // the split block's children move under the new block
}) => Edit | null;
```

- Ops, for a selection `[lo, hi)` in document offsets: one splice at `lo` deleting `hi - lo` and inserting the new marker (parent set on the marker); then, for each attribute, the id-anchored mark on the new marker that today's `checkedMark` writes for `checked` (generalise it; if the model cannot set a non-boolean attribute on a marker minted in the same transaction, STOP and report); then, with `takeChildren`, one `indent` per child of the block holding `lo` onto the new marker. Selection `{ anchor: { block: newId, offset: 0 } }`. Op and id order must match today's `planEdit` split for the list-item case (marker id, liveness id, checked mark, adopts) unless an untouched test shows the order is free; report which.
- A block definition for each built-in must be reachable the way `defaultMarks.bold` is; if the model exports none for blocks, STOP and report what exists.
- Nothing else is added to `commands.ts`. Leaving a container and turning a block into another type need no new operation: the default commands use the model's `turnInto` and `indent` with `state.id()`.

## Behaviour

`defaultKeys` gains `Enter: [splitListItem, leaveQuote, splitInQuote, splitQuote, splitInDetails]`, each a named exported command in `default-keys.ts`. All read the block at the selection's START, as today's fold reads `blockInfo(lo)`, and (except where noted) apply to a cursor or a range.

- **`splitListItem`**: in a `list-item` with a parent that is not empty-with-a-cursor → `split` as a `list-item` with the same parent, `takeChildren: true`, and `attrs: { checked: false }` when the item carries a boolean `checked`. An EMPTY item with a cursor → `null` (core outdents it, below). An empty item with a range: whatever today's code does (it reaches `emptyExit`); reproduce and pin, or STOP if it cannot be reached.
- **`leaveQuote`**: a cursor or range starting in an EMPTY `paragraph` / `heading` / `heading-2` / `heading-3` whose parent is a `blockquote`, or in an empty `blockquote` with no children → the block becomes a top-level `paragraph` (`turnInto` + `indent` to the root), nothing is deleted even for a range, and the edit names an explicit caret at the range's start (today's `caretAfter: lo`). This is today's `emptyExit`.
- **`splitInQuote`**: a non-empty one of those four types inside a `blockquote` → `split` as a `paragraph` in that quote. In a `blockquote` that has children → `split` as a `paragraph` whose parent is the quote itself.
- **`splitQuote`**: a `blockquote` with text and no children → today's `container` normalisation (two `paragraph` markers inside the quote; caret in the second). Built in `default-keys.ts` from model ops; ops and caret exactly as `planEdit`'s `container` branch produces today.
- **`splitInDetails`**: a block that is not a `details` and whose parent is a `details` → `split` as a `paragraph` in that details.

The keymaps are asked exactly WHERE THE FOLD SITS TODAY: after `intentOf`, only when the intent is a `split`, and with THE INTENT'S range (the `lo`/`hi` `onInput` already resolved, never a fresh `resolveRange()`). So Enter mid-line in a code block never reaches a command (it is a newline, as today), and Enter on a code block's empty last line reaches the commands as a range over that line's newline (today's converted split `{lo - 1, lo}`), which is how a code block inside a details keeps its exit paragraph inside the details. Undo must restore the REAL pre-edit selection (`selBefore`, direction included), not that synthetic range: `applyEdit`'s `before` is the real one. Say on `Enter`'s doc comment that in a code block a command sees only that one case.

1. **Temporary, until Tab is lifted in slice 3:** an empty `list-item` with a parent and a cursor → `outdentItem`, kept exactly where it is, BEFORE the keymaps (as today).
2. When `carveFor(lo, hi)` is not `undefined` (the range covers a region this surface hides), the keymaps are NOT asked: core's plain split carves. One commented line. **Deliberate change:** today such an Enter keeps the list-item or quoted sibling; now the new block is a top-level text block. Pin on base what today gives (`Enter over a range from a list item across a hidden block`: the new block's type and parent), then the new result.
3. Otherwise the keymaps' `Enter` commands run (prevented when claimed; applied by `applyEdit`; one undo step).
4. Unclaimed: the plain split through `planEdit`, as today.

**The commit tail differs from the native one in three ways; all kept as `applyEdit` has them:** armed marks are cleared (the native tail clears them for a split too); the commit label is `"edit"` in both; the burst is reset (a native split starts a fresh group and typing after it does not join it). Pin on base, then keep: `Mod-b at a caret, then Enter, then typing` (what marks the typed text has) and `Enter, type, one undo removes only the typing`.

`Enter` is bound like a key but fires only on that input, never on keydown: exclude it from the keydown dispatch (a bound `Enter` must not run twice or run during composition). `Shift-Enter` is not changed by this slice.

**The capability `inheritQuoteContextOnSplit` is deleted** (option, doc comment, the `quoteFold` reads). A host that wants no quote structure from Enter passes a keymap without `splitInQuote` and `splitQuote`; `leaveQuote` stays. Rewrite that capability's tests in `mount.capabilities.test.ts` to say so with `keys`, asserting the same documents they assert today. Its own commit. Not an exact replacement, pin it: a leaf `blockquote` directly inside a `details` with such a keymap is now split by `splitInDetails` (a paragraph in the details) where the capability gave the plain split (`a quote inside a details, with a keymap that leaves quotes flat`).

`planEdit`'s split case: delete `emptyExit`, `container`, `sibling`, `adopt` handling and their `Intent` fields IF no caller remains (paste has its own case; verify). Keep the plain split and its carve. `Intent` and `planEdit` are exported from `packages/view-dom/src/index.ts`: list every public field removed in the report.

Pin on base FIRST, then keep (if the schema does not let a details hold a code block, say so and drop these two): `Enter mid-line in a code block inside a details adds a line` and `Enter on the empty last line of a code block inside a details leaves a paragraph inside the details`, the second with undo restoring the caret.

## Review Focus

1. A host's `callout` block: `Enter` bound to `(s) => split(s, { block: callout, attrs: { tone: "warn" } })` in a callout makes a second callout with that attribute, typed from the definition; one undo step; undo and redo restore the selection.
2. Enter over a RANGE inside one list item, and over a range from one list item into the next: same document and caret as today.
3. Enter in a todo item with a sub-list: the new item is unchecked and the sub-list follows it.
4. Enter over a range that covers a hidden region (`showBlock`): the keymaps are not asked, the hidden region survives.
5. `keys: []`: Enter in a list item, in a quoted paragraph and in a details child each give the plain split; pin the three documents and report whether any is malformed (a paragraph marker with a list as parent is NOT produced, since the plain split is top-level; say what the reader sees).

## Task 1

**Files:** `packages/view-dom/src/commands.ts`, `default-keys.ts`, `mount.ts`, `input.ts`, `index.ts`, `packages/editor/src/index.ts`; tests in a new `packages/view-dom/src/split.test.ts`, plus the two allowed files.

- [ ] **Step 1: failing tests** in `split.test.ts`, through `mount` with a real `insertParagraph` beforeinput, named:
  - `split makes the schema's text block at the top level and puts the caret at its start`
  - `split deletes a range first`
  - `split sets the new block's type, parent and attributes from a definition` (Review Focus 1, with undo and redo)
  - `split with takeChildren moves the split block's children under the new block`
  - `split returns null for an island selection`
  - `a host keymap listed first takes Enter in a list item`
  - `a bound Enter does not run on keydown, and not while composing`
  - `Enter over a range inside a list item` and `Enter over a range from one list item into the next` (pin on the untouched code FIRST, then keep)
  - `Enter in a todo item with a sub-list` (pin first, then keep)
  - `Enter over a range that covers a hidden region does not ask the keymaps`
  - `keys: [] and Enter in a list item`, `… in a quoted paragraph`, `… in a details child`
  - `a keymap without splitInQuote and splitQuote leaves a quote flat on Enter, and leaveQuote still leaves it`
  - `Enter in a list inside a table cell splits in that cell`
  - `an insertLineBreak that follows a plain Enter keydown asks the Enter commands`
- [ ] **Step 2:** run; each red for the stated reason (the pins green on base).
- [ ] **Step 3:** implement; delete the fold and the dead `planEdit` branches.
- [ ] **Step 4:** `node scripts/typecheck-all.mjs` clean; `node scripts/with-fresh-tmpdir.mjs npx vitest run` 0 failed (baseline 256 files passed, 2158 passed, 6 skipped).
- [ ] **Step 5:** commit, one behaviour per commit where natural (`split`; Enter in a list item; Enter in a quote; Enter in a details; the capability), each typechecking and green.
