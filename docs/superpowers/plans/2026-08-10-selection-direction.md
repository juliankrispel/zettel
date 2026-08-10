# Selection Direction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make selection direction (anchor vs focus) a real, preserved property of the editor, and stop newsprint from destroying the live selection every time the caret moves.

**Architecture:** `Sel` gains an optional `backward` flag — absence means forward, so every computed-offset call site is unchanged. The read seam captures direction from the live `Selection`; the write seam switches from `createRange` + `addRange` (which always normalizes forward) to `setBaseAndExtent` (which can express it). Separately, newsprint's SSE `selection` handler stops calling `editor.refresh()` on frames that changed nothing, and `refresh`'s existing caret-restore becomes both direction-aware and conditional.

**Tech Stack:** TypeScript (strict, `exactOptionalPropertyTypes: true`), vitest with jsdom 25, pnpm workspaces.

**Spec:** `docs/superpowers/specs/2026-08-10-selection-direction-design.md` — read it before Task 1. This plan implements it; the spec carries the reasoning and the four pins.

## Global Constraints

- **Worktree:** `.worktrees/selection-direction`, branch `claude/selection-direction`. All work happens there.
- **Never run `pnpm install` from a worktree.** It rewrites the primary's store. Task 1 mirrors symlinks additively instead.
- **`exactOptionalPropertyTypes: true`** (`tsconfig.base.json:8`). Never write `{ backward: undefined }`; omit the key.
- **Test runner:** `pnpm vitest run <path>` from the worktree root. Full suite: `pnpm test`. Types: `pnpm typecheck`.
- **Typecheck baseline: ZERO errors.** `pnpm typecheck` (`tsc -b`) must exit 0 with no output. **Any** error is a regression you introduced.
  - *Corrected at Task 1 from measurement.* This plan originally carried "exactly 3 pre-existing `exactOptionalPropertyTypes` errors at 2 locations", copied from ADR 021's recorded gate results of 2026-07-31. Those 3 were fixed sometime in the intervening days. Task 1's implementer measured 0 and flagged the discrepancy rather than assuming; confirmed independently with `tsc -b --force` (exit 0, zero output) at `c363d34`. The measured baseline is stricter than the inherited one — which is exactly why a baseline is observed rather than copied forward.
- **Never `git add -A` or `git add .`** — stage paths explicitly. `*.zettel/` txn files may appear from other live seats at any moment; they are records, not dirt, and belong in their own commit if they are yours at all.
- **Do not touch `site/homepage.zettel/`.**
- **Never push to any remote.** Merging to local main is normal; pushing is Julian's call alone.
- **Absence refuses; it never substitutes** (house law). A missing `backward` means forward — that is a *defined* value, not a fallback for a failed read. Never `?? false` on a path where the read itself failed.

---

### Task 1: Worktree environment and recorded baseline

**Files:**
- Modify: none (environment only)
- Create: `docs/superpowers/plans/2026-08-10-selection-direction-baseline.md`

**Interfaces:**
- Consumes: nothing
- Produces: a recorded pre-change baseline every later task compares against. No code.

A worktree created fresh has no `node_modules`. pnpm workspaces need per-package `node_modules/@zettel/*` symlinks. Mirror them from the primary; do **not** install.

