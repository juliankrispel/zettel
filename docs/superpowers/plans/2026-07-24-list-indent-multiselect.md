# List indent/outdent — sibling-correct gestures + multi-select — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended)
> or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Fix two list-gesture bugs (indent picks the wrong previous sibling; outdent strands trailing
siblings) and add multi-item indent/unindent — all in `packages/view-dom/src/mount.ts`.

**Architecture:** `indentItem`/`outdentItem` gain sibling-correct logic and are refactored to a shared
per-item primitive that both the single-item gesture and a multi-item batch call. No model changes.

**Tech Stack:** TypeScript, `@zettel/view-dom`, `@zettel/model`, `@zettel/projection` (tests only), vitest + jsdom.

## Global Constraints

- **No model changes** — `indent`/`turnInto`/`spliceAt`/`marker` already exist.
- **Fixtures built via REAL gestures** (`toggleList`/`fireEnter`/`fireInsertText`/`fireTab`) — items are
  mark-parented, per the list-slice discipline. Assert on BOTH `forestShape` (nesting) and `materialize`
  (flat order); see `mount.backspace.test.ts` for the helpers (`forestShape`, `selectIn`, `fireTab`, …).
- **Effective type/parent via `infoForMarker`** (mark ?? field), never the run's raw field — the
  toggleList/indent path is mark-based.
- **One undo unit per gesture** (single or batch) via one `undoGroup`.
- **Test runner:** `pnpm -w exec vitest run packages/view-dom/src/<file>`; typecheck `pnpm -w exec tsc -b`.
- **jsdom tests** carry the `// @vitest-environment jsdom` pragma (first line).

---

### Task 1: Bug A — indent picks the correct previous sibling

**Files:**
- Modify: `packages/view-dom/src/mount.ts` (`indentItem` + a new `previousSiblingItem` helper)
- Test: `packages/view-dom/src/mount.list-indent.test.ts` (new)

**Interfaces:**
- Consumes: `infoForMarker`, `pidEquals`, `subListChildOf`, `indent`, `spliceAt`, `marker`, `alloc`.
- Produces: `previousSiblingItem(parentListId, beforeOff): PositionId | null`.

- [ ] **Step 1: RED-first repro + owns-sublist fixtures**

