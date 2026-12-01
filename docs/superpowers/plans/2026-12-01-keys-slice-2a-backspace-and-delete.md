# Keys slice 2a: Backspace and Delete at a block's edge

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan. One task.

**Goal:** The rules for Backspace at a block's start and Delete at a block's end become commands in the default keymap, built from one structural operation a host can use too.

**Architecture:** `commands.ts` gains block structure on the handle (`parent`, `children`), two neighbour functions, two edge tests and the operation `join`. `default-keys.ts` gains three commands bound to `Backspace` and `Delete`. In `mount.ts`, `onKeyDown` asks the keymaps for Backspace and Delete where its structural branches were; those branches and `mergeIntoPrevious`, `mergeWithChildren`, `mergeForward` go. What is not vocabulary stays in core after the keymaps. Ordinary character deletion and the generic cross-block join stay on the beforeinput path, untouched.

**Spec:** `docs/superpowers/specs/2026-11-26-schema-design.md`, "Commands and keys" and "Phase 3, slice 1, as built". Julian was shown the slice-2 proposal on 2026-12-01 and, after asking why the selection has a `kind`, said "Lets keep it and continue". The proposal's two listed decisions (keep the level-2/3 heading oversight in Delete; an edit's selection given by block id) were offered, not individually answered: they are Claude's calls made on "continue", to be restated in the report.

## Global Constraints

- Less code is better: delete what this replaces and report `git diff --numstat` for non-test source. Target: non-test source does not grow.
- Types: no `unknown`, `any` or cast in a public signature.
- New core code names no block type. `default-keys.ts` is where `list-item` and `details` are named.
- Behaviour with the default keys is unchanged. These pass untouched: `mount.backspace.test.ts`, `mount.void-backspace.test.ts`, `mount.forwarddelete.test.ts`, `mount.list-edges.test.ts`, `mount.list-outdent.test.ts`, `mount.outdent-children.test.ts`, `mount.listdepth.test.ts`, `mount.details.test.ts`, `mount.blockquote.test.ts`, `mount.undo.test.ts`, `mount.composition.test.ts`, `mount.capabilities.test.ts`, `mount.table.test.ts`, everything in `commands.test.ts` except where this plan changes `Edit.selection`, and everything under `packages/editor/src`.
- Do not touch Tab, `indentItem`, `outdentItem`, `outdentOne`, Enter, paste, `planEdit`, or the other commit tails.
- Shell and process rules are in the dispatch.

## Interfaces

```ts
// commands.ts
export interface BlockHandle {
  // …slice 1's fields, plus:
  readonly parent: BlockHandle | undefined;          // the container it is drawn in; undefined at the root
  readonly children: readonly BlockHandle[];         // the blocks drawn inside it, in order
}

export const blockBefore: (state: EditorState, block: BlockHandle) => BlockHandle | undefined;
export const blockAfter: (state: EditorState, block: BlockHandle) => BlockHandle | undefined;
export const atBlockStart: (s: EditorSelection) => boolean;   // a cursor at offset 0
export const atBlockEnd: (s: EditorSelection) => boolean;     // a cursor at block.length

// Joins `block` onto the block before it: its text follows that block's text, its child blocks
// become that block's children, and the caret lands at the join. Null when there is no block
// before it, when that block holds no text of its own (a container: the text would land under
// it), or when the schema does not let that block hold the children.
export const join: (state: EditorState, block: BlockHandle) => Edit | null;

export interface EditPoint { readonly block: PositionId; readonly offset: number }
export interface Edit {
  readonly ops?: readonly Op[];
  readonly selection?: { readonly anchor: EditPoint; readonly focus?: EditPoint };   // focus omitted: a caret
  readonly nextMarks?: ReadonlySet<string>;
}
```

- **`parent`/`children` are what the reader sees:** read from the projected tree the binding already holds for drawing (find it; do not project again per key). They are getters; a handle is a view into one state. `blockBefore`/`blockAfter` are the previous and next block in document order, CONTAINERS INCLUDED: exactly today's `mergeHost` (the live marker with the greatest offset before the block's own) and `nextMarkerAt` (the live marker with the smallest offset after it). They skip nothing; a `list` or `blockquote` marker is returned as a block. That is what lets `pullIntoListItem` answer `{}` before a nested list instead of letting the generic delete reach a container marker.
- **"Holds no text of its own":** use whatever the schema or projection already uses to tell a text block from a container (the projection must know, to draw). If nothing decides it, STOP and report; do not invent a list of names.
- **Getters are lazy.** Commands now run on every Backspace and Delete keydown, mid-text included: a handle computes `parent`/`children` only when read, and the default commands check `kind` and the offset before touching them.
- **`Edit.selection` changes type** (slice 1 took `EditorSelection`). `toggleMark`/`setMark` return points built from the state's selection (`{ block: p.block.id, offset: p.offset }`); `applyEdit` resolves ids against the post-commit document. A point naming a block the document does not hold: the caret falls back to the clamped pre-edit selection, and the undo entry is still pushed (this closes slice 1's recorded throw-after-commit).
- **`join`** is today's `mergeWithChildren` generalised: one `indent` op per child onto the block before, then the 1-wide splice deleting `block`'s marker; selection `{ anchor: { block: before.id, offset: before.length } }`. The schema check replaces the hard-coded "host must be a list-item".

## Behaviour

`defaultKeys` gains (in `default-keys.ts`, each a named exported command so a host can reuse or omit it):

```ts
Backspace: [joinListItem, joinAfterDetails], "Shift-Backspace": [joinListItem, joinAfterDetails],
Delete: [pullIntoListItem], "Shift-Delete": [pullIntoListItem],
```

