# Mount transaction seam verdict — the editor gets a transaction I/O surface; the browser page's parallel loop dies

- **Status:** Written for human sign-off (Julian) — the exit deliverable for the mount-transaction-seam
  slice. Branch `mount-transaction-seam` (worktree off `main`).
- **Date:** 2026-07-24.
- **Scope:** `@zettel/view-dom` (`MountHandle.dispatch`/`onCommit`/`applyExternal`, the DOM-free
  `txn-loop.ts` + its purity gate, the anchor caret snapshot, and — surfaced en route — real fixes to
  `render.ts`/`ensureCells`), `@zettel/editor` (re-expose), `@zettel/model` (`Allocator.observe`,
  `IslandModelFacet.idsInChange`/`idsInProps`), `@zettel/fuzz` (interleaving/undo pins), and
  `tools/collab-proto/web/main.ts` (the browser client, now on the seam). Measured: **658 unit/property
  tests passed (6 skipped)** across view-dom + editor + model + fuzz; `tsc -b` clean; collab-proto
  typecheck clean; **collab-proto gates 17/17**; the browser web bundle builds. New:
  [ADR 017](decisions/017-mount-transaction-seam.md).
- **Basis:** ADR 012 (undo/delivery-order — local-agent-only History, extended here); ADR 016 (island
  undo barrier lift — `dispatch`ed structural ops are undoable); the collab prototype's rung-2 finding.

## What shipped

The editor gained a **transaction I/O surface** — three capabilities on `MountHandle`, re-exposed on
`Editor`:
- **`dispatch(op | ops)`** — commit ops through the real commit → history → render → selection loop.
  Undoable; **observes the ids it commits** (Pin 1 symmetry) so caller-built ops never collide with a
  native edit under the same agent. Retired the spans-demo remount hack.
- **`onCommit((txn, meta) => …)`** — per **local** commit, origin-tagged (`edit`/`dispatch`/`undo`/`redo`),
  **re-entrancy-queued** (a listener that dispatches mid-commit runs after the loop — now covering **native
  gestures too**, per the final review), and it does **not** fire on `applyExternal` (no echo; `subscribe`
  repaints instead).
- **`applyExternal(txn | txns)`** — integrate a peer's transaction(s): apply in order, **one render**,
  caret preserved via an anchor snapshot, **bypass History but advance the id clock** past every op
  (including island `change`/`props`/`slots` ids), no undo entry.

## The acceptance is ADDITIVE — not (yet) a deletion — and the loop is a debt