Create `packages/view-dom/src/mount.list-indent.test.ts`. Reuse the fixture helpers from
`mount.backspace.test.ts` (copy the `beforeEach`/`afterEach`, `forestShape`, `selectIn`, `fireTab`,
`fireEnter`, `fireInsertText`, `buildTwoItemList` pattern — that file doesn't export them). Build
`a / (b nested under a) / c` and Tab `c`:

```ts
// build a list [a], Tab-nest b under a, add c at top level, then Tab c.
// After the FIX, c must nest under a as b's sibling:  a > (b, c)
test("BUG A: Tab on an item whose previous sibling owns a sub-list nests it under that sibling", () => {
  // ... build via gestures: toggleList a; Enter+type b; Tab (b under a); Enter+type c (c back at a's level? )
  // NOTE: constructing the exact a/(b)/c shape via gestures requires care — assert the PRE-state
  // forestShape first (a > b ; then c as a's sibling) so the fixture is proven before the action.
  // then: place caret in c; fireTab();
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n      list\n        list-item "b"\n        list-item "c"'
  ); // c joined a's sub-list as b's sibling
});
```

Run it against current code — it must FAIL (Tab on `c` currently bails; `c` stays a's sibling). Confirm
the RED before the fix. Also add fixtures: **indent an item whose previous sibling owns a sub-list**
(the bug), and **indent an item that itself owns a sub-list** (its subtree must follow) — both asserted
on `forestShape` + `materialize`.

- [ ] **Step 2: Fix `indentItem`**

Add the helper (near `hasPrecedingSibling`, which it mirrors):

```ts
// The nearest PRECEDING list-item whose EFFECTIVE parent is `parentListId` — the true previous sibling
// in the same list. NOT the block immediately before (bi.off-1): a sub-list a cousin/earlier-sibling
// owns can sit immediately before us while our real sibling is further back. null = first in its list.
const previousSiblingItem = (parentListId: PositionId, beforeOff: number): PositionId | null => {
  let best: { id: PositionId; off: number } | null = null;
  for (const rr of ctx.getDoc().store.runs()) {
    if (rr.kind !== "marker" || rr.deleted === true) continue;
    const info = infoForMarker(rr.id);
    if (info === null || info.type !== "list-item" || info.parent === "root" || !pidEquals(info.parent, parentListId)) continue;
    if (info.off < beforeOff && (best === null || info.off > best.off)) best = { id: rr.id, off: info.off };
  }
  return best ? best.id : null;
};
```

In `indentItem`, replace the `bi.off - 1` block (mount.ts:1150-1156) with:

```ts
// previous SIBLING = nearest preceding list-item with the SAME parent list (skips descendants of
// earlier siblings). No such sibling (first item in its list) -> bail.
const prev = previousSiblingItem(bi.parent as PositionId, bi.off);
if (prev === null) { bailed++; return; }
```

`prev` is a marker id (as before), so `subListChildOf(prev)` and `marker(subListId,"list",{},prev)` are
unchanged.

- [ ] **Step 3: Run — GREEN; existing list tests stay green**

Run: `pnpm -w exec vitest run packages/view-dom/src/mount.list-indent.test.ts packages/view-dom/src/mount.backspace.test.ts && pnpm -w exec tsc -b`

- [ ] **Step 4: Commit** — `fix(view-dom): indent finds the previous sibling by parent, not bi.off-1`

---

### Task 2: Bug B — outdent carries trailing siblings as children

**Files:**
- Modify: `packages/view-dom/src/mount.ts` (`unlistSplitOps` gains a `newListParent` param; `outdentItem`'s sub-list branch calls it)
- Test: `packages/view-dom/src/mount.list-outdent.test.ts` (new)

**Interfaces:**
- Consumes: `unlistSplitOps`, `infoForMarker`, `indent`, `marker`, `spliceAt`.

- [ ] **Step 1: RED-first repro + trailing-sibling fixtures**

Create `packages/view-dom/src/mount.list-outdent.test.ts` (same fixture-helper reuse). Build
`a / (b, c both nested under a)`, place caret in `b`, Shift+Tab:

```ts
test("BUG B: Shift+Tab on a sub-list item carries its trailing siblings as children", () => {
  // build a > (b, c) via gestures; caret in b; fireTab(true) // Shift+Tab
  expect(forestShape(handle!.getDoc())).toBe(
    'root\n  list\n    list-item "a"\n    list-item "b"\n      list\n        list-item "c"'
  ); // b outdented to a's level; c followed as b's child
});
```

Run against current code — must FAIL (current result strands `c` under `a`, `b` renders below `c`).
Add fixtures: **outdent the FIRST child** (trailing follow; old sub-list removed), **outdent a MIDDLE
child** `x/b/c` (x stays, c follows b, sub-list kept), **outdent the LAST child** (no trailing; existing
childless-removal path) — `forestShape` + `materialize`.

- [ ] **Step 2: Generalize `unlistSplitOps` + fix the sub-list branch**

Add an optional `newListParent` to `unlistSplitOps` (default = root, preserving the top-level branch):

```ts
const unlistSplitOps = (leavingId: PositionId, listId: PositionId, leavingOff: number, newListParent?: PositionId): { ops: Op[]; caretShift: number } => {
  // ... unchanged trailing/hasPre scan ...
  if (trailing.length > 0) {
    trailing.sort((a, b) => a.off - b.off);
    const newListId = alloc.alloc(1)[0]!;
    ops.push(spliceAt(doc, trailing[0]!.off, 0, [newListParent ? marker(newListId, "list", {}, newListParent) : marker(newListId, "list")]));
    for (const t of trailing) ops.push(indent(doc, t.id, newListId, alloc.alloc(1)[0]!));
  }
  // ... unchanged !hasPre L-removal ...
};
```

Replace `outdentItem`'s sub-list branch (mount.ts:1202-1211) with:

```ts
if (LP !== "root") {
  // sub-list case: item -> grandparent list (sibling of LP). Trailing same-sublist siblings follow it
  // as ITS children (mirror the top-level branch) — otherwise they strand above it in render order.
  const lpInfo = infoForMarker(LP);
  const grandparentList: PositionId | "root" = lpInfo ? lpInfo.parent : "root";
  ops = [indent(doc, bi.markerId, grandparentList, alloc.alloc(1)[0]!)];
  const un = unlistSplitOps(bi.markerId, L, bi.off, bi.markerId); // trailing -> children of the outdented item; removes L if childless
  ops.push(...un.ops);
  caretShift = un.caretShift;
}
```

(The old `listIsChildlessExcept` block is deleted — `unlistSplitOps`'s `!hasPre` removal supersedes it.)

- [ ] **Step 3: Run — GREEN; existing tests green** (same command set as Task 1, plus the top-level
  outdent tests in `mount.backspace.test.ts` must stay green — the shared `unlistSplitOps` change is
  additive).

- [ ] **Step 4: Commit** — `fix(view-dom): outdent carries trailing sub-list siblings as children`

---

### Task 3: Multi-item indent / unindent

**Files:**
- Modify: `packages/view-dom/src/mount.ts` (extract `indentOne`/`outdentOne`; batch in `indentItem`/`outdentItem`; a `selectedRootItems` helper)
- Test: `packages/view-dom/src/mount.list-multiselect.test.ts` (new)

**Interfaces:**
- Consumes: `apply`, `tx`, `resolveRange`, `blockInfo`, `infoForMarker`, `offsetOf`, the primitives.
- Produces: `indentOne(markerId, doc)` / `outdentOne(markerId, doc)` returning `{ ops: Op[]; caretShift: number } | null`; `selectedRootItems(lo, hi): PositionId[]`.

- [ ] **Step 1: Tests — multi-indent, multi-outdent, descendants-follow, one-undo**

```ts
// select b AND c (siblings under a) -> Tab -> both nest a level deeper together, order preserved:
test("multi-indent: selecting sibling items indents them together as one undo unit", () => { /* forestShape after; undo() restores; single redo */ });
test("multi-outdent: Shift+Tab on a multi-item selection outdents them together", () => { /* ... */ });
test("descendants follow: a selection covering an item AND its child indents the item once (child keeps relative nesting)", () => { /* ... */ });
```

- [ ] **Step 2: Extract the per-item primitives**

Refactor the (now-fixed) bodies of `indentItem`/`outdentItem` into pure op-builders against a given doc:

```ts
// Ops to indent ONE item (built against `doc`); null if it can't (first in its list).
const indentOne = (markerId: PositionId, doc: Doc): { ops: Op[]; caretShift: number } | null => { /* the fixed indentItem body, parameterized on markerId/doc, returning ops instead of committing */ };
const outdentOne = (markerId: PositionId, doc: Doc): { ops: Op[]; caretShift: number } | null => { /* the fixed outdentItem body, parameterized */ };
```

- [ ] **Step 3: `selectedRootItems` + batch**

```ts
// Selected list-item markers in [lo,hi], reduced to ROOTS: drop any whose effective parent-chain passes
// through another selected item (its descendants follow automatically by the relative-parent model).
const selectedRootItems = (lo: number, hi: number): PositionId[] => { /* collect list-item markers in range; drop those with a selected ancestor; return in document order */ };
```

`indentItem`/`outdentItem` become: resolve range → `roots = selectedRootItems(r.lo, r.hi)` → for each
root (document order for indent, **reverse** for outdent), call the primitive against an **evolving probe
doc** (`probe = apply(probe, tx(...res.ops))`), accumulating ops; skip `null` results. If none moved →
`bailed++`. Commit ONE `undoGroup` tx of all ops; `syncDom()`; restore the selection to span the same
root items (capture their marker ids before; re-resolve offsets via `offsetOf` after — content-start of
the first to content-end of the last); one `pushUndo` for the batch; `resetBurst()`.

**Selection restoration** is the fiddly part — nail it with the "repeated Tab keeps acting on the same
blocks" test: after the batch, `writeSelection` to `[offsetOf(firstRoot)+1, offsetOf(lastRoot)+<lastRoot content len>+1]` (or the single-item `caretShift` path when `roots.length === 1`, preserving today's exact single-item behavior).

- [ ] **Step 4: Run — all new + existing list tests green; `tsc -b` clean**

Run: `pnpm -w exec vitest run packages/view-dom/src/mount.list-indent.test.ts packages/view-dom/src/mount.list-outdent.test.ts packages/view-dom/src/mount.list-multiselect.test.ts packages/view-dom/src/mount.backspace.test.ts && pnpm -w exec tsc -b`
Then the full view-dom suite: `pnpm -w exec vitest run packages/view-dom`.

- [ ] **Step 5: Commit** — `feat(view-dom): multi-item list indent/unindent (one undo unit)`

---

## After all tasks
- Rebuild the demo (`npm run demo:build:playground`) and manually confirm in the browser: the two bug
  repros and multi-select all behave; then final whole-branch review (superpowers:requesting-code-review)
  over `main..HEAD`.
- Verdict: `docs/list-indent-multiselect-verdict.md` — confirm the two root causes, the sibling-correct
  semantics, `unlistSplitOps` reuse, the fixture family for the owns-children/trailing-siblings class, the
  skip-and-proceed batch edge, and name the deferrals (cross-list / mixed-block selections). Then
  superpowers:finishing-a-development-branch.
