# Shell block menu — row 24 plan and insertion boundary

**Status:** plan only, paused at `advisor/claude`. Branch `cc/block-menu`, worktree
`.worktrees/block-menu`, base `0198592b`. No implementation or merge authorized by this plan.
Julian owns merge; the capability return earns a minor version and changelog entry at merge.

## Evidence read

- `specs/2026-09-02-quiet-chrome-audit.md`: row 24 retains Table and Details; W8 excludes
  Question creation/editing forever from the new shell and preserves existing cards as read-only
  testimony; W9 governs dismissal, focus, clearing presentation state, and lane containment.
- `tools/newsprint/web/block-menu.tsx`: behavior reference only. Its ordinary commands,
  local Details builder, and client-backed Table insertion are different write paths.
- `packages/editor/src/editor.ts`, its public `index.ts`, `input-rule-ops.ts`, and
  `packages/view-dom/src/mount.ts`: actual editor command, selection, dispatch, and keyboard seams.
- `editor-mount-contract.ts`, `editor-mount.ts`, `.shell/toolbar.ts`, and `.shell/main.ts`:
  chrome wraps the returned mount and cleans up with `editor.destroy()`.
- `quiet-chrome-parity-specimen.zettel`, read through `zettel read` and `read --comments`:
  seeded in `0d30ea3f`, completed in `fb0f538a`, both 2026-09-05. It contains the Details
  specimen and its long body. Its open proposal remains untouched.
- Paper **Colophon quiet**, board **Collapsible — closed and open** (`NK-0`), inspected as
  a literal board screenshot. The 2px spine, 16px summary inset, additional 22px body inset,
  10px summary/body gap, 14px open bottom padding, and rotating triangle are already in
  `.shell/document.css`. Table dress is also already present there.

## Boundary requiring advisor review before code

The supplied base has no named editor block-insertion API, insertion-eligibility query, or unified
insertion vocabulary. `Editor.dispatchRoot(ops, { select })` exists, but it is the generic commit
seam for **caller-built** operations. It does not choose a block, validate an insertion location,
or build Table/Details. `boundaryAfterBlock` supplies an offset, not those missing decisions.

Specifically, legacy Table calls `Writer.insertTable(3, 3, afterBlock)`, which goes through
`client.edit` and `postAndApply`; Details is built locally by `detailsBlock` and sent through
`editor.dispatch`. `editor.details()` wraps selected blocks; it is not the legacy insertion
operation. Reusing the legacy menu would inherit those paths and its Question write imports.

The current keyboard convention is **`/`**, owned by legacy `onSlash` at a collapsed caret
whose preceding block text is whitespace. Core does **not** reserve `/` as a menu key. The
proposal restores that convention at the stricter eligible empty-block location. Enter remains
ordinary editing in the document; it activates an item only while the menu owns focus.

- Which insertion contract should this fenced shell adapter consume?
  - **Recommended: identify the existing door/commit intended by the kickoff**, or land the missing editor-owned insertion contract as a separately approved prerequisite, then consume it here.
  - Explicitly accept `dispatchRoot` plus shell-owned operation construction and eligibility as the intended door; this changes the ownership assumption and needs a revised plan before code.

No shell-local fallback builder, copied legacy DOM policy, core modification, or second client
writer will be introduced while that question is open.

## Vocabulary, traced rather than inferred

There is no unified door vocabulary to quote yet. These are the exact existing ordinary entries
and command/rule names that the approved door must account for; the menu must not silently drop
one or add a block merely because the model supports it.

| Label | Existing command or input-rule vocabulary |
|---|---|
| Paragraph | `setBlockType("paragraph")`; ground state, deliberately absent from `BlockFeature` |
| Heading 1 | `setBlockType("heading")` |
| Heading 2 | `setBlockType("heading-2")` |
| Heading 3 | `setBlockType("heading-3")` |
| Bulleted list | `toggleList()`; input rule `list-item`, container `list` |
| Numbered list | `inputRuleOps`: `ordered-list-item`, `consume: 0`, `start: 1`; container `ordered-list` |
| Todo list | `todoList()`; input rule `task-list-item`, container `list`, checked mark |
| Blockquote | `setBlockType("blockquote")` |
| Code block | `setBlockType("code")`; surface feature spelling is `code-block` |
| Table | Required structural insertion; legacy `insertTable(3, 3, afterBlock)` |
| Details | Required structural insertion; legacy summary `Details` plus a child paragraph |

Question is absent. No Question import, builder, command, option, or hidden menu item belongs
in the new production module. Existing read-only cards remain evidence for the negative gate.