- [ ] **Step 1: Mirror node_modules from the primary additively**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/selection-direction
PRIMARY=/Users/juliankrispel/projects/zettel
ln -s "$PRIMARY/node_modules" node_modules
for pkg in packages/* tools/*; do
  [ -d "$PRIMARY/$pkg/node_modules" ] || continue
  mkdir -p "$pkg"
  ln -s "$PRIMARY/$pkg/node_modules" "$pkg/node_modules"
done
```

- [ ] **Step 2: Verify the toolchain resolves**

Run: `pnpm vitest run packages/view-dom/src/mount.caret-anchor.test.ts`
Expected: PASS. If it fails with `ERR_MODULE_NOT_FOUND`, a `@zettel/*` symlink is missing — add it individually. Do not run `pnpm install`.

- [ ] **Step 3: Record the baseline**

```bash
pnpm test 2>&1 | tail -20
pnpm typecheck 2>&1 | tail -20
```

Write both verbatim into `docs/superpowers/plans/2026-08-10-selection-direction-baseline.md` with the date and the HEAD sha. A baseline recorded *after* a change is not a baseline.

- [ ] **Step 4: Commit**

```bash
git add docs/superpowers/plans/2026-08-10-selection-direction-baseline.md
git commit -m "plan: record pre-change test and typecheck baseline"
```

---

### Task 2: Step 0 — measure reconcile churn across a bare refresh

**Files:**
- Create: `packages/view-dom/src/refresh-churn.measure.test.ts`

**Interfaces:**
- Consumes: `mount` from `./mount.js`; `doc`/`marker`/`text`/`pid` from `@zettel/model`
- Produces: a recorded measurement. No production code changes.

Diagnostic, not decisive (spec § 9). It measures whether a reference-skipped **container** detaches inline nodes where a **leaf** does not — the asymmetry at `reconcile.ts:280-310`. Run it before any fix so the number is honest.

**The rule that governs this file: assert what you predict, record what you're measuring, and never dress one as the other.** The two cases have different epistemic status, so one rule cannot govern both.

- **The leaf case is a confident prediction** — the spec cites `reconcile.ts:280`'s fast path by line number. A prediction that confident gets **asserted**, because if it fails, that IS the measurement finding something: the fast path is not doing what the whole design assumes. Leaving it unasserted throws away the one free gate in the room.
- **The container case is genuinely unknown** — step 0 exists to find out. It gets **recorded with no assertion at all**. Asserting a guess there would be fiction with a green checkmark.

**`expect(true).toBe(true)` appears in neither.** That is not a missing assertion, it is a *decorative* one — the vacuous-gate class (a gate that could never have failed). A measurement test with no assertion and a loud `MEASUREMENT:` name is honest about what it is; a vacuous assertion is camouflage that reads as proof in a green run. A vitest test with no `expect` passes, and that is the correct shape here.

**This file has an expiry.** Once step 0's answer is known, the container test either **graduates** — the recorded behavior becomes an assertion pinning what we now know — or it is **deleted**. A probe gets promoted or removed; it does not linger green-by-construction for the next reader to mistake for coverage. Task 10 Step 4 executes that decision; it is not optional cleanup.

- [ ] **Step 1: Write the measurement**

```ts
// @vitest-environment jsdom
// Step 0 of the selection-direction slice: does a bare refresh() over an UNCHANGED doc
// churn the DOM? reconcile.ts:280-310 predicts a reference-skipped LEAF hits the fast path
// (untouched) while a reference-skipped CONTAINER recurses through reconcileBlockInto, which
// runs staleInlineNodes.remove() unconditionally. Recorded either way: a measurement that
// finds nothing is still a receipt.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

const leafDoc = (): Doc => doc(
  marker(pid("a", 0), "paragraph"), text(pid("a", 1), "alpha bravo"),
);

const containerDoc = (): Doc => doc(
  marker(pid("a", 0), "list"),
  marker(pid("a", 10), "list-item"), text(pid("a", 11), "alpha"),
  marker(pid("a", 20), "list-item"), text(pid("a", 21), "bravo"),
);

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const firstText = (el: HTMLElement): Text => {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const n = w.nextNode();
  if (n === null) throw new Error("no text node");
  return n as Text;
};

// ASSERTED, not measured. reconcile.ts:280's reference-skip fast path reuses a LEAF's element
// and offset entry verbatim, so its text node must never leave the document. This is the free
// gate: if it goes red, the fast path is not doing what the rest of this slice assumes, and
// that failure is worth more than the measurement it sits beside.
test("a reference-skipped LEAF survives refresh() with its text node intact", () => {
  handle = mount(root, leafDoc(), { agent: "a" });
  const before = firstText(root);
  window.getSelection()!.setBaseAndExtent(before, 2, before, 6);
  handle.refresh();
  expect(firstText(root)).toBe(before);
  expect(before.isConnected).toBe(true);
});

// RECORDED, not asserted -- and deliberately carrying no `expect` at all. Whether a
// reference-skipped CONTAINER detaches its inline nodes is the open question step 0 exists to
// answer (reconcile.ts:294-310 recurses through reconcileBlockInto, which runs
// staleInlineNodes.remove() unconditionally). Asserting a guess here would be fiction with a
// green checkmark; a vacuous `expect(true).toBe(true)` would be worse, because it reads as
// proof in a green run. The MEASUREMENT: prefix is the honest signal.
//
// EXPIRY: once Task 10 reads this number, this test either graduates into an assertion pinning
// the behaviour, or it is deleted. It must not survive this branch as-is.
test("MEASUREMENT: bare refresh() over an unchanged CONTAINER doc", () => {
  handle = mount(root, containerDoc(), { agent: "a" });
  const before = firstText(root);
  window.getSelection()!.setBaseAndExtent(before, 1, before, 4);
  handle.refresh();
  console.log("[container] touched=", handle.touched(), "removed=", handle.removed(),
    "sameTextNode=", firstText(root) === before, "isConnected=", before.isConnected,
    "rangeCount=", window.getSelection()!.rangeCount);
});
```

Drop `expect` from the import if the container test is the only consumer that no longer needs it — the leaf test still does.

- [ ] **Step 2: Run it and capture the output**

Run: `pnpm vitest run packages/view-dom/src/refresh-churn.measure.test.ts 2>&1 | grep -E "\[container\]|✓|×"`
Expected: the leaf test PASSES on its assertions. The container test passes trivially (it asserts nothing, by design) and prints one `[container]` line of numbers.

**If the leaf test goes RED, stop and report.** That is not a measurement result — it means `reconcile.ts:280`'s fast path does not hold, which the rest of this slice assumes. It would be a finding bigger than this plan.

- [ ] **Step 3: Record the result in the spec**

Append a "Step 0 result" subsection to `docs/superpowers/specs/2026-08-10-selection-direction-design.md` § 9 with both lines verbatim and one sentence of interpretation. If the container case shows `sameTextNode=false` or `isConnected=false`, state plainly that projection churn on an unchanged doc is real and **open a new board row for it** — do not fold it into this slice.

- [ ] **Step 4: Commit**

```bash
git add packages/view-dom/src/refresh-churn.measure.test.ts docs/superpowers/specs/2026-08-10-selection-direction-design.md
git commit -m "measure: reconcile churn across a bare refresh (step 0, spec section 9)"
```

---

### Task 3: `Sel.backward` and the read seam

**Files:**
- Modify: `packages/view-dom/src/mount.ts` — `Sel` (line ~21), `resolveRange` (line ~762), plus the structural annotations at lines ~119, ~229, ~230
- Test: `packages/view-dom/src/mount.selection-direction.test.ts` (create)

**Interfaces:**
- Consumes: nothing from earlier tasks
- Produces:
  - `interface Sel { lo: number; hi: number; backward?: boolean }`
  - `selectionBackward(): boolean` — module-local helper inside the binding closure
  - `resolveRange(): Sel | null` — **return type widened from `{ lo: number; hi: number } | null` to `Sel | null`**
  - `MountHandle.selectionOffsets(): { from: number; to: number; backward?: boolean } | null`

The annotation widening is not cosmetic. A structural annotation that omits `backward` hides the field from every downstream reader while `tsc` reports nothing lost (spec § 5, "second drop channel").

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment jsdom
// Defect A: selection DIRECTION. The DOM's Selection carries anchor/focus; a Range is
// normalized start<=end by spec. Reading through getRangeAt(0) destroys direction before
// anything downstream can see it. jsdom 25 models this faithfully:
//   s.setBaseAndExtent(t,5,t,2) -> anchorOffset=5 focusOffset=2, range start=2 end=5
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

const baseDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefgh"));

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const textNode = (): Text => {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const n = w.nextNode();
  if (n === null) throw new Error("no text node");
  return n as Text;
};

test("a BACKWARD selection is reported as backward", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 5, t, 2); // anchor right, focus left
  expect(handle.selectionOffsets()).toEqual({ from: 3, to: 6, backward: true });
});

test("a FORWARD selection is reported without the flag", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 2, t, 5);
  expect(handle.selectionOffsets()).toEqual({ from: 3, to: 6 });
});

test("a COLLAPSED caret is never backward", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 4, t, 4);
  expect(handle.selectionOffsets()).toEqual({ from: 5, to: 5 });
});
```

The offsets are `+1` on the DOM offsets because the block marker occupies model position 0 (`blockStartOffset` in `selection.ts` returns `markerOffset + 1`). If the mount fixture yields different numbers, fix the *expectation* to match the measured value — do not change the fixture to make a round number appear.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/view-dom/src/mount.selection-direction.test.ts`
Expected: the first test FAILS — `selectionOffsets()` returns `{ from: 3, to: 6 }` with no `backward`. Tests 2 and 3 PASS already; they are the regression guards proving the change does not break forward selections.

- [ ] **Step 3: Add the flag and the read helper**

In `packages/view-dom/src/mount.ts`, change the `Sel` interface (~line 21):

```ts
// A model-offset span -- lo===hi is a collapsed caret, hi>lo a real selection. This is the ONLY
// place a caret lives: view-side, never on the model (Doc-purity, pin 2).
//
// `backward` names DIRECTION -- which end the user's focus is on -- and is meaningful only when
// hi > lo. ABSENCE MEANS FORWARD, which makes every programmatically-computed Sel correct by
// construction: an edit applies to an interval and has no opinion about which end you started
// from. Only selections that originated in a human gesture ever carry it. See the spec's Pin 1
// for the enumerated list of sites that rebuild a Sel and must preserve this field.
interface Sel {
  lo: number;
  hi: number;
  backward?: boolean;
}
```

Add the helper next to `readSelectionRange` (~line 698):

```ts
// The live Selection's DIRECTION. Exact, not heuristic: getRangeAt(0)'s start IS
// min(anchor, focus) by spec, so anchor-equals-start is precisely "forward". A collapsed
// selection has no direction and reports false.
//
// Deliberately NOT folded into readSelectionRange: that returns a StaticRangeLike, modelling a
// browser type which genuinely has no direction, and getTargetRanges() cannot supply one either.
// Direction can only come from the live Selection, so it is read from there and nowhere else.
const selectionBackward = (): boolean => {
  const s = window.getSelection();
  if (!s || s.rangeCount === 0 || s.isCollapsed) return false;
  const r = s.getRangeAt(0);
  return s.anchorNode !== r.startContainer || s.anchorOffset !== r.startOffset;
};
```

Change `resolveRange` (~line 762) — widen the return type to the named `Sel` and stamp the flag:

```ts
const resolveRange = (): Sel | null => {
  const doc = ctx.getDoc();
  const { range } = chooseRange([], readSelectionRange());
  if (range === null) return null;
  try {
    const { lo, hi } = targetRangeToModel(range, doc, map);
    // exactOptionalPropertyTypes: omit the key rather than writing `backward: false`.
    return selectionBackward() ? { lo, hi, backward: true } : { lo, hi };
  } catch {
    return null;
  }
};
```

- [ ] **Step 4: Widen the three other structural annotations**

These hide the field from downstream readers. In `mount.ts`:

- line ~119: `dispatch(op: Op | readonly Op[], opts?: { select?: Sel }): void;`
- line ~229: `debugSnapshotCaretAsAnchor(): { lo: Anchor; hi: Anchor; backward?: boolean } | null;`
- line ~230: `debugRestoreCaretFromAnchor(snap: { lo: Anchor; hi: Anchor; backward?: boolean }, doc: Doc): Sel;`

`Sel` is currently module-local. Export it (`export interface Sel`) so the `MountHandle` interface can name it, and re-export from `packages/view-dom/src/index.ts` alongside the existing `MountHandle` export.

Then widen `selectionOffsets`'s return so the flag reaches the handle:

```ts
selectionOffsets: () => {
  const r = resolveRange();
  if (r === null) return null;
  return r.backward === true ? { from: r.lo, to: r.hi, backward: true } : { from: r.lo, to: r.hi };
},
```

Update its `MountHandle` declaration to `selectionOffsets(): { from: number; to: number; backward?: boolean } | null;` and mirror the same widening in `packages/editor/src/editor.ts`'s `Editor` interface (the delegating `selectionOffsets()` at line ~471).

- [ ] **Step 5: Run tests to verify they pass**

Run: `pnpm vitest run packages/view-dom/src/mount.selection-direction.test.ts`
Expected: 3 PASS.

Run: `pnpm typecheck`
Expected: exactly the 3 baseline errors from Task 1. A 4th means a widening was missed.

- [ ] **Step 6: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/view-dom/src/index.ts \
        packages/editor/src/editor.ts packages/view-dom/src/mount.selection-direction.test.ts
git commit -m "feat(view-dom): Sel carries direction; read seam captures it from the live Selection"
```

---

### Task 4: The write seam — `setBaseAndExtent`, plus the grep gate

**Files:**
- Modify: `packages/view-dom/src/mount.ts` — `writeSelection` (~line 1073)
- Test: `packages/view-dom/src/mount.selection-direction.test.ts` (extend), `packages/view-dom/src/write-selection.gate.test.ts` (create)

**Interfaces:**
- Consumes: `Sel` with `backward` (Task 3)
- Produces: `writeSelection(sel: Sel): void` that preserves direction. Every existing caller is unchanged — a `Sel` with no flag writes forward exactly as today.

- [ ] **Step 1: Write the failing round-trip test**

Append to `mount.selection-direction.test.ts`:

```ts
test("a BACKWARD Sel round-trips through writeSelection backward", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 5, t, 2);
  // Read it, clear the selection, write it back -- the round-trip the restore paths perform.
  const read = handle.selectionOffsets();
  expect(read).toEqual({ from: 3, to: 6, backward: true });
  window.getSelection()!.removeAllRanges();
  handle.debugRestoreCaretFromAnchor(handle.debugSnapshotCaretAsAnchor()!, handle.doc);
  const s = window.getSelection()!;
  // The assertion that can tell the two apart. lo/hi CANNOT.
  expect(s.anchorOffset).toBeGreaterThan(s.focusOffset);
});

test("a Sel with NO flag writes forward", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 2, t, 5);
  window.getSelection()!.removeAllRanges();
  handle.debugRestoreCaretFromAnchor({ lo: /* filled in step 2 */ 0 as never, hi: 0 as never }, handle.doc);
  const s = window.getSelection()!;
  expect(s.anchorOffset).toBeLessThan(s.focusOffset);
});
```

The second test's snapshot argument depends on Task 5's snapshot carrying the flag. **Write only the first test now**; the second belongs to Task 5 and is written there. Delete the second block before running.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/view-dom/src/mount.selection-direction.test.ts -t "round-trips through writeSelection backward"`
Expected: FAIL — `anchorOffset` equals the *smaller* offset, because `addRange` normalized it forward.

