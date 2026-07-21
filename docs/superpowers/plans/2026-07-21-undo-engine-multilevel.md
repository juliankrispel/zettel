# Undo-engine multi-level — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement
> this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Make `@zettel/model`'s undo engine WALK — `undo^k` reverts the last k units, `redo^j` re-applies j
— via a skip-undone, log-derived frontier, with a fuzz **walk** property family (interleaved remote) as the
acceptance oracle for the non-tail reconcile.

**Architecture:** `topUnitToUndo` net-derives the live-edit frontier from the append-only log (undo/redo
entries reference a stable per-unit id); `undo`/`redo` walk it; the non-tail reconcile rebases over
currently-LIVE subsequent own edits, **validated by the property, not assumed**. Realizes
[the spec](../specs/2026-07-21-undo-engine-multilevel-design.md).

**Tech stack:** `@zettel/model` (history.ts), `@zettel/fuzz` (the walk property family), vitest + fast-check.
No view change beyond un-skipping the M3.1b RED.

## Global Constraints

- **The public API is stable:** `undo(h, doc) → {doc, history}`, `redo(h, doc) → {doc, history}`,
  `commit(h, tx, base) → History`, `emptyHistory` — signatures UNCHANGED. Internals change from tail-toggle
  to skip-undone walk. `k=1` (single-level) must stay byte-for-byte today's behavior — the existing
  history.test.ts single-level/round-trip/group/barrier tests stay green.
- **Log stays append-only** — no truncation. Redo-eligibility is DERIVED (net undo/redo over the log); the
  `redoable` parallel stack is retired. A fresh `commit` clears redo eligibility; undone entries remain in
  the log (unreachable but remembered).
- **Reconcile is measured, not assumed:** the pin-1 walk property + interleaved-remote fuzz is the oracle. A
  divergence is a captured counterexample (regression + war-story) that refines the reconcile — never
  papered over (the delivery-order discipline).
- No classes (factory + `Object.freeze`); `.js` intra-package; `@zettel/*` no extension; TS strict incl.
  `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax` (`import type`). Do NOT
  touch the projection/store or the arrayStore oracle.

---

## Task 1: Unit identity + `topUnitToUndo` (net-derived frontier)

**Files:** Modify `packages/model/src/history.ts`; tests in `packages/model/src/history.test.ts`.

**Interfaces produced:**
- `HistoryEntry` gains `readonly unitId: string` (edit entries) and `readonly targetUnit?: string` (undo/redo
  entries). `EntryKind` gains `"redo"` (was `"edit" | "undo"`; redo entries were mislabeled `"undo"`).
- `commit` assigns `unitId` (the `undoGroup` if defined, else a synthetic `unit-${h.nextUnit}` with a
  monotonic `nextUnit` counter on `History`).
- `topUnitToUndo(log): HistoryEntry[]` — the entries of the most-recent LIVE edit unit (net-undo === 0).
- `topUnitToRedo(log): { unit: HistoryEntry[]; undoEntry: HistoryEntry } | null` — the most-recently-undone,
  not-yet-redone unit + its undo entry.

- [ ] **Step 1: Failing net-derivation tests** (`history.test.ts`): build a `History` by hand (or via
  commit/undo) with edits E1,E2,E3 then one undo; assert `topUnitToUndo` returns E2's unit (E3 net-undone,
  E2 the next live) — NOT the undo entry. After a second undo, returns E1's unit. After a redo, returns E2's
  unit again. `topUnitToRedo` returns the most-recently-undone unit.

- [ ] **Step 2: Run — FAIL** (`topUnitToUndo` undefined). `pnpm -s test packages/model/src/history.test.ts`.

- [ ] **Step 3: Implement.** Add `unitId`/`targetUnit`/`"redo"` kind + `nextUnit` on `History`; `commit`
  stamps `unitId`. Net-derivation:
