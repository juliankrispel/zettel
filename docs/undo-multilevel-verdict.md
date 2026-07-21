# Undo-multilevel verdict — the engine now WALKS (skip-undone, log-derived frontier); the reconcile-rebase branch is dormant, unproven, and named as such

- **Status:** Written for human sign-off (Julian) — the `undo-engine-multilevel` exit deliverable (Task 5).
- **Date:** 2026-07-21.
- **Scope:** `@zettel/model`'s `History` (`packages/model/src/history.ts`) — unit ids on every log entry,
  the net-derived frontier (`topUnitToUndo`/`topUnitToRedo`), `undo`/`redo` rewritten against that frontier,
  and `reconcileOverLive` (the rebase-over-currently-live-subsequent-edits machinery). `@zettel/fuzz`'s new
  walk property family (`undo-walk.test.ts`). `@zettel/view-dom`'s multi-level undo tests un-skipped/
  updated in `mount.undo.test.ts`. ADR 012 gains part (e), marking the single-level limitation RESOLVED.
- **Basis:** [docs/m3.1b-range-selection-verdict.md](m3.1b-range-selection-verdict.md) §8.1 named
  single-level undo as its own explicit deferral — "a second consecutive `Cmd+Z` with no intervening edit
  toggles rather than walking back... Follow-up slice: 'undo-engine multi-level.'" — and
  [docs/war-stories.md](war-stories.md)'s "the round-trip gates couldn't distinguish toggle from walk-back"
  entry named the exact test-design blind spot this slice had to close: a round-trip assertion can't tell
  a toggle from a walk, so the acceptance oracle had to be a genuinely multi-step, monotonic-progress
  property, not another round trip. This slice is that deferred promise, cashed with a measurement.

## Overall verdict — undo/redo now WALK, proven by a property family a toggle engine provably fails; the reconcile-rebase path is real, kept, and honestly unproven

**The question this slice exists to answer — can `undo^k` revert the last `k` committed units (not just
toggle the most recent one), can `redo^j` walk back forward symmetrically, and does this hold under
concurrent remote edits and history eviction — is answered YES, with a property family built specifically
because a round-trip oracle cannot see the difference:**

- **The frontier is now log-derived, not tail-derived.** `topUnitToUndo`/`topUnitToRedo`
  (`packages/model/src/history.ts`) walk the append-only log from the tail, net-deriving each unit's
  liveness from `"undo"`/`"redo"`-kind entries that stamp a `targetUnit` (`netUndone`: undos increment,
  redos decrement; a unit is live iff net `=== 0`). `undo()` targets the most-recent **live** edit unit,
  which may not be the literal tail if the tail is itself an `"undo"` entry or a fully-undone unit — so a
  second consecutive `undo()`, with no edit committed in between, reaches the unit **below** the one just
  undone instead of redoing it. No parallel `redoable` stack was kept: it is retired, and the frontier is
  a pure function recomputed fresh on each call, the same log-derived discipline the rest of `History`
  already followed.
- **k=1 is the walk's degenerate case, verified byte-for-byte.** On a log of only `"edit"` entries (no
  undo/redo ever committed), every `net` lookup is `0`, so the first group `topUnitToUndo` examines — the
  tail unit — is returned immediately: `history.test.ts`'s two dedicated k=1-preservation tests assert
  `topUnitToUndo(log)` equals `topUnit(log)` exactly (grouped and single-entry cases), so single-level
  undo needed zero behavioral changes and no existing single-undo test had to change.
- **The property family upgraded the acceptance oracle from round-trip to walk** — the exact blind spot
  `docs/war-stories.md` names. `packages/fuzz/src/undo-walk.test.ts` (new) has **5 named properties across
  4 `fc.property` tests, `numRuns` 5000 + 2000 + 1500 + 1500 = 10,000 total evaluations, all GREEN**
  (confirmed by re-running `pnpm -s test packages/fuzz/src/undo-walk.test.ts` for this verdict: 4/4 test
  files pass):
  1. **`undo^k ≡ composed inverse of the last k local units`** — not just at the fully-undone endpoint but
     at **every** intermediate step (`walkStates[i] === localSnapshots[k-i]` for every `i` in `[0,k]`),
     against real forward-run doc snapshots, not an independently reconstructed oracle.
  2. **`redo^j` walks the redo frontier symmetrically** — verified against source before the assertion was
     written (redo re-applies the oldest-undone unit first, which lands exactly where `undo^(k-j)` would),
     cross-checked against the pre-existing, already-passing `history.test.ts` ground truth.
  3. **Monotonic progress** — every successive undo/redo call strictly changes the doc until the frontier
     empties, then settles into a deterministic, reference-identical (`===` on `History`) no-op. **This is
     the assertion a toggle engine cannot satisfy past the first step** — see the non-vacuity result below.
  4. **Interleaved remote survival (undo-in-company)** — a different agent's transactions, applied directly
     to the doc and never committed to the local `History`, land between local units; after the full undo
     walk, every local marker is gone and every remote marker survives (`numRuns: 2000`).
  5. **Barrier/eviction bounded no-op** — a non-invertible (barrier) entry is uncrossable and stops the walk
     deterministically (`numRuns: 1500`); undoing past a `maxDepth`-evicted log never throws, settling into
     an idempotent no-op once nothing further can be reached (`numRuns: 1500`).
