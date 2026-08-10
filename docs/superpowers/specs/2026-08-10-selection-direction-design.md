# Selection direction — implementation spec

- **Status:** Approved by Julian on 2026-08-10 pending four pins, all folded in below
  (§ "Pin 1" … § "Pin 4"). Brainstormed from a live newsprint report.
- **Branch:** `claude/selection-direction`, worktree `.worktrees/selection-direction`.
- **Claims board row 36** — "Presence under composition — the repaint that ignores the boundary."
  Julian referred to it as row 35, its number on its own branch; it was **renumbered to 36 at the
  merge** because `504bdf0` had already taken 35 for the Android/Gboard gap. Row 35 is the
  platform gap (`cancelable`, Gboard); row 36 is a peer's frame reconciling the DOM under an
  otherwise-working composition. This slice claims **36**, and § "Pin 3" states exactly what it
  discharges and what residue it leaves.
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

**Correction to this spec's first draft.** That draft claimed `refresh` performs no selection
snapshot or restore. It was read off the *binding*-level `update: reconcileHost`
(`mount.ts:3082`); the *handle*-level `refresh` (`mount.ts:3410`) already snapshots via
`debugSnapshotCaretAsAnchor`, reconciles, and restores via `debugRestoreCaretFromAnchor`, with
ADR 021 `onSkip` reporting on failure. The sandwich exists. Recorded rather than quietly edited,
because it changes what B2 is.

The real hazard is sharper than the one first drafted, and it is a **composition of the two
defects**:

1. `refresh`'s restore is **unconditional** — `if (snap !== null)` always writes, whether or not
   the reconcile disturbed anything.
2. That restore runs `debugRestoreCaretFromAnchor` → `writeSelection` → `addRange`.

So every refresh **actively normalizes the live selection to forward**. Not "fails to protect
direction" — *destroys* it, on every call, by construction. Combined with defect B's echo loop,
a right-to-left drag has its anchor flipped to the left end on every presence frame the seat
emits about its own moving selection.

That is the whole drag symptom, and it needs no appeal to reconcile churn at all. Churn is a
separate question — `reconcileBlockInto` does execute
`for (const node of staleInlineNodes) node.remove()` (`reconcile.ts:135`) and re-append via
`captureInline`, and detaching a text node destroys any Selection inside it, which `syncDom`'s
own comment concedes at `mount.ts:1241` (*"reconcile may have just collapsed it"*). Step 0 still
measures it. But it is no longer load-bearing for explaining what Julian saw.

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

**B2 — make `refresh()`'s existing restore non-destructive.** The sandwich at `mount.ts:3410`
stays; two things about it change.