- [ ] **Step 3: Switch `writeSelection` to `setBaseAndExtent`**

Replace the body of `writeSelection` (~line 1073):

```ts
const writeSelection = (sel: Sel): void => {
  const doc = ctx.getDoc();
  if (sel.lo === sel.hi) {
    writeCaret(sel.lo);
    return;
  }
  const a = offsetToDomPoint(doc, map, sel.lo);
  const b = offsetToDomPoint(doc, map, sel.hi);
  const s = window.getSelection();
  if (!s) return;
  // setBaseAndExtent, NOT createRange + addRange. A Range is normalized start<=end by spec, so
  // addRange can only ever produce anchor=start/focus=end -- it FORCES a backward selection
  // forward, which is defect A. setBaseAndExtent names anchor and focus separately, and
  // replaces the selection outright (no removeAllRanges needed).
  if (sel.backward === true) s.setBaseAndExtent(b.node, b.offset, a.node, a.offset);
  else s.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
};
```

`writeCaret` (~line 1057) is deliberately unchanged: a collapsed selection has no direction to preserve, and its `createRange` + `addRange` is legitimate.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/view-dom/src/mount.selection-direction.test.ts`
Expected: all PASS.

- [ ] **Step 5: Write the grep gate**

```ts
// write-selection.gate.test.ts -- the textual gate for defect A's write seam, in the style of
// packages/editor-core/src/txn-loop.purity.test.ts.
//
// WHY a grep gate and not just the behavioural test: `addRange` is the familiar API, and the
// behavioural round-trip test would still pass if someone reintroduced it on a path the test
// does not happen to drive. This fails the moment the normalizing call comes back to the one
// function whose whole job is to NOT normalize.
//
// SCOPED TO writeSelection's BODY, not the file. `writeCaret` legitimately keeps
// createRange + addRange -- a collapsed caret has no direction, so normalization is a no-op
// there. A file-wide ban would indict innocent code, and a gate that cannot distinguish guilt
// from innocence teaches readers to ignore it.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "vitest";

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "mount.ts"), "utf8");

