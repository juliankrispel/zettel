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

Two boundaries on that no-op guarantee, both named in the final review rather than left implied:

- **It does not extend into a nested editing host (a table cell)** — Minor 3. The two sides of
  `restoreCaretIfDisturbed`'s comparison use different foreignness rules: `live` comes from
  `rootBinding.selectionOffsets()`, which returns `null` for a cell-interior selection (`isForeign`,
  the ADR 017 nested-host limitation), while `want` comes from raw `resolveAnchor`. A cell
  selection therefore always reads as "disturbed" and still takes the unconditional restore. This
  is byte-identical to pre-B2b behaviour — not a regression, and nothing observable is broken — but
  the invariant's scope is "the root binding's own selection", not "every selection". Fixing it
  means mapping cell-interior selections through the seam, the same deferred work `applyExternal`'s
  root-binding-only caret snapshot waits on; deliberately not bundled here.
- **It covers two of the three write paths** — Minor 4. `refresh` and `setDoc` share
  `restoreCaretIfDisturbed`; `applyExternalNow` still restores unconditionally through
  `loop.applyExternal`'s own `restoreCaret` hook. Task 9's ruling was that the invariant belongs to
  the write path rather than to each caller, and this is the caller not yet folded in. Left as is,
  with the reasoning stated at the site: that path only runs when a real transaction is being
  applied (so the reconcile genuinely changed the doc and a restore is the expected case, not a
  spurious write), and newsprint's repaint loop — the thing that made unconditional writes
  expensive — reaches the editor through `setDoc`, never through it.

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

**Task 6 re-ran the enumeration against the tree as it stood after Tasks 3–5** (which had already
moved every line number below, and had already fixed several sites the paragraphs above still
describe as open — see "Already fixed by Tasks 3–5" below). The re-run also found real sites the
first pass missed entirely, listed separately. **This table went through a second review round**
(four Important findings, three Minors) after its first pass; both the line numbers and two of the
fixes below (`doMark`, and the `selAfter` translation in the five list-structure commands) changed
as a result. This is the corrected, final state.

**Line-number convention (Minor 5, review round 2):** every citation below is the line of the
*specific statement* under discussion, never a function's declaration line, even when the row is
naming that function as "the site" — e.g. `mount.ts:1376` for `doMark()`'s `selBefore` line, not
`mount.ts:1351` where `const doMark = (...) => {` starts. The one exception is the "Already fixed
by Tasks 3–5" list two sections below, which is inherently about function *signatures*, so their
declaration lines are what the claim is about. Line numbers are as of this task's second commit;
re-verify against `git blame`/`grep` before trusting them past another task's edits.

**FINAL-REVIEW CORRECTION (Important 2).** The paragraph above called this table "the corrected,
final state" while it was still missing the four multi-root/expansion `selAfter` branches promoted
out of "deferred" in review round 3 (`mount.ts:2021`, `2280`, `2351`, `2401`) — fixed in the tree
and gated in `sel-rebuilders.gate.test.ts`, enumerated nowhere. That is this branch's own war story
(*an enumeration in a spec is a claim, not a fact*) reappearing inside the artifact that records it.
They are rows below now, and the arithmetic is stated so it can be checked rather than trusted.

