# Unified id clock verdict — one monotonic allocator per agent for edits AND undo/redo

- **Status:** Written for human sign-off (Julian) — the unified-id-clock exit deliverable (Task 4).
- **Date:** 2026-07-21.
- **Scope:** `@zettel/model` (`history.ts` id sourcing; `mark-invert.ts` comment) + one-line thread in
  `@zettel/view-dom` (`mount.ts`) + a call-site sweep across the model/fuzz/projection/view tests + new
  fuzz coverage. Measured against the full suite + the real-Chromium e2e, re-run fresh for this verdict:
  **389 unit tests passed (6 skipped), 8/8 Playwright scenarios in real Chromium.**
- **Basis:** a **bug found in the running editor**, not a planned feature. Julian drove bold/italic with
  undo/redo in the demo and reported: "many overlapping marks, lots of doing and undoing, and it breaks."
  Root-caused to a CRDT id-allocation invariant violation, fixed here, and locked in with a property
  family — including one property whose non-vacuity was **verified empirically** by reverting the fix and
  watching it go RED.

## Overall verdict — the mark "stickiness" was a two-id-source LWW race; unifying the agent's id clock fixes it, proven RED→GREEN, with the coverage gap that hid it now closed

**The question this slice answers — why did marks get "stuck" after undo/redo, and is the fix a genuine
convergence repair rather than a patch — is answered:** the local agent had **two disjoint id sources**,
and mark state resolves by **last-writer-wins over op-id** (`attributesAt`: higher `pidCompare` id wins).
The view minted edit ids from a low counter (`createAllocator("user", 1)`); `History` minted undo/redo
correction ids from an internal `nextCounter` seeded at `1_000_000`. These were not globally ordered, so
once an undo wrote a `removeMark` at id ~1e6, that correction **permanently out-ranked every future
low-id view op on that range** — the mark froze. Unifying both onto one monotonic `Allocator` restores
the invariant the allocator exists to provide (counter order = write order), so LWW picks the genuinely
most-recent writer.

- **The fix (Task 1).** `undo`/`redo` gained an `alloc: Allocator` parameter and now mint their
  corrections from the caller's shared allocator instead of a private `1_000_000` counter. Because the
  allocator is monotonic and an undo happens *after* the edits it inverts, its ids strictly out-rank
  them; a later re-edit draws a higher id and out-ranks the undo; a redo, higher again. `History.nextCounter`,
  `emptyHistory`'s `counterStart`, and the `1_000_000` gap are **retired** — the ordering is now structural,
  not a convention maintained by a magic gap. An `alloc.agent === h.agent` guard enforces that corrections
  are same-agent as the ops they invert. The whole behavioral change is a few lines of id sourcing in
  `history.ts`; every other edit is threading one argument (the view's `handle.undo()/redo()` surface is
  unchanged).

- **Both symptoms were one root cause.** The user also reported that toggling bold on a partially-bold
  selection "doesn't always work as expected." That is the same race from the UX side: once an undo has
  planted a high-id `removeMark` (or a redo a high-id `addMark`) over a range, a fresh low-id `Ctrl+B`
  can't flip it. The toggle-by-state logic itself is correct — proven by a mount-driven test that passes
  in isolation; it only misbehaves after undo/redo has inflated an id.

- **The acceptance is a property family, not a claim (Tasks 1 + 3).**
  - The two minimal repros (`bold → undo → bold again`; `bold → undo → redo → un-bold`) are permanent
    regressions in `history.idclock.test.ts`.
  - A 3000-run property: *a mark toggle always reflects the latest gesture, regardless of undo/redo
    history* — RED on the pre-fix code (failed at run 2/3000), GREEN after.
  - The undo **walk** corpus (`undo-walk.test.ts`) — which walked **splice-only** edits, the gap that let
    this ship — now includes **mark units**, with all ids unified onto one monotonic allocator, and its
    convergence oracle strengthened to fold `attributesAt` per offset (so a stuck mark can't hide behind
    equal text).
  - A dedicated walk property — *a fresh mark toggle applied after an undo out-ranks the undo's
    correction* — whose non-vacuity was **empirically verified**: reverting `undo`/`redo` to a separate
    high-seed counter made it go RED (shrunk to a marker-only counterexample), then the fix was restored.
  - A splice-liveness analog (`splice-liveness-idclock.test.ts`): delete → undo → redo → re-delete the same
    atom converges — closing the same hazard for splices.

## What is NOT met / honest residuals

1. **The undo-walk's *first* property does not, by itself, distinguish this fix.** Its mark units apply
   only in the forward phase (before any undo); its redo path is engine replay, not a fresh low-id user
   op. So that property would likely pass even on the pre-fix code — it earns its keep as general
   mark-undo convergence coverage, not as an id-race regression. **Cause:** the walk's shape (apply-k,
   undo-k, redo-j) doesn't interleave a fresh edit mid-walk. **Resolution:** the id-race is covered by the
   *dedicated* new walk property (fresh-toggle-after-undo, empirically RED→GREEN), the 3000-run headline
   property, and the splice-liveness test — the walk's mark units are additive corpus coverage on top.
   The overclaiming comment was corrected.

2. **A mark on a *marker's own offset* is invisible to `project()`** (segment.ts's marker branch surfaces
   only `blockType`/`parent`, dropping inline attrs). Surfaced by a fuzz counterexample. **This is not a
   product bug:** markers are block boundaries with no inline rendering, so an inline `bold` on a marker
   position has nothing to render; the model may store it but the projection correctly ignores it. The
   fuzz oracle folds `attributesAt` in so model-level mark convergence is still checked at those offsets —
   a strengthening of the test oracle, not a mask over a rendering gap.

3. **`undoAllocator` was retained, not deleted (Task 2).** The plan anticipated deleting it, but it is
   still the default fallback allocator inside `invertMarkOp` for direct, allocator-less `invert` calls
   (exercised by `mark-invert.test.ts`). Only `History` stopped needing it; its comment now says so.

## Resolves prior caveats

- **undo-slice verdict §3** ("app-level `counterStart` must exceed every mark-op counter … unenforced,
  untested … a gap for whoever wires `History` into the real editor") — **resolved.** That gap is exactly
  what bit here, from the direction the caveat named (app ids vs `nextCounter`) *and* the inverse it did
  not (redo inflating an id the app can't beat). There is no `counterStart` invariant to violate anymore:
  one allocator, one counter.
- **M3.2a boolean-marks verdict** — the shipped marks carried this latent race; noted there with a link.

## Bottom line

Marks no longer get stuck after undo/redo: a toggle always reflects the latest gesture, because the
agent's edits and its undo/redo corrections now draw from one monotonic id clock, so LWW-by-id means
LWW-by-time. Proven by two repros, a 3000-run headline property, an empirically-verified after-undo walk
property, a mark-unit-extended convergence walk, and a splice-liveness analog — 389 unit tests and a
real-Chromium e2e green. The `1_000_000` namespace gap, `nextCounter`, and `counterStart` are gone; the
ordering is structural. The undo-slice §3 hazard is resolved rather than re-documented.
