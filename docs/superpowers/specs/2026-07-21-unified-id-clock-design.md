# Unified id clock — one monotonic allocator per agent for edits AND undo/redo

- **Status:** Approved for planning (Julian), 2026-07-21. Bug-fix slice (root-caused in a browser
  session). MODEL + VIEW slice — touches CRDT id allocation and undo semantics. New branch
  `unified-id-clock` off `main`.
- **Relates to:** `packages/model/src/history.ts` (the `nextCounter` id source this unifies away);
  `packages/model/src/marks.ts` (`attributesAt`'s LWW-by-id resolution, the mechanism the bug rides);
  `packages/model/src/mark-invert.ts` (`undoAllocator` — a narrower patch for the same tie, retired here);
  `packages/model/src/ids.ts` (`Allocator`); [docs/undo-slice-verdict.md](../../undo-slice-verdict.md) §3
  (which documented this exact hazard as "an unenforced app-level invariant … a gap for whoever wires
  `History` into the real editor"); the [M3.2a boolean-marks verdict](../../m3.2a-boolean-marks-verdict.md)
  (the slice whose marks the bug first broke); ADR 006 (tombstones/liveness LWW).

## Purpose

A user driving bold/italic with undo/redo in the real editor found that **once you undo a mark, that
mark type gets "stuck" over that range** — a subsequent `Ctrl+B` (or re-bold, or un-bold) does nothing.
Root-caused: mark state resolves by **last-writer-wins over op-id** (`attributesAt`: the mark op with the
highest `pidCompare` id wins), and the local agent has **two disjoint id sources** — the view's
allocator (`createAllocator("user", 1)` → low counters) and `History`'s internal `nextCounter` (seeded at
`1_000_000`, advanced only by undo/redo). These are **not globally ordered**: an undo writes a
`removeMark` at id ~1e6, which then permanently out-ranks every future low-id view op on that range. So
"higher counter = written later" — the invariant LWW depends on — is violated the moment undo/redo and a
subsequent edit interleave.

This slice restores the allocator's core contract: **one monotonic id source per agent, feeding edits
AND undo/redo corrections alike**, so counter order faithfully equals write order and LWW picks the
genuinely most-recent writer.

### Confirmed root cause (deterministic repros — the RED for this slice)

Both fail on today's code (minimal, model-level, view-realistic id allocation):

- `bold [1,6) → commit → undo → bold [1,6) again` → **still not bold** (the undo's ~1e6 `removeMark`
  out-ranks the fresh low-id `addMark`).
- `bold [1,6) → commit → undo → redo → removeMark [1,6)` (a user un-bold) → **still bold** (the redo's
  ~1e6 `addMark` out-ranks the fresh low-id `removeMark`).

Ruled OUT as causes (verified with property tests, 5000 runs each, all green — kept as the "not-here"
evidence): the model converges under realistic ids (commit K → undo K → base; redo K → applied); the
view's incremental reconcile of overlapping marks equals a from-scratch render and leaves every OffsetMap
node attached; the partial→add / all-bold→remove toggle logic is correct in isolation. The defect is
**only** the id-source split.

## Scope

**In:** unify the local agent's id allocation onto a single `Allocator`; thread that allocator into
`undo`/`redo` so their correction ops are minted from it (retiring `History.nextCounter` and
`emptyHistory`'s `counterStart` as an id source); retire `mark-invert.ts`'s `undoAllocator` patch if the
`History` path was its only consumer; update every direct `undo`/`redo` call site (tests, fuzz,
`mount.ts`) to pass an allocator; a `alloc.agent === h.agent` guard; the acceptance property family
(mark-toggle-survives-undo/redo, the walk extended to include mark units, the two RED repros promoted,
and a splice-liveness analog); ADR + the two verdicts' §3/deferral notes updated (hazard resolved).

**Out (deferred, with reason):** a full **logical (Lamport) clock** on mark ops (LWW over an explicit
`(lamport, agent)` timestamp separate from `PositionId`) — the deepest CRDT-correct design, but far more
invasive (MarkOp shape, `attributesAt` comparator, every mark construction, migration) and not needed:
the unified allocator already makes counter order == write order for the single-agent case, which is the
whole bug. Reserved if a future multi-agent scenario ever needs mark recency independent of id allocation.
No persistence/migration work (greenfield; no stored docs carry a `nextCounter`). No change to remote /
cross-agent convergence (this is strictly the *local* agent's own id sequence).

## Architecture

### A. The invariant

For a single agent, **id (counter) order equals real-time application order** across *all* operation
kinds — normal edit, undo correction, redo re-application. Given one monotonic `Allocator`, this holds by
construction: an undo happens after the edits it inverts → its ids are strictly higher → it out-ranks
them; a later re-edit draws a higher id → out-ranks the undo; a redo, higher again. `attributesAt`'s
existing "higher id wins" then means "most recent gesture wins." (LWW stays agent-first, counter-second;
remote agents keep their own counter space — untouched.)

### B. The signature change (`packages/model/src/history.ts`)

```ts
// BEFORE
emptyHistory(agent, opts?: { maxDepth?: number; counterStart?: number })
undo(h: History, doc: Doc): { doc: Doc; history: History }
redo(h: History, doc: Doc): { doc: Doc; history: History }
interface History { …; readonly nextCounter: number; … }

// AFTER
emptyHistory(agent, opts?: { maxDepth?: number })            // counterStart removed
undo(h: History, doc: Doc, alloc: Allocator): { doc: Doc; history: History }
redo(h: History, doc: Doc, alloc: Allocator): { doc: Doc; history: History }
interface History { … }                                      // nextCounter removed
```

`commit` is unchanged.

### C. The internal edit (small)

`undo` today builds a *local* allocator from `nextCounter` and threads it into `invert`
(history.ts:113-114):

```ts
const alloc = createAllocator(h.agent, h.nextCounter);        // ← delete this
const invs = [...unit].reverse().map(e => invert(e.tx, e.base, alloc).tx);  // ← use the passed-in alloc
```

The change: use the passed-in shared `alloc`; drop the `usedIds` pre-count and the
`nextCounter: h.nextCounter + usedIds` bookkeeping (the allocator self-advances as `invert`/`invertMarkOp`
mint from it). `redo` is the identical change at history.ts:146. Add a guard:
`if (alloc.agent !== h.agent) throw` (corrections MUST be same-agent as the ops they invert — anchor
resolution + LWW both assume it). `invert`/`invertMarkOp` already accept an `Allocator`, so no change
below `undo`/`redo`.

### D. `undoAllocator` retirement (`mark-invert.ts`)

`undoAllocator(before, markOp)` seeds `max(scanned, markOp.counter)+1` — a narrower fix for the same
tie, from before the `1_000_000` gap. With the shared monotonic allocator, the `History` path no longer
needs it. Grep for other callers; if `History`'s undo was the only one, delete it; if not, leave it and
note why. (Investigation task, not assumed.)

### E. Call-site updates

- **`mount.ts`**: already owns `alloc` — call `undo(history, doc, alloc)` / `redo(history, doc, alloc)`.
  `MountHandle.undo()/redo()` keep their external signature, so view-dom tests and the e2e that call
  `handle.undo()` are **unchanged**.
- **Direct callers** (`history.test.ts`, `fuzz/undo-differential`, `fuzz/undo-walk`,
  `fuzz/undo-regressions`, `fuzz/delivery-order`, `fuzz/arbitraries.ts`, `projection-incremental.test.ts`):
  each creates one `createAllocator(agent, start)` and passes it. Mechanical; no logic change. Where a
  test used a low `counterStart` to force a tie (if any), it becomes moot — note the removal.

### F. The acceptance oracle (property family, `@zettel/fuzz`)

The fix is validated, not assumed:

1. **Mark toggle survives undo/redo (the headline).** Interleave overlapping bold/italic add/remove with
   undo/redo and re-toggles (realistic single shared allocator + `History`); assert a toggle ALWAYS
   reflects the latest gesture — `attributesAt` after a `Ctrl+B`-equivalent equals what the gesture
   intended, regardless of prior undo/redo history. MUST be RED on today's code, GREEN after.
2. **The walk includes mark units.** `undo-walk`'s frontier property currently walks *splice-only* units
   (`arbUnitSpec` inserts chars); extend it (or a sibling) so units include mark ops — the coverage gap
   that let this ship. `undo^k ≡ composed inverse` and `redo^j lands at k−j` must hold with marks in the
   mix.
3. **Promote the two minimal repros** (§Purpose) as permanent named regressions.
4. **Splice-liveness analog** (closes §3 for free): delete an atom → undo → redo → re-delete the same
   atom converges (the shared clock fixes the documented splice hazard too).
5. **No regression:** the whole existing undo suite + M3.2a mark gates + e2e stay green.

## Gates

- **RED→GREEN:** both repro tests fail before, pass after.
- **Property 1** (toggle-survives-undo/redo): RED before, GREEN after, ≥ a few thousand runs.
- **Property 2** (walk with marks): GREEN after.
- **Property 4** (splice-liveness analog): GREEN after.
- **Invariant guard:** `undo`/`redo` with an allocator whose agent ≠ `h.agent` throws (a unit test).
- **No `nextCounter` anywhere:** grep the model + callers; the field and `counterStart` are gone, no
  residual `1_000_000` literal as an id seed.
- **Full green:** `pnpm test` (all packages) + `pnpm typecheck` + `pnpm test:e2e`.

## Success criteria / verdict

The two symptoms are gone (a mark toggle always reflects the latest gesture, before/after any undo/redo),
proven by the property family (headline property RED→GREEN, walk-with-marks, splice analog) and the whole
existing suite staying green. `History` carries a single id source; `nextCounter`/`counterStart`/the
`1_000_000` gap/`undoAllocator` are retired (or the last documented with cause). The undo-slice verdict §3
hazard and the M3.2a verdict's implicit assumption are marked resolved. The verdict names any residual
(e.g. if `undoAllocator` had a second caller and stayed).

## Deferrals

Logical (Lamport) clock on mark ops → reserved, unneeded for the single-agent recency this fixes.
Persistence/migration of `nextCounter` → N/A (greenfield). Cross-agent mark-recency independent of id
allocation → out (LWW stays agent-then-counter; remote convergence unchanged).