(Today's branches ignore Shift; the key strings do not, so both forms are bound. Test: `Shift-Backspace at a list item's start joins as Backspace does`.)

- **`joinListItem`**: cursor at the start of a `list-item` that is not the first item of its list → `join(state, block)`; when `join` returns null there (the block before cannot hold the children) → `{}` (claimed, nothing changes; today's "pathological" bail). First item of its list → `null` (core's outdent takes it, below).
- **`joinAfterDetails`**: cursor at the start of a root-level block with no children whose `blockBefore` sits directly inside a `details` → `join`.
- **`pullIntoListItem`**: cursor at the end of a `list-item` with a `blockAfter` whose marker is the very next position (today's `y.off === r.lo`): when that block's type is `list-item`, `paragraph` or `heading` → `join(state, thatBlock)`; any other type → `{}`. (`heading-2` and `heading-3` are deliberately NOT in the list: that is today's behaviour, and Julian asked for it kept and pinned. Add the test `Delete at the end of a list item before a level-2 heading changes nothing (kept oversight)`.)

In `onKeyDown`, for an unmodified Backspace or Delete, after the atomic-island branch:

1. The keymaps' commands for the key, through `claim` (so `handled` suppresses the residual beforeinput, as `markHandled()` did), for any selection: commands narrow on `kind`, and the defaults return `null` for a range, which then takes the normal delete path as today. Not during composition.
2. Unclaimed Backspace at a block's start, in this order, all core, none naming a type except the last:
   - the WebKit refusal for an empty first block with no children (unchanged; its `bi.type !== "list-item"` exclusion stays ONLY if a test needs it once the keymap runs first — try without, report);
   - the empty block after an island (`commitEmptyBlockBeforeIsland`, unchanged; same note about its exclusion);
   - **temporary, until Tab is lifted in slice 3:** a first `list-item` of its list → `outdentItem`. One commented line saying so. "First of its list" is read from the SAME drawn structure `joinListItem` reads (build the handle; do not use `hasPrecedingSibling` here), so the two can never both decline one document.

**Precedence, pinned before any change.** Today the empty-block-after-an-island rule runs BEFORE the details rule; with the keymaps first, `joinAfterDetails` would win. FIRST, on the untouched code, write and run the test `Backspace in an empty block after a details that ends in a table` (a `details` whose last block ends in a table island, then an empty root paragraph, caret in it, Backspace) asserting the document, the selection and the undo result it produces today. It must give the same result after the change. If the natural implementation differs, make `joinAfterDetails` decline (`null`) in exactly that situation by the smallest means and report what you did.
3. Anything else falls through to beforeinput, as today.

`Backspace` and `Delete` (and their Shift forms if they reach the keymaps the same way; verify) leave slice 1's `undispatched` set. A host binding for them now runs before the defaults when listed first.

Counters: today's branches bump `bailed` on their controlled no-ops. A `{}` edit does not. If an untouched test asserts `bailed()` for one of these, STOP and report it; otherwise the counter no longer counts them (say so).

## Review Focus

1. A host block: `Backspace` at the start of a host's `callout` child bound to `join` joins it onto the block before, children carried, one undo step, caret at the join, and undo restores the caret.
2. `join` where the block before cannot hold the children by the schema returns null and changes nothing.
3. `parent`/`children` on a document that needs repair (a block whose stored parent is not where it is drawn — find how `projection`'s tests build one): the handle reports where it is drawn.
4. A host keymap listed first overrides `Backspace` in a list item; `keys: []` leaves a list-item Backspace to core's last resort without corrupting (pin what happens).
5. The same rules inside a table cell (a list in a cell), and the residual `deleteContentBackward` beforeinput after a claimed Backspace is prevented and applies nothing.

## Task 1

**Files:** modify `packages/view-dom/src/commands.ts`, `default-keys.ts`, `mount.ts`, `index.ts`, `packages/editor/src/index.ts`; tests in `packages/view-dom/src/commands.test.ts` (extend) and a new `packages/view-dom/src/join.test.ts`.

- [ ] **Step 1: failing tests**, through `mount` with real key events, named:
  - `join carries a block's children onto the block before it and puts the caret at the join`
  - `join returns null when the block before cannot hold the children`
  - `a host binds Backspace to join for its own block` (Review Focus 1, with undo)
  - `a block handle's parent and children are where the block is drawn` (incl. the repair document)
  - `blockBefore and blockAfter return a container when it is the neighbour`
  - `join on a container's first child changes nothing` (the block before holds no text)
  - `Delete at the end of a list item before a nested list changes nothing and is prevented`
  - `a list item drawn first but stored after a sibling: Backspace is claimed by exactly one rule` (the repair document)
  - `keys: [] and Backspace at the start of a later list item that has children` (pin what happens to the children; report it)
  - `atBlockStart and atBlockEnd count positions, not characters` (a block holding an inline object)
  - `a host keymap listed first takes Backspace in a list item`
  - `keys: [] leaves Backspace at a list item's start to core` (pin the result)
  - `Backspace in a list inside a table cell joins in that cell`
  - `a claimed Backspace prevents its deleteContentBackward`
  - `Delete at the end of a list item before a level-2 heading changes nothing (kept oversight)`
  - `an edit's selection naming a block the document does not hold leaves a valid caret and one undo step`
- [ ] **Step 2:** run; each red for the stated reason.
- [ ] **Step 3:** implement; delete `mergeIntoPrevious`, `mergeWithChildren`, `mergeForward` and the two structural branches.
- [ ] **Step 4:** `node scripts/typecheck-all.mjs` clean; `node scripts/with-fresh-tmpdir.mjs npx vitest run` 0 failed (baseline 256 files, 2129 passed, 6 skipped).
- [ ] **Step 5:** commit, one behaviour per commit where that is natural (handle structure; `join` and `Edit.selection`; Backspace; Delete), each typechecking and green.