const writeSelectionBody = (): string => {
  const start = source.indexOf("const writeSelection = (sel: Sel): void => {");
  expect(start, "writeSelection not found -- the gate is anchored on a name that moved").toBeGreaterThan(-1);
  // Brace-match from the arrow's opening brace so the body is bounded exactly, not by a guess
  // at how many lines it spans.
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error("unbalanced braces in writeSelection");
};

test("writeSelection never calls addRange -- it must preserve direction", () => {
  expect(writeSelectionBody()).not.toMatch(/\baddRange\b/);
});

test("writeSelection calls setBaseAndExtent -- the gate proves it observes the right thing", () => {
  expect(writeSelectionBody()).toMatch(/\bsetBaseAndExtent\b/);
});

test("writeCaret is NOT indicted by this gate -- its addRange is legitimate", () => {
  expect(source).toMatch(/const writeCaret[\s\S]{0,600}?addRange/);
});
```

- [ ] **Step 6: Prove the gate can fail for the right reason**

Temporarily replace `setBaseAndExtent` in `writeSelection` with the old `createRange` + `addRange` pair. Run: `pnpm vitest run packages/view-dom/src/write-selection.gate.test.ts`
Expected: the first two tests FAIL, the third still PASSES. Then revert and re-run — expect 3 PASS. Red-first proves the gate *can* fire; the third test staying green through both proves it fires for the right reason and not because it indicts the whole file.

- [ ] **Step 7: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/view-dom/src/mount.selection-direction.test.ts \
        packages/view-dom/src/write-selection.gate.test.ts
git commit -m "fix(view-dom): writeSelection preserves direction via setBaseAndExtent, with a scoped grep gate"
```

---

### Task 5: The anchor round-trip carries direction

**Files:**
- Modify: `packages/view-dom/src/mount.ts` — `snapshotCaretAsAnchor` (~1116), `restoreCaretFromAnchor` (~1150, including the `showBlock` clamp at ~1162)
- Test: `packages/view-dom/src/mount.selection-direction.test.ts` (extend)

**Interfaces:**
- Consumes: `Sel.backward` (Task 3), direction-preserving `writeSelection` (Task 4)
- Produces:
  - `snapshotCaretAsAnchor(): { lo: Anchor; hi: Anchor; backward?: boolean } | null`
  - `restoreCaretFromAnchor(snap, doc): Sel` preserving `backward` on **both** its construction sites

This is Pin 2's core. Both `Sel` constructions inside `restoreCaretFromAnchor` are also rows in Pin 1's table; they are handled here because Pin 2 needs them specifically, and Task 6 gates them as a class.

- [ ] **Step 1: Write the failing test**

```ts
test("direction survives a snapshot/restore across an edit (Pin 2)", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 6, t, 3); // BACKWARD over "cde"
  const snap = handle.debugSnapshotCaretAsAnchor()!;
  expect(snap.backward).toBe(true);
  // An edit strictly BEFORE the selection: anchors must re-resolve to the same characters,
  // shifted by the insert length, and the direction must be untouched by that shift.
  handle.insertText(1, "XY");
  handle.debugRestoreCaretFromAnchor(snap, handle.doc);
  const s = window.getSelection()!;
  expect(s.anchorOffset).toBeGreaterThan(s.focusOffset);
});

test("a forward snapshot restores forward", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 3, t, 6);
  const snap = handle.debugSnapshotCaretAsAnchor()!;
  expect(snap.backward).toBeUndefined(); // exactOptionalPropertyTypes: absent, not false
  handle.debugRestoreCaretFromAnchor(snap, handle.doc);
  const s = window.getSelection()!;
  expect(s.anchorOffset).toBeLessThan(s.focusOffset);
});
```

If `insertText`'s signature differs from `(offset, string)`, read it off the `MountHandle` interface and adjust the call — do not adjust the assertion.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/view-dom/src/mount.selection-direction.test.ts -t "Pin 2"`
Expected: FAIL at `expect(snap.backward).toBe(true)` — the snapshot drops direction before the anchors are even built.

- [ ] **Step 3: Carry the flag through both functions**

`snapshotCaretAsAnchor` (~1116):

```ts
const snapshotCaretAsAnchor = (): { lo: Anchor; hi: Anchor; backward?: boolean } | null => {
  const r = resolveRange();
  if (r === null) return null;
  const d = ctx.getDoc();
  const lo = anchorAt(d, r.lo, "before");
  const hi = r.hi === r.lo ? lo : anchorAt(d, r.hi, "after");
  // Direction rides the snapshot. Without this the flag dies HERE -- before the anchors exist --
  // and no amount of care in writeSelection can recover it (Pin 1, Pin 2).
  return r.backward === true ? { lo, hi, backward: true } : { lo, hi };
};
```

`restoreCaretFromAnchor` (~1150) — **both** construction sites:

```ts
const restoreCaretFromAnchor = (
  snap: { lo: Anchor; hi: Anchor; backward?: boolean },
  doc: Doc,
): Sel => {
  const resolved = { lo: resolveAnchor(doc, snap.lo), hi: resolveAnchor(doc, snap.hi) };
  const sel: Sel = snap.backward === true ? { ...resolved, backward: true } : resolved;
  if (opts?.showBlock === undefined) {
    writeSelection(sel);
    return sel;
  }
  const lo = nearestRenderedOffset(doc, map, sel.lo);
  const hi = nearestRenderedOffset(doc, map, sel.hi);
  if (lo === null || hi === null) return sel;
  // Pin 1's table names this line: the showBlock clamp REBUILDS the Sel, and a rebuild that
  // forgets `backward` is exactly how an optional field dies silently.
  const clamped: Sel = snap.backward === true ? { lo, hi, backward: true } : { lo, hi };
  writeSelection(clamped);
  return clamped;
};
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run packages/view-dom/src/mount.selection-direction.test.ts`
Expected: all PASS.

Run: `pnpm vitest run packages/view-dom/src/mount.caret-anchor.test.ts`
Expected: PASS — the existing three-row anchor gate is untouched by direction.