## Implementation after the contract is settled

1. Add `.shell/block-menu.ts` (or `.tsx` if the view warrants it) and `.shell/block-menu.css`.
   Export `withShellBlockMenu(createMount)`, following `withShellToolbar`'s mount and idempotent
   teardown pattern. Add its import and one composition change in `.shell/main.ts`. Import the
   stylesheet from the new module, keeping `index.html` outside the diff. No dependency or
   generalized menu framework is needed.
2. Keep chrome outside the editor-owned subtree. Read the public selection/model and permitted
   block geometry; never insert controls into its blocks. Show one quiet accessible `+` only for
   the focused caret's eligible empty block/new line. No hover over unrelated blocks, stale
   unfocused selection, range selection, composing input, read-only card, or unsupported slot
   exposes it. The approved door decides eligibility; revalidate against the current document
   when opening and again when choosing an item. A stale anchor must refuse, never fall back to
   appending at the document end.
3. Click and `/` open the same transient. Provide the verified vocabulary, labelled controls,
   filtering, arrows, and Enter activation. Consume `/` only when the menu can actually open;
   modified/composing slash and ordinary slash typing remain untouched. Keep the sheet in the
   document lane at narrow widths, after scrolling, and beside the minimap/margin.
4. Commit every insertion through the approved door and `dispatchRoot`, sharing the session
   allocator and existing `onCommit` scheduler. No `Client.edit`, direct POST, `postAndApply`, or
   manual DOM write. A successful insertion is one undo unit. Forward refusal reasons to
   `callbacks.onRefusal`; refusal does not close or reset the menu.
5. Reuse `.shell/transient.js`'s `bindDismissible`. Escape consumes exactly this layer; Cancel
   and light-dismiss use the same close/focus path. Restore the caret's originating block and
   selection on dismissal, clear query/active item/scroll/open state, and prevent focus restoration
   from immediately reopening the menu. Successful insertion uses the door's post-commit caret
   destination. Record hop and destroy remove the menu, listeners, observers, and queued work.
6. Inherit the shipped Table and Details DOM/dress. The minimap already observes editor child,
   attribute, and size changes and publishes its measured frame; normal insertion and disclosure
   changes must flow through that observation. Do not add insertion-specific minimap registration
   or bypass its frame. Change `document.css` only if literal verification proves dress missing.

## Gates and literal evidence

Own tests live beside `.shell/block-menu.*`; browser tests in
`tools/newsprint/e2e/shell-block-menu.e2e.ts`. Use existing Vitest and Playwright harnesses.

- Eligibility: focused empty block positive; populated prose, another hovered block, selected
  range, blur, IME, read-only card, unsupported nested location, and stale/deleted anchor negative.
  Gate both pointer and slash openings, including ordinary slash text and unchanged Enter editing.
- Vocabulary: assert every approved entry. A source gate on the new production module rejects
  Question write imports/builders and the legacy menu import; a live old-card fixture has no
  Question creation/editing entry. Rendering old cards remains read-only.
- Writes: choose Table and Details by pointer and keyboard; verify durable shape, editable table
  cells, Details summary/body, the single door/`dispatchRoot` call, one commit/undo unit, correct
  caret, and `onRefusal` delivery. A refusal keeps the transient open and writes nothing.
- W9: Escape from each menu focus position, Cancel, light-dismiss, reopen with cleared state,
  focus returned to the originating block, one-layer consumption, and teardown after a record hop.
- Inheritance: inserted Details closed/open, body visibility, keyboard disclosure and focus;
  verify minimap geometry updates through its existing frame on insertion and disclosure changes,
  with the collapsed block represented as the ruled honest gap.
- Reading: open and scroll the committed specimen with no menu and no new transaction; inspect
  legacy cards and toggle Details without a write. Perform insertion work on an isolated fixture
  or specimen copy so the committed open proposal remains intact.
- Capture **literal running-shell screenshots**, not transposed images: quiet reading; the sole
  caret `+`; open menu; inserted Table; Details closed/open with minimap; light/dark and narrow
  lane containment. Compare Details to Paper `NK-0` and Table to the inherited shipped dress.
  These are pre-merge gates, not evidence claimed by this plan. A new menu design board precedes
  implementation under the shell kickoff's Paper-first rule.

Before trusting test results, resolve workspace packages with `realpath` inside this worktree.
Run focused new tests, existing toolbar/minimap/dress guards relevant to the seam, the Newsprint
typecheck/build, and the dedicated e2e. Only a plan is changed now, so runtime tests and product
screenshots have not been run or claimed. No release metadata changes until Julian authorizes merge.