**Honest correction from the merge:** the plan's acceptance had the browser client *delete* its parallel
loop. But `main` moved underneath the slice — Phase 4 replaced the workshop page with the **newsprint
product surface** (`web/main.ts`), which renders a bespoke projection via the headless `Client`/client-core
(the rung-2 shape the seam's own fork left standing). So the seam-driven client is a **different consumer**,
not a newer version of that page. Overwriting a product surface to prove a seam would be backwards.

So the seam is proven **additively**: the seam-driven client lands as **its own page**
(`tools/collab-proto/web/seam-demo.ts`), mounting the real `Editor` and driving all three capabilities
(`dispatch` for edits + comment reply/resolve, `onCommit` → `txn-io` → wire, `applyExternal` ← wire,
`subscribe` → repaint) — feature-honest, with in-text comment highlights via a `decorations` pass-through
on `createEditor` (a consumer of mount's existing option; no core view-dom change). `web/main.ts` stays the
newsprint surface, untouched, on client-core. **No parallel loop was deleted this slice** — the deletion
(retiring the product surface's loop) is the **headless-core slice's** job, where both `client-core` and
`web/main.ts` move onto the shared DOM-free core. The seam-demo page is the acceptance venue; the
workaround still stands in the product, by design, until then.

**But the loop still exists twice, and that is debt — not design.** The transaction loop (commit →
history → clock → notify) contains **nothing DOM-shaped**; it is welded to the DOM mount by construction
history alone. The named acceptance consumer, headless `client-core` (used by `zettel-cli` and the
node:test gates), **cannot drive a DOM mount** — and §6 makes machine collaborators first-class, every
machine seat being headless. A seam that structurally serves only the browser seat privileges exactly the
consumer the architecture says isn't privileged. So the canonical loop remains DOM-bound; `client-core`
keeps its own copy. **Recorded as debt, not reclassified.**

The **teeth** that keep the follow-up honest: the loop now lives in a **DOM-free `txn-loop.ts`**
(`MountHandle` calls in, never the reverse) with a **purity grep gate** (no DOM identifier or DOM-module
import may creep back — a word-boundary source grep mirroring the island reference-module gates). The
public signatures were already DOM-free (`Transaction` in, `Transaction` out); now the implementation
matches — so **the headless-core extraction is a file move, not a refactor**. That is a scheduled
mechanical slice, where the devx brief's store-front-door shape materializes and `client-core`'s loop
finally dies.

## Honest misses (recorded with the same care as the passes)

- **The spec's named acceptance — `client-core` drops its loop — was NOT met.** `client-core` is headless
  and cannot drive the DOM seam. Nor did the browser product surface (`web/main.ts`) drop its loop — it's
  the newsprint product now, on client-core. The acceptance is a **new `seam-demo` page** (a distinct
  consumer) exercising all three capabilities — the weakest real form: a demo consumer, not the product.
  The deletion (retiring either parallel loop) is deferred to the headless-core slice. Recorded, not
  reclassified.
- **A `createEditor` `decorations` pass-through option** was added (editor-layer, a consumer of mount's
  existing option) so the seam-demo page renders comment highlights — a small public-API addition made in
  the reconciliation, worth noting. Rail-card click doesn't force a re-`project()`, so the `.active`
  highlight refreshes on the next commit (documented minor).
- **Comment *creation* stays disabled** — the acceptance surfaced a **second real seam gap**: building a
  comment needs the current DOM selection as model offsets, and `Editor` exposes no production
  selection→model-offset seam (only a test-only `debugResolveDomPoint`). Documented, not faked; reply and
  resolve *do* go through `dispatch`.

## Proven

- **The three capabilities compose** end-to-end (local edit → `onCommit` broadcast → remote
  `applyExternal` → local undo), verified by the final whole-branch review's hand-trace: `applyExternal`
  fires `subscribe` never `onCommit` (no echo); `commit` and `applyExternal` both `observe`, so a later
  same-agent undo counter-op dominates a remote op (Pin 1).
- **Pin 1 clock-advance is complete and symmetric** across splice/mark/island on both the `dispatch` and
  `applyExternal` paths (island ids reached via the `idsInChange`/`idsInProps` facet hook + slot
  recursion).
- **Interleaving convergence (pins 2-3):** `local edit → remote → local undo → both replicas converge`,
  the redo cycle, and the **coincident-insert-anchor (Bucket-2)** family — with the honest characterization
  that raw delivery's coincident-anchor *order* is undecided (content-preserving, rebase-resolved; a
  pre-existing property, not a new seam bug). The **undo-over-remote-marks** named test documents the
  answer to "I hit undo and their highlight vanished/survived": the base-diff restores the local entry's
  base over the overlap; the remote mark survives by LWW.
- **Three pre-existing core bugs surfaced and fixed** (all masked by the demo's remount hack until the live
  path was exercised): `render.ts` never re-rendered live structural island prop changes; `ensureCells`
  didn't rebind a cell to its fresh host after a shell rebuild (a merged cell was silently non-editable);
  and the island clock-advance was incomplete (the `idsInChange`/`idsInProps` hook closed it).

## Findings named

Per-task reviews (opus on the crux tasks) passed. The **final whole-branch review (opus)** returned
NOT-READY on two Important findings, both **fixed before merge**:
- **[Fixed] Re-entrancy guard didn't cover native-gesture commits** (a false comment claimed it did) — a
  synchronous `onCommit` listener firing during a native edit ran nested, reversing undo bookkeeping
  (view-state corruption; the doc stayed convergent). The guard now wraps the listener-notification phase
  so **every** `onCommit` firing queues a re-entrant commit; a RED-first native-reentrancy test pins it.
- **[Fixed] `counting()` broke collab-proto's typecheck** — the Pin-1 `Allocator.observe` widening made it
  a *new* error (mislabeled pre-existing in the task report); `observe` added, collab-proto tsc clean.
- **[Deferred — Minor] `applyExternal` caret is root-binding-only** — a caret inside a table cell isn't
  preserved across a remote edit (UX gap, not divergence; cell interiors re-sync). The amendment-3
  three-row gate covers root carets only.
- **[Deferred — Minor] Pin-1 completeness is a per-island-type obligation, un-gated** — a future structural
  island type that mints change ids without implementing `idsInChange` would under-advance the clock. No
  current defect (table/comment implement it, figure needs neither); a latent obligation to gate.

## Deferrals

- **The headless-core slice** — extract the DOM-free `txn-loop.ts` into a shared headless core (a file
  move, thanks to the grep gate); `client-core` drops its loop onto it (the named acceptance, met one slice
  late); the devx store-front-door shape lands there.
- **A production selection→model-offset seam on `Editor`** — unblocks comment *creation* through the seam.
- Network transport, presence, persistence policy remain prototype-grade.

## Bottom line

The editor has a transaction I/O surface — `dispatch`/`onCommit`/`applyExternal` — that composes
correctly, keeps per-user undo convergent across remote edits (Pin 1 complete and symmetric, the
interleaving/undo pins green), and is **proven by a real consumer**: a new `seam-demo` page that mounts the
editor and drives all three capabilities, comment highlights included. En route it fixed three pre-existing
core rendering/clock bugs the remount hack had hidden. The loop now lives in a DOM-free module behind a
purity gate, so the canonical-loop-is-DOM-bound **debt** is a scheduled file move, not vapor. And the
**honest misses** are on the books, stated with the same care as the wins: **no parallel loop was deleted
this slice** — `client-core` (headless) and `web/main.ts` (the newsprint product) both keep theirs until
the headless-core slice retires them onto the shared core; comment *creation* still needs a production
selection→model-offset seam. The merge is **additive** — a cross-session collision dissolved into two
consumers, two pages, nothing regressed.
