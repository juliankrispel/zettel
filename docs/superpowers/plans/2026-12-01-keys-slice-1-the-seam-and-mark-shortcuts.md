# Keys slice 1: the command seam and the mark shortcuts

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan. One task.

**Goal:** A host binds a key to a command; core's mark shortcuts become the default keymap, applied through one path.

**Architecture:** `packages/view-dom/src/commands.ts` holds the public types (`Command`, `EditorState`, `Selection`, `Edit`), `keymap`, and the two mark command factories. `default-keys.ts` holds `defaultKeys`. `mount` takes `keys`, turns a keydown or a `format*` beforeinput into a key string, builds the state, tries the commands in list order and applies the first edit through one `applyEdit`, which replaces `doMark`. Everything structural (Enter, Backspace, Tab, lists, paste) stays where it is.

**Spec:** `docs/superpowers/specs/2026-11-26-schema-design.md`, "Commands and keys". Where this plan and that section differ (below), this plan is the decision for slice 1.

## Global Constraints

- Less code is better. Delete what this replaces: `doMark`, `tryFormat`, the `plainMarkKey` and `inputMark` tables, the body of the binding's `toggleMark`. Report `git diff --numstat` for non-test source.
- Leverage types: commands take definitions (`MarkDef`), not strings; no `unknown` or `any` in a public signature; no cast in a public signature.
- Core names no mark in the new code. `default-keys.ts` is the only new place that names `bold`, `italic`, `underline`, `strikethrough`.
- Behaviour for a host that passes no `keys` is unchanged. These test files pass untouched: `mount.marks.test.ts`, `mount.pending.test.ts`, `mount.links.test.ts`, `mount.code-mark.test.ts`, `mount.api.test.ts`, `mount.undo.test.ts`, `mount.selection-direction.test.ts`, `mount.capabilities.test.ts`, `mount.composition.test.ts`, and everything under `packages/editor/src`.
- `Mod` means `metaKey || ctrlKey`, as today. No platform detection.
- The other commit tails (`commitOps`, `dispatch`, the typing path, undo/redo) are not touched.

## Interfaces

```ts
// packages/view-dom/src/commands.ts
export type Command = (state: EditorState) => Edit | null;   // null: not mine. {}: mine, nothing changes.

export interface EditorState {
  readonly doc: Doc;
  readonly schema: Schema;
  readonly selection: Selection;
  readonly nextMarks?: ReadonlySet<string>;   // set only after a mark was toggled at this cursor
  id(): PositionId;                            // a fresh id for an op; an unused one leaves a harmless gap
}

export interface BlockHandle {                 // the spec's `Block`; that name is taken by the view entry type
  readonly id: PositionId;
  readonly type: string;
  readonly attrs: Readonly<Record<string, unknown>>;
  readonly text: string;
  readonly length: number;                     // positions, not characters
  readonly isEmpty: boolean;
}                                              // parent/children come in slice 2
export interface Point { readonly block: BlockHandle; readonly offset: number }
export type Selection =
  | { readonly kind: "cursor"; readonly block: BlockHandle; readonly offset: number }
  | { readonly kind: "range"; readonly anchor: Point; readonly focus: Point; readonly start: Point; readonly end: Point }
  | { readonly kind: "island"; readonly island: { readonly id: PositionId; readonly type: string } };

export interface Edit {
  readonly ops?: readonly Op[];
  readonly selection?: Selection;              // where the selection goes; omitted: stays as the state had it
  readonly nextMarks?: ReadonlySet<string>;
}

export interface Keymap { readonly bindings: Readonly<Record<string, readonly Command[]>> }
export const keymap: (bindings: Record<string, readonly Command[]>) => Keymap;

export const toggleMark: (mark: MarkDef<undefined>) => Command;
export const setMark: <V extends AttrType>(mark: MarkDef<V>, value: AttrValue<V> | null) => Command;   // null removes
```