- [ ] **Step 5: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/view-dom/src/mount.selection-direction.test.ts
git commit -m "fix(view-dom): the anchor snapshot/restore round-trip carries direction (Pin 2)"
```

---

### Task 6: Pin 1 — enumerate every rebuilder and gate them as a class

**Files:**
- Modify: `packages/view-dom/src/mount.ts` — the rebuild sites at ~1331, ~1355, ~1373, ~1468
- Modify: `docs/superpowers/specs/2026-08-10-selection-direction-design.md` § 5 (refresh the table against the tree as it now stands)
- Test: `packages/view-dom/src/sel-rebuilders.gate.test.ts` (create)

**Interfaces:**
- Consumes: everything from Tasks 3–5
- Produces: no new API. A gate whose input list *is* the enumeration, so a rebuilder added without a row fails.

- [ ] **Step 1: Re-run the enumeration against the current tree**

```bash
grep -n "lo:.*hi:\|{ lo, hi }\|selBefore\|selAfter\|\.\.\.sel" packages/view-dom/src/mount.ts
grep -rn "selAfter\|{ lo, hi }" packages/view-dom/src/input.ts
```

Compare against the spec's § 5 table. Line numbers WILL have moved from Tasks 3–5. Update the table to match the tree; add any site the first pass missed. The enumeration is the deliverable — an out-of-date table is worse than none, because it reads as verified.

- [ ] **Step 2: Write the failing cross-product gate**

```ts
// @vitest-environment jsdom
// Pin 1's cross-product fixture. `backward?: boolean` is optional on the PRODUCER side, which is
// exactly what lets an intermediary substitute absence for a value with tsc silent -- how `kind`
// died in parseMentions. Every site that REBUILDS a Sel (rather than passing one through) is a
// place direction can revert to forward unnoticed.
//
// The enumeration below IS this gate's input list. A rebuilder added without a row here does not
// fail -- so keeping this list current is the actual guarantee, and the spec's section 5 table
// is its twin. Neither is decoration.
import { test, expect, beforeEach, afterEach, describe } from "vitest";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

const baseDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefgh"));

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const textNode = (): Text => {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const n = w.nextNode();
  if (n === null) throw new Error("no text node");
  return n as Text;
};

const selectBackward = (from: number, to: number): void => {
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, to, t, from); // anchor at the RIGHT end
};

const isBackward = (): boolean => {
  const s = window.getSelection()!;
  return s.anchorOffset > s.focusOffset;
};

// One row per enumerated rebuilder. `drive` performs the gesture that routes through that site.
const REBUILDERS: readonly { site: string; drive: (h: MountHandle) => void }[] = [
  {
    site: "mount.ts snapshot/restore round-trip (restoreCaretFromAnchor, both constructions)",
    drive: (h) => h.debugRestoreCaretFromAnchor(h.debugSnapshotCaretAsAnchor()!, h.doc),
  },
  {
    site: "mount.ts undo restores selBefore",
    drive: (h) => { h.insertText(3, "Z"); h.undo(); },
  },
];

const checkRow = (drive: (h: MountHandle) => void, site: string): void => {
  handle = mount(root, baseDoc(), { agent: "a" });
  selectBackward(2, 6);
  expect(isBackward(), "fixture did not start backward").toBe(true);
  drive(handle);
  expect(isBackward(), `${site} flipped a backward selection forward`).toBe(true);
};

describe("Pin 1: every Sel rebuilder preserves direction", () => {
  for (const { site, drive } of REBUILDERS) {
    test(site, () => checkRow(drive, site));
  }

  // COUNTED RED, not silenced. `refresh()`'s restore is unconditional and normalizes direction
  // forward on every call; Task 8 makes it conditional, which is what turns this row green.
  //
  // `test.fails` rather than `test.skip`, and the difference is the whole point: a skipped test
  // runs nothing and guards nothing, so when Task 8's fix lands NOTHING alarms -- someone must
  // REMEMBER to unskip it, and remembered obligations are where defects hide. `test.fails` runs
  // the row and expects it red, so the moment the fix works vitest reports "expected to fail but
  // passed" at exactly the right commit, naming exactly the right task. The flip enforces itself.
  // Precedent: packages/fuzz/src/projection-differential.test.ts:301, and the Playwright
  // test.fail() at tools/newsprint/e2e/empty-document.e2e.ts:47 which alarmed the day it landed.
  //
  // Written HERE because Task 6 is where the rebuilder class is enumerated; turned green THERE
  // because Task 8 owns the fix. A gate written by the task it judges is not a gate.
  test.fails("mount.ts refresh() restore path -- RED until Task 8", () => {
    checkRow((h) => h.refresh(), "mount.ts refresh() restore path");
  });
});
```

- [ ] **Step 3: Run it and record which rows are red**

Run: `pnpm vitest run packages/view-dom/src/sel-rebuilders.gate.test.ts`
Expected: the snapshot/restore row PASSES (Task 5 fixed it). The undo row FAILS — that is this task's work, below. The `refresh()` row is `test.fails`, so it reports as **passing** while the underlying behavior is broken, and will start reporting "expected to fail but passed" once Task 8 lands.

Write the actual red/green split into the commit message; do not assume it.

- [ ] **Step 4: Fix the rebuild sites**

At each site, replace the reconstruction with a preserving form. The undo path (~1331, ~1355, ~1373) builds `selBefore` from loose scalars; thread the resolved range through instead:

```ts
// BEFORE: pushUndo({ group, selBefore: { lo: intent.lo, hi: intent.hi }, selAfter });
// AFTER -- `intent` carries no direction, but the LIVE pre-edit selection does. resolveRange()
// is read before the edit mutates anything, which is the same instant `intent` was derived from.
const selBefore = resolveRange() ?? { lo: intent.lo, hi: intent.hi };
pushUndo({ group, selBefore, selAfter });
```

At the ~1468 conditional — Pin 1's headline site, where one arm preserves and the other drops:

```ts
// BEFORE:
//   : (before.lo <= count && before.hi <= count) ? before : { lo: clamp(before.lo), hi: clamp(before.hi) };
// AFTER -- the clamped arm must carry `before`'s direction. A spread does it; a reconstruction
// from scalars is what dropped it.
: (before.lo <= count && before.hi <= count)
  ? before
  : { ...before, lo: clamp(before.lo), hi: clamp(before.hi) };
```

For the `opts?.select` arm at ~1467, `opts.select` is now typed `Sel`, so spread it the same way: `{ ...opts.select, lo: clamp(opts.select.lo), hi: clamp(opts.select.hi) }`.

- [ ] **Step 5: Run the gate and the full view-dom suite**

Run: `pnpm vitest run packages/view-dom/src/sel-rebuilders.gate.test.ts`
Expected: **all rows report green.** The two ordinary rows are genuinely fixed; the `refresh()` row is green *because* `test.fails` and its behavior is still broken. That is the counted form — the suite is honest and the branch is bisectable.

Run: `pnpm vitest run packages/view-dom`
Expected: no regressions against Task 1's baseline, and **no** "expected to fail but passed". If that message appears here, Task 8's fix somehow already landed — stop and check, because it means the row is not measuring what it claims.

- [ ] **Step 6: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/view-dom/src/sel-rebuilders.gate.test.ts \
        docs/superpowers/specs/2026-08-10-selection-direction-design.md
git commit -m "fix(view-dom): every Sel rebuilder preserves direction, gated as a class (Pin 1)"
```

---

