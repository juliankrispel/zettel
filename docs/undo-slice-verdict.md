# Undo-slice verdict — `History`, mark/splice invert, and the liveness register

- **Status:** Written for human sign-off (Julian) — the undo-slice exit deliverable (Task 11).
- **Date:** 2026-07-20
- **Scope:** `packages/model/src/{transaction,mark-invert,history,ops,rebase,runs}.ts` — the
  undo/redo engine (`History`), transaction-level `invert` (splice + mark), and the liveness
  register that makes delete non-monotone. Branch `undo-slice`, 10 tasks (+ 2 targeted fix
  passes) on top of the M2 projection line.
- **Basis:** `docs/superpowers/specs/2026-07-20-undo-slice-design.md` (§A–§H + Addendum), gated
  first by a delivery-order experiment (§G, Task 1) whose measured result the reconciliation
  design then had to match — not the other way around.

## Overall verdict — shipped, with two v1 semantic caveats and one uninstrumented invariant

**The slice delivers a working, tested undo/redo engine whose exactness claims are real and
measured, not assumed.** Solo undo is exact (splice and mark). Group undo composes correctly.
A Critical id-duplication bug in delete-undo was found, root-caused, and fixed by making
deletion a convergent LWW register instead of a re-insert. The reconciliation strategy the spec
asked for was chosen by *evidence* (a delivery-order survey, re-run twice) rather than by
assumption, and the second run — specifically probing whether reviving tombstones in place
opens a new divergence class — came back clean.

What's *not* unconditionally true, named precisely rather than glossed:

1. **Mark undo is exact only intra-agent.** Cross-agent overlaps resolve by ordinary
   agent-first LWW with no undo-specific override (ADR 012c) — this is a real, documented,
   user-facing caveat, not a bug.
2. **Cross-agent liveness ordering is agent-name-ordered, not causally-ordered** (ADR 012d) —
   convergent everywhere it was tested (0 divergences across 2,400 fuzz draws spanning both
   agent-name pairings), but capable of producing a result a user would call "wrong" (a
   causally-later delete silently loses to an earlier revive because of agent-name comparison).
3. **`counterStart`'s exceed-every-mark-op-counter requirement is an unenforced app-level
   invariant** — real, load-bearing, and untested at its boundary (see §3 below).

Each of these was a deliberate, evidence-based v1 scope decision (ADR 012), not an oversight —
but "deliberate" doesn't mean "free," and this verdict names the cost of each.

---

## 1. The headline: delivery-order classification, and whether revive changed it