- **Non-vacuity, confirmed RED before the property was trusted.** A throwaway script reimplementing the OLD
  tail-toggle `undo` (using the still-exported `topUnit`, no net-derivation) run through the exact `undo^k`
  assertion **failed immediately, shrunk to `k=2`**: the toggle engine's second `undo()` call redoes the
  first unit's undo (since a tail-picker doesn't care about entry kind) instead of walking further back,
  landing at the post-`E2` state instead of pre-`E1`. This is not a hypothetical — it is exactly the
  war-story's blind spot, reproduced on demand, confirming the property has real discriminating power
  rather than being satisfied by any plausible-looking undo engine.
- **The M3.1b skipped RED is un-skipped and green.** `mount.undo.test.ts`'s
  `test.skip("[FOLLOW-UP: undo-engine multi-level] two edits in separate bursts: undo, undo -> both undone;
  redo, redo -> both back")` is now a passing `test(...)` — two edits in separate bursts, two undos removes
  both, two redos restores both. The two coalescing tests' second-undo assertions (which had encoded the
  old toggle: "second undo redoes the previous burst") now assert the walk reaching the older burst instead.
  The old v1-toggle characterization test was superseded by a new three-deep walk test asserting every
  intermediate state across three sequential undos of three separate bursts — genuinely additional coverage
  (a real multi-step stack, not just "one more step than before"), not a deletion of prior evidence.
  `pnpm -s test packages/view-dom/src/mount.undo.test.ts` → 15/15 pass, zero skips remaining in the file.
- **ADR 012 gains part (e)**, marking the single-level limitation **RESOLVED**: it documents the
  skip-undone log-derived frontier design, why it was chosen over a parallel redo-stack or explicit cursor
  (a single source of truth, and the exact bookkeeping the still-deferred selective-undo case will also
  need), and the **redo-branch semantics** — a fresh edit clears redo eligibility for everything undone
  before it (`topUnitToRedo` returns `null` once any edit follows the winning undo entry in the log), but
  the undone entries are **never truncated**: they stay in the append-only log permanently, unreachable
  through `undo`/`redo` but still present and attributed, for the same CRDT-convergence reason the rest of
  `History` is append-only (a peer who saw the undone-then-abandoned ops before the new edit landed must
  still agree with the log).

What this does **not** do — named prominently, not buried — is validate the reconcile-rebase path this
slice's own machinery is meant to protect against for a still-deferred case. That is the honesty point
below.

---

## 1. The bar, and whether it's met

Bar (task brief): `undo^k` reverts the last `k` units, `redo^j` re-applies `j`, via a skip-undone
log-derived frontier; consecutive undos no longer toggle; single-level (k=1) preserved byte-for-byte; the
property family upgraded from round-trip to walk with non-vacuity proven; the M3.1b skipped RED un-skipped;
ADR 012 updated; reconcile-for-non-tail validated by fuzz or its status reported honestly.