### Task 7: B1 — newsprint stops refreshing on frames that changed nothing

**Files:**
- Modify: `tools/newsprint/web/main.ts` — the SSE `selection` handler (~line 961)
- Test: `tools/newsprint/web/selection-echo.test.ts` (create)

**Interfaces:**
- Consumes: `parseRemoteSelections` from `./selection-presence.ts`
- Produces: `sameSelectionFrames(a, b): boolean` — exported from `selection-presence.ts` so it is testable without importing `main.ts` (which runs `fetch`/`EventSource`/`location.search` at module top level and therefore cannot be imported by a test).

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment jsdom
// Defect B, half one: this seat's OWN caret movement causes a re-render of the document.
// selectionchange -> 80ms debounced POST -> the butler broadcasts to ALL clients
// (server.ts:534, `for (const c of clients)`, no exclusion of the poster) -> this tab receives
// its own echo -> main.ts filters its own seat out of remoteSelections and then calls
// editor.refresh() ANYWAY. For a solo session that is a full reconcile per caret move.
import { test, expect } from "vitest";
import { parseRemoteSelections, sameSelectionFrames } from "./selection-presence.ts";

const frame = (seat: string, counter: number) => ({
  seat,
  from: { ref: `julian:${counter}`, bias: "before" },
  to: { ref: `julian:${counter}`, bias: "before" },
  since: 1,
});

test("two identical filtered rosters compare equal", () => {
  const a = parseRemoteSelections([frame("peer", 3)]);
  const b = parseRemoteSelections([frame("peer", 3)]);
  expect(sameSelectionFrames(a, b)).toBe(true);
});

test("a peer moving compares unequal", () => {
  const a = parseRemoteSelections([frame("peer", 3)]);
  const b = parseRemoteSelections([frame("peer", 9)]);
  expect(sameSelectionFrames(a, b)).toBe(false);
});

test("an empty roster equals an empty roster -- the SOLO case, where every echo is our own", () => {
  expect(sameSelectionFrames(parseRemoteSelections([]), parseRemoteSelections([]))).toBe(true);
});
```

The `ref` spelling must match what `parseAnchor` accepts. Read it off `selection-presence.ts`'s `parseAnchor` and use the real format — if a frame fails to parse, `parseRemoteSelections` drops it and the test would pass vacuously on two empty arrays.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tools/newsprint/web/selection-echo.test.ts`
Expected: FAIL — `sameSelectionFrames` is not exported.

- [ ] **Step 3: Implement the comparison**

In `tools/newsprint/web/selection-presence.ts`:

```ts
// Frame-set equality for the ECHO GATE (main.ts's SSE `selection` handler). The butler
// broadcasts the whole roster to every client including the seat that just posted, so a seat
// moving its own caret receives a frame back. That frame changes nothing this screen renders --
// the seat's own entry is filtered out before it is used -- and refreshing on it reconciles the
// document under the user's live gesture.
//
// Compared BY VALUE over the fields that reach the paint (`seat`, both anchors), NOT by
// reference and NOT including `since`: the butler stamps `since` per claim, so a reference
// compare never matches and a `since` compare makes every frame look new, which would defeat
// the gate silently rather than loudly.
export const sameSelectionFrames = (
  a: readonly RemoteSelection[],
  b: readonly RemoteSelection[],
): boolean => {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i]!;
    return x.seat === y.seat
      && x.from.ref === y.from.ref && x.from.bias === y.from.bias
      && x.to.ref === y.to.ref && x.to.bias === y.to.bias;
  });
};
```

If `Anchor`'s field names are not `ref`/`bias`, read them off `packages/model/src/anchor.ts` and use the real ones.

- [ ] **Step 4: Wire the gate into the SSE handler**

In `tools/newsprint/web/main.ts`, the `selection` listener (~961):

```ts
es.addEventListener("selection", (e) => {
  try {
    const next = parseRemoteSelections(JSON.parse((e as MessageEvent).data)).filter((s) => s.seat !== AGENT);
    // THE ECHO GATE (board row 36). Refresh only when the frames that actually reach the paint
    // changed. Without this, this seat's own caret movement round-trips through the butler and
    // reconciles its own document -- see selection-presence.ts's sameSelectionFrames.
    if (sameSelectionFrames(remoteSelections, next)) return;
    remoteSelections = next;
    editor?.refresh();
  } catch {
    // Selection presence is advisory; malformed frames cost only remote cursors.
  }
});
```

Add `sameSelectionFrames` to the existing `./selection-presence.ts` import.

- [ ] **Step 5: Run tests to verify they pass**

Run: `pnpm vitest run tools/newsprint/web/selection-echo.test.ts`
Expected: 3 PASS.

Run: `pnpm vitest run tools/newsprint/web`
Expected: no regressions — `presence-duel.test.ts` in particular.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/selection-presence.ts tools/newsprint/web/main.ts \
        tools/newsprint/web/selection-echo.test.ts
git commit -m "fix(newsprint): refresh only on presence frames that changed the paint (row 36, B1)"
```

---

### Task 8: B2 — `refresh`'s restore becomes conditional

**Files:**
- Modify: `packages/view-dom/src/mount.ts` — `refresh` (~line 3410)
- Test: `packages/view-dom/src/refresh-selection-safe.test.ts` (create)

**Interfaces:**
- Consumes: `resolveRange(): Sel | null` (Task 3), direction-preserving restore (Task 5)
- Produces: `refresh()` that writes the selection only when the reconcile actually disturbed it

B2a (direction-awareness) is **inherited** from Tasks 4 and 5 — `refresh` already routes through `debugRestoreCaretFromAnchor` → `writeSelection`. This task is B2b only.

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment jsdom
// Defect B, half two. refresh() ALREADY snapshots and restores (mount.ts:3410) -- the first
// draft of the spec said otherwise and was wrong. The defect is that the restore is
// UNCONDITIONAL: it writes the selection on every call whether or not the reconcile disturbed
// anything. Two costs, and the second is the one that bites:
//   1. a spurious `selectionchange`, which in newsprint re-enters the publish/echo loop;
//   2. before Task 4, that write went through addRange -- so every refresh actively NORMALIZED
//      a backward selection forward. That, not reconcile churn, is the drag symptom.
import { test, expect, beforeEach, afterEach, vi } from "vitest";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

const baseDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefgh"));

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const textNode = (): Text => {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const n = w.nextNode();
  if (n === null) throw new Error("no text node");
  return n as Text;
};

test("a clean refresh() fires NO selectionchange -- the restore is conditional", async () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 2, t, 6);
  await new Promise((r) => setTimeout(r, 0)); // let the setup's own selectionchange settle
  const spy = vi.fn();
  document.addEventListener("selectionchange", spy);
  handle.refresh();
  await new Promise((r) => setTimeout(r, 0));
  document.removeEventListener("selectionchange", spy);
  expect(spy).not.toHaveBeenCalled();
});

test("a BACKWARD selection survives a refresh backward (Pin 2's composition gate)", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 6, t, 2);
  handle.refresh();
  const s = window.getSelection()!;
  // On lo/hi this is indistinguishable from a pass. Only anchor-vs-focus can see the defect.
  expect(s.anchorOffset).toBeGreaterThan(s.focusOffset);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/view-dom/src/refresh-selection-safe.test.ts`
