# Shell block menu — row 24 plan and insertion boundary

**Status:** Julian authorized merging the implemented slice and closing the session on
2026-09-07, after the remaining focus defect and failing gates were reported. Branch
`cc/block-menu`, base `0198592b`; release `0.86.0` restores the capability. The core repaint
repair is deferred, not fixed or granted by this closeout.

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

## Approved ownership and signatures

`dispatchRoot` is the existing ADR 017 commit door. Operation construction belongs in one new
pure module, `packages/editor/src/block-insertion.ts`, exported from `index.ts`:

```ts
insertionSiteAt(doc, sel): InsertionSite | null
blockInsertionOps(doc, alloc, kind: "table" | "details", site): { ops, select, focus?: { island: string; slot: string } } | null
```

The oracle accepts only a collapsed selection in an empty leaf, resolves its host, parent and
offset, and checks containment. Root-document selections may sit under structural parents;
island-slot paths are unsupported by this root write door and refuse. Eligibility is model-owned,
never reconstructed by the shell. The site reports the permitted structural kinds so Table's
paragraph carrier and Details' own marker are checked against `canContain` independently.
Revalidation at choose must retain the opening block's identity, not drift to a new empty block.

The builder revalidates before allocation, consumes the empty host, and returns one operation
list and its post-commit selection. Table reuses the host paragraph as its 3×3 island carrier;
Details replaces the host with a summary `Details` and one child paragraph. No leftover empty
sibling is allowed. Pure fixture tests assert durable shape without mounting an editor.
Export `inputRuleOps` through `index.ts` as well; no deep relative import in the shell.

The shell imports runtime code only from `@zettel/editor` and its own transient/style modules.
Table/Details call the builder then one `editor.dispatchRoot(ops, { select })`. Ordinary entries
use existing commands, with `inputRuleOps` for Numbered list. The session's supplied allocator
is shared with the mount; there is no fallback or second allocator.

**Approved focus contract (pins 5–7):** the pure builder may return
`focus?: { island: string; slot: string }` for Table, with the complete published
`data-z-table-cell` value in `slot`; Details returns no focus target. `dispatchRoot` is
root-addressed, so required `select` remains the carrier caret as fallback; slot carets are
resolved by their published handle. After the single dispatch renders, the shell queries only
its mount root, focuses the matching cell with `preventScroll`, and collapses a range at its
start. A missing cell gets exactly one animation-frame retry, then stops silently: insertion
succeeded, so missing courtesy focus is neither a refusal nor another write. Teardown cancels
the retry. Tests assert first-cell typing and one transaction on the wire, focus included.

`/` is chrome, not a core reservation. Bind capture keydown on the mount root, never `document`.
Consume only unmodified slash with no active composition and a live non-null `insertionSiteAt`.
Every other slash types. Enter stays ordinary editing unless the menu owns focus.

## Board before code

Paper **Colophon quiet**, **Block menu**, node `1D5-0`, was drawn before implementation. It shows
the sole caret +, eleven-row open menu, `det` filter result, and a 390px viewport beside the 44px
minimap lane. Existing Table/Details dress was not redrawn. Computed styles were read directly:
28×28px + with 8px caret clearance; 264px sheet, 8px padding, 4px gaps, 32px item rows, 36px
search, 32px Cancel row; existing paper/action/radius tokens and 12.5px/20px menu text.

## Vocabulary, traced rather than inferred

These are the exact existing ordinary entries and command/rule names the adapter consumes; the menu must not silently drop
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

## Implementation

1. Add the pure editor module and its tests/exports above, then `.shell/block-menu.ts` and `.shell/block-menu.css`.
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
4. Commit Table/Details through the builder and `dispatchRoot`, sharing the session
   allocator and existing `onCommit` scheduler. No `Client.edit`, direct POST, `postAndApply`, or
   content DOM write; the approved cell-handle query and courtesy focus are presentation only. A successful insertion is one undo unit. Forward refusal reasons to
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

Pure builder tests live in `packages/editor/src/block-insertion.test.ts`; shell tests beside `.shell/block-menu.*`; browser tests in
`tools/newsprint/e2e/shell-block-menu.e2e.ts`. Use existing Vitest and Playwright harnesses.

- Eligibility: focused empty block positive; populated prose, another hovered block, selected
  range, blur, IME, read-only card, unsupported nested location, and stale/deleted anchor negative.
  Gate both pointer and slash openings, including ordinary slash text and unchanged Enter editing.
- Vocabulary: assert every approved entry. A source gate on the new production module rejects
  any Question symbol, model op primitives, `writes.ts`, and the legacy menu import. The explicit
  DOM allow-list includes block geometry/selection and scoped published-cell lookup plus focus
  (pins 5–6), never op construction or content mutation; a live old-card fixture has no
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
  implementation under the shell kickoff's Paper-first rule (board now drawn as `1D5-0`).