```ts
// Net (undos - redos) per unit id across the whole log. A unit is LIVE iff net === 0.
const netUndone = (log: readonly HistoryEntry[]): Map<string, number> => {
  const net = new Map<string, number>();
  for (const e of log) {
    if (e.targetUnit === undefined) continue;
    if (e.kind === "undo") net.set(e.targetUnit, (net.get(e.targetUnit) ?? 0) + 1);
    else if (e.kind === "redo") net.set(e.targetUnit, (net.get(e.targetUnit) ?? 0) - 1);
  }
  return net;
};
// The most-recent LIVE edit unit (walk edit entries from the tail, group by contiguous unitId, first
// unit whose net===0). Barriers: a non-invertible edit unit is its own unit and stops the walk (undo of a
// barrier is a no-op — preserved).
export const topUnitToUndo = (log: readonly HistoryEntry[]): HistoryEntry[] => { /* full impl */ };
// The redo frontier: among currently-undone units, the one whose undo entry is LATEST in the log, plus
// that undo entry (redo inverts it — see Task 2).
export const topUnitToRedo = (log: readonly HistoryEntry[]): { unit: HistoryEntry[]; undoEntry: HistoryEntry } | null => { /* full impl */ };
```
  Implement both completely. Keep the OLD `topUnit` (tail unit) available if any test/consumer needs it, or
  replace its callers in Task 2. `k=1` note: `topUnitToUndo` on a fresh log with only edits returns the tail
  edit unit — identical to today.

- [ ] **Step 4: Green + commit.** Net-derivation tests pass; existing history tests still green (the new
  fields are additive; `undo`/`redo` unchanged until Task 2). `pnpm -s typecheck` clean.
```bash
git add packages/model/src/history.ts packages/model/src/history.test.ts && git commit -m "feat(model): unit ids + topUnitToUndo/topUnitToRedo net-derived frontier (log-derived undo position)"
```

---

## Task 2: Multi-level `undo`/`redo` walk + reconcile-over-live

**Files:** Modify `packages/model/src/history.ts`; tests in `packages/model/src/history.test.ts`.

- [ ] **Step 1: RED-first — the core multi-level test.** In `history.test.ts`: two edits E1,E2 (distinct
  units); `undo` → doc after E1; `undo` again → doc after **base** (E1 undone too, NOT E2 redone); `redo` →
  after E1; `redo` → after E2. Assert `materialize`/`project` at each step. Confirm it FAILS today (second
  undo toggles/redoes E2). Record RED.

- [ ] **Step 2: Rewrite `undo` to walk.** Use `topUnitToUndo(h.log)` (not `topUnit`). Compute `U` = composed
  inverse of the unit (reverse, per-own-base — as today). **Reconcile over currently-LIVE subsequent own
  edits:**
```ts
// entries strictly after the target unit, kind "edit", whose unit is CURRENTLY LIVE (net-undone === 0):
// rebase U over those (an already-undone intervening edit is NOT in the current doc, so must be excluded).
const reconcileMulti = (h, unitEntries, U) => {
  const net = netUndone(h.log);
  const afterLive = entriesStrictlyAfter(h.log, unitEntries).filter(e => e.kind === "edit" && (net.get(e.unitId) ?? 0) === 0);
  return afterLive.reduce((acc, e) => rebase(acc, e.tx), U);
};
```
  Apply `U`; append an `undo`-kind entry with `targetUnit` = the unit's id (and its own `unitId` for the
  entry). Do NOT push to a `redoable` stack (retired).