Before choosing how an undo's inverse gets applied to the current doc, Task 1 measured — rather
than assumed — whether raw causal delivery (buffer-until-integrable, no rebase, Yjs-style) and
rebase delivery (the model's existing sequential OT composition) agree with each other across
every causal interleaving, over four op-family generators (`concurrent-splice/mark`,
`cross-agent-splice`, `coincident-insert-triple`, `marker-block`).

**Result — Bucket 2: divergences occur ONLY at coincident-insert anchors.** Two concurrent
transactions whose splice `insert.after` anchors are the *same* position id can land in
different orders under raw delivery (minimal case: base `"x"`, agent a inserts "A" after
doc-start, agent b inserts "B" after doc-start → order `[a,b]` gives `"BAx"`, order `[b,a]`
gives `"ABx"`). This is a tie-break ambiguity, not corruption — both orders converge to *some*
well-formed document. `marker-block` ops (LWW-by-id turnInto/indent, no positional anchor) were
order-free across every draw (5,000 in an extended manual check).

**→ Routes to reconciliation outcome 2**: `History.undo`'s `reconcile` rebases the undo's
composed inverse over the *acting agent's own* subsequent local edits, never over remote
transactions (that's outcome 3, out of scope — it would require storing and threading every
peer's ops through undo). Because `topUnit` today only ever exposes the log's tail, `afterUnit`
is always empty, so this reconciliation is presently the identity — real machinery, sliced
correctly (`log.slice(cut + unit.length)`, never `log.slice(cut)`) for a future selective-undo
slice to inherit for free, but not yet exercised on a non-trivial input.

**The revive re-run (Task 8) — did adding the liveness register open a new divergence class?**
The liveness register (§2 below) makes delete non-monotone and introduces a second, genuinely
different asymmetry: `pidCompare` is agent-first, so a causally-later cross-agent delete does
not automatically outrank an earlier, lower-agent revive. Task 8 re-ran the delivery-order
survey with two new revive-family generators built via the *real* `commit`/`undo` engine —
`arbSameAgentDeleteReviveDelete` (same-agent control) and `arbCrossAgentReviveThenDelete`
(deliberately covering **both** agent-name orderings, including the adversarial one where the
causally-later delete's agent sorts *before* the earlier revive's) — 300 draws each, run 4
times (2,400 total revive-family draws). **Zero divergences, every run.** Mathematically, this
is because the register resolves to the `pidCompare`-max over *every* op that ever touched an
atom, and max is commutative/idempotent — every causal order agrees on the same
(surprising-but-consistent) winner regardless of interleaving.

**The cross-agent edge does NOT bite as a delivery-order bug. Outcome 2 stands, unrevised.** The
pre-committed Lamport-seeded counter-first comparator escalation (reserved in ADR 012d for if
this edge ever *did* produce a genuine divergence) was correctly **not** implemented — its
trigger condition never fired. Both survey runs and their regressions are pinned:
`packages/fuzz/src/delivery-order.test.ts`, `docs/war-stories.md` (two entries — coincident-anchor,
cross-agent-liveness-race).

*(A genuinely different, mid-slice-discovered divergence class — undo's *old* re-insert-based
resurrection duplicating a third party's anchored insert — is not part of this outcome-2 story;
it's the id-duplication bug the liveness register was built to fix. See §2.)*

---

## 2. What shipped exact

### `invert` is total (barrier union)

`invert(t, before)` returns `{ barrier: false; tx } | { barrier: true }` instead of throwing.
`opInvertible` admits only path-free `splice`/`mark` ops — island ops and any path-scoped op
(table cell, island slot) fail it. A transaction is inverted as a whole: one un-invertible op
makes the *entire* transaction a barrier, never a partial undo of just the invertible ops.
`History` records `entry.invertible = !inv.barrier` at commit time; `topUnit` treats a barrier
as its own unit always (regardless of `undoGroup` — fixed in review, see below), and `undo`
returns the doc/history unchanged when the top unit contains one — a deterministic no-op.

*Fixed in review, not shipped-as-spec'd on the first pass:* `topUnit`'s original backward scan
swept a barrier into an adjacent same-`undoGroup` unit instead of isolating it. RED test:
`"a barrier entry is its own unit even with a shared undoGroup"` (3 entries, one an island op,
all sharing `undoGroup: "burst"` — `topUnit(h.log).length` was 3, should be 1). Fixed by an
early return + a `break` in the backward scan that never crosses a barrier. Confirmed green,
11/11 in `history.test.ts`.

### Mark undo by base-diff (solo exactness by projection; partial-bold safe)

`invertMarkOp` diffs `before`'s attribute state against the mark op's own range, segment by
segment, and emits fresh-id counter-ops carrying the *real* undoing agent's id (a synthetic
highest-sorting agent was considered and rejected on attribution grounds — the op log is the
authorship record). Pinned by `"solo mark undo is exact: partial-bold overlap restores ONLY the
newly-bolded segment"` — undoing a bold that partially overlaps a pre-existing bold restores
*exactly* the pre-edit attribute state at every offset, not a blanket removal (verified
non-vacuous: swapping the segment-diff for a blanket `removeMark` call flips 3/6 tests RED).

*Fixed in review:* `undoAllocator`'s default fallback (used when `invert()` is called with no
explicit allocator) seeded its counter from `before`'s scanned max — which, for the single most
common case (undoing your own most-recently-applied mark op with sequential counters), landed
exactly *on* the counter of the op being undone. An exact id tie loses `attributesAt`'s strict
`> 0` tie-break, so the counter-op was emitted but had **zero effect** — a silent no-op undo.
Fixed by seeding from `Math.max(scannedMax, markOp.id.counter) + 1`, guaranteeing the emitted
id always strictly outranks the op it neutralizes. RED→GREEN regression:
`"default allocator: undoing agent's own most-recent mark op is not a no-op"`.

### The pure `History` engine

`commit`/`undo`/`redo` over an immutable log (`packages/model/src/history.ts`, 114 lines):
`undoGroup` coalescing (`topUnit` sweeps a maximal trailing run sharing a defined `undoGroup`),
group-undo **composes in reverse order, each entry inverted against its own base** (not the
group's first base — verified this matters: forward-order composition was injected as a bug and
made a stale value incorrectly survive at an overlap; RED confirmed), a **single shared
allocator across a whole group-undo/redo call** (verified as a critical invariant: a
per-entry-fresh allocator was injected and produced colliding ids — `Set` size 1 instead of 2 —
RED confirmed directly on the id count), barrier-uncrossable (above), tail eviction
(`evict` drops oldest entries past `maxDepth`, releasing their `base` snapshots for GC, never
touching the head where redo eligibility lives), and redo via the stored `entry.base` (the
doc-before-the-undo, so redo re-runs the same `invert` code path).

*Corrected in final review — an earlier draft of this section overclaimed.* It read "redo
re-runs the exact same `invert` code path with the exact same gates — **no separate redo logic
to independently get wrong**," and used *that* to argue redo needed no independent scrutiny.
That reasoning was exactly what made a real Critical invisible: reusing `invert` is only safe if
`invert` is **total over every splice shape it will be asked to invert**, and it was not.
`invertSplice` inverted `insert` (→ delete of the inserted ids) and `deleteIds` (→ revive of
those ids) but **silently ignored `reviveIds`** — so the inverse of a REVIVE was an *empty*
splice. Undo of a deletion produces a revive tx; redo re-inverts that stored revive through the
same `invert`; inverting a revive yielded nothing, so **redo of an undone deletion was a silent
no-op** (`"abc"` → delete `"b"` → `"ac"`; undo → `"abc"`; redo → `"abc"`, should be `"ac"`). The
same gap broke redo of a delete+insert "replace" (its undo tx carries *both* `deleteIds` and
`reviveIds`; dropping the latter re-inserted but failed to re-delete → `"aXbc"` for `"aXc"`).
The bug hid precisely because redo was only ever tested on undone *inserts*, whose inverse is a
delete→revive that `invertSplice` *did* handle — no test committed a DELETE to `History` and
redid it. **Fix:** `invertSplice` is now total — the inverse deletes `insertedIds ∪ s.reviveIds`
and revives `s.deleteIds`, drawing a fresh `livenessId` from the same threaded allocator whenever
it writes the register. Redo works BECAUSE `invert` is total over all three splice shapes
(insert/delete/revive), not because "reuse can't be wrong." Pinned RED-first by
`"redo of an undone deletion re-deletes (invertSplice total over reviveIds)"` and
`"redo of an undone replace reapplies both halves (delete + insert)"` in `history.test.ts`
(both confirmed RED — `"abc"`/`"aXbc"` — before the fix), and the `undo-differential` fuzz's
`E` step now sometimes deletes (targeting a pristine atom) so a redo-of-deletion divergence
can't regress. The same-agent liveness chain stays strictly increasing across the round trip
(delete `L0` < undo-revive `L1` < redo-delete `L2`), so each step's LWW write out-ranks the
prior.

### The liveness register — the slice's Critical fix

**The bug this closes:** the *original* `invertSplice` reconstructed deleted content by
re-inserting a content-preserving slice under the **original** ids (`sliceOnePosition`). Since
delete only tombstones (ids are never removed from the doc's atom space), this meant undo's
resurrection **duplicated** a `(agent, counter)` id — one copy still dead in the original
tombstone, one copy alive at the new slot. If a third party's transaction anchored an insert at
that id and was delivered/rebased *after* the resurrection, its content landed **twice**.
Concretely, this was pinned by a minimal repro (Task 5/7): type `"ajvea"`, delete `"vea"`,
undo, insert `"X"` right after the revived `"v"` — the **pre-fix** result was `"ajvXeaX"` (X
duplicated); the fix makes it `"ajvXea"` (correct). Confirmed by RED-first: stashing the fix and
re-running the pinned regression reproduced `"ajvXeaX"` exactly as predicted before the fix
landed.

**The fix:** undo of a delete now **revives the existing tombstones in place** — same ids, same
mark anchors, no new atoms — instead of re-inserting. This makes deletion non-monotone
(live → dead → live → dead…), modeled as a convergent LWW register: every `Run` carries an
optional `livenessId: PositionId` (the id of the highest-`pidCompare` delete/revive op that has
ever touched that position). Delete and revive share one `Splice` op shape
(`deleteIds`/`reviveIds` + a required `livenessId`); a write updates a position only when its
`livenessId` **strictly** outranks the current one — the classic LWW-register guard.

**Convergent at both layers a splice travels through:**
- **`applySplice`/`spliceRuns`** — the register write itself, gated by the strict-outrank check.
- **`rebase`** — a pre-tombstone delete-idempotency filter (which dropped an already-tombstoned
  `deleteId`, silently dropping its `livenessId` write with it) was **removed**. RED confirmed
  the divergence it caused: two concurrent same-position deletes with different `livenessId`s,
  rebased both orders, then a revive with an id ranked *between* the two deletes — the two
  orders converged on `materialize` (`""` either way — dead is dead) but diverged on the
  *register value* (first-applied delete's id survived, not the `pidCompare`-max), so the
  subsequent revive won in one order and lost in the other (`"a"` vs `""`). Fixed by letting
  every `deleteId` reach `applySplice`, whose own LWW check is the sole arbiter. Durable gate:
  `reviveRegisterConvergence` in `packages/fuzz/src/properties.ts`, 2000 fast-check runs.

**id-uniqueness is now a permanent, corpus-wide fuzz gate.** `idUniqueness`/
`idUniquenessReachable` walk the full atom space (live + dead, recursing into island slots) and
assert no `(agent, counter)` id ever appears twice — wired into all four property-test blocks
(2000 runs each) and the differential harness (`checkStep`, both backends, every op). This is
the invariant that would have caught the original bug on day one; it's general enough that it
"should have existed since M0" (its own commit message says so) and now permanently gates every
future op family that mints or moves ids.

**No-growth confirmed directly:** delete(range) → revive(same ids), on both backends —
`fullLength()` (live + tombstoned count) is identical before/after, the full id-set is
identical (no mint, no loss), reading is restored. This is the id-uniqueness bug's defining
symptom checked at the data-structure level, not just via mark-value spot checks (a follow-up
regression found the mark-value-only version of this test *non-discriminating*: the old buggy
re-insert-based code passed every mark-value assertion because its duplicate copy happened to
land at the position `attributesAt`'s first-array-match semantics would resolve to anyway — only
`fullLength()` catches the duplication. Reverting to the pre-fix code makes exactly the
`fullLength` assertion go RED — `expected 6 to be 4` — while all 11 other assertions in the same
test stay green, confirming the id-uniqueness check, not the mark-value checks, is the real
discriminator here).

### The §F gates

- **`correctionLocality`** (`packages/fuzz/src/properties.ts`, 2000 runs): for a mark-only
  block edit (turnInto/indent), any block whose declared-parent chain is disjoint from the
  edit's touched marker id must have an unchanged corrected parent. Verified non-vacuous:
  disabling the in-scope skip produces a real, correctly-shaped counterexample from the fuzz
  corpus, not a vacuous pass.
- **turnInto-undo round-trip welds undo to route-C's fast path, both directions.** `turnInto`
  then `undo` (real engine counter-op, not hand-authored) stays on route-C's O(dirty) forest
  path *in both directions*: `forestVisits() === 3` on both the turnInto and the undo, against
  `totalBlocks = 5` and the asserted bound `1 + depth = 3` — the bound is met **exactly**, on
  both keystrokes, not loosely satisfied. The untouched sibling subtree's root is `===` (cache
  reference identity, not just equal content) across both keystrokes.
- **Adoption-flip confinement.** Undoing an `indent` that adopted an unparented block B under A
  leaves an unrelated block C's `BlockNode` reference `===` across the undo step, even with a
  concurrent unrelated edit on C landing in between. Verified non-vacuous: swapping the
  post-undo `===` check for a fresh (uncached) `projector().project(d)` call correctly fails the
  identity check.
- **Mark-expansion boundary.** An expanding mark's boundary, grown by an insert exactly at its
  end anchor, undoes back to the *exact* pre-insert anchors and a bit-identical `project()` tree
  (`JSON.stringify` deep-equal, not "equivalent").

---

## 3. Measured: History bytes/entry, and fragmentation from the liveness register

Method: a throwaway Node script (`node --expose-gc --import tsx`, following the repo's existing
`pnpm bench`/`pnpm bench:projection` pattern), gc-forced before and after the measured section
via `process.memoryUsage().heapUsed` — a **direct** measurement, not the retained-node-count
proxy (`--expose-gc` was available in this environment, so the proxy fallback wasn't needed).
Deleted after use, never committed — `git status` confirms `packages/fuzz/src/bench/` is clean
on this branch.

### Bytes/entry

200 single-character `commit`s to a `History` (`maxDepth` widened past `N` so tail eviction
never triggers mid-measurement — otherwise the delta would reflect the steady-state capped log
depth, not true per-entry cost), against two base-doc sizes:

| base doc size | total heap delta (200 entries) | bytes/entry |
|---|---:|---:|
| 2,000 chars | 6,545,824 B | **32,728 B** |
| 20,000 chars | 12,549,488 B | **62,747 B** |

Run twice at 2,000 chars for stability: 32,727.2 B and 32,728.0 B — stable to within 0.01%, not
noise.

**Honest reading: this is *not* "near-free."** A 10× base-doc-size increase produced only a
~1.9× bytes/entry increase — clearly sub-linear, consistent with the doc-comment's claim that
`HistoryEntry.base` benefits from structural sharing (ADR 009) rather than each entry paying a
full-doc copy — but 32–63 KB per single-character edit is a real, non-trivial per-keystroke
retained cost, driven by the `Transaction`/op object graph plus the O(log n) new sumtree/HAMT
nodes each splice allocates, not by full-doc duplication. A long editing session (thousands of
keystrokes) without `maxDepth` eviction would retain tens of megabytes; `maxDepth` (default 100)
is the actual bound in practice, not an incidental default.

### Fragmentation (Addendum rider 3)

`recompress` (`packages/model/src/ops.ts`) now gates text-span merging on matching `livenessId`
in addition to the pre-existing deleted/attrs/id-contiguity checks — a resurrected span must not
silently re-merge into a neighbor with a different LWW identity. Measured on a single 10-char
text run (`"abcdefghij"`), deleting offsets `[2,5)` (`"cde"`) then undoing via the real `History`
engine (revive, not re-insert):

| state | runs | chunks | `materialize()` |
|---|---:|---:|---|
| before any edit | 1 | 1 | `"abcdefghij"` |
| after delete | 3 | 1 | `"abfghij"` |
| after undo (revive) | **3** | 1 | `"abcdefghij"` |

**Confirmed: undo does NOT collapse the run count back to 1**, even though `materialize()` is
byte-identical to the pre-delete string. The revived `"cde"` span carries a `livenessId` its
neighbors (`"ab"`, `"fghij"`, never touched by any delete/revive) don't, so `recompress`'s
merge guard permanently keeps it as a separate run. This is the honest cost the addendum's rider
3 asked to disclose: **a delete→undo round trip is not a no-op on the run-count/fragmentation
axis**, only on the materialized-content axis. Chunk count did not change in this example (the
doc is small enough to fit one sumtree leaf); whether repeated delete/undo cycles across a large
document eventually force additional leaf splits from this run-level fragmentation was not
measured — flagged as a gap, not claimed either way.

---

## 4. Named misses, limitations, and deferrals — each with a cause

- **Mark-LWW v1 caveat (ADR 012c).** Cross-agent mark overlaps resolve by ordinary agent-first
  `pidCompare` LWW with **no undo-specific precedence**: a peer's overlapping mark whose agent
  id sorts higher than the undoing agent's *survives* the undo; one that sorts lower is masked.
  **Cause:** a synthetic always-wins agent id for undo counter-ops was considered and rejected
  on attribution grounds (the op log is the authorship record); the alternative is same-agent
  exactness (guaranteed via `undoAllocator`'s `max+1` seeding) plus ordinary LWW cross-agent,
  which is what shipped. Product-level UI must present "undoing your formatting change may not
  restore it where a collaborator's concurrent formatting overlapped" as expected behavior, not
  a bug report.

- **Liveness cross-agent asymmetry (ADR 012d).** A causally-later cross-agent delete does not
  automatically win over a causally-earlier, lower-agent revive — same-agent chains are exact
  (monotonic counters), cross-agent follows agent-name LWW, which can disagree with causal
  recency. **Cause:** `pidCompare` is agent-first by design, for every op family, not just
  liveness. **Status:** order-independent (verified, §1) — a real, sometimes-surprising v1
  semantic, not a convergence bug. A Lamport-seeded, counter-first comparator is reserved
  (scoped to the liveness-op comparator only) but **not implemented**, because its trigger
  condition (an actual order-dependent divergence) never fired.

- **App-level invariant: `counterStart` must exceed every mark-op counter the acting agent has
  used, or a counter-op could tie/lose silently — unenforced, untested at its boundary.**
  `emptyHistory`'s `nextCounter` defaults to `1_000_000` and is advanced *only* by `undo`/`redo`
  calls (by however many ids each undo/redo consumes) — it is never reconciled against the
  acting agent's *own* ordinary mark-op counter allocator used for regular (non-undo) edits,
  which is a separate, independently-incrementing sequence. If that ordinary allocator ever
  reaches or exceeds `1_000_000` for the same agent before (or during) a `History`'s lifetime —
  plausible over a very long single-agent editing session, or if a caller passes an explicit low
  `counterStart` — an undo's counter-op could tie or lose to an op it should have neutralized,
  silently, the same class of bug `undoAllocator`'s `max+1` fix closed for the *undo-of-your-
  own-most-recent-op* case specifically. **Cause:** `History`'s `nextCounter` and the app's real
  op-id allocator are two independent counters by construction; no code path cross-checks them.
  **No test exercises this boundary** — every regression in this slice keeps counters well
  under `1_000_000`. This is a gap for whoever wires `History` into the real editor: either seed
  `counterStart` from a scan of the acting agent's actual max-used counter at `History`
  creation, or otherwise guarantee the two sequences can never cross.
  **RESOLVED (2026-07-21, [unified-id-clock](unified-id-clock-verdict.md)).** This gap bit in the real
  editor — the two sequences crossed from the direction predicted (app ids vs `nextCounter`) *and* the
  inverse (a redo inflating a mark-op id the app's fresh low-id op could never out-rank), freezing marks.
  Fixed structurally: `undo`/`redo` now mint corrections from the caller's single shared `Allocator`, and
  `nextCounter`/`counterStart`/the `1_000_000` seed are retired — there is no second counter to cross.

- **Island/path ops are undo barriers — uncrossable, no-op, by design in v1.** A transaction
  containing any island or path-scoped op cannot be undone; a *mixed* transaction (invertible
  ops plus one island/path op) is a **whole-transaction** barrier, not a partial undo of the
  invertible ops. **Cause:** `opInvertible` only admits path-free splice/mark ops; extending it
  to island/path ops is scoped to a later "island-undo" slice, deliberately, so `History`'s
  barrier machinery (built to keep working unchanged once more ops become invertible) doesn't
  need to change when that slice lands.

- **Selective undo of a non-tail unit is deferred.** `topUnit` today only ever returns the log's
  tail, so `reconcile`'s `afterUnit` rebase is presently the identity (§1) — real, correctly-
  sliced machinery, but not yet exercised against a non-empty `afterUnit`. A related finding from
  review (Task 4): for a 2-entry same-agent group specifically, an incorrectly-based *later*
  entry's inversion was empirically found to always be masked by the earlier entry's inversion —
  a "self-healing" property of the id-addressed, LWW-by-pid design that holds for *tail-unit*
  undo but was explicitly flagged as needing re-examination once a future slice exposes
  selective non-tail undo (the masking argument depends on there being nothing after the unit).
  **Cause:** out of this slice's scope; deferred to whenever a consumer needs to undo something
  other than the most recent unit.

- **Adoption-flip test caveat — a known test-coverage gap, named precisely.** The adoption-flip
  regression (`packages/fuzz/src/undo-regressions.test.ts`) sets up B's adoption under A via an
  **explicit `indent(B, A)`** call — a direct, ordinary structural edit — **not** via the
  auto-orphan-correction machinery (ADR 005/008's ghost-parent/invalid-nesting root-promotion)
  that the §F gate's stated intent named. The test genuinely exercises undo-confinement (an
  unrelated block's projected identity survives undoing a structural adoption, even with a
  concurrent edit in between) — that assertion is real and non-vacuous (verified by mutation:
  swapping in a fresh, uncached `projector().project()` call correctly breaks the `===` check).
  **What it does NOT exercise:** the specific case of undoing an edit whose *correction* (not
  the edit itself) adopted a block — i.e., undo interacting with the read-time correction layer
  rather than with an ordinary structural op. **Cause:** time/scope — building an auto-orphan
  fixture that reliably triggers ADR 008's ghost-parent correction under undo was not attempted
  in this slice; this is a named gap for whoever next touches undo-and-correction interaction,
  not a silent one.

- **The remote coincident-anchor delivery edge remains documented, not fixed.** Two *remote*
  agents' concurrent inserts at the same anchor can still interleave differently under raw
  delivery, independent of undo (§1) — this is outcome 3 territory (rebase-over-everything,
  requiring every peer's ops to be stored and threaded through undo), explicitly out of scope.
  **Cause:** `History.undo`'s reconciliation only ever rebases over the *acting agent's own*
  subsequent edits (outcome 2) — remote transactions are never rebased against by design, so
  this edge is unaffected by anything this slice built, and remains exactly as documented by
  Task 1's original survey.

---

## 5. The durable record

Two ADRs and two war-stories entries carry this slice's decisions forward, so a future task
doesn't have to re-derive them:

- **[ADR 012](decisions/012-undo-barriers-and-delivery-order.md)** — undo barriers, the
  delivery-order result + reconciliation outcome, the mark-LWW v1 caveat (precise wording,
  correcting an earlier "undo outranks peers" formulation the spec's own caveat had gotten
  imprecise), and the liveness register (accepted; the counter-first comparator escalation
  reserved but not triggered).
- **[ADR 013](decisions/013-anchor-resolve-exactness.md)** — paper-only, reserving
  `resolveAnchor`'s future `{ position, exact }` return shape ahead of a later archival-epoch/GC
  slice, so consumers written against today's bare-`number` signature don't need retrofitting
  later. No code changes; `exact` does not exist anywhere in the codebase yet.
- **`docs/war-stories.md`** — "raw causal delivery diverges on coincident-anchor concurrent
  inserts" (the Task 1 finding routing to outcome 2) and "cross-agent liveness LWW race is
  agent-name-ordered, not causally-ordered (does NOT diverge)" (the Task 8 re-run finding that
  keeps outcome 2 unrevised).

---

## 6. Correctness — the gate

Full monorepo suite, this run: `pnpm -s test` → **253 passed, 6 skipped (31 files passed, 1
skipped)**; `pnpm -s typecheck` → clean, no output. The 6 skips are the pre-existing
`ZETTEL_EXHAUSTIVE`-gated suite, unrelated to this slice. Every task in the slice landed with
its own green run recorded in `.superpowers/sdd/task-{1..10}-report.md`, and every fix reported
above (barrier/`undoGroup`, `undoAllocator` collision, rebase liveness filter, `invertSplice`
re-insert→revive, `invertSplice` totality over `reviveIds`, payoff-test discrimination) followed
RED→GREEN with the RED output captured verbatim before the fix landed — not asserted after the
fact. The two redo-of-deletion regressions and the strengthened `undo-differential` fuzz (its
`E` step now sometimes deletes) were the final-review additions that pin the `reviveIds`-totality
fix; the `+2` over the prior 251 are exactly those two `history.test.ts` cases.

---

## 7. Conclusion — what's proven, what's left

**Proven:** undo/redo works, is exact where the design claims exactness (solo splice, solo
mark, same-agent liveness chains), and the two structural risks the spec explicitly gated on —
delivery-order safety and the liveness register's convergence through rebase — were settled by
survey and fuzz property, not assumption. The slice's own Critical bug (delete-undo id
duplication) was found, root-caused to a specific line (`sliceOnePosition`'s id reuse), and
closed by a real design change (revive-in-place, not a patch) with a durable corpus-wide gate
(`idUniqueness`) that outlives this slice.

**Not free, and not silently glossed:** three named v1 semantic caveats (mark-LWW, liveness
cross-agent ordering, the unenforced `counterStart` invariant), two scoped-out barriers
(island/path ops, non-tail selective undo), one real test-coverage gap (adoption-flip via
explicit `indent`, not auto-correction), one documented-not-fixed delivery edge (remote
coincident-anchor), and a measured, non-trivial per-entry memory cost (32–63 KB/entry,
sub-linear in doc size but not "near-free") plus a measured fragmentation cost from the liveness
register's stricter merge guard (a delete→undo round trip does not collapse run count back to
its pre-delete value, even though content is bit-identical). Every one of these has a named
cause and a pointer to where it's tracked (ADR 012/013, war-stories, or this document). None of
them is a correctness defect in what the slice claims to ship exact.