(Adjust the generic bound of `setMark` to whatever `MarkDef<V>` actually constrains `V` to in `packages/model/src/schema.ts`; the requirement is that `setMark(link, 5)` and `toggleMark(link)` are type errors and `setMark(link, "https://…")` is not.)

- **Rule for signatures:** what a host binds is a `Command` or a function returning one. (Operations a command composes, state first and returning an `Edit`, arrive in slice 2.)
- **Key strings:** modifiers in the fixed order `Mod-`, `Alt-`, `Shift-`, then `KeyboardEvent.key` lowercased when it is one character: `"Mod-b"`, `"Mod-Shift-x"`. A beforeinput type is bound as `"input:formatBold"`. `keymap` throws on a string it cannot parse (wrong modifier order, empty), naming the string.
- **`mount(el, doc, { keys?: readonly Keymap[] })`**, default `defaultKeys`. For a key, commands are tried in list order, then array order; the first non-null `Edit` wins. `createEditor` passes `keys` through.
- **`defaultKeys`** (`packages/view-dom/src/default-keys.ts`, exported from view-dom and re-exported by `@zettel/editor` with `keymap`, `toggleMark`, `setMark` and the types): `Mod-b`, `Mod-i`, `Mod-u`, `Mod-Shift-x` and `input:formatBold|formatItalic|formatUnderline|formatStrikeThrough`, each `toggleMark(defaultMarks.<name>)`.
- **`handle.run(command): boolean`** on `MountHandle` (routed to the active binding inside `loop.runExclusive`, like `toggleMark`) and on `Editor`: builds the state from the live selection, applies the edit, returns whether the command returned one. The handle's `toggleMark(name)` becomes `run(toggleMark(<that mark's definition from the schema>))` and its `link(url)` becomes `run(setMark(<link's definition>, url || null))`; their signatures do not change.

## Behaviour

- **`toggleMark(mark)`**
  - range: remove when every position in it has the mark, else add over all of it (today's `markIntentOf`). `Edit { ops, selection: the same range }`.
  - cursor: `Edit { nextMarks }` = (`state.nextMarks` if set, else the schema's plain marks that are `true` at the caret) with this mark toggled. No ops.
  - island selection: `null`.
- **`setMark(mark, value)`**: range only (add with the value, or remove for `null`); cursor or island: `null`.
- **`applyEdit(state, edit)`**, one function per binding, replacing `doMark` exactly:
  - with ops: `clearPending()` if a pending toggle is armed; a fresh undo group; `tx` with `origin: "user"`, committed as `"edit"`; `syncDom()`; write the selection (the edit's, else the state's); `pushUndo({ group, selBefore, selAfter })` where `selBefore` is the selection of the state the command saw, direction included, never a fresh read; `redoStack = []`; `resetBurst()`.
  - with `nextMarks` and no ops: today's `setPendingToggle` effect (no document change, no undo entry, `notify()`).
  - `{}`: nothing.
- **A typed character takes `nextMarks`.** The consume path (`mount.ts`, "Pending-format consumption") iterates the armed names, not `TOGGLE_MARKS`, so a host's plain mark works. It still only ADDS marks: un-toggling a mark at a caret inside marked text does not un-mark the typed character. That is today's behaviour; keep it and pin it with one test so the limit is visible.
- **Dispatch.** On keydown (after the existing island, ArrowLeft, Tab, Backspace, Delete and undo branches, where the mark table was) and on a `format*` beforeinput (where `inputMark` was): make the key string; if nothing is bound, behave as today for an unbound key (keydown: fall through; `format*` input: `preventDefault`, `bailed++`, so native formatting never reaches the DOM). Build the state: for keydown from the live selection; for beforeinput from `getTargetRanges()` through the existing `chooseRange` valve (keep the `fallbacks`/`multiRange` counters), taking direction from the live selection. No resolvable selection: not claimed (input: `bailed++`). Try the commands. First non-null edit: `preventDefault`; apply it unless `handled` is already set; `markHandled()`. All null: not claimed (input: `bailed++`, not prevented, as today's collapsed case… except that a cursor now returns a `nextMarks` edit, as `tryFormat` did).
- **The `handled` guard stays in core:** one gesture fires keydown and `formatBold`; the edit is applied once and both are prevented.
- **A command that throws** is skipped (the next command is tried) and the error goes to the existing skip sink (`onSkip`, or whatever `mount` already reports refusals through; if there is none, `console.error` and say so in the report).
- **Cmd+K stays in core this slice.** `tryLink` keeps the prompt and the `handled`/`bailed` handling, and commits through `applyEdit` with the edit `setMark(link definition, url)` returns. A command cannot yet ask the host a question; that is slice 3.
- `activeMarks()` output is unchanged for the default marks. (It does not report a host's mark; recorded, not fixed here.)

## Review Focus

1. A host's plain mark at a collapsed caret, then typing: the typed text carries it. Today's consume path only knows `TOGGLE_MARKS`.
2. The dual signal: `Mod-b` keydown plus `formatBold` beforeinput in one task applies once, for a host-bound key too.
3. Keys reach nested surfaces: `Mod-b` with the selection in a table cell and in a figure caption.
4. `keys: []`: `Mod-b` does nothing and is not prevented; a `formatBold` beforeinput over a range is prevented and changes nothing.
5. Undo's restored selection after a command applied to a backward range is backward.

## Task 1

**Files:** create `packages/view-dom/src/commands.ts`, `default-keys.ts`, `commands.test.ts` (jsdom), `command-types.test.ts`; modify `mount.ts`, `index.ts`, `packages/editor/src/editor.ts`, `packages/editor/src/index.ts`.

- [ ] **Step 1: failing tests** in `commands.test.ts`, each through `mount` with real `KeyboardEvent`/`InputEvent`s dispatched on the root (model on `mount.marks.test.ts` and `mount.pending.test.ts`). `highlight = defineMark("highlight")` with a view returning `<mark>`, a schema that declares it, `keys: [keymap({ "Mod-Shift-h": [toggleMark(highlight.definition)] }), ...defaultKeys]`:
  - `a host key toggles a host mark over a range, on then off, each one undo step, the range still selected`
  - `a host mark toggled at a collapsed caret marks the next typed text, and one undo removes text and mark`
  - `un-toggling a mark at a caret inside marked text does not un-mark the typed character (today's limit)`
  - `a keydown and its formatBold beforeinput apply the mark once`; and the same for a host key bound to both `"Mod-Shift-h"` and an `input:` type
  - `Mod-b with the selection in a table cell bolds in that cell`; `… in a figure caption …`
  - `keys: [] leaves Mod-b alone and refuses formatBold`
  - `a host keymap listed first wins the key; listed after defaultKeys it loses`
  - `a command returning {} claims the key: prevented, no commit, no undo entry`
  - `a command that throws is skipped and the next one runs`
  - `undo after a command on a backward range restores a backward range`
  - `handle.run returns whether the command had an edit`; `setMark sets and removes a valued mark over a range and returns null at a cursor`
  - `keymap throws on a key string it cannot parse`
  - `a command sees a cursor as kind "cursor" with the block's type, text and offset, and a range's start/end in document order with anchor/focus as selected`
- [ ] **Step 2:** `command-types.test.ts` with `@ts-expect-error` for `toggleMark(defaultMarks.link)` and `setMark(defaultMarks.link, 5)`, and a passing `setMark(defaultMarks.link, "https://x")`.
- [ ] **Step 3:** run them; each fails for the stated reason (report the line).
- [ ] **Step 4:** implement. Delete `doMark`, `tryFormat`, both tables.
- [ ] **Step 5:** `node scripts/typecheck-all.mjs` prints `typecheck-all: clean`; `node scripts/with-fresh-tmpdir.mjs npx vitest run` is 254+ files, 0 failed (baseline 2102 passed, 6 skipped).
- [ ] **Step 6:** commit (stage by explicit path).
