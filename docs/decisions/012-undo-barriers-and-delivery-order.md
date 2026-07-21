# 012 — Undo barriers, delivery-order reconciliation, and the liveness register

- **Status:** Accepted — v1 of the undo slice. Barriers, the mark-LWW caveat, and the
  liveness register are shipped semantics; the counter-first comparator escalation is
  reserved but NOT triggered.
- **Date:** 2026-07-20
- **Relates to:** `packages/model/src/history.ts`, `packages/model/src/transaction.ts`
  (`invert`, `opInvertible`), `packages/model/src/mark-invert.ts`,
  `packages/model/src/ops.ts` (`spliceRuns`, the liveness register), `packages/model/src/rebase.ts`,
  `packages/fuzz/src/delivery-order.ts`/`.test.ts`, `packages/fuzz/src/properties.ts`
  (`idUniqueness`, `reviveRegisterConvergence`), [ADR 006](006-tombstones-cross-agent-convergence.md)
  (tombstones this slice turns into a liveness register), `docs/war-stories.md`.

## Context

The undo slice added `History` (`packages/model/src/history.ts`) on top of the existing
op-based model: `commit`/`undo`/`redo`, transaction-level `invert`, and a reconciliation
step that rebases an undo's inverse over intervening edits. Three design questions had to
be settled with evidence rather than assumption: (1) which ops can be inverted at all, (2)
whether an undo's inverse can be applied without rebase, given how concurrent delivery
orders behave, and (3) what "undo" means for a LWW mark register and for a non-monotone
deletion register once undo can revive a tombstone in place.

## Decision

### (a) Undo barriers

`invert(t, before)` returns `Inverted = { barrier: false; tx: Transaction } | { barrier: true }`.
`opInvertible` (`transaction.ts`) admits only ops with **no path** whose `op` is `"splice"`
or `"mark"`:

```ts
export const opInvertible = (op: Op): boolean =>
  !(op.path && op.path.length) && (op.op === "splice" || op.op === "mark");
```

So **island ops** (`op: "island"`) and **any path-scoped op** (an op inside a table cell /
island slot) are un-invertible in v1 — `invert` returns `{ barrier: true }` for the whole
transaction the moment any one of its ops fails `opInvertible`. A **mixed** transaction
(some invertible splice/mark ops plus one island or path op) is therefore a **whole-
transaction barrier**, not a partial undo of the invertible ops — `invert` checks
`t.ops.every(opInvertible)` before inverting anything.

`History` records this at commit time: `HistoryEntry.invertible = !inv.barrier` (`commit`,
`history.ts:30-35`). `topUnit` treats a barrier entry as **its own unit, always**, regardless
of `undoGroup` (`history.ts:41-43`), and never sweeps a barrier into an adjacent group
(`history.ts:48`). `undo` checks `unit.some((e) => !e.invertible)` and, if true, returns the
doc and history **unchanged** — a deterministic no-op (`history.ts:69`). The barrier is thus
**uncrossable**: it cannot be undone, and it blocks nothing else from being undone once it is
no longer the top unit — but while it sits at the top of the log, `undo` does nothing.

The **island-undo slice** (a later slice, out of scope here) lifts this barrier by making
island and path-scoped ops invertible — extending `opInvertible` and `invert`'s op-level
dispatch, not by changing `History`'s barrier machinery, which is designed to keep working
unchanged once more ops become invertible.

### (b) Delivery-order result and the reconciliation outcome

Before choosing how an undo's inverse gets applied against the current doc, the slice
measured whether two delivery strategies — **raw causal delivery** (apply each transaction's
ops with no rebase, buffering until its dependencies are present, Yjs-style) and
**rebase delivery** (the existing sequential OT composition) — agree with each other and with
themselves across every causal-order-respecting interleaving. This determines whether an
undo's inverse needs a full rebase-over-everything or can rely on cheaper local reconciliation.

