# List indent/outdent — sibling-correct gestures + multi-item selection

- **Status:** Approved for planning (Julian), 2026-07-24. Branch `list-indent-multiselect` off `main`.
- **Relates to:** `packages/view-dom/src/mount.ts` (`indentItem`/`outdentItem`, the Tab/Shift+Tab keydown
  path, `unlistSplitOps`, `subListChildOf`, `listIsChildlessExcept`, `infoForMarker`/`blockInfo`);
  `packages/view-dom/src/mount.backspace.test.ts` (the real-gesture list-fixture test style this reuses);
  the list model ops `indent`/`turnInto`/`spliceAt` in `@zettel/model` (unchanged). Surfaced by manual
  testing of the playground demo.

## Purpose

Fix two real list-gesture bugs found in manual testing, and add multi-item indent/unindent. Both bugs
share a root cause class — the code handles the "flat siblings, no children" case but mishandles items
that **own a sub-list** or have **trailing siblings**. The fixes and the feature all live in the same
~80-line region (`indentItem`/`outdentItem`), so they ship as one slice, with a fixture family that
covers the whole under-tested class rather than the two reported instances.

## The two bugs (root causes, confirmed by reading)

### Bug A — indent picks the wrong "previous sibling"
Structure `a / (b nested under a) / c` (a and c parented to the root list `L0`; b parented to a's
sub-list `L1`). Tab on `c` runs `indentItem`, which computes c's previous sibling as
`doc.store.blockAt(bi.off - 1)` — the block *immediately before* c. That's **`b`** (a's nested child, the
last block in the sub-list), not `a`. The sibling check `prevInfo.parent (L1) === bi.parent (L0)` fails,
so Tab **bails and nothing happens**. The `bi.off - 1` heuristic is only correct when the previous
sibling has no descendants.

**Fix:** find the previous sibling by walking backward to the **nearest preceding list-item whose
effective parent equals `bi.parent`** (skipping intervening descendants — sub-list markers, nested
items). For `c` that is `a`; the existing `subListChildOf(prev)` branch then joins `c` into `a`'s
sub-list as `b`'s sibling (`a / (b, c) nested`).

### Bug B — outdent doesn't relocate trailing siblings in the sub-list branch
Structure `a / (b, c both nested under a)`. Shift+Tab on `b` runs `outdentItem`'s **sub-list branch**
(`LP !== "root"`, mount.ts:1202-1211), which reparents `b` to the grandparent list and removes the
sub-list `L1` only if it's now childless. `L1` is **not** childless (`c` remains), so `c` is stranded
under `a`, and `b`'s marker keeps its old document position (it was `L1`'s first child, so its marker
sits *before* `c`'s). Projection renders `a`'s whole subtree (now just `c`) and then `b`:
`a / (c nested) / b` — `b` stranded below its former trailing sibling. The **top-level** outdent branch
has `unlistSplitOps` for exactly this ("relocate SAME-list siblings that come after it"); the **sub-list
branch has no equivalent**.

**Fix:** when the outdented item has trailing same-sublist siblings, they **follow it as its children**
(mirror the top-level branch): outdent `b` to the grandparent list, and reparent its trailing siblings
(`c`, …) under `b` (a sub-list of `b`), so document/render order stays consistent (`a / b / (c nested
under b)`). Remove the old sub-list `L1` only if it is then truly childless.

## Scope

**In (`packages/view-dom/src/mount.ts`):**
- Bug A fix in `indentItem` (previous-sibling walk-back).
- Bug B fix in `outdentItem`'s sub-list branch (trailing-sibling relocation).
- **Multi-item indent/unindent** — see Architecture.
- A shared per-item primitive (`indentOne`/`outdentOne`, built against the current doc) that both the
  single-item gesture and the batch call, so single and multi share one code path.

**In (tests):** RED-first repros for both bugs; a **fixture family** covering indent/outdent of items
that own children or have trailing siblings; multi-select indent/unindent; single-item and existing
list tests stay green.