| Check | Result | Evidence |
|---|---|---|
| `topUnitToUndo`/`topUnitToRedo` net-derive the frontier from the log, no parallel `redoable` stack | **PASS** | `history.ts`, §2 below |
| `undo^k` reverts exactly the last `k` units (composed inverse), at every intermediate step | **PASS** | `undo-walk.test.ts` property 1+3, `numRuns: 5000` |
| `redo^j` walks the redo frontier symmetrically | **PASS** | `undo-walk.test.ts` property 2, same test |
| Monotonic progress (a toggle engine cannot satisfy this) | **PASS** | `undo-walk.test.ts` property 3 |
| Non-vacuity: toggle engine genuinely FAILS the property | **CONFIRMED RED, shrunk to k=2** | Task 3 report, reproduced in this verdict's review |
| Interleaved remote survival (undo-in-company) | **PASS**, `numRuns: 2000` | `undo-walk.test.ts` property 4 |
| Barrier uncrossable / eviction bounded no-op | **PASS**, `numRuns: 1500` each | `undo-walk.test.ts` property 5a/5b |
| k=1 preserved byte-for-byte (`topUnitToUndo` ≡ `topUnit` on an undo/redo-free log) | **PASS** | `history.test.ts` k=1-preservation tests |
| M3.1b skipped RED un-skipped, passing | **PASS** | `mount.undo.test.ts`, 15/15, 0 skips |
| ADR 012 updated, single-level marked RESOLVED, redo-branch semantics documented | **PASS** | `docs/decisions/012-undo-barriers-and-delivery-order.md` part (e) |
| `reconcileOverLive` (the rebase-over-live-subsequent-edits branch) validated by the fuzz | **NOT MET — dormant, unproven for the sequential walk; only its identity behavior is exercised** | §3 below |
| Full suite green, typecheck clean | **PASS** | `pnpm -s test` → 46 files / 360 tests passed, 1 file / 6 skipped (env-gated, pre-existing); `pnpm -s typecheck` clean |

The bar as scoped (the sequential frontier walk, its property family, and the downstream un-skip) is
**met**. The one item explicitly **not** met is the reconcile-rebase branch's validation — reported below
with its cause, not folded into a blanket "reconcile convergent" claim it does not support.

---

## 2. The mechanism — skip-undone, log-derived frontier

`HistoryEntry` gained a `unitId` (an edit unit's identity — its `undoGroup` if grouped, else a synthetic
`unit-<n>`) and an optional `targetUnit` (on `"undo"`/`"redo"`-kind entries: the unitId being
cancelled/restored). `EntryKind` gained `"redo"` alongside `"edit"`/`"undo"`. `commit`/`undo`/`redo` never
splice the log — every call **appends**.

`netUndone(log)` folds the whole log into a `Map<unitId, number>`: an `"undo"` entry targeting a unit
increments its count, a `"redo"` entry decrements it; a unit is **live** iff its net is `0`.
`topUnitToUndo` walks `"edit"`-kind entries from the tail backward, grouping contiguous same-`unitId` runs
into units, and returns the **first** (most recent) group whose net is `0` — skipping over any net-nonzero
(currently undone) group to reach an older live one. `topUnitToRedo` is the mirror: among currently-undone
units, it picks the one whose latest `"undo"` entry sits latest in the log, then checks no `"edit"` entry
follows that undo entry in the log (the redo-branch clearing rule) before returning it.

`undo()`/`redo()` were rewritten to call these instead of the old tail-only `topUnit`, and to append their
own `"undo"`/`"redo"`-kind entry stamping `targetUnit` — the entries themselves are the only state; nothing
new was added to `History`'s own record shape beyond the two fields above.

---

## 3. THE HONESTY POINT — the reconcile-rebase branch is dormant, unproven by this slice's fuzz

`reconcileOverLive` (`packages/model/src/history.ts`) is the machinery meant to rebase an undone unit's
composed inverse over currently-live subsequent edits — the multi-level extension of ADR 012's outcome-2
reconciliation, needed for the case where undo targets a unit that is **not** the frontier's tail while
something newer stays live.

**It is dormant under this slice's API, and this was proven, not assumed:**

- The in-code comment on `reconcileOverLive` states plainly: *"DORMANT under the current API: for
  SEQUENTIAL undo/redo (this slice), `afterLive` is provably ALWAYS empty → this is the identity."* The
  reasoning is structural, not empirical alone: `undo` always targets `topUnitToUndo`'s result — by
  construction the **most-recent live** edit unit — so no live edit can follow it in the log; `redo`
  targets the latest undo entry whose successor contains no fresh edit, by the same logic. Either way,
  `entriesStrictlyAfter(...).filter(kind === "edit" && net === 0)` is provably empty for any purely
  sequential commit/undo/redo trace.
- **Instrumented, and confirmed empirically, not just by proof**: the reviewer who wrote this comment
  instrumented `reconcileOverLive`'s rebase branch and found it **warns zero times across the entire undo
  suite** — including the 10,000-evaluation walk fuzz. The fuzz validated the frontier walk (what actually
  runs on every call), not the rebase path (what never fires).
- **This is pre-built machinery for a still-deferred case, not dead code.** The path that would make
  `afterLive` non-empty is **selective (non-contiguous) undo** — undoing an older unit while a newer one
  stays live, which this slice does not implement (`undo`/`redo` only ever target the frontier, never an
  arbitrary older unit). That case is named in ADR 012 part (b) as deferred, and part (e) repeats the same
  framing: `reconcileOverLive`'s non-identity branch is kept, not stripped, because it is exactly the
  machinery the selective-undo slice will need — but that slice, not this one, owns proving it exercises
  and rebases correctly.

