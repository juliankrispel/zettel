# Selection direction — implementation spec

- **Status:** Approved by Julian on 2026-08-10, brainstormed from a live newsprint report.
- **Scope:** `packages/view-dom` (the selection read/write seam) and `tools/newsprint/web` (the
  selection-echo render loop). No model change, no wire-format change, no butler change.

## Question this slice answers

Why does our selection behave unlike every other editor — and specifically, why does
Shift+Right followed by Shift+Left move the wrong end of the selection, and why does a slow
right-to-left drag in newsprint lose the selection outright?

Two independent defects produce those symptoms. This slice fixes both.

## The defects

### A — selection direction is not representable

`packages/view-dom/src/mount.ts:21` declares the only selection type in the system:

```ts
interface Sel {
  lo: number;
  hi: number;
}
```

An ordered pair. The DOM's `Selection` carries `anchorNode`/`focusNode` because direction is
real state; we model a sorted interval, so direction is not lost somewhere downstream — it was
never expressible.

Both ends of the seam destroy it independently:

- **Read.** `readSelectionRange()` (`mount.ts:698`) takes `s.getRangeAt(0)` and keeps
  `startContainer`/`endContainer`. A `Range` is normalized by spec — start ≤ end, always — so
  direction is gone on the first line of the read path.
- **Write.** `writeSelection` (`mount.ts:1073`) and `writeCaret` (`mount.ts:1057`) build a
  `Range` and call `removeAllRanges()` + `addRange()`. `addRange` always yields anchor = start,
  focus = end.

`setBaseAndExtent` and `extend` — the two APIs that can express direction — appear **zero
times** in the repository.

Consequence: any code path that rewrites the selection silently flips a backward selection to
forward. The anchor teleports from the right edge to the left. This is why the failure is
direction-asymmetric — a left-to-right drag is already forward, so the rewrite is invisible,
while a right-to-left drag has its anchor relocated to where the mouse currently is, and further
leftward motion collapses it.

jsdom 25 models this faithfully, which makes the whole defect unit-testable:

```
s.setBaseAndExtent(t, 5, t, 2)  →  anchorOffset=5  focusOffset=2
                                   range start=2   end=5
```

### B — moving the selection triggers a re-render

Confirmed end to end in source:

1. Any `selectionchange` calls `scheduleSelectionPublish()` (`tools/newsprint/web/main.ts:1207`),
   an 80 ms debounced POST of this seat's caret to the butler.
2. The butler's `broadcastSelection()` (`tools/butler/src/server.ts:523`) writes to
   `for (const c of clients)` — every client, with no exclusion of the seat that just posted. It
   suppresses only an unchanged payload (`json === lastSelection`), and a moving selection is
   exactly what changes it.
3. The tab receives its own echo. `main.ts:961` filters its own seat out of `remoteSelections`
   and then calls `editor?.refresh()` **unconditionally** — on a payload that, for a solo
   session, changed nothing it will render.
4. `refresh()` → `reconcileHost()` (`mount.ts:1212`) → re-project and reconcile the DOM.

The hazard is that **`refresh` performs no selection snapshot or restore.** `setDoc`
(`mount.ts:3426`) wraps its reconcile in `snapshotCaretAsAnchor` / `restoreCaretFromAnchor`;
`refresh` maps to bare `reconcileHost` (`mount.ts:3082`). `syncDom`'s own comment already
concedes the risk: *"reconcile may have just collapsed it"* (`mount.ts:1241`).

The damage mechanism, when reconcile does run: `reconcileBlockInto` executes
`for (const node of staleInlineNodes) node.remove()` (`reconcile.ts:135`) and re-appends via
`captureInline`. Text node *instances* are reused, but they leave the document and return —
and detaching a text node destroys any Selection anchored inside it.

The 80 ms debounce plus a network round-trip is why this lands *between* two keystrokes, or
repeatedly through a slow drag: intermittent, and worse the slower you go.

## Design

### 1. Type

```ts
interface Sel {
  lo: number;
  hi: number;
  backward?: boolean;   // meaningful only when hi > lo
}
```

`lo <= hi` is unchanged. `backward` is absent for a collapsed caret.

The property that makes an additive flag safe rather than a hedge: **absence means forward, and
forward is the correct default for any programmatically-computed selection.** Every edit path
that builds a `Sel` from computed offsets (`{lo: clamped, hi: clamped}` at `mount.ts:2999` and
its siblings) omits the flag and keeps today's behavior byte-for-byte. Only selections that
originated in a human gesture ever carry direction.

The framing that justifies not putting `anchor`/`focus` on `Sel` directly: `lo`/`hi` is
*correct* for editing. An edit applies to an interval and has no opinion about which end you
started from — `planEdit`, `targetRangeToModel`, mark application, and `UndoUnit`'s
`selBefore`/`selAfter` all genuinely want an ordered pair. Direction is a **gesture** property,
not an edit property, and belongs at the seam where gestures enter and leave.

### 2. Read seam

Direction cannot travel through `StaticRangeLike` — that models a browser type which has none,
and `getTargetRanges()` cannot supply it either. It is read from the live `Selection` in its own
helper:

```ts
const selectionBackward = (): boolean => {
  const s = window.getSelection();
  if (!s || s.rangeCount === 0 || s.isCollapsed) return false;
  const r = s.getRangeAt(0);
  return s.anchorNode !== r.startContainer || s.anchorOffset !== r.startOffset;
};
```

Exact, not heuristic: `getRangeAt(0)`'s start *is* min(anchor, focus) by spec, so
anchor-equals-start is precisely "forward".

`resolveRange()` stamps the flag onto its result. The valve (`chooseRange`) stays untouched and
stays direction-free — it arbitrates *which range*, not which way round.

### 3. Write seam

`writeSelection` (`mount.ts:1073`) switches to the API that can express direction:

```ts
if (sel.backward) s.setBaseAndExtent(b.node, b.offset, a.node, a.offset);
else              s.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
```

`removeAllRanges()` is dropped — `setBaseAndExtent` replaces the selection outright.
`writeCaret` (`mount.ts:1057`) is unchanged: a collapsed selection has no direction to preserve.

Direction then rides the anchor round-trip — `snapshotCaretAsAnchor` (`mount.ts:1116`) and
`restoreCaretFromAnchor` (`mount.ts:1150`) each gain the flag, including on the `showBlock`
clamping path. Because `UndoUnit.selBefore`/`selAfter` are already `Sel`, undo and redo restore
direction for free; `selBefore` (`mount.ts:2878`) is built from the DOM-reported pre-edit span
and must be threaded from `resolveRange` so it actually carries it.

### 4. The newsprint loop

**B1 — stop the self-echo.** In `main.ts:961`, serialize the *filtered* `remoteSelections` and
call `editor.refresh()` only when it differs from the previous frame. For a solo session this
deletes the loop entirely.

**B2 — make `refresh()` selection-safe.** Wrap the binding's `refresh`/`update`
(`mount.ts:3082`) in the same snapshot → reconcile → restore sandwich `setDoc` already uses,
with the same `onSkip({ code: "hook-threw" })` guard.

**B2 restores conditionally.** An unconditional `writeSelection` on every refresh fires
`selectionchange` → `scheduleSelectionPublish` → POST → echo → refresh → …. B1 and the butler's
`json === lastSelection` guard would damp that, but a fix that depends on two other dampers to
avoid oscillating is the wrong shape. So: after `reconcileHost()`, re-resolve the live
selection and write only if it is gone or differs from the snapshot. A clean reconcile stays a
genuine no-op, and the restore cannot feed itself.

### 5. Step 0 — the measurement

Before B2 is written, measure on real newsprint content: call `refresh()` with a live
non-collapsed selection over (a) a plain paragraph and (b) a nested list item, recording
`editor.touched()` and whether the selection survived.

The asymmetry at `reconcile.ts:280-310` predicts (a) survives — a reference-skipped **leaf**
hits the fast path and its DOM is untouched — while (b) may not, because a reference-skipped
**container** still recurses through `reconcileBlockInto`, which runs `staleInlineNodes.remove()`
unconditionally.

B2 is taken regardless of the result: "a refresh must not disturb the selection" is the right
invariant whether or not today's reconcile violates it. The measurement exists to reveal whether
a *third* defect — projection churn on an unchanged doc — is hiding behind B1, which must be
recorded rather than silently papered over.

## Testing

All of defect A is jsdom-testable. No new e2e, which matters given this repo's recorded
Chromium caret-measurement flakiness.

1. A backward selection round-trips: read reports `backward`, write restores `anchorOffset > focusOffset`.
2. A forward selection stays forward — regression guard.
3. A collapsed caret never reports `backward`.
4. `restoreCaretFromAnchor` preserves direction across an edit.
5. Undo restores a backward pre-edit selection *backward*.
6. A `Sel` carrying no flag writes forward.
7. **A grep gate** in the style of the existing `txn-loop.purity.test.ts` gate: `writeSelection`'s
   body must contain no `addRange`. Scoped to that function rather than to the whole file,
   because `writeCaret` legitimately keeps its `createRange` + `addRange` — a collapsed caret has
   no direction, and a file-wide ban would be a lie the next reader has to litigate. This is what
   stops the defect regressing when someone reaches for the familiar API.

For defect B:

8. A repeated identical selection frame produces exactly one `refresh()` — a unit test in the
   `live-sync` / `boundary-render` style.
9. A `refresh()` over an unchanged doc leaves a non-collapsed selection byte-identical,
   including its direction.

## Out of scope

- **B3 — a gesture-aware render boundary.** `PeerRenderBoundary`'s only unsafe-window signal is
  `composing()` (IME); a mouse drag or an in-flight Shift+Arrow run is an equally unsafe window
  it cannot see. B2 makes rendering mid-gesture *safe* rather than merely deferred, which is the
  better property, so B3 becomes optional afterward and should be decided against the step-0
  measurement rather than ahead of it.
- **Renaming `selAnchor()`** (`mount.ts:711`), which returns the range *start*, not the DOM
  anchor. `isForeign` routing genuinely wants the start, so this is a clarity-only rename and is
  deliberately not bundled with a behavioral slice.