**Out (deferred, each with cause):**
- **Cross-list selections** (a selection spanning two separate top-level lists) and selections **mixing
  list-items with non-list blocks** — resolved per-item by the same rule (each list-item indents; non-list
  blocks are skipped); no special cross-list merging this slice.
- No model changes (`indent`/`turnInto`/`spliceAt` already exist).

## Architecture

### A. The per-item primitive
Refactor the bodies of `indentItem`/`outdentItem` into `indentOne(markerId, doc)` / `outdentOne(markerId,
doc)` that return the ops (built against the given `doc`) to indent/outdent ONE item, plus the caret
shift — or `null` if that item can't move (indent: no previous sibling; outdent: already at root with no
list). The single-item gesture is the degenerate one-item batch.

### B. Batch application (multi-select)
- **Collect** the list-item markers whose marker offset ∈ `[r.lo, r.hi]`.
- **Reduce to roots** — drop any selected item that has a selected *ancestor* (its effective parent chain
  passes through another selected item). Indenting/outdenting a root reparents it; its descendants follow
  automatically by the relative-parent model, so moving them explicitly would double-move them.
- **Apply the per-item primitive per root**, building against the **evolving doc** as one compound
  transaction: **document order for indent**, **reverse document order for outdent** (so earlier items'
  structure stays stable while later ones move). A contiguous run then "just works": indenting `b, c`
  under `a` → `b` joins `a`'s sub-list, then `c`'s recomputed previous sibling is `a`, so `c` joins the
  same sub-list as `b`'s sibling.
- **One undo unit** — the whole batch shares one `undoGroup` (a single compound tx, or same-group
  commits — implementer's call; both coalesce to one undo unit).
- **Restore the selection** to span the same logical items after the batch (adjusted for inserted
  sub-list markers), so a repeated Tab keeps acting on the same blocks.
- **Skip the un-indentable** — an item the primitive returns `null` for is skipped; the rest proceed. If
  *every* selected item returns `null`, the gesture is an overall no-op (`bailed++`). (The chosen edge
  behavior: skip-and-proceed, matching common outliners; not all-or-nothing.)

## Gates
- **Bug A repro (RED-first):** build `a / (b nested) / c` via real toggleList/Enter/Tab gestures; Tab on
  `c`; assert `c` now nests under `a` as `b`'s sibling (`forestShape` + `materialize`), asserted failing
  against current code first.
- **Bug B repro (RED-first):** build `a / (b, c nested)`; Shift+Tab on `b`; assert `a / b / (c under b)`
  (trailing sibling follows), asserted failing first.
- **Fixture family (the class):** indent/outdent of an item that OWNS a sub-list; of an item with trailing
  siblings; of a first vs later child; each asserted on `forestShape` (nesting) AND `materialize` (flat
  order) — the under-tested shapes that let both bugs through.
- **Multi-indent:** select `b, c` (siblings under `a`) → both nest a level deeper together, relative
  order preserved; one undo restores all.
- **Multi-outdent:** symmetric; reverse order; trailing-sibling relocation composes correctly across the
  batch.
- **Descendants-follow:** a multi-selection that includes an item and its children indents the item once;
  children keep their relative nesting (not double-moved).
- **Single-item unchanged + existing list tests green** — the collapsed selection is the degenerate
  one-item batch; `mount.backspace.test.ts`'s Shift+Tab-parity fixtures stay green.
- **Undo/redo exactness** — the batch is one unit (leans on the fixed undo engine).

## Success criteria / verdict
Tab indents an item under its correct previous sibling even when that sibling owns a sub-list; Shift+Tab
outdents an item and carries its trailing siblings as children; and a multi-item selection indents/
unindents together as one undo unit with descendants following and the selection restored. A fixture
family pins the "owns children / has trailing siblings" class for both gestures. All in
`packages/view-dom/src/mount.ts` + tests; no model changes. The verdict confirms the two root causes, the
sibling-correct semantics, the skip-and-proceed batch edge behavior, and names the deferrals (cross-list
and mixed-block selections).