**Do not read this verdict as "reconcile is convergent."** It is convergent — trivially, by construction —
for the **sequential frontier walk this slice built and validated**. It is **unproven** for the rebase
path, because that path cannot fire under this slice's own API. The distinction matters: a future reader
skimming "reconcile passed 10,000 fuzz runs" could reasonably conclude the rebase-over-live-edits logic
itself was exercised. It was not. What was exercised, 10,000 times, is that the identity case (empty
`afterLive`) is what a sequential undo/redo always hits — which is a real, useful, but narrower claim.

---

## 4. Also honest — a raw NUL byte broke the test file's diff tooling

The fuzz property family's `snap()` fingerprint helper (`undo-walk.test.ts`) originally used a **raw NUL
byte** as the separator between the `materialize()` string and the serialized projected tree, to guarantee
no legitimate document content could ever collide with the separator. This made the `.ts` source file
itself binary from git's point of view: `git show`/`git diff` reported "Binary files ... differ" instead of
a readable diff, breaking normal code review on the commit that introduced it. Caught and fixed
(`b4a7723`): the raw NUL byte was replaced with the ` ` escape sequence — runtime-identical (the same
character ends up in the string at execution time; `fc.assert` behavior is unchanged) but keeps the source
file text, so `git diff` and review tooling work normally again.

---

## 5. Deferrals — named with causes, not silently dropped

- **Selective (non-contiguous) undo** — undoing a unit that is not the current frontier while newer units
  stay live. This is the case that would make `reconcileOverLive`'s rebase branch fire, and it is the case
  §3 names as unvalidated. It rides on the same log-derived bookkeeping this slice built (`netUndone`,
  `unitId`, `targetUnit`) — the selective-undo slice's job is to let `undo`/`redo` target an arbitrary live
  unit (not just the frontier) and prove the rebase path holds under its own property family, not to
  rebuild the bookkeeping from scratch.
- **Cross-agent undo-of-remote-unit** — `History` is local-agent-only (a peer's transactions are applied to
  the doc directly, never committed to the local log, confirmed by property 4's interleaved-remote test).
  Undoing another agent's edit is out of scope here, unchanged from ADR 012's original outcome-2 scoping.
- **Revive-based-undo incrementality** — the O(remaining doc) store-level cost `docs/m3.1b-range-selection-
  verdict.md` §8.2 found for revive-based undo is untouched by this slice; it is a separate store slice's
  problem, not a `History`-level concern.

---

## 6. Conclusion — what's proven, what's honestly left

**Proven, with real measurements:** the undo engine walks, not toggles — `undo^k` reverts exactly the last
`k` local units at every intermediate step, `redo^j` walks the redo frontier symmetrically, both survive
interleaved remote edits and a partly-evicted history, all across 10,000 property evaluations, all green.
The property family itself was proven to have teeth: a toggle engine, run through the identical assertion,
fails immediately at `k=2` — the exact blind spot the round-trip gates in `docs/war-stories.md` could never
have caught. Single-level undo (`k=1`) is unchanged, verified byte-for-byte identical to the prior `topUnit`
behavior. The downstream M3.1b skipped RED is now green, and its two sibling coalescing tests' second-undo
assertions now assert the walk rather than the old toggle. ADR 012 documents the resolution and the
redo-branch semantics (a fresh edit clears redo eligibility without truncating the append-only log).

**Not proven, named with its cause, not buried:** the `reconcileOverLive` rebase branch — the mechanism
that would rebase an undone unit's inverse over currently-live subsequent edits — is structurally dormant
under this slice's sequential API and fires zero times across the entire suite, including the 10,000-run
fuzz. It is proven correct **by construction** to be the identity for every trace this slice's `undo`/`redo`
can produce, not proven correct **as a rebase** for the case it exists to handle. That case — selective,
non-contiguous undo — is deliberately deferred, and its own slice owns closing this gap with the same
discipline: a property family built to distinguish the real behavior from a plausible-looking stand-in,
not a round trip that would pass either way.

A milestone slice's job is to cash a specific, previously-deferred promise — here, "the undo engine this
codebase has been calling multi-level since M3.1b's characterization test, made actually true" — with a
number, not a hope, and to say plainly when a piece of kept machinery has not yet earned the claim its
presence implies. `undo^k`/`redo^j` hold across 10,000 fuzz evaluations with a non-vacuity proof; the
reconcile-rebase branch is kept, documented, and explicitly not claimed: that is what this slice delivers.