- [ ] **Step 3: Rewrite `redo` symmetric.** `topUnitToRedo(h.log)` → the most-recently-undone unit + its
  undo entry. Re-apply by inverting the undo entry one level up (`invert(undoEntry.tx, undoEntry.base, alloc)`
  — same code path as today's redo), reconciled the same way; append a `redo`-kind entry with `targetUnit`.
  If `topUnitToRedo` is null, no-op.

- [ ] **Step 4: `commit` clears redo eligibility (pin 2).** A fresh edit means the net-undone units are no
  longer at the redo frontier. In the log-derived model, `commit` need not touch `redoable` (retired) — but
  it must ensure `topUnitToRedo` returns null after a fresh edit *when the intent is "fresh edit clears
  redo"*. Realize this by: `commit` records the new edit; `topUnitToRedo` only returns a unit if NO edit
  entry exists after that unit's undo entry (a fresh edit after an undo makes the undone unit un-redoable).
  Encode this rule in `topUnitToRedo` (Task 1) — verify with a test: undo, commit a fresh edit, redo → no-op.

- [ ] **Step 5: Preserve single-level + all existing behavior.** Run the FULL `history.test.ts` — the
  existing single-level, round-trip, group-undo, barrier, redo-after-remote, no-resurrection tests MUST stay
  green (k=1 is a special case of the walk). Fix any that assumed the toggle (there should be none — they
  were round-trips, which the walk also satisfies; but the redo-after-remote / group tests must still pass).
  `pnpm -s test packages/model` + `pnpm -s typecheck` clean.

- [ ] **Step 6: Commit.** `git add packages/model/src/history.ts packages/model/src/history.test.ts && git commit -m "feat(model): multi-level undo/redo walk via net-derived frontier; reconcile over currently-live subsequent edits"`

---

## Task 3: The walk property family (pin 1) — the acceptance oracle

**Files:** `packages/fuzz/src/undo-walk.test.ts` (new); helpers in `packages/fuzz/src/properties.ts` if shared.

- [ ] **Step 1: The walk properties.** In `@zettel/fuzz`, over a base doc + a random sequence of local edit
  units interleaved with remote-agent edits:
  - **`undo^k ≡ composed inverse of last k units`:** apply k local units (record the doc BEFORE each);
    `undo` k times; assert `materialize`/`stableStringify(project(doc))` equals the doc *before the first of
    the k units* — i.e. all k reverted, NOT a toggle. (Remote edits between units stay applied.)
  - **`redo^j lands at k−j`:** after `undo^k`, `redo^j` → equals the doc after the first `k−j` local units
    (with remotes).
  - **Monotonic progress:** the sequence `[doc, undo(doc), undo^2(doc), …]` is strictly walking back — each
    successive undo's materialize differs from the previous in the walk-back direction until the frontier is
    empty (then a no-op). THE war-story's blind spot: a multi-step monotonic assertion, not a round-trip.
  - **Interleaved remote (undo-in-company):** remote edits between local units survive the walk; only local
    units are reverted.
  - **Coalesced-group + barrier + eviction:** some units are multi-entry bursts; a barrier unit stops the
    walk; undoing past a partly-evicted history is a bounded no-op (never throws).

- [ ] **Step 2: Run FOREGROUND** (`pnpm -s test packages/fuzz/src/undo-walk.test.ts`), high numRuns.
  - **If GREEN:** the reconcile (Task 2) is confirmed convergent — record the pass, proceed.
  - **If a divergence:** this is the deliverable. Shrink the counterexample; add it as a deterministic
    regression; append a `docs/war-stories.md` entry; and REPORT to the controller — Task 2's reconcile
    needs refinement (e.g. raw id-based delivery per the delivery-order Bucket-2 result, or a documented
    residual). Do NOT weaken the property to make it pass.

- [ ] **Step 3: Non-vacuity.** Confirm the `undo^k` property genuinely FAILS against the OLD toggle engine
  (temporarily, a throwaway) — proving it catches toggle-vs-walk (the war-story's point). Record the RED;
  restore.

- [ ] **Step 4: Commit.** `git add packages/fuzz/src/undo-walk.test.ts docs/war-stories.md && git commit -m "test(fuzz): undo/redo WALK property family (undo^k = composed inverse, redo^j, monotonic, interleaved remote)"`

---

## Task 4: ADR 012 update + un-skip the M3.1b RED

**Files:** Modify `docs/decisions/012-undo-barriers-and-delivery-order.md`; modify
`packages/view-dom/src/mount.undo.test.ts`.

- [ ] **Step 1: ADR 012.** Mark the single-level-undo limitation **RESOLVED**; document the multi-level design
  (skip-undone, log-derived frontier; `topUnitToUndo` net-derivation) and the **redo-branch semantics**: a
  fresh edit clears redo eligibility (`topUnitToRedo` returns null once an edit follows the undo), but the
  undone entries stay in the append-only log — unreachable but remembered, no truncation, CRDT-consistent.

- [ ] **Step 2: Un-skip the M3.1b RED.** In `mount.undo.test.ts:350`, change `test.skip(...)` →
  `test(...)` for `[FOLLOW-UP: undo-engine multi-level]` (two bursts → undo twice → both gone; redo twice →
  both back). It should now PASS through the view (the view calls `undo`/`redo` per gesture; the engine now
  walks). **Supersede the v1-toggle characterization (`:380`)** — it asserted the OLD toggle behavior (now
  false). Replace it with the walk assertion (consecutive undos walk back), or delete it as superseded by the
  un-skipped RED + the fuzz property. Update the comments referencing "single-level (accepted v1 scope)".

- [ ] **Step 3: Green + commit.** `pnpm -s test packages/view-dom/src/mount.undo.test.ts` (the un-skipped RED
  passes, no skips left for it) + `pnpm -s test` full suite + `pnpm -s typecheck` clean.
```bash
git add docs/decisions/012-undo-barriers-and-delivery-order.md packages/view-dom/src/mount.undo.test.ts && git commit -m "docs(adr): 012 multi-level undo RESOLVED + redo-branch semantics; un-skip M3.1b RED (view multi-level undo now walks)"
```

---

## Task 5: Verdict

**Files:** Create `docs/undo-multilevel-verdict.md` (template: `docs/m3.1b-range-selection-verdict.md`).

- [ ] **Step 1: Numbers.** The walk property results (undo^k ≡ inverse, redo^j, monotonic, interleaved
  remote — numRuns, pass); the non-vacuity RED (property fails on toggle); the un-skipped M3.1b RED now
  green; single-level preserved; any reconcile divergence captured (or clean).
- [ ] **Step 2: Write the verdict.** Headline: undo/redo now WALK (multi-level), via a skip-undone
  log-derived frontier; the property family upgraded from round-trip to the walk (the war-story's blind
  spot closed). State: the reconcile-for-non-tail was validated by the fuzz (not assumed) — report whether
  it held clean or a residual was captured (with cause). Note: single-level preserved; redo-branch semantics
  (log remembers, unreachable). Deferrals: selective (non-contiguous) undo (on this log-derived
  bookkeeping); cross-agent undo; revive incrementality (store slice).
- [ ] **Step 3: Commit.** `git add docs/undo-multilevel-verdict.md && git commit -m "docs: undo-multilevel verdict — undo/redo walk (skip-undone), walk property family, reconcile fuzz-validated"`

---

## Self-Review notes

- **Spec coverage:** §A unit ids + §B frontier → Task 1; §C walk + §D reconcile → Task 2; §E property family
  → Task 3; §F redo-branch → Task 2 (commit rule) + Task 4 (ADR); §G downstream (un-skip RED) → Task 4;
  verdict → Task 5.
- **Placeholder scan:** Task 1's `topUnitToUndo`/`topUnitToRedo` carry the net-derivation contract + code
  sketch; the reviewer verifies the net-derivation + barrier/eviction handling. Task 2's reconcile is
  concrete (rebase over live-after-edits) and validated by Task 3 — not a placeholder.
- **Type consistency:** `HistoryEntry.unitId`/`targetUnit`, `EntryKind` gains `"redo"`, `History.nextUnit`;
  `topUnitToUndo`/`topUnitToRedo` consumed by `undo`/`redo`; public `undo`/`redo`/`commit` signatures
  unchanged. The property family asserts `undo^k ≡ composed inverse` via materialize/project.
- **Measured-not-assumed (Global Constraint):** the reviewer must confirm Task 3's property is the acceptance
  oracle and any divergence was captured (regression + war-story), not suppressed.