Expected: the first test FAILS (the unconditional restore fires `selectionchange`). The second is expected to PASS already — Tasks 4 and 5 made the restore direction-aware — which is the point: it documents the inheritance rather than re-fixing it.

- [ ] **Step 3: Make the restore conditional**

Replace the `refresh` body (~3410):

```ts
refresh: () => loop.runExclusive(() => {
  const snap = rootBinding.debugSnapshotCaretAsAnchor();
  rootBinding.update();
  refreshCellLayer();
  if (snap !== null) {
    try {
      // CONDITIONAL RESTORE. Writing on every refresh fires a `selectionchange` that newsprint's
      // presence publisher listens to -- POST, echo, refresh, write, POST. B1 (the echo gate)
      // and the butler's `json === lastSelection` guard both damp that, but a fix that depends
      // on two other dampers to avoid oscillating is the wrong shape. Restore only when the
      // reconcile actually disturbed the selection.
      const want = { lo: resolveRootAnchor(snap.lo), hi: resolveRootAnchor(snap.hi) };
      const live = rootBinding.selectionOffsets();
      const intact = live !== null
        && live.from === want.lo && live.to === want.hi
        && (live.backward === true) === (snap.backward === true);
      if (!intact) rootBinding.debugRestoreCaretFromAnchor(snap, loop.getDoc());
    } catch (e) {
      opts?.onSkip?.({
        code: "hook-threw",
        detail: `refresh restoreCaret: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }
  notify();
}),
```

`resolveRootAnchor` does not exist yet — it is `resolveAnchor(loop.getDoc(), a)` from `@zettel/model`, already imported in `mount.ts`. Inline it rather than adding a helper:

```ts
const d = loop.getDoc();
const want = { lo: resolveAnchor(d, snap.lo), hi: resolveAnchor(d, snap.hi) };
```

Keep the whole comparison inside the existing `try` so a throw still reports through `onSkip` — ADR 021 row 29's rule, unchanged: failing to put a caret back is survivable provided it is said.

- [ ] **Step 4: Run tests, and let Task 6's counted-red row alarm**

Run: `pnpm vitest run packages/view-dom/src/refresh-selection-safe.test.ts`
Expected: 2 PASS.

Run: `pnpm vitest run packages/view-dom/src/sel-rebuilders.gate.test.ts`
Expected: **FAILS**, with vitest reporting `expected to fail but passed` on the row named `mount.ts refresh() restore path -- RED until Task 8`.

**That failure is the deliverable of this step, not an obstacle.** Task 6 marked that row `test.fails` precisely so this moment announces itself rather than waiting to be remembered. If it does *not* alarm, your fix did not actually change the behavior the row measures — investigate before proceeding, do not flip the row to make the message go away.

- [ ] **Step 5: Flip the row — remove `.fails` and its RED-until comment**

In `packages/view-dom/src/sel-rebuilders.gate.test.ts`, promote the row into an ordinary member of the table:

```ts
  {
    site: "mount.ts refresh() restore path",
    drive: (h) => h.refresh(),
  },
```

Move it into the `REBUILDERS` array with the other two, delete the standalone `test.fails` block and the "RED until Task 8" comment (its job is done — a comment about a completed transition is debt), and keep a one-line note that this row is why `refresh` restores conditionally.

Run: `pnpm vitest run packages/view-dom/src/sel-rebuilders.gate.test.ts`
Expected: all three rows PASS as ordinary assertions.

Run: `pnpm vitest run packages/view-dom`
Expected: no regressions.

- [ ] **Step 6: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/view-dom/src/refresh-selection-safe.test.ts \
        packages/view-dom/src/sel-rebuilders.gate.test.ts
git commit -m "fix(view-dom): refresh restores only when the reconcile disturbed it (B2b); Task 6's counted-red row flips green"
```

---

### Task 9: Pin 3 — defer a presence refresh across a composition, with the IME gate

**Files:**
- Modify: `tools/newsprint/web/main.ts` — the SSE `selection` handler; `tools/newsprint/web/live-sync.ts` if a new boundary entry point is needed
- Test: `tools/newsprint/web/presence-duel.test.ts` (extend)

**Interfaces:**
- Consumes: `sameSelectionFrames` (Task 7); `PeerRenderBoundary` from `./boundary-render.ts`; `editor.isComposing()` — the single composition authority per ADR 023's amendment
- Produces: `PeerRenderBoundary.presenceArrived(): void` — a third name on the same `owed` state as `peerArrived`/`writeArrived`

B1 narrows the trigger; it does not remove it. A **genuine** peer moving mid-composition still refreshes, and a selection restore mid-IME is the disturbance IME cannot tolerate — the hazard class that minted a duplicate `PositionId` (`war-stories.md`, 2026-08-04).

- [ ] **Step 1: Write the failing IME gate**

Append to `tools/newsprint/web/presence-duel.test.ts`:

```ts
// Board row 36's REQUIRED gate: a peer's presence frame arriving mid-composition must not
// reconcile the DOM under the live IME session. This fixture already stands up two seats with a
// real createLiveSync and a real composition flag, which is why the row names it as the home.
test("row 36: a presence frame arriving mid-composition defers to the boundary", () => {
  const seat = mountSeat("julian");            // reuse this file's existing seat helper
  seat.editor.setComposing?.(true);            // or drive a real compositionstart -- see below
  expect(seat.editor.isComposing()).toBe(true);

  const refreshes = countRefreshes(seat);      // instrument via the same hook the file uses
  deliverPresenceFrame(seat, { seat: "peer", counter: 21 });
  expect(refreshes(), "a presence frame repainted under an open composition").toBe(0);

  seat.compositionEnd();
  expect(refreshes(), "the owed repaint was dropped rather than deferred").toBe(1);
});
```

Read the file's existing helpers before writing this — it already has a `channel()` transport, a `mount`/`mountConversation` setup and a real composition flag. **Use its helpers rather than inventing the four named above**; the block is the shape of the assertion, not a claim that those functions exist.

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm vitest run tools/newsprint/web/presence-duel.test.ts -t "row 36"`
Expected: FAIL — the refresh fires immediately, mid-composition.

- [ ] **Step 3: Add the boundary entry point**

In `tools/newsprint/web/boundary-render.ts`, add a third name on the same `owed` state:

```ts
  // A PRESENCE frame (a peer's caret) wants the screen repainted. Same rule, same shared `owed`
  // state as peerArrived/writeArrived -- three call sites, one piece of state, so they cannot
  // fall out of sync. Board row 36: an unconditional repaint here reconciles the DOM under a
  // live IME composition, which is the hazard class that minted a duplicate PositionId.
  presenceArrived(): void;
