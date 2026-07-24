# The mount transaction seam — dispatch / onCommit / applyExternal

- **Status:** Approved for planning (Julian), 2026-07-24. Branch `mount-transaction-seam` (worktree off
  `main`). View-layer + editor slice; the collab prototype's `client-core` is the reference consumer.
- **Relates to:** `packages/view-dom/src/mount.ts` (`MountHandle`, the commit→history→render loop),
  `packages/editor/src/editor.ts` (`createEditor`/`Editor`), `tools/collab-proto/src/client-core.ts` +
  `web/main.ts` (the prototype that today re-implements the loop because the seam is missing),
  `tools/collab-proto/src/txn-io.ts` (tv:0 wire format — stays the client's concern); ADR 012
  (undo/delivery-order — local-agent-only History, extended here); the **new
  [ADR 017](../../decisions/017-mount-transaction-seam.md)**. Built on the island-op undo-barrier lift
  (structural `dispatch` is now undoable).

## Purpose

Give the editor a **transaction I/O surface** so a collaboration client drives it instead of
re-implementing the doc/commit loop beside it. Both `client-core.ts:10` and `web/main.ts:8` say it
outright — *"mount exposes no transaction observation or external application, so [the client] owns the
doc + transaction loop itself."* That duplication is the seam's absence. Three capabilities close it:
commands **in** (`dispatch`), transactions **out** (`onCommit`), transactions **in** (`applyExternal`).
This is the deferred third of order 1 (the structural-commands seam) unified with the two collaboration
requirements the prototype's rung-2 finding named — designed **once**, with all three consumers.

## Scope

**In (`@zettel/view-dom` — `MountHandle` owns the loop these integrate with; `@zettel/editor` re-exposes):**
- **`dispatch(op | readonly Op[])`** — commit ops through the editor's commit → history → render →
  selection loop (the same path typing uses). Undoable (structural island ops now that the barrier is
  lifted). Retires the spans-demo remount hack; a selection policy places the caret sensibly after a
  structural op.
- **`onCommit(listener: (txn: Transaction, meta: { origin: "edit" | "dispatch" | "undo" | "redo" }) =>
  void): () => void`** — fires per **local** commit with the committed transaction + its origin. The
  client broadcasts + persists these; `origin` lets it not re-broadcast. (Distinct from today's
  `subscribe()`, a bare change-ping with no txn.) `applyExternal` does **not** fire `onCommit` (no echo).
  **Re-entrancy (amendment 1):** a listener may synchronously call `dispatch`/`applyExternal` (a
  bot auto-responder, a lint-on-commit). Such a listener-initiated commit is **queued and run after the
  current commit → history → render loop completes**, never nested inside it — the seam stays composable
  and the loop never re-enters itself. (The rejected alternative — throw on re-entry — is a legal design
  but breaks the composable-consumer case.)
- **`applyExternal(txn: Transaction | readonly Transaction[]): void`** — integrate a peer's transaction(s):
  apply the ops, **re-render once at the end** (amendment 2 — a client catching up on hundreds of txns
  after reconnect must not pay hundreds of renders), **map the local selection through the ops** (a remote
  edit must not clobber the caret), advance the id clock (§Pin 1), and add **no History entry** (per-user
  undo, §Policy). **Causal ordering is the caller's contract:** the seam applies what it is given in the
  order given; `tv:0`'s Lamport `seq` ordering lives in `txn-io`, not here. Cold load constructs the doc
  *before* mounting (the prototype's current pattern); `applyExternal` is for the live/catch-up delta path.
- `createEditor`/`Editor` threads all three through its API; the prototype's `client-core` drives the
  `Editor`.

**In (`tools/collab-proto`):** `client-core` **drops its own doc/commit loop** and drives the seam
(`dispatch` for edits/comments, `onCommit` → `txn-io` → wire, `applyExternal` ← wire). Its existing gates
pass **through the real seam** — the acceptance test.

**In (`docs/decisions/017`):** the new ADR.

**Out (deferred, with cause):** the network transport, presence, and persistence policy (the prototype's
`doc-dir`/wire remain prototype-grade); `txn-io`'s format evolution (tv:0 stays as-is — the seam deals in
`Transaction` objects, not bytes).

## Policy — external transactions bypass History, never the clock

**External txns add no local History entry.** This is not a new decision: **local-agent-only History has
stood since the undo slice** (History is a caller-threaded value owning *this agent's* entries; the
delivery-order reconciliation — rebase undo entries over *own subsequent local* txns only — already
encodes it). `Ctrl+Z` undoes the local user's own edits, never a collaborator's. The real motivation
behind "shared undo" (reverting a collaborator's work) is already served by the model's **selective
invert-by-agent as a query feature** — which never pollutes History. (ADR 017 states this to bury the
shared-History option's ghost.)

### Pin 1 — bypass History, never bypass the clock
`applyExternal` MUST advance the session's id clock past **every** op it integrates (bump the shared
allocator's high-water per agent from the integrated txn's op ids). A later local undo emits counter-ops
that must **dominate all ops they neutralize — including remote ops that arrived since the entry was
pushed**. This is the one place "bypass" could silently mean "forget": an external txn that skips History
but also skips clock-advance would let a later undo emit non-dominating ids and lose LWW. History already
threads a same-agent high-seeded allocator; `applyExternal` keeps it seeded past remote arrivals.

## Gates
- **Pin 1 (clock):** a local edit, then a remote `applyExternal`, then a local **undo** — the undo's
  counter-ops **dominate** the remote op they overlap (LWW winner is the undo). Asserted at the id level.
- **Pin 2 (interleaving fuzz):** `local edit → remote applyExternal → local undo → both replicas
  converge`; and the redo cycle (`undo → remote applyExternal → redo`). **Includes the
  coincident-insert-anchor family** (the Bucket-2 divergence class from the delivery-order experiment) —
  where "a remote edit doesn't invalidate local inverses" is earned or lost.
- **Pin 3 (undo-over-remote-marks, named test):** a local mark edit, an **overlapping** remote mark edit
  arriving between, then a local undo — the base-diff inverter restores the local entry's base over the
  overlap, and the remote mark's survival is decided by LWW as usual. A named test documents the outcome
  so the first support question ("I hit undo and their highlight vanished/survived") has an answer.
- **`onCommit` origin fidelity:** fires for `edit`/`dispatch`/`undo`/`redo` with the exact committed txn;
  does NOT fire for `applyExternal` (but `subscribe()`'s bare ping DOES — the UI repaints on a remote edit).
- **Re-entrancy (amendment 1):** an `onCommit` listener that synchronously calls `dispatch` runs its
  commit AFTER the current loop completes (both commits land, in order, neither corrupts the other);
  no unbounded recursion.
- **Bulk catch-up (amendment 2):** `applyExternal([t1..tN])` renders **once** (assert a single
  render/reconcile pass, not N) and integrates all N in order.
- **`dispatch` selection + undo:** a structural op via `dispatch` renders, places the caret sensibly, and
  is a single undo unit; the spans demo drives merge/unmerge via `dispatch` (no remount) and undoes them.
- **Acceptance — client-core on the real seam:** `tools/collab-proto`'s gates pass with `client-core`
  driving `dispatch`/`onCommit`/`applyExternal` instead of its own loop; its own doc/commit loop is
  deleted.
- **Full view-dom + editor + collab-proto suites + `tsc -b` green.**

## Mid-execution finding: the loop is DOM-welded, and that is DEBT (not design)

Execution surfaced that the named acceptance consumer, `tools/collab-proto/src/client-core.ts`
(`class Client`), is **headless** — model-only, no DOM — and is what the headless `zettel-cli` and the
`node:test` gates use. It therefore cannot drive the DOM-bound `MountHandle` seam.

**The correct reading (do not invert it):** the transaction loop — commit → history → clock → notify —
contains **nothing DOM-shaped**. It is welded to the DOM mount only by construction history. That weld is
precisely *why* `client-core` had to re-implement it. A CLI's inability to drive a DOM mount is the
**argument for a headless core**, not evidence the duplication is legitimate. Zettel's §6 thesis makes
machine collaborators first-class, and **every machine seat is headless** — so a seam that structurally
serves only the browser seat privileges exactly the consumer the architecture says isn't privileged.

**Disposition:** this slice ships the seam as built and retires the **browser page's** copy of the loop.
**The loop still exists twice; the canonical loop remains DOM-bound. That is a debt on the books, not a
design decision.** Refactoring four completed, reviewed, green tasks at the tail of the run was correctly
declined — but the debt is recorded, not reclassified.

### Teeth for the deferral (the as-if discipline, per island-table's purity gates)
So the follow-up is a **scheduled mechanical slice**, not vapor: **the three-capability loop lives in its
own module with ZERO DOM imports** — `MountHandle` calls into it, never the reverse — **enforced by a grep
gate**, exactly like the island reference-module purity gates. The public signatures are already DOM-free
(`Transaction` in, `Transaction` out); this makes the *implementation* match, so the future headless-core
extraction is a **file move, not a refactor**. The headless-core slice is then named work: it is where the
devx brief's store-front-door shape materializes, and where `client-core`'s loop dies — the acceptance
this slice deferred, met one slice late, cheaply.

## Acceptance change — an HONEST MISS to record in the verdict

The spec's named acceptance was **`client-core` drops its own loop onto the real seam**. That gate was
**NOT met**. What ships instead is the **browser client** (`web/main.ts`) driving the seam and deleting
*its* parallel loop — a legitimate but **weaker** acceptance: it exercises all three capabilities under a
real consumer, but it is not the named gate. The verdict states this in its misses section with the same
care it states the passes.

## Grounding to confirm in the plan (amendment 3)
"Map the local selection through the ops" is nearly free **iff** mount's selection snapshots are
**anchor-based** (M3.1b — names re-resolve after any edit; no transform math). The plan's **first task
grounds this**. If grounding finds the selection is **offset-based** anywhere on the `applyExternal` path,
that is a **scope decision to surface, not silently absorb**: converting selection to anchors becomes its
own small task with its own gate — the caret stays stable when a remote edit lands **before / inside /
after** the selection (all three rows).

## Success criteria / verdict
This slice's headline is a **deletion**: `client-core`'s parallel doc/commit loop dies. The verdict quotes
the **line count deleted** with the same pride the others quote tests added — the seam is done when the
workaround is gone.

`MountHandle` (re-exposed on `Editor`) offers `dispatch` (commands in, undoable, retiring the remount
hack), `onCommit` (local transactions out, origin-tagged, no external echo), and `applyExternal`
(transactions in, selection-preserving, **History-bypassing but clock-advancing**). The collab prototype's
`client-core` drops its parallel loop and drives the real seam with its gates green — the acceptance test.
The interleaving fuzz (incl. the coincident-anchor class) and the named undo-over-remote-marks test prove
per-user undo stays convergent across remote edits. ADR 017 records the three-capability contract, the
bypass-History-not-clock rule, and the collab-undo policy (shared-undo served by selective
invert-by-agent, not History). Deferred: network transport, presence, persistence policy.