`packages/fuzz/src/delivery-order.ts` implements both deliveries (`rawDeliver`,
`rebaseDeliver`) and `deliveryOrderFree`, which compares fingerprints
(`materialize` + serialized projection) across all causal orders and against rebase delivery,
returning the first divergence or `null`. The survey
(`packages/fuzz/src/delivery-order.test.ts`; concurrent-splice/mark, marker-block
turnInto/indent, cross-agent-splice, and coincident-insert-triple families, hundreds of draws
each) classified the result as **Bucket 2 — divergences occur ONLY at coincident-insert
anchors**: two concurrent transactions from distinct agents whose splice `insert.after`
anchors are the same position id (including `"doc-start"`) can land in different orders under
raw delivery depending on interleaving (minimal case: base `"x"`, agent a inserts "A" after
doc-start, agent b inserts "B" after doc-start — order `[a,b]` raw-delivers `"BAx"`, order
`[b,a]` raw-delivers `"ABx"`). This is a **documented tie-break ambiguity** — `rawDeliver` has
no total-order rule at a shared anchor, unlike `rebase`, which does resolve it deterministically
— **not content corruption or lost data**: both orders converge to *some* well-formed
document, they just disagree on which one. `marker-block` ops (LWW-by-id, no positional-anchor
dependency) were fully order-free across all draws. See the `docs/war-stories.md` entry
"raw causal delivery diverges on coincident-anchor concurrent inserts" for the pinned
regression and minimal counterexample.

Per the classification rule (Bucket 2 ⇒ **outcome 2**), `History.undo`'s reconciliation
(`reconcile`, `history.ts:60-64`) rebases the undo's composed inverse `U` over **the acting
agent's own subsequent local edits** after the undone unit — not over remote transactions,
which would require storing and threading through every peer's ops (outcome 3, out of scope).
For every undo `topUnit` currently exposes (always the tail of the log — selective undo of a
non-tail unit is a later slice), `afterUnit` is empty, so this reconciliation is the
**identity**: `U` applies unchanged. The reduce is kept correctly sliced
(`log.slice(cut + unit.length)`, never `log.slice(cut)`, which would wrongly rebase `U` over
the unit's own ops) so a future selective-undo slice gets the real rebase for free without
touching this function. The **remote coincident-anchor case remains a documented v1 edge**:
two remote agents' concurrent inserts at the same anchor can still interleave differently
under raw delivery, independent of undo — tracked in war-stories, not fixed by this slice.

A second delivery-order survey, re-run with revive-family generators
(`arbSameAgentDeleteReviveDelete`, `arbCrossAgentReviveThenDelete` in
`packages/fuzz/src/arbitraries.ts`) after the liveness register (part (d) below) landed, found
**zero divergences** across both agent-name orderings — the cross-agent liveness asymmetry
described in (d) does not manifest as a delivery-order bug (see the second war-stories entry).
Outcome 2 stands unrevised.

### (c) Mark-LWW v1 caveat — precise rule

Undoing a mark op emits fresh-id counter-ops (`invertMarkOp`, `mark-invert.ts`) carrying the
**real undoing agent's own id**, not a synthetic highest-sorting agent. A synthetic
highest-agent id was considered and **rejected on attribution grounds**: the op log is the
authorship record, and stamping someone else's undo with a fabricated always-wins identity
would misrepresent who made the change.

Consequently, because `pidCompare` (`packages/model/src/ids.ts`) compares **agent id first,
counter second**:

```ts
export const pidCompare = (a: PositionId, b: PositionId): number =>
  a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : a.counter - b.counter;
```

- **Same-agent undo always dominates** — `undoAllocator` (the default allocator `invert` uses
  when the caller passes none) seeds strictly past both the highest counter the agent has used
  in `before` and the counter of the op being undone (`Math.max(scannedMax, markOp.id.counter) + 1`),
  guaranteeing every counter-op the undo emits strictly outranks the op(s) it neutralizes. This
  is exact ("solo exactness") because agent-first comparison is moot when the agent is the same
  on both sides — only the counter comparison runs, and it's rigged to win.
- **Against a concurrent peer, standard agent-first LWW applies, with no undo-specific
  precedence.** A peer's overlapping same-key mark whose agent id sorts **higher** than the
  undoing agent's **survives** the undo (the peer's original op still outranks the undo's
  counter-op at the overlap). A peer's mark whose agent id sorts **lower** is **masked** (the
  undo's counter-op outranks it). This replaces an earlier, now-known-false "undo outranks
  peers" formulation with the precise asymmetric rule.