```

and in the returned object: `presenceArrived: arrived,`.

Note that `drain()` calls `opts.flush()` when `pendingLocalEdits() > 0` before rendering. For a presence repaint that is harmless — the flush is what makes the Store contain the user's keystrokes before anything renders them — so no new code path is needed.

- [ ] **Step 4: Route the SSE handler through it**

In `main.ts`, replace the direct `editor?.refresh()` from Task 7:

```ts
    if (sameSelectionFrames(remoteSelections, next)) return;
    remoteSelections = next;
    peerBoundary.presenceArrived();
```

and make the boundary's `render` reach a presence repaint. `render` is `() => deps.editor.setDoc(deps.client.doc)` (`live-sync.ts:52`) — a `setDoc` also reconciles and restores, so a presence repaint routed through it is correct, just heavier than a bare `refresh()`. Take the simple route: presence rides the existing `render`. If the step-0 measurement (Task 2) showed `setDoc` costs materially more than `refresh` here, note it as a follow-up row rather than optimising inside this slice.

- [ ] **Step 5: Run the gate and the suite**

Run: `pnpm vitest run tools/newsprint/web/presence-duel.test.ts`
Expected: all PASS, including the two pre-existing duel gates.

Run: `pnpm vitest run tools/newsprint/web`
Expected: no regressions.

- [ ] **Step 6: Add the duplicate-id half of the row's gate**

Row 36 requires that `zettel stat` shows no duplicate id in either seat. The duel fixture exchanges real transactions; assert it structurally rather than shelling out:

```ts
// Row 36's second half: the composition-seam hazard's actual damage is a DUPLICATE PositionId,
// not a visual glitch. Assert on the ids both seats minted, which is what `zettel stat` reports.
const ids = (d: Doc): string[] => materialize(d).map((r) => `${r.id.agent}:${r.id.counter}`);
expect(new Set(ids(seat.editor.doc)).size).toBe(ids(seat.editor.doc).length);
```

Run the gate again; expect PASS.

- [ ] **Step 7: Commit**

```bash
git add tools/newsprint/web/boundary-render.ts tools/newsprint/web/main.ts \
        tools/newsprint/web/live-sync.ts tools/newsprint/web/presence-duel.test.ts
git commit -m "fix(newsprint): presence repaints defer to the composition boundary, with row 36's IME gate"
```

---

### Task 10: Whole-branch review, board, and record

**Files:**
- Modify: `docs/task-board.md` — row 36
- Modify: `docs/superpowers/specs/2026-08-10-selection-direction-design.md` — final status

**Interfaces:**
- Consumes: every prior task
- Produces: the claim, the residue, and the numbers

- [ ] **Step 1: Read the branch as one diff**

```bash
git diff main...claude/selection-direction
```

Per the standing practice: per-commit review inspects intentions, whole-branch review inspects compositions. Look specifically for the composition Pin 2 names — a later task reintroducing normalization that an earlier one removed.

- [ ] **Step 2: Run the full gates and record real numbers**

```bash
pnpm test 2>&1 | tail -20
pnpm typecheck 2>&1 | tail -20
```

Expected: no regressions against Task 1's recorded baseline; typecheck shows **exactly** the 3 pre-existing errors. Record both verbatim — a count, not "all green".

- [ ] **Step 3: Update board row 36**

Mark what is discharged (the unconditional presence repaint; the composition deferral; the IME gate) and what is **not**: the end-of-block remote caret, still blocked on a zero-width boundary `Decoration`, and still filed at `marginalia-ux-brief.md` § 7. Name the branch and the gate files. Do not close the row — it retains the rider.

- [ ] **Step 4: Execute the measurement file's expiry — graduate it or delete it**

`packages/view-dom/src/refresh-churn.measure.test.ts`'s container test has carried no assertion since Task 2, by design. Step 0's answer is now known, so it resolves one of two ways — **not** by being left alone:

- **Graduate** — the recorded behavior becomes an assertion. If the container case showed `sameTextNode=true`/`isConnected=true`, pin it: `expect(firstText(root)).toBe(before)`. Rename the test to drop the `MEASUREMENT:` prefix, since it is now a gate.
- **Delete** — if the number is not worth pinning (it varies, or it is about to change under a follow-up row), remove the test and keep only the recorded numbers in the spec.

A probe gets promoted or removed. It must not survive this branch green-by-construction, where the next reader mistakes it for coverage.

- [ ] **Step 5: Update the spec's status line**

Record: implemented on `claude/selection-direction`; the `mount.ts:3410` correction; the step-0 result; Pin 4's omission standing as designed (direction is still not on the presence wire, by decision).

- [ ] **Step 6: Commit**

```bash
git add docs/task-board.md docs/superpowers/specs/2026-08-10-selection-direction-design.md
git commit -m "docs: claim board row 36's repaint half, name the residue, record gate numbers"
```

- [ ] **Step 7: Report to Julian — do not merge or push**

Merging to local main is normal slice work but is Julian's call here; **pushing to any remote is Julian-gated without exception.** Report: the two defects, the gates that prove them, the step-0 measurement, and the two things deliberately left open (Pin 4's wire omission, row 36's caret rider).

---

## Self-Review

**Spec coverage:** § 1 type → Task 3. § 2 read seam → Task 3. § 3 write seam → Task 4. § 4 B1 → Task 7; B2a → inherited by Tasks 4–5, asserted in Task 8; B2b → Task 8. § 5 Pin 1 → Task 6 (enumeration + cross-product gate) and Task 3 (annotation widening). § 6 Pin 2 → Task 5, gated again in Task 8. § 7 Pin 3 → Task 9. § 8 Pin 4 → no task by design; it is a stated omission, recorded in Task 10. § 9 step 0 → Task 2. Testing gates 1–12 → Tasks 3, 4, 5, 6, 7, 8, 9. No gap.

**Placeholder scan:** Task 9 Step 1's test block names four helpers (`mountSeat`, `countRefreshes`, `deliverPresenceFrame`, `compositionEnd`) that may not exist under those names, and says so explicitly — it is the shape of the assertion with an instruction to read the fixture first. That is the one place this plan cannot be literal without inventing an API, and it is flagged rather than hidden. Task 4 Step 1 contains a deliberately-deleted second test block, marked as belonging to Task 5.

**Type consistency:** `Sel` (Task 3) is used with the same three fields in Tasks 4, 5, 6, 8. `selectionOffsets()` returns `{ from, to, backward? }` consistently in Tasks 3 and 8 — note it is `from`/`to`, not `lo`/`hi`, matching the existing handle API. `snapshotCaretAsAnchor` returns `{ lo: Anchor; hi: Anchor; backward? }` in Tasks 3 and 5. `sameSelectionFrames(a, b)` has one signature across Tasks 7 and 9. `presenceArrived()` is introduced and used only in Task 9.
