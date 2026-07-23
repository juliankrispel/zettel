# List indent/outdent verdict — sibling-correct gestures + multi-item selection

- **Status:** Written for human sign-off (Julian) — the exit deliverable for the list-indent slice.
  Branch `list-indent-multiselect`. Surfaced by hands-on manual testing of the playground demo.
- **Date:** 2026-07-24.
- **Scope:** `packages/view-dom/src/mount.ts` (`indentItem`/`outdentItem` + `previousSiblingItem`,
  `unlistSplitOps` generalization, `indentOne`/`outdentOne`, `selectedRootItems`) and its list-gesture
  tests. Measured: **282 tests passed** across the full `@zettel/view-dom` suite (34 files, jsdom);
  `tsc -b` clean. **No model changes** — the fixes and the feature compose from existing
  `indent`/`turnInto`/`spliceAt` ops.
- **Basis:** the [design spec](superpowers/specs/2026-07-24-list-indent-multiselect-design.md);
  `mount.backspace.test.ts`'s real-gesture list-fixture discipline; the projection containment model
  (`@zettel/projection`'s `corrections.ts`).

## What shipped — and how it was found

Two list-gesture bugs, found within five minutes of manually driving the playground, plus the
multi-item indent/unindent the manual test also wanted. Both bugs were the **same class**: the code
handled flat siblings but mishandled items that **own a sub-list** or have **trailing siblings**. So the
slice closes the class with a fixture family, not just the two instances.

## The two bugs (honest root causes)

- **Bug A — indent picked the wrong previous sibling.** `indentItem` computed an item's previous sibling
  as `blockAt(bi.off - 1)` (the block *immediately before* it). When the real previous sibling owns a
  sub-list, that immediately-preceding block is the sibling's nested child, so the same-parent check
  failed and Tab **bailed** (`a / (b nested) / c` → Tab on `c` did nothing). **Fix:** `previousSiblingItem`
  walks back to the nearest preceding list-item whose effective parent matches — `c` correctly joins `a`'s
  sub-list as `b`'s sibling.
- **Bug B — outdent stranded trailing siblings.** `outdentItem`'s sub-list branch reparented the item but
  never relocated its trailing same-sublist siblings — so Shift+Tab on `b` in `a / (b, c)` left `c` under
  `a` and rendered `b` *below* `c` (`a / (c) / b`). The top-level branch already had `unlistSplitOps` for
  exactly this. **Fix:** generalize `unlistSplitOps` with a `newListParent` param and call it in the
  sub-list branch with the outdented item's id, so trailing siblings **follow it as its children**
  (`a / b / (c under b)`).

  **Bug B reversed a prior slice's deliberate "verified clean" characterization** — a Step-5 note in
  `mount.listsplit.test.ts` had argued the old behavior was correct and that the fix "would be BLOCKED by
  containment (a `list` cannot be a child of another `list`)." The whole-branch and per-task reviews
  checked this against the actual containment model: the note's *rule* was true but its *inference* was
  wrong — it assumed parenting the new list to the grandparent list (illegal `list → list`). The fix
  parents the new sub-list to the outdented **list-item** (`list-item → list`, legal), which is how
  sub-lists exist at all. The override is structurally valid; the test was updated to lock in the
  corrected structure, and the change was surfaced (against the user's own bug report and the approved
  spec), not made silently.

## The feature — multi-item indent/unindent

`indentItem`/`outdentItem` were refactored to per-item primitives (`indentOne`/`outdentOne`) that both
the single gesture and the batch call. A multi-item selection collects list-item markers, **reduces to
roots** (drops any with a selected ancestor — descendants follow automatically by the relative-parent
model), and applies the primitive per root against an **evolving probe doc** — document order for indent,
**reverse** for outdent — as **one `undoGroup` transaction / one undo unit**. Un-indentable items (first
in their list) are skipped; an all-null selection is a clean no-op. The collapsed-caret case is the
degenerate one-root batch, byte-behaviour-identical to the old single-item path.

## Proven

- **Bug repros, RED-first:** `a/(b nested)/c` Tab-on-`c`; `a/(b,c)` Shift+Tab-on-`b` — each asserted
  failing against the pre-fix code, then green.
- **Fixture family (the class):** indent an item whose previous sibling owns a sub-list, and one that
  itself owns a sub-list; outdent the first / middle / last child — each on `forestShape` (nesting) AND
  `materialize` (flat order).
- **Multi-select:** sibling items indent/outdent together, relative order preserved, **one undo restores
  all, one redo reapplies**; descendants-follow (an item + its child indents the item once).
- **Boundary correctness:** selecting *only* item `b`'s full text in `[a,b,c]` indents `b` alone — the
  final review caught `selectedRootItems` over-collecting the sibling marker at the exclusive selection
  end (`off > hi`); fixed to `off >= hi` with a dedicated regression test.
- **Single-item unchanged + full suite green** — every pre-existing list test (indent/outdent/backspace/
  listsplit/listdepth) stays green; the single-item path is verified non-regressed.

## Findings named

Per-task reviews: Task 1 (indent) direct; Task 2 (outdent) opus — confirmed the prior-test override is
structurally valid; Task 3 (multi-select) opus — **found one Important bug** (the `selectedRootItems`
boundary over-collection), fixed RED-first before merge; the dead `listIsChildlessExcept` was removed.
The **final whole-branch review (opus)** returned **READY TO MERGE**, hand-tracing that the two fixes
compose correctly inside the batch (offset composition valid via the evolving probe; reverse-order
outdent prevents double-carry), undo/redo is one clean unit, and the deferred cases are safe. Residuals:
a cosmetic multi-root selection-restoration note (last root's descendants not in the restored range —
non-corrupting) and a stale comment (fixed).

## Deferrals (each traced safe)

- **Cross-list selections** and **selections mixing list-items with non-list blocks** — resolved per-item
  by the same rule (each list-item indents within its own list; non-list blocks skipped); no cross-list
  merge, traced non-corrupting (two first-in-list items → clean full-bail).
- **Mixed-depth roots** — each moves one level independently; markers never reorder, so the restored
  selection can never invert.

## Bottom line

Tab now indents an item under its correct previous sibling even when that sibling owns a sub-list;
Shift+Tab carries trailing siblings as children instead of stranding them; and a multi-item selection
indents/unindents together as one undo unit with descendants following. The "owns children / trailing
siblings / boundary" bug class is closed for both gestures and both single and multi paths, pinned by a
fixture family. All in `packages/view-dom/src/mount.ts` + tests — no model changes — with one prior
mischaracterization corrected in the open and one review-caught boundary bug fixed before merge.