*B2a — the restore becomes direction-aware.* It already routes through
`debugRestoreCaretFromAnchor` → `writeSelection`, so once §3 lands and `writeSelection` uses
`setBaseAndExtent`, this is inherited rather than rebuilt — **provided** the two `Sel`
constructions inside `restoreCaretFromAnchor` carry `backward` through (Pin 1's table,
Pin 2's gate). That inheritance is the entire reason A must land before B2.

*B2b — the restore becomes conditional.* Writing on every refresh fires `selectionchange` →
`scheduleSelectionPublish` → POST → echo → refresh → …. B1 and the butler's
`json === lastSelection` guard would damp that, but a fix depending on two other dampers to avoid
oscillating is the wrong shape. So: after `rootBinding.update()`, re-resolve the live selection
and write only if it is gone or differs from the snapshot. A clean reconcile becomes a genuine
no-op, which it is not today.

Note the ordering consequence: B2b is what stops the *spurious* direction flips, and B2a is what
makes the *legitimate* restores faithful. Neither alone is sufficient — B2b still leaves a real
peer edit flipping direction, and B2a still leaves the surface writing a selection nothing asked
it to write.

### 5. Pin 1 — the optional flag gets the instrument-7 treatment

`backward?: boolean` with absence-means-forward is the right additive shape, but optionality on
the producer side is exactly what lets an intermediary substitute absence for a value, and `tsc`
stays silent when a rebuilder drops an optional field. That is how `kind` died in
`parseMentions`. Direction silently reverting to forward through one forgotten spread is this
slice's version of the list that became prose.

So the enumeration is a task, not an assumption. Done once here; the plan re-runs it against the
tree as it stands at implementation time, because these line numbers move.

**Rebuilders that DROP `backward` (each needs a gate or a fix):**

| Site | Shape | Note |
| --- | --- | --- |
| `mount.ts:1468` | `(before.lo <= count && before.hi <= count) ? before : { lo: clamp(before.lo), hi: clamp(before.hi) }` | **The `parseMentions` shape exactly** — one arm passes `before` through and preserves, the other reconstructs and drops. A conditional where only one branch is lossy is the hardest kind to see. |
| `mount.ts:1162` | `const clamped: Sel = { lo, hi }` | `restoreCaretFromAnchor`'s `showBlock` clamping path. Also Pin 2's hazard — see below. |
| `mount.ts:1151` | `const sel: Sel = { lo: resolveAnchor(...), hi: resolveAnchor(...) }` | Must take `backward` from the snapshot. |
| `mount.ts:1331` | `selBefore: { lo: intent.lo, hi: intent.hi }` | Rebuilt from `intent`, not from the resolved range. |
| `mount.ts:1355`, `1373` | `selBefore: { lo, hi }` | Rebuilt from loose scalars. |

**Sites that already PRESERVE (verified, no change needed):** `mount.ts:1176`
(`{ ...u, owner: selfWriter }` — a spread) and `mount.ts:1470` (`selBefore: before` — passed by
reference). Collapsed constructions (`{ lo: caret, hi: caret }` at `1373`, the `??` fallbacks at
`1328`/`1353`) are correct by definition: a caret has no direction.

**A second, subtler drop channel — type annotations that are not `Sel`.** These four declare the
shape structurally rather than by name:

- `mount.ts:762` — `resolveRange(): { lo: number; hi: number } | null`
- `mount.ts:229` — `debugSnapshotCaretAsAnchor(): { lo: Anchor; hi: Anchor } | null`
- `mount.ts:230` — `debugRestoreCaretFromAnchor(...): { lo: number; hi: number }`
- `mount.ts:119` — `dispatch(op, opts?: { select?: { lo: number; hi: number } })`

If `resolveRange` keeps its inline annotation, the returned object carries `backward` **at
runtime** while the **type hides it** — downstream cannot read the field, and `tsc` reports
nothing lost, because nothing was lost as far as it can see. That is a silent drop with no
assignment to blame it on. Every one of these must be widened to the named `Sel` type (or its
`Anchor` sibling) so the field is visible wherever the value flows.

**Gate — the cross-product fixture.** One table-driven test: for every enumerated rebuilder, a
backward `Sel` in produces a backward `Sel` out. The enumeration itself is the fixture's input
list, so adding a rebuilder without adding a row is what fails, rather than being what silently
passes.

Note that `exactOptionalPropertyTypes: true` (`tsconfig.base.json:8`) is already on. It forbids
writing `{ backward: undefined }` where the key should be absent, which helps at assignment — but
it does **not** flag a reconstruction that never mentions the key. It narrows the hazard; it does
not close it.

### 6. Pin 2 — the restore must be direction-aware, or B undoes A

B2 writes a selection back after every refresh. If it writes through anything with `addRange`
normalization semantics, then every echo-triggered restore flips a backward selection forward —
**defect A resurrected by defect B's own fix**, a composition-of-fixes bug of the kind the
whole-branch pass keeps finding after the fact rather than before.

Pinned now rather than discovered later:

- B2's restore goes through `restoreCaretFromAnchor` → `writeSelection`, i.e. the new
  direction-carrying `setBaseAndExtent` path, never a locally-built `Range`.
- Both `Sel` constructions inside `restoreCaretFromAnchor` (`mount.ts:1151` and the `showBlock`
  clamp at `1162`) carry `backward` through from the snapshot. These are the same two sites Pin 1
  enumerates; they are called out twice on purpose, because Pin 1 catches them as a *class* and
  Pin 2 needs them specifically.
- **Gate:** a backward selection survives an echo-triggered refresh *backward* — asserted on
  `anchorOffset > focusOffset`, not on `lo`/`hi`, which cannot tell the two apart.

### 7. Pin 3 — composition, and what row 36 this discharges

B1 and B2 sit on row 36's ground and this spec says so rather than letting it read as
adjacent-and-unmentioned.

**B1 narrows the trigger but does not remove it.** "Only refresh on an actual change" deletes the
self-echo, which is the solo-session case. A *genuine* peer change arriving mid-composition still
refreshes — and a selection restore mid-IME is precisely the disturbance IME cannot tolerate.
This is the hazard class that minted a duplicate `PositionId` (`war-stories.md`, 2026-08-04).

**So B2 reads the composition authority and defers.** There is exactly one, by ADR 023's
amendment: mount's `isComposing()` (`mount.ts`, `gate.composing()`), which `liveSync` already
consumes as `PeerRenderBoundary`'s `composing` source. A presence refresh arriving mid-composition
is routed through `liveSync.boundary` and drained at `compositionend`, exactly as
`boundary.writeArrived()` already does for the write door — which is what makes the unconditional
repaint beside it read as an oversight rather than a decision.

**Which of row 36's three acceptable paths this takes:** the first (defer to the boundary), plus
B1's narrowing and B2's safety. It does **not** take the third path — decorations re-derived
without a full reconcile — because that is a projection change of its own size, and B2 makes the
full reconcile selection-safe, which subsumes the need. Naming the road not taken so the next
walker does not re-litigate it.

**Gate:** the row's own required IME gate, in the home it already names —
`tools/newsprint/web/presence-duel.test.ts`, which stands up two seats with a real
`createLiveSync` and a real composition flag. Drive a real composition, deliver a peer frame into
it, assert the composition survives and that `zettel stat` shows no duplicate id in either seat.

**Residue, named rather than absorbed.** Row 36 carries a rider this slice does **not**
discharge: the end-of-block remote caret is invisible, because a caret is painted as a left-edge
bar on the character it precedes, and at a block end that character is the next block's marker,
which has no text node (`selection-presence.ts:156-161`). Fixing it needs `Decoration` to learn a
zero-width boundary shape — a projection design decision, not a patch. It stays open on row 36
and at `marginalia-ux-brief.md` § 7. See Pin 4: it is the same blocked dependency.

### 8. Pin 4 — what the presence wire does with direction

**It discards it, at both ends, today.** Receipts:

- **Sender**, `selection-presence.ts:70-76`: `const lo = Math.min(from, to); const hi = Math.max(from, to);`
  — direction is normalized away *before* the endpoints are named as `Anchor`s. The frame
  (`RemoteSelection { seat, from, to, since }`) has no field that could carry it.
- **Receiver**, `selection-presence.ts:152-153`: normalizes again with the same `min`/`max`.
- **Painter**, `selection-presence.ts:156-166`: a caret bar is emitted **only** in the collapsed
  branch. A non-collapsed remote selection is painted as one flat `remote-selection` band with no
  bar at either end.

**v1 knowingly does not put direction on the wire.** This is a counted, stated omission under
ADR 021, not a quiet one. The reason is not cost — it is that there is currently nowhere for the
value to land: a remote *range* paints no caret at either end, so a `backward` field on the frame
would change nothing on screen. Adding the field without the paint would be a wire that claims a
capability it does not have.

**What it would take, and why it is the same dependency as Pin 3's residue.** Making a remote drag
look alive means painting the caret at the *active* end. At a block end that caret is exactly the
invisible one row 36's rider describes, needing the same zero-width boundary `Decoration`. So
"presence learns direction" is blocked behind the same projection decision as "the end-of-block
remote caret becomes visible" — one design change unblocks both, and neither should be attempted
piecemeal. Recorded here so the next stress-sheet walk finds it stated rather than rediscovers it
as a bug.

### 9. Step 0 — the measurement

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

**Demoted, and why that is stated rather than acted on.** In the first draft this measurement was
load-bearing: reconcile churn was the only proposed mechanism for the drag symptom. The
`mount.ts:3410` correction supplies a complete mechanism that does not need it — an unconditional
`addRange` restore on every echo. So step 0 is now diagnostic rather than decisive. It still runs,
because "we stopped needing this answer" is not the same as "this answer is uninteresting", and a
measurement that finds nothing is still a receipt. What changes is that **no task's design waits
on its result** — if churn is real it opens a row, it does not reshape this slice.

#### Step 0 result (Task 2, `packages/view-dom/src/refresh-churn.measure.test.ts`)

Both cases ran under jsdom with a live non-collapsed `Selection` (`setBaseAndExtent`) before
`refresh()`:

- LEAF (asserted, and it stayed green): `firstText(root)` is the *same* `Text` node object
  before and after `refresh()`, and it is still `isConnected`. The fast path at
  `reconcile.ts:280` reuses the leaf's element and offset entry verbatim, exactly as predicted.
- CONTAINER (recorded, no assertion) — printed verbatim:

  ```
  [container] touched= 3 removed= 0 sameTextNode= true isConnected= true rangeCount= 1
  ```

Interpretation: the reference-skipped container *does* recurse through `reconcileBlockInto`
(`touched=3` — the list block plus both list-item children were revisited) exactly as
`reconcile.ts:294-310` predicts, but on this doc that recursion did not detach or replace the
inline text node (`sameTextNode=true`, `isConnected=true`, `removed=0`) and the live
`Selection` was undisturbed (`rangeCount=1`, unchanged). So the third defect the measurement
was built to surface — projection churn on an unchanged doc that actually breaks a selection —
is **not present** for this fixture: the container path is more expensive (extra
touched-counter traffic) but not observably lossy. This does not rule out churn under a
different shape of container edit; it is a receipt for the one fixture step 0 specified, not a
proof for all containers. No new board row opened.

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

From the pins:

10. **Pin 1's cross-product fixture.** Table-driven over the enumerated rebuilder list: backward
    `Sel` in, backward `Sel` out, one row per site. The enumeration is the input list, so a new
    rebuilder added without a row fails rather than silently passing.
11. **Pin 2's composition-of-fixes gate.** A backward selection survives an echo-triggered
    refresh *backward* — asserted on `anchorOffset > focusOffset`, never on `lo`/`hi`, which
    cannot distinguish the two.
12. **Pin 3's IME gate (required by row 36, not optional).** In `presence-duel.test.ts`: drive a
    real composition, deliver a peer frame into it, assert the composition survives and that
    `zettel stat` shows no duplicate id in either seat.

Gates 7, 10 and 11 are the three that can observe *only* the failure they guard. Gate 10 is the
one this slice would most plausibly ship without, and is therefore the one most worth writing
first.

## Out of scope

- **B3 — a gesture-aware render boundary.** `PeerRenderBoundary`'s only unsafe-window signal is
  `composing()` (IME); a mouse drag or an in-flight Shift+Arrow run is an equally unsafe window
  it cannot see. B2 makes rendering mid-gesture *safe* rather than merely deferred, which is the
  better property, so B3 becomes optional afterward and should be decided against the step-0
  measurement rather than ahead of it.
- **Renaming `selAnchor()`** (`mount.ts:711`), which returns the range *start*, not the DOM
  anchor. `isForeign` routing genuinely wants the start, so this is a clarity-only rename and is
  deliberately not bundled with a behavioral slice.
- **Direction on the presence wire** — Pin 4, a counted omission with its reason stated there.
- **The end-of-block remote caret** — row 36's rider, blocked on the same zero-width boundary
  `Decoration` as Pin 4, and left open on row 36 rather than absorbed here.

Three of these four are blocked on or deferred behind a decision this slice deliberately does not
make. The fourth (`selAnchor`) is free and is still not taken, because a clarity rename inside the
one file this slice rewrites is how a behavioral diff becomes unreviewable.