Pinned by both-direction characterization regressions in `packages/model/src/mark-invert.test.ts`:
`"cross-agent overlap, ADR 012: higher-agent peer survives the undo"` (peer agent `"zz"` > undoing
agent `"me"`; peer's `link="u"` wins at the overlap `[1,3)`) and `"cross-agent overlap, ADR 012:
lower-agent peer masked by the undo"` (peer agent `"aa"` < undoing agent `"me"`; the undo's
counter-op wins, incidentally restoring the same value the peer had written — the test comment
is explicit that this is coincidence, not an undo-precedence rule).

### (d) The liveness register

The slice's deepest change: **undo of a delete now revives the existing tombstones in place**,
instead of re-inserting reconstructed content under fresh ids or (worse, the original bug)
under **reused** ids. The comment in `transaction.ts`'s `invertSplice` names the bug this
closes precisely: re-inserting a content-preserving slice of the deleted text would mint a
second copy of the same `(agent, counter)` ids already sitting in the dead tombstone — two
atoms sharing one id, a duplication that broke `id-uniqueness` and could double-apply. Revive
instead flips the existing tombstones' liveness bit back on: same ids, same mark anchors, no
new atoms.

This makes deletion **non-monotone** (a position can go live → dead → live → dead …), so
per-position liveness cannot be a plain boolean set once and left alone — it is modeled as a
**convergent LWW register**. Every `Run` (`packages/model/src/runs.ts`) carries an optional
`livenessId: PositionId` alongside its `deleted?: boolean` flag: the id of the highest-ranked
delete/revive op that has ever set that run's liveness (absent = conceptually −∞, always
overridden by the first real write). Delete and revive share one op shape — a `Splice` with
`deleteIds`/`reviveIds` — and both **require** a `livenessId` (`spliceAt` and `revive` in
`ops.ts` throw if it's missing when `deleteCount > 0` or `reviveIds` is non-empty). The register
write rule, enforced in `spliceRuns` (`ops.ts`): a delete/revive op updates a position's
`(deleted, livenessId)` **only when its `livenessId` strictly outranks the atom's current one**
by `pidCompare` — the classic LWW-register update guard.

This register is convergent at **both** layers a splice can travel through:

- **`applySplice`** (`spliceRuns` in `ops.ts`, and its sumtree fast paths in `sumtree.ts`) —
  the register write itself, gated by the strict-outrank check above.
- **`rebase`** (`rebaseSplice` in `rebase.ts`) — a **pre-tombstone delete-idempotency filter
  was removed** here. The old code dropped any `deleteId` that `over` (the transaction being
  rebased against) had already removed, on the reasoning that re-deleting an already-tombstoned
  position is a no-op for `materialize`. That reasoning broke once liveness became a
  register-write-carrying LWW value: filtering the id also dropped the op's `livenessId`
  register write *before `applySplice` ever saw it*, so the register's surviving value became
  "whichever delete got folded in first" rather than the true `pidCompare`-max — diverging
  exactly when a later revive with an intermediate-ranked id competed for the same slot. The
  fix keeps every `deleteId` through rebase and lets `applySplice`'s own LWW check be the sole
  arbiter. `reviveRegisterConvergence` (`packages/fuzz/src/properties.ts`) is the durable gate
  pinning this: two concurrent same-position deletes with different `livenessId`s, rebased both
  orders, then a revive — both orders must converge on `materialize` and on `idUniqueness`.

**Cross-agent asymmetry (documented v1 semantic, not a bug):** because `pidCompare` is
agent-first, a causally-**later** cross-agent delete does not automatically win over a
causally-earlier, lower-agent revive — same-agent chains are exact (monotonic counters via
`max+1` seeding, same mechanism as (c)'s `undoAllocator`), but cross-agent ordering follows
agent-name LWW, which can disagree with causal recency. Task 8's delivery-order survey with
the revive-family generators found this asymmetry is **order-independent**: it produced zero
divergences across both agent-name pairings in hundreds of draws (`docs/war-stories.md`,
"cross-agent liveness LWW race is agent-name-ordered, not causally-ordered"), because the
register's winner is the `pidCompare`-max over *every* op that has ever touched the atom, and
max is commutative and idempotent — every causal delivery order agrees on the same
(surprising but consistent) outcome regardless of interleaving order. It is therefore a
documented v1 semantic caveat, not a convergence bug, and needed no fix in this slice.

**Pre-committed escalation (reserved, NOT triggered, NOT implemented):** if a future consumer
demonstrates the cross-agent edge actually biting as a genuine divergence (not just a
surprising-but-consistent outcome), the liveness-op family switches to a **counter-first
compare with Lamport-seeded counters** — a change local to the liveness-op comparator, not a
rewrite of `pidCompare` itself, which stays agent-first for every other op family (marks,
inserts). This is a reserved design decision, deliberately not built now because the
triggering condition has not occurred.

**Gate:** the **id-uniqueness invariant** (`idUniqueness`/`idUniquenessReachable` in
`packages/fuzz/src/properties.ts`, wired corpus-wide via the fuzz properties suite) is what
closes the original delete-undo duplication bug — it asserts no `(agent, counter)` id ever
appears twice across a doc's runs (including recursively into island slots), over every
reachable state (base, either single edit, and both rebase orders). This invariant is general
enough that it should have existed since M0; the delete-undo duplication bug is simply the
first concrete violation that motivated wiring it in as a standing corpus-wide gate.

## Consequences

- Island and path-scoped ops cannot be undone in v1; a transaction mixing invertible and
  un-invertible ops is a whole-unit barrier, never a partial undo. Product-level UI must treat
  "undo did nothing" as a valid, expected outcome when the top history entry is a barrier.
- Undo's reconciliation only ever rebases over the acting agent's own subsequent edits
  (currently a no-op, since undo only targets the log's tail); the remote coincident-insert
  delivery-order edge is out of scope and tracked, not fixed.
- Mark undo is exact only intra-agent; cross-agent overlaps resolve by ordinary agent-first
  LWW with no undo-specific override — this must be documented as user-facing behavior
  ("undoing your formatting change may or may not restore it where a collaborator's concurrent
  formatting overlapped, depending on whose name sorts higher"), not silently relied upon.
- Deletion is non-monotone and convergence now depends on the liveness register's LWW discipline
  holding at every mutation site (`applySplice` and `rebase` today; any future site that touches
  `deleted`/`livenessId` must honor the same strict-outrank rule or convergence breaks silently).
- The cross-agent liveness ordering can look wrong to a user (a later delete "loses" to an
  earlier revive because of agent-name comparison) while remaining perfectly convergent — this
  is accepted as a v1 semantic, with a named, scoped escalation path if it later proves to
  matter in practice.
- `idUniqueness` is now a permanent, corpus-wide fuzz gate — any future op family that mints or
  moves ids must keep it green.
- **Single-level undo (v1 limitation, surfaced by M3.1b).** `topUnit` always reads the log's
  **tail**, and `undo()` itself appends its inverse to that tail as an `"undo"`-kind entry — so a
  *second*, immediately-following `undo()` with no edit committed in between targets that
  `"undo"`-kind entry and **redoes** the unit just undone, rather than walking back to an older
  one. `History` gives single-level undo/redo, not a multi-level stack: consecutive `undo()`
  calls toggle, they do not walk. This was implicit in `topUnit`'s tail-only read from the start
  but went unpinned until M3.1b's range-selection burst-coalescing tests were the first to chain
  two sequential undos of *distinct* units back to back
  (`packages/view-dom/src/mount.undo.test.ts`: a passing characterization,
  `"v1 undo engine is single-level: consecutive undo toggles the last edit (redoes it)"`, plus a
  skipped RED, `test.skip("[FOLLOW-UP: undo-engine multi-level] ...")`, pinning the walk-back
  behavior actually wanted). Multi-level sequential undo is deferred to a named follow-up slice
  ("undo-engine multi-level"), favoring a **skip-undone** design — `topUnit` walks past its own
  `"undo"`-kind tail entries to the next real edit — over a separate cursor or parallel redo
  stack, because it keeps `History` log-derived and its bookkeeping doubles as what selective
  undo-in-company (undoing a non-tail unit, already named above as deferred) will also need.
