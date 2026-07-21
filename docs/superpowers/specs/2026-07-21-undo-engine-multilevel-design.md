# Undo-engine multi-level — design spec

- **Status:** Approved for planning (Julian), 2026-07-21. Follow-up to M3.1b (the named "undo-engine
  multi-level" slice). MODEL slice — touches CRDT undo semantics. New branch off `main`.
- **Relates to:** `packages/model/src/history.ts` (the single-level engine this fixes); the [undo slice
  verdict](../undo-slice-verdict.md) + ADR 012 (which named "selective undo of a non-tail unit deferred"
  and whose `reconcile` was pre-built "so a later slice gets the real rebase for free"); the [M3.1b
  verdict](../m3.1b-range-selection-verdict.md) (which shipped single-level as a v1 limitation with a
  skipped RED + a war-story: *round-trip gates couldn't distinguish toggle from walk*); the delivery-order
  experiment (order-free op delivery, Bucket 2 — the convergence ground this stands on).

## Purpose

Consecutive `undo()` calls currently **toggle** the last edit (undo appends its inverse to the log tail,
which the next undo targets → redoes) — there is no multi-level walk back through the undo stack. This is a
substrate gap: every slice built on it encodes toggle assumptions. This slice makes undo/redo **walk** —
`undo^k` reverts the last k units, `redo^j` re-applies j — via a **skip-undone, log-derived** frontier, and
upgrades the property family from **round-trip to the walk** so the war-story's blind spot can't recur.

## Scope

**In:** `topUnitToUndo` (net-derived live-edit frontier replacing the tail-toggle); a stable per-unit id on
edit entries; undo/redo entries referencing their `targetUnit`; multi-level `undo`/`redo` (single-level
preserved as k=1); the reconcile for a **non-tail** unit (rebase over currently-LIVE subsequent own edits),
**validated-or-falsified by the pin-1 property, not assumed**; the walk property family (interleaved remote);
ADR 012 updated (limitation resolved + redo-branch semantics); un-skip the M3.1b RED + supersede its
toggle characterization; a verdict.

**Out (deferred):** SELECTIVE undo (undoing a specific *non-contiguous* older unit while keeping newer ones)
— this slice does sequential multi-level (undo the frontier, walking back); the log-derived bookkeeping keeps
selective open for later but doesn't expose it. Cross-agent undo-of-a-remote-unit (History is local-agent
only). No `@zettel/view-dom` change beyond un-skipping the RED (the view already calls `undo`/`redo` k times).

## Architecture

### A. Unit identity
Every **edit** unit gets a stable id at commit: its `undoGroup` if defined, else a synthetic monotonic
per-unit seq (`unit-${n}`) for `undefined`-group singletons. Unlike log indices (which shift under
eviction), these ids never move. Each **undo/redo** entry records `targetUnit` — the id of the unit it
inverted / re-applied.

### B. `topUnitToUndo` — the net-derived frontier (replaces tail-toggle)
`topUnitToUndo(log)`: walk the append-only log netting undo/redo — an `undo`-entry marks its `targetUnit`
undone; a `redo`-entry marks it live again. Return the entries of the **most-recent LIVE edit unit**
(skipping undo/redo entries and already-undone units). `undo(h, doc)` targets this. `redo(h, doc)` targets
the **most-recent net-undone** unit (the redo frontier) — also log-derived. **The `redoable` stack is
retired as a parallel structure**; redo-eligibility is derived from the log (net undo/redo state).

### C. The walk
`undo^k` targets progressively older live units; `redo^j` re-applies the j most-recently-undone. `k=1` is
byte-for-byte today's behavior (the frontier's tail unit) — this generalizes, it does not replace. Barriers
stay uncrossable (a barrier unit is its own unit; `undo` stops at it). Coalesced-group units undo as one.

### D. Reconcile for a non-tail unit — **measured, not assumed**
`U` = composed inverse of the target unit (reverse order, each op inverted against its own base). Reconcile
`U` against the current doc by rebasing over the **currently-LIVE** subsequent own edits — the live
extension of the undo slice's outcome-2, **excluding already-undone intervening edits** (rebasing over an
undone edit's tx would over-rebase, since that edit's effect isn't in the current doc). This is the
principled choice; **the pin-1 property is the acceptance oracle:**

- If the walk property + interleaved-remote fuzz **hold**, the reconcile is confirmed convergent — done.
- If they find a **divergence**, that counterexample is the deliverable: capture it as a regression + a
  `war-stories.md` entry, and the slice either (a) refines the reconcile to the strategy the counterexample
  demands (e.g. raw id-based delivery leveraging stable ids + LWW liveness, per the delivery-order Bucket-2
  result), or (b) if convergence proves genuinely hard, documents the residual and time-boxes — exactly the
  delivery-order experiment's discipline. No reconcile strategy is pre-declared correct.

### E. The property family (pin 1) — round-trip → the walk
In `@zettel/fuzz`, the assertion single-level toggle could never satisfy:
- **`undo^k ≡ composed inverse of last k units`:** apply k local units (interleaved with remote edits),
  then `undo` k times → `materialize`/`project` equals the state *before* those k units (the composed
  inverse), NOT a toggle of the last one.
- **`redo^j lands at k−j`:** after `undo^k`, `redo^j` → the state after the first `k−j` units.
- **Monotonic progress:** each successive `undo` strictly walks back (never re-advances) until the frontier
  is empty; the war-story's exact blind spot — a multi-step monotonic-progress assertion, not a round-trip.
- **Interleaved remote:** remote-agent edits between local units; the walk reverts only local units, leaving
  remote edits intact (the undo-in-company property).
- Coalesced-group units (k units where some are multi-entry bursts), barrier interplay, eviction (undoing
  past a partly-evicted history is a bounded no-op, not a throw).

### F. Redo-branch (pin 2, ADR)
A fresh `commit` clears redo *eligibility* (it already returns `redoable: []`; in the log-derived model the
new edit resets the redo frontier). But the undone entries **stay in the append-only log** — unreachable
but remembered, no truncation, CRDT-consistent (the log is the causal record; redo-ability is a derived
view over it). ADR 012 records this explicitly and marks the single-level limitation **resolved**.

### G. Downstream (view)
Un-skip the M3.1b `[FOLLOW-UP: undo-engine multi-level]` RED (`mount.undo.test.ts:350`) — it now passes
(two bursts, undo twice → both gone; redo twice → both back). Supersede the v1-toggle characterization
(`:380`) — it asserted the *old* toggle behavior, now false; replace it with the walk assertion (or remove
as pinned-by-the-property). No other view change (the view already calls `undo`/`redo` per gesture).

## Success criteria / verdict

`undo^k`/`redo^j` walk correctly (the property family holds, incl. interleaved remote), single-level
preserved, barriers/coalescing/eviction intact, and the reconcile-for-non-tail convergence is **proven by
the walk property or its failure captured** (not assumed). ADR 012 updated (limitation resolved,
redo-branch semantics). The M3.1b RED un-skipped and green. The verdict names any residual (e.g. a
coincident-anchor edge if the fuzz surfaces one) with a cause.

## Deferrals

Selective (non-contiguous) undo → later, on the log-derived bookkeeping this establishes. Cross-agent
undo-of-remote-unit → out (local-agent History). Revive-based-undo incrementality (the O(remaining doc)
finding) → the separate store slice, opportunistically adjacent to a future model slice.
