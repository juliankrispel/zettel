# Shell block menu — row 24 plan and insertion boundary

**Status:** approved with pins by advisor/claude after `88923350`. Branch `cc/block-menu`,
worktree `.worktrees/block-menu`, base `0198592b`. Implementation authorized; merge is not.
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

## Approved ownership and signatures

`dispatchRoot` is the existing ADR 017 commit door. Operation construction belongs in one new
pure module, `packages/editor/src/block-insertion.ts`, exported from `index.ts`:

```ts
insertionSiteAt(doc, sel): InsertionSite | null
blockInsertionOps(doc, alloc, kind: "table" | "details", site): { ops, select } | null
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

**Selection seam found during the pinned read:** `Sel` in `view-dom/src/mount.ts` has only
`lo`, `hi`, and `backward`; root dispatch clamps them to the root doc and calls the root binding's
`writeSelection`. It cannot select a first-cell slot. A narrow follow-up ruling is requested:
prefer a builder-returned cell focus target consumed by the shell after the single root commit,
or explicitly widen the fence for path-aware selection. No `editor.ts`/`mount.ts` change is
permitted without that ruling. Other implementation work can proceed independently.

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

Pure builder tests live in `packages/editor/src/block-insertion.test.ts`; shell tests beside `.shell/block-menu.*`; browser tests in
`tools/newsprint/e2e/shell-block-menu.e2e.ts`. Use existing Vitest and Playwright harnesses.

- Eligibility: focused empty block positive; populated prose, another hovered block, selected
  range, blur, IME, read-only card, unsupported nested location, and stale/deleted anchor negative.
  Gate both pointer and slash openings, including ordinary slash text and unchanged Enter editing.
- Vocabulary: assert every approved entry. A source gate on the new production module rejects
  any Question symbol, model op primitives, `writes.ts`, and the legacy menu import; a live old-card fixture has no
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
typecheck/build, and the dedicated e2e. At this revision only the plan and Paper board have changed; runtime tests and product screenshots
have not been run or claimed. The production fence adds only `packages/editor/src/block-insertion.ts`
and `index.ts` export lines to the original shell fence; tests accompany the new module. No release metadata changes until Julian authorizes merge.

## Implementation checkpoint — 2026-09-06, not ready to merge

The new pure module, exports, shell adapter/CSS, one mount composition, and own tests are now
implemented within the granted fence. `editor.ts`, `mount.ts`, `document.css`, legacy code,
release metadata, and the original specimen are unchanged. Workspace `realpath` checks resolved
both editor and model inside `.worktrees/block-menu` before tests.

Verification so far:

- 13 new unit tests pass: eligibility/containment, exact durable shapes, stale-site refusal,
  losing-delete refusal, one commit/undo, source imports, W9, teardown, and observer-driven
  insertion into the existing minimap frame.
- 42 existing toolbar/minimap/input-rule tests and 16 existing CSS-contract tests pass.
- Newsprint typecheck and both shell/legacy builds pass.
- Four dedicated browser scenes pass: keyboard and dismissal; Table/Details persistence and
  dress; read-only specimen and narrow minimap geometry; old cards read-only from `assets.zettel`.
- **The fifth browser gate is deliberately present and RED:** `Table keyboard insertion places
  the caret in its first cell without a second click`. The current Table builder returns only
  the root carrier landing. This is unfinished work, not acceptance of a weaker caret behavior.

The outstanding ruling is still required before implementing first-cell restoration. Proposed
minimal amendment to the pure builder result:

```ts
{ ops, select, focus?: { island: PositionId; slot: string } }
```

`select` retains the existing root `Sel` contract. For Table, `focus` identifies its first cell;
the shell locates that rendered cell and restores DOM focus/selection after the one root dispatch.
This is presentation work only: no extra transaction, allocator, or modification of editor-owned
content. The alternative remains an explicitly authorized path-aware core selection seam.
Neither alternative has been implemented without a ruling.

Literal screenshots were inspected and preserved in `/private/tmp/block-menu-evidence/`:
`quiet-reading.png`, `caret-plus.png`, `open-menu.png`, `filtered-menu.png`, `table.png`,
`details-closed.png`, `details-open.png`, light/dark specimen readings, specimen open/closed with
minimap, and `narrow-menu-minimap.png`. The dark screenshot exposed action-label contrast; the
board now specifies the action/ink mix (40% action, 60% dark ink), and scoped CSS applies it to
labels and focus rings. Paper board `1D5-0` was also corrected to put the narrow minimap on the
left, as shipped, with the + to the right of the caret inside the document lane.

The original specimen has one heading. The existing minimap hides below four headings even when
Details is long; its frame still publishes. The read-only scene preserves that fact and proves
no writes. A separate scene adds four headings to an isolated copy through the CLI and verifies
normal observer-driven geometry on disclosure. No special-case or minimap change was made here.