Before trusting test results, resolve workspace packages with `realpath` inside this worktree.
Run focused new tests, existing toolbar/minimap/dress guards relevant to the seam, the Newsprint
typecheck/build, and the dedicated e2e. The production fence adds only
`packages/editor/src/block-insertion.ts` and `index.ts` export lines to the original shell
fence; tests accompany the new module. No release metadata changes until Julian authorizes merge.

## Implementation checkpoint — 2026-09-06, not ready to merge

The new pure module, exports, shell adapter/CSS, one mount composition, and own tests are now
implemented within the granted fence. `editor.ts`, `mount.ts`, `document.css`, legacy code,
release metadata, and the original specimen are unchanged. Workspace `realpath` checks resolved
both editor and model inside `.worktrees/block-menu` before tests.

Pins 5–7 are implemented. The builder returns the complete first-cell address and persists
that cell's paragraph inside the original island insertion. This matters: the existing view's
`ensureEditableSlot` otherwise seeds the paragraph on focus and sends a second transaction.
The shell consumes the published handle, focuses once, and collapses into the cell's first
content element so the view can resolve the caret. A missing host gets one frame retry;
missing again or teardown stops without a refusal or write.

Verification on 2026-09-06:

- 74 focused unit/contract tests pass; one new reproduction fails. This includes 16 passing
  builder/menu tests, 42 existing toolbar/minimap/input-rule tests and 16 CSS-contract tests.
- Newsprint typecheck and shell/legacy builds pass.
- The final browser run has three passing scenes (keyboard/W9, specimen and inserted Details
  beside the minimap, old cards read-only) and two failures from the same table-focus defect.
  Table insertion and courtesy focus do send exactly one transaction, including the scheduler's
  idle window. Immediate first-cell focus is visible in the literal receipt.
- **Blocked pre-merge gate:** the subsequent wire echo reaches `editor.setDoc`, which rebuilds
  the table and loses first-cell focus. Delayed typing fails; even immediate typing races the
  echo. The isolated reproduction is `setDoc(deserialize(serialize(editor.doc)))` after insertion:
  focus moves from the first cell to `body`, without any additional menu action or write.
- `packages/view-dom/src/mount.ts` currently snapshots the root binding in both `setDoc` and
  `refresh`. A nested cell's selection is not preserved through replacement of its host. This
  is outside the granted fence. Do not disguise it with a second shell focus listener or more
  retries. The next ruling needs to permit internal caret preservation by active binding/path
  through those existing repaint entry points, with a focused regression test; no extension of
  the public root-addressed `dispatchRoot` selection contract is required.

Literal screenshots are now copied to `_to_delete/block-menu-evidence/` under the primary repo,
unstaged and never committed: `open-menu.png`, `narrow-menu-minimap.png`, `caret-plus.png`,
`table-first-cell-focus.png`, `table-after-wire-echo.png`, `table.png`, `quiet-reading.png`,
`filtered-menu.png`, `inserted-details-closed-minimap.png`, `inserted-details-open-minimap.png`,
`inserted-details-open-minimap-dark.png`, and six specimen light/dark/minimap readings.
The immediately focused Table and the later unfocused state are separate receipts, not a claim
that the focus gate passes. Compare the menu against board `1D5-0` node measurements; dark
labels use its mix of 40% action and 60% ink. The narrow minimap stays left of the document lane.

The original specimen has one heading. The existing minimap hides below four headings even when
Details is long; its frame still publishes. The read-only scene preserves that fact and proves
no writes. A separate scene adds four headings to an isolated copy through the CLI and verifies
normal observer-driven geometry on disclosure. No special-case or minimap change was made here.

## Closeout — 2026-09-07

Julian's instruction, “lets merge it and close out this session”, authorizes landing the current
implementation with the known post-echo focus defect. Plan amendment `97482787` and implementation
`1c08d432` contain the pinned contract and its regression reproduction. Current main was integrated
without conflicts; release metadata is bumped to `0.86.0` with the capability and limitation stated
in the changelog. The failing unit and browser gates remain runnable, not skipped or weakened.

The follow-up is internal active-cell caret preservation through `mount.ts` repaint (`setDoc` /
`refresh`) and a focused regression test. This session does not widen that fence or add shell
restoration machinery. Literal screenshots remain unstaged under the primary checkout's
`_to_delete/block-menu-evidence/`. No screenshot or original specimen record enters this merge.

Closeout validation after integrating main: all 15 CLI version/changelog tests pass, Newsprint
typecheck/build pass, and the builder/menu suite has 16 passes with the same single failing
post-echo caret reproduction. No additional production changes were made to mask that failure.
