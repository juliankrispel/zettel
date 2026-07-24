# 017 — The mount transaction seam & the collaborative-undo policy

- **Status:** Accepted — the transaction I/O contract for `MountHandle` (re-exposed on `@zettel/editor`'s
  `Editor`). Introduced by the mount-transaction-seam slice; the collaboration client is its first
  consumer.
- **Date:** 2026-07-24
- **Relates to:** [ADR 012](012-undo-barriers-and-delivery-order.md) (undo barriers, delivery-order,
  local-agent-only History — the policy this slice makes explicit for collaboration), the island-op
  undo-barrier lift ([ADR 016](016-island-liveness-registers.md) — makes `dispatch`ed structural ops
  undoable), `packages/view-dom/src/mount.ts`, `packages/editor/src/editor.ts`,
  `tools/collab-proto/src/client-core.ts`.

## Context

A collaboration client needs three things from the editor that `mount` did not expose, forcing the
prototype to re-implement the doc/commit loop beside it (`client-core.ts:10`, `web/main.ts:8`):
commands **in** (apply structural/programmatic ops through the same loop typing uses), transactions
**out** (observe each locally-produced transaction to broadcast + persist it), and transactions **in**
(apply a peer's transaction to the local doc). These are one surface — a **transaction seam** — and
designing them together (rather than shipping `dispatch` alone now and retrofitting collaboration later)
avoids designing the same object twice.

The load-bearing question is collaborative undo: when a remote edit lands between a local edit and its
undo, what happens?

## Decision

### The three-capability seam (on `MountHandle`, re-exposed on `Editor`)
- **`dispatch(op | ops)`** — commit ops through commit → history → render → selection. Undoable; a single
  undo unit; places the caret sensibly after a structural op.
- **`onCommit((txn, meta) => void)`** — fires per **local** commit with the committed `Transaction` and
  `meta.origin ∈ { edit, dispatch, undo, redo }`. Does not fire for `applyExternal` (no echo).
- **`applyExternal(txn | txns)`** — integrate a peer's transaction(s): apply ops, re-render **once**, map
  the local selection through the ops, advance the id clock (below), add **no History entry**.

**Which event fires when a remote edit arrives** (the first question every integrator asks — the asymmetry
is correct but non-obvious): `applyExternal` **does** fire `subscribe()`'s bare change-ping (the UI must
repaint), but **does not** fire `onCommit` (which is the *local-transactions-out* channel — echoing a
remote txn back onto the wire would loop). `onCommit` = "a local edit happened, broadcast it";
`subscribe` = "the doc changed, repaint."

### Collaborative-undo policy: external txns bypass History, never the clock
**External transactions add no local History entry.** `Ctrl+Z` undoes the local user's own edits, never a
collaborator's. This is **not a new decision** — local-agent-only History has stood since the undo slice
(History is a caller-threaded value owning this agent's entries; the delivery-order reconciliation rebases
undo entries over *own subsequent local* txns only). The alternative — a shared History where you can undo
a collaborator's work — is collaborative-hostile and ships nowhere; its real motivation (reverting a
specific collaborator's contribution) is already served by the model's **selective invert-by-agent as a
query feature**, which produces an inverse transaction on demand and **never pollutes History**. That
option's ghost is hereby buried.

**But bypassing History must not bypass the clock.** `applyExternal` MUST advance the session's id clock
past **every** op it integrates (bump the shared allocator's high-water per agent from the integrated
txn's op ids). A later local undo emits counter-ops that must **dominate all ops they neutralize —
including remote ops that arrived since the entry was pushed** (LWW, ADR 012). An external txn that skips
History *and* skips clock-advance would let a later undo emit non-dominating ids and silently lose the
overlap — the one place "bypass" could mean "forget."

## Consequences

- **The prototype's parallel loop is deleted.** `client-core` drives `dispatch`/`onCommit`/`applyExternal`;
  its gates through the real seam are the acceptance test. `txn-io` (tv:0) stays the client's wire concern
  — the seam trades in `Transaction` objects.
- **Per-user undo stays convergent across remote edits.** Because CRDT ops are order-free (ADR 012) and
  each History entry snapshots its base doc, a remote edit interleaved with local ones does not invalidate
  the local inverses; the interleaving fuzz (including the coincident-insert-anchor / Bucket-2 class) and a
  named undo-over-remote-marks test pin this — the base-diff inverter restores the local entry's base over
  an overlap, and a remote mark's survival is decided by LWW.
- **The undo-over-remote-marks answer is documented**, so "I hit undo and their highlight
  vanished/survived" is a spec line, not a debugging session.
- **Out of scope:** network transport, presence, and persistence policy remain prototype-grade; this ADR
  is the in-process transaction contract only.