**Counting convention (so rows and sites are never confused).** A **site** is one source
expression that rebuilds a `Sel` and could drop `backward`; a **row** is one line of the table
below, which occasionally covers two sites of one shape (`dispatch()`'s two `selAfter` arms).
Mechanically re-derived against the tree at this commit:

- **19 rows / 20 sites** in the table below — everything Task 6 fixed, the four promoted expansion
  branches included.
- **plus 2 sites fixed earlier, by Tasks 3–5**: the two `Sel` constructions inside
  `restoreCaretFromAnchor` (`mount.ts:1192` and the `showBlock` clamp at `1205`), enumerated in
  § 6 (Pin 2) rather than repeated here — they are rebuilders of exactly this class, and Pin 2
  needs them by name.
- **22 sites total** in the tree. The pre-implementation version of this spec (commit `515845e`)
  named **5 rows / 6 sites**, four of which are in the table below and two of which are the Pin 2
  pair. So **16 of the 22 were missing from the spec's own enumeration** — the delta the war story
  entry is about.

**Rebuilders that DROPPED `backward` and were fixed by Task 6** (line numbers re-verified against
`mount.ts` at the final-review commit; the round-2 numbers for **eight** rows were stale —
`2019`, `2265`, `2272`, `2325`, `2337`, `2374`, `2381`, `3013`):

| Site | Shape before the fix | Fix |
| --- | --- | --- |
| `mount.ts:1552`/`1553` `dispatch()`, both `selAfter` arms (**Pin 1's headline site — the `parseMentions` shape exactly**: a conditional where only one arm was lossy) | `{ lo: clamp(opts.select.lo), hi: clamp(opts.select.hi) }` and `{ lo: clamp(before.lo), hi: clamp(before.hi) }` | `{ ...opts.select, lo: clamp(...), hi: clamp(...) }` and `{ ...before, lo: clamp(...), hi: clamp(...) }` — spread first, so `backward` survives the clamp. |
| `mount.ts:1376`–`1378` `doMark()` (undo's `selBefore`) | `selBefore: { lo: intent.lo, hi: intent.hi }`, built at the `pushUndo` call site — **after** `writeSelection(selAfter)` had already overwritten the live selection, so even naively calling `resolveRange()` right there would have captured `selAfter`'s (forward) direction, not `selBefore`'s. A brief defect, not a spec one. | **Twice-corrected.** First pass: `const selBefore = resolveRange() ?? { lo: intent.lo, hi: intent.hi };` captured at the TOP of `doMark`. Review round 2 (Important 4) found this still unsafe for two of `doMark`'s four callers — `tryFormat` can source `lo`/`hi` from the browser's own `getTargetRanges()` rather than the live Selection `resolveRange()` reads, and `tryLink` calls `promptFor`, which defaults to a *blocking* `window.prompt` between the range resolve and this call, an real gap `resolveRange()` cannot see across. Final fix takes ONLY the flag: `resolveRange()?.backward === true ? { lo: intent.lo, hi: intent.hi, backward: true } : { lo: intent.lo, hi: intent.hi }` — offsets always come from `intent` (trustworthy), direction alone from a fresh live read (safe even if that read's exact provenance is uncertain, since a collapsed-vs-backward flag is far less sensitive than an absolute offset). |
| `mount.ts:1433` `commitInsertAt()` (undo's `selBefore`) | `(lo: number, hi: number, str: string)`, `selBefore: { lo, hi }` | Signature changed to `(range: Sel, str: string)`; `selBefore: range`. NOT fixed via a fresh `resolveRange()` call inside the function (unlike `doMark`'s first pass, which is exactly why that approach was rejected there too) — its `compositionend` caller computes `lo` as the composed run's start, offset *back* from what `resolveRange()` would report at that point (the post-composition caret); re-resolving there would silently substitute the wrong **offset**, not just the wrong direction. Only a caller that already knows the exact range can name it. |
| `mount.ts:1454` `commitAtomicDelete()` (undo's `selBefore`) | `(lo: number, hi: number)`, `selBefore: { lo, hi }` | Signature changed to `(range: Sel)`; `selBefore: range`. Same reasoning as `commitInsertAt`. |
| `mount.ts:1954` `toggleList()` — `selAfter`, used for BOTH the live `writeSelection` call and the undo unit | `{ lo: r.lo + caretShift, hi: r.hi + caretShift }`, unconditionally (no collapsed guard at all) — **review round 2, Important 1: this flipped a backward selection forward live, in the browser, today**, independent of and in addition to the undo-only fix below. Proven: mount, `setBaseAndExtent(t,6,t,2)` (backward), `toggleList()` → live selection came back forward. The Task-6-first-pass fix only touched the `pushUndo` call (below), leaving this line — the one that actually reaches the screen — untouched. | `{ ...r, lo: r.lo + caretShift, hi: r.hi + caretShift }` |
| `mount.ts:1956` `toggleList()` (undo's `selBefore`) | `selBefore: { lo: r.lo, hi: r.hi }` where `r` (already a `Sel` from `resolveRange()`) was in scope | `selBefore: r` |
| `mount.ts:2012` `setBlockType()`'s single-root `selAfter` branch | same shape, but this branch is guarded `roots.length === 1 && r.lo === r.hi` — collapsed-only, so `r` never carries `backward` here in practice | `{ ...r, lo: ..., hi: ... }` anyway — uniform treatment across all five commands per the controller's ruling, not a per-branch reachability argument; costs nothing since the spread is a no-op on an absent field |
| `mount.ts:2021` `setBlockType()`'s multi-root/EXPANSION `selAfter` branch (**promoted from deferred, review round 3 — added to this table in the final review**) | `selAfter = firstOff === null ? { lo: r.lo, hi: r.lo } : { lo: firstOff + 1, hi: contentEndOf(roots[roots.length - 1]!) }` — a FRESH expanded span (content-start of the first root to content-end of the last), not a translation of `r`. Reachable by ANY non-collapsed selection: the sibling branch is guarded `roots.length === 1 && r.lo === r.hi`, so a single-root non-collapsed selection already falls here — no multi-block fixture needed. Live-broken in exactly the way Important 1 found the translation branches to be, differing only in shape; round 2 filed that shape difference as out of scope and the controller overruled it as the identical user-visible defect. | `{ ...r, lo: firstOff + 1, hi: contentEndOf(...) }` — the `firstOff === null` arm stays `{ lo: r.lo, hi: r.lo }`, a caret with no direction to carry. Gated live by `sel-rebuilders.gate.test.ts`'s `setBlockType()` expansion row, which drives exactly that single-root non-collapsed case. |
| `mount.ts:2025` `setBlockType()` (undo's `selBefore`) | same shape | `selBefore: r` |
| `mount.ts:2271` `setSelectedListItems()`'s single-root `selAfter` branch | same collapsed-guarded shape as `setBlockType`'s | `{ ...r, lo: ..., hi: ... }`, same reasoning |
| `mount.ts:2280` `setSelectedListItems()`'s multi-root/EXPANSION `selAfter` branch (**promoted from deferred, review round 3 — added to this table in the final review**) | `selAfter = firstOff === null ? { lo: r.lo, hi: r.lo } : { lo: firstOff + 1, hi: contentEndOf(roots[roots.length - 1]!) }` — a FRESH expanded span (content-start of the first root to content-end of the last), not a translation of `r`. Same guard as `setBlockType`'s (`roots.length === 1 && r.lo === r.hi`), so any non-collapsed selection reaches it. Live-broken in exactly the way Important 1 found the translation branches to be, differing only in shape; round 2 filed that shape difference as out of scope and the controller overruled it as the identical user-visible defect. | `{ ...r, lo: firstOff + 1, hi: contentEndOf(...) }` — the `firstOff === null` arm stays `{ lo: r.lo, hi: r.lo }`, a caret with no direction to carry. Shares the fix shape with `setBlockType`'s row above; covered by that row's gate as one mechanism, per this table's stated one-row-per-mechanism convention. |
| `mount.ts:2284` `setSelectedListItems()` (undo's `selBefore`) | same shape, **plus** the second drop channel: parameter typed `{ lo: number; hi: number }` though its only two callers pass a genuine `Sel` | `selBefore: r`; parameter widened to `Sel` |
| `mount.ts:2337` `indentItem()`'s single-root `selAfter` branch | `{ lo: r.lo + lastCaretShift, hi: r.hi + lastCaretShift }` — **NOT collapsed-guarded** (`if (roots.length === 1)` only): a real non-collapsed single-item selection (e.g. Tab over one fully-selected list item) reaches this. Review round 2, Important 1: a second genuinely-live-broken site, same class as `toggleList`'s. | `{ ...r, lo: ..., hi: ... }` |
| `mount.ts:2351` `indentItem()`'s multi-root/EXPANSION `selAfter` branch (**promoted from deferred, review round 3 — added to this table in the final review**) | `selAfter = firstOff === null ? { lo: r.lo, hi: r.lo } : { lo: firstOff + 1, hi: contentEndOf(roots[roots.length - 1]!) }` — a FRESH expanded span (content-start of the first root to content-end of the last), not a translation of `r`. Guarded `roots.length === 1` only, so this branch is the genuinely MULTI-root case (Tab over several selected items). Live-broken in exactly the way Important 1 found the translation branches to be, differing only in shape; round 2 filed that shape difference as out of scope and the controller overruled it as the identical user-visible defect. | `{ ...r, lo: firstOff + 1, hi: contentEndOf(...) }` — the `firstOff === null` arm stays `{ lo: r.lo, hi: r.lo }`, a caret with no direction to carry. Same mechanism and same gate as `setBlockType`'s expansion row. |
| `mount.ts:2355` `indentItem()` (undo's `selBefore`) | same shape | `selBefore: r` |
| `mount.ts:2392` `outdentItem()`'s single-root `selAfter` branch | same unguarded shape as `indentItem`'s | `{ ...r, lo: ..., hi: ... }` |
| `mount.ts:2401` `outdentItem()`'s multi-root/EXPANSION `selAfter` branch (**promoted from deferred, review round 3 — added to this table in the final review**) | `selAfter = firstOff === null ? { lo: r.lo, hi: r.lo } : { lo: firstOff + 1, hi: contentEndOf(roots[roots.length - 1]!) }` — a FRESH expanded span (content-start of the first root to content-end of the last), not a translation of `r`. Guarded `roots.length === 1` only, so this branch is the genuinely MULTI-root case (Shift+Tab over several selected items). Live-broken in exactly the way Important 1 found the translation branches to be, differing only in shape; round 2 filed that shape difference as out of scope and the controller overruled it as the identical user-visible defect. | `{ ...r, lo: firstOff + 1, hi: contentEndOf(...) }` — the `firstOff === null` arm stays `{ lo: r.lo, hi: r.lo }`, a caret with no direction to carry. Same mechanism and same gate as `setBlockType`'s expansion row. |
| `mount.ts:2405` `outdentItem()` (undo's `selBefore`) | same shape | `selBefore: r` |
| `mount.ts:3041` `onInput`'s native `beforeinput` handler (undo's `selBefore`) | `const selBefore: Sel = { lo, hi };` — **missed by the original enumeration entirely.** This is the single highest-traffic site in the whole class: every real keystroke (not just the `insertText`/`dispatch` programmatic APIs) goes through it. | `selectionBackward() ? { lo, hi, backward: true } : { lo, hi }`, mirroring `resolveRange()`'s own composition. Comment corrected in review round 2 (Minor 6): safe NOT because `lo`/`hi` are provably "the exact" span `selectionBackward()` read (false on the `getTargetRanges()` "target" arm, and on the fallback-degradation arm `lo`/`hi` get synthesized ±1 *after* this line), but because `selectionBackward()` only ever returns `true` for a genuinely non-collapsed live selection, and the one arm whose `lo`/`hi` end up describing a different span (the fallback synthesis) only fires when that live selection is COLLAPSED — so `selectionBackward()` has already returned `false` before synthesis touches anything. |

**Sites verified to already PRESERVE (no change needed):** `mount.ts:1219` `pushUndo`
(`{ ...u, owner: selfWriter }` — a spread); `mount.ts:1555` `dispatch()`'s `before`-passthrough arm
(`selBefore: before` — passed by reference, the one arm that was never lossy). Collapsed
constructions are correct by definition (a caret has no direction to carry): `mount.ts:1478`/
`1487` (`contentFallback`/`caretFallback`'s `{ lo: end, hi: end }` / `{ lo: near, hi: near }`),
`mount.ts:1531` (`before = positionCount(doc) === 0 ? { lo: 0, hi: 0 } : ...`), the `??` fallbacks
inside `doMark`/`commitInsertAt` (`plan.selAfter ?? { lo: plan.caretAfter, hi: plan.caretAfter }`),
`onInput`'s sibling `selAfter: Sel = { lo: clamped, hi: clamped }` in its own tail, and
`mount.ts:2417`/`2438`/`2460` (declaration lines — see the convention note above) —
`mergeIntoPrevious`/`mergeWithChildren`/`mergeForward` all take an `r` that is `r.lo === r.hi`
**by construction** at every call site (`onKeyDown`'s Backspace/Delete branches guard on `r.lo !==
r.hi` before ever reaching them), so their `selBefore: { lo: r.lo, hi: r.hi }` reconstructions are
left as-is: no direction exists there to drop. (Their `r` parameters also keep the structural
`{ lo: number; hi: number }` type rather than `Sel`, deliberately — typing them `Sel` would
visually imply direction can matter here when it structurally cannot.) These, plus the caret cases
listed above, are the named exceptions in the static shape fence below — a scan that flags a
missing spread/`backward`, not a proof that direction survives; see that gate's own entry for what
it does and does not catch.

**A second, subtler drop channel — type annotations that are not `Sel`.** Re-verified against the
current tree: **all four of the originally-listed sites were already widened by Tasks 3–5**, ahead
of Task 6 (declaration lines, per the convention note above):

- `mount.ts:793` `resolveRange(): Sel | null` — already `Sel`, not the old structural type.
- `mount.ts:236` `debugSnapshotCaretAsAnchor(): { lo: Anchor; hi: Anchor; backward?: boolean } | null` — already carries `backward` inline (kept structural rather than a named type since `Anchor` has no natural `Sel`-shaped sibling for this pairing, but the field is visible).
- `mount.ts:237` `debugRestoreCaretFromAnchor(...): Sel` — already `Sel`.
- `mount.ts:126` (`MountHandle.dispatch`'s own declaration) `opts?: { select?: Sel }` — already `Sel`.

**One more instance Task 6 found and fixed:** `packages/editor/src/editor.ts:49`, `Editor.dispatch`
— the KNOWN CARRY-IN Task 3's implementer deliberately deferred (judged sound by Task 3's
reviewer, since nothing passed a `backward`-carrying `Sel` through it at the time). `Editor.dispatch`
is a pure pass-through (`dispatch(op, opts) { need().dispatch(op, opts); }`) to `MountHandle.dispatch`,
which already accepted `{ select?: Sel }` — so the inline `{ lo: number; hi: number }` here was a
TYPE-level instance of the exact same drop channel, with zero behavioral difference once widened
(no caller supplies `backward` through this seam yet). Widened to `{ select?: Sel }`, importing
`Sel` from `@zettel/view-dom`.

Two more structural-`{lo,hi}` sites were checked and correctly left alone: `mount.ts:1472`
`contentFallback` and `mount.ts:1484` `caretFallback` (declaration lines) both return a
freshly-computed, always-forward span with no live gesture behind it — `Sel` would misleadingly
suggest they might carry direction.

**Gate — the cross-product fixture, behavioural half.**
`packages/view-dom/src/sel-rebuilders.gate.test.ts`. One row per enumerated rebuilder (or, where
several sites share the identical fix shape — the five list-structure commands above — one row per
distinct mechanism, with the sibling sites' identical fix noted in this table instead of duplicated
as a row): for every enumerated rebuilder, a backward `Sel` in produces a backward `Sel` out. Two
rows now exist for `toggleList()` specifically (review round 2, Important 1) — one checking the
POST-UNDO state, one checking the LIVE post-gesture write — because the two are genuinely different
code paths inside `toggleList` and the undo-only row stayed green while the live write was broken.
The `refresh()` behaviour is now TWO rows in TWO separate `describe` blocks (review round 2,
Important 2): an ordinary green row for Tasks 4+5's direction fix driven through `refresh()`, and a
`test.fails` row, in its own `describe` (not nested under
"every Sel rebuilder preserves direction" — it is not a rebuilder, it is a write-redundancy defect),
containing ONLY the write-identity assertion. The two were previously bundled in one `test.fails`
body, which was a defect in its own right: `test.fails` passes when the body throws for ANY reason,
so a future regression breaking direction would have thrown on the (previously first) direction
assertion and the row would still have reported "expected fail", masking exactly the regression it
should have caught.

**FINAL-REVIEW CORRECTION (Critical 1) — that green `refresh()` row could not fail, and neither
could its sibling in `refresh-selection-safe.test.ts`.** Both drove a BARE `handle.refresh()` over a
clean doc. Task 8 then made `refresh()`'s restore CONDITIONAL (B2b), so a refresh that disturbs
nothing writes no selection at all: from that commit on, the two rows passed because the selection
was never touched, not because direction survived a write. The review proved it by reintroducing
defect A in full (`writeSelection` → an unconditional forward `setBaseAndExtent`) — 11 rows across
the two files went red and those two stayed green. Round 2's justification for the row ("locking in
Tasks 4+5's direction fix, which had no other green assertion anywhere in the suite") was wrong on
both counts: it locked in nothing, and the fix was never assertion-less — the same file's
`restoreCaretFromAnchor` round-trip row and `mount.selection-direction.test.ts` both assert it.
Both rows now drive a **disturbing** refresh (a presence-decoration change, the shape `refresh()`
exists for), so the restore branch actually executes; under the same defect-A probe they now go
red. See Testing item 11 for which row carries Pin 2's claim.

**Gate — the cross-product fixture, static shape fence (review round 2's Important 3, INVERTED in
review round 3, banner language corrected by owner amendment in the same round).** This paragraph
has been wrong twice already, in two different directions, and says so on purpose rather than
quietly fixing itself a third time.

`packages/view-dom/src/sel-rebuilders.scan.gate.test.ts` is a static shape fence, **not proof that
direction is preserved.** Round 2's version was a BLOCKLIST (ban the literal text `selBefore: {
lo:`), and was proven wrong by injection: `const __probe = (lo, hi, group, selAfter) => ({ group,
selBefore: { lo, hi }, selAfter });` and `const selBefore: Sel = { lo, hi };` both stayed green,
because enumerating lossy *shapes* is unbounded. Round 3 inverted it to an ALLOWLIST-style check —
does the object literal assigned to `selBefore`/`selAfter` contain a spread or the identifier
`backward`? — which closes those two misses (proven by re-injecting the same two shapes: both now
go red) but opens a different pair the owner's own amendment found by injection in turn:
`{ ...someSel, lo, hi }` passes even when `someSel` is a fresh, directionless `Sel` (the gate sees
`...` and stops looking), and `{ lo, hi, backward: false }` passes too (`exactOptionalPropertyTypes`
bans `backward: undefined`, not `backward: false`, so this is constructible today, and the gate's
regex matches the *identifier*, not its value). Both were injected into `mount.ts` and this gate
stayed green for both — see `task-6-report.md`'s fix-report appendix for every verbatim run, both
gates, both directions.

So: this gate is defense-in-depth, catching the common careless rebuild the moment it's typed. It
is not, and cannot by construction be, proof that a `selBefore`/`selAfter` is really direction-safe
— a shape can be disguised. **What actually proves that** is the runtime half just above: the
cross-product fixtures in `sel-rebuilders.gate.test.ts`, which mount a real editor, set a real
backward `Selection`, drive a real gesture, and assert on `anchorOffset` vs `focusOffset` — a signal
no static shape can fake. Both gates are worth having. Neither is a substitute for the other, and
this paragraph no longer claims otherwise.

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
- Both `Sel` constructions inside `restoreCaretFromAnchor` (`mount.ts:1192` and the `showBlock`
  clamp at `1205` — line numbers per §5's stated convention, the specific statement, not
  `restoreCaretFromAnchor`'s own declaration line at `1187`; corrected in review round 3, the
  original citations of `1151`/`1162` pointed at `snapshotCaretAsAnchor`'s declaration and a
  comment line respectively, both stale even at the time they were written) carry `backward`
  through from the snapshot. These are the same two sites Pin 1 enumerates; they are called out
  twice on purpose, because Pin 1 catches them as a *class* and Pin 2 needs them specifically.
- **Gate:** a backward selection survives an echo-triggered refresh *backward* — asserted on
  anchor-vs-focus, not on `lo`/`hi`, which cannot tell the two apart. The refresh must be one that
  genuinely DISTURBS the DOM: B2b (below) makes a clean refresh write nothing, so a gate driven
  over a clean doc observes an untouched selection and cannot fail. Testing item 11 names the row
  and records the probe that proves it can.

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
    `Sel` in, backward `Sel` out, one row per site — `sel-rebuilders.gate.test.ts`, mounting a real
    editor and asserting on `anchorOffset`/`focusOffset`. This is the gate that actually PROVES
    direction survives a real gesture; nothing else in this slice does. It is hand-driven, so a
    rebuilder added without a row for it stays uncaught by this gate alone — a genuine gap, not
    closed by the sibling gate below (review round 3, correcting a round-2 claim that it was).
    `sel-rebuilders.scan.gate.test.ts` is a SEPARATE, weaker property: a static text scan over
    `mount.ts` requiring every `selBefore`/`selAfter` object literal to contain a spread or the
    identifier `backward` (with a named allowlist for the provably-collapsed sites). It catches
    the careless rebuild the moment it's typed, which is real value, but it is a shape check, not
    a behavioural one — a spread of a directionless source, or a hardcoded `backward: false`, both
    pass it (proven by injection; see `task-6-report.md`). Two gates, two different properties,
    neither one delivering the other.
11. **Pin 2's composition-of-fixes gate.** A backward selection survives an echo-triggered
    refresh *backward* — asserted on anchor-vs-focus, never on `lo`/`hi`, which cannot distinguish
    the two. **The row that carries this claim is
    `packages/view-dom/src/refresh-selection-safe.test.ts`'s `"Pin 2: a BACKWARD selection survives
    a DISTURBING refresh() (a presence-decoration repaint)"`** (with `sel-rebuilders.gate.test.ts`'s
    `"mount.ts refresh(): a backward selection survives a DISTURBING refresh(), live"` making the
    same claim inside the Pin 1 class gate, and the file's `setDoc` row making it for the path
    production actually calls). Two properties of that row are load-bearing, both learned the hard
    way in the final review (Critical 1): the refresh must **disturb** something — after Task 8's
    conditional restore (B2b), a clean refresh writes nothing, so a bare `refresh()` row asserts
    nothing and stays green even with defect A fully reintroduced — and the row therefore also
    **spies `Selection.prototype.setBaseAndExtent`** to prove the write happened, so it cannot rot
    back into a no-op silently. It asserts direction through `selectionOffsets()` rather than raw
    `anchorOffset`/`focusOffset`, because a decoration splits the paragraph's inline nodes and DOM
    offsets in two different text nodes are not comparable; `selectionOffsets()` resolves both ends
    to model offsets and reports `backward` explicitly. Verified red-under-defect-A, green-after:
    see `final-fix-report.md`.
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

## Implementation status (Task 10, final)

**Implemented in full on `claude/selection-direction`** (base `d8b9a48`, 10 tasks, plan
`docs/superpowers/plans/2026-08-10-selection-direction.md`, ledger
`.superpowers/sdd/2026-08-10-selection-direction/progress.md`). Defect A (direction) and
defect B (echo re-render) are both fixed; Pins 1-3 are gated; Pin 4 stands as a deliberate,
recorded omission.

**The `mount.ts:3410` correction.** The plan's first draft treated reconcile churn (§ 9, step 0)
as the load-bearing mechanism for the drag-loses-selection symptom. Task 1's baseline work
surfaced a simpler, complete mechanism instead: `refresh`'s caret restore at (then) `mount.ts:3410`
called `createRange`+`addRange` unconditionally on every echo, which both normalizes direction
forward (defect A, independently) and fires regardless of whether the reconcile disturbed
anything (defect B). That demoted step 0 from decisive to diagnostic — recorded in § 9 rather
than silently dropped — and both B1 (Task 7, the echo gate) and B2b (Task 8, conditional restore)
target that corrected mechanism, not reconcile churn.

**Step 0's result** stands as recorded in § 9 above: the reference-skipped container recurses
(`touched=3`) but does not detach its inline text node or disturb the live selection on the
fixture measured (`sameTextNode=true isConnected=true rangeCount=1`). No third defect found; no
board row opened for it.
`packages/view-dom/src/refresh-churn.measure.test.ts`'s container probe was **GRADUATED** (Task 10,
commit `27abf24`) from a bare measurement into a real assertion — it now pins the same-doc-reference
no-op case step 0 measured: the reference-skipped container recurses, but its inline text node
survives and the live selection is undisturbed (`firstText` identity, `isConnected`, `rangeCount`).
Task 2's expiry rule (promoted or removed, never left green-by-construction) is executed by
promotion, not deletion. *(This paragraph said "deleted rather than graduated" until the final
review — the opposite of what the same commit did. Corrected against the code.)*

**Pin 4's omission stands as designed.** Direction is deliberately NOT on the presence wire (§ 8):
`selection-presence.ts` still normalizes both ends with `min`/`max` at send and receive, and the
painter still emits a caret bar only for the collapsed case. Nothing in Tasks 1-9 touched this,
by design — there is nowhere for the value to land until the zero-width boundary `Decoration`
(Pin 4 / row 36's rider, both blocked on the same projection decision) exists.

**Final gate numbers, measured 2026-08-10 (not copied forward):**

- `pnpm test`: **244 test files passed, 1 skipped (245); 1858 tests passed, 6 skipped (1864); 0
  expected-fail.** Re-measured after the final fix wave, which added exactly one row
  (`boundary-render.test.ts`'s GATE 5, the swallowed-presence-frame gate — see `docs/task-board.md`
  row 36): 1857 → 1858. Everything else about the tally is unchanged from Task 9's close-out.
- `pnpm typecheck`: **exit 0, no output.** Matches Task 1's corrected baseline (0 errors, not the
  3 originally assumed from ADR 021 — see the Global Constraints note in the plan).

Board row 36: the repaint half (B1 narrowing + B2's composition defer + the required IME gate) is
claimed as discharged; the end-of-block remote caret rider is named and left open, identically in
both `docs/task-board.md` row 36 and § 7 above.
