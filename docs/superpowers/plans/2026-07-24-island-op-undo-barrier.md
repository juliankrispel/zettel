# Island-op undo-barrier lift — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use
> checkbox (`- [ ]`) syntax.

**Goal:** Lift the `island`-op undo barrier by converging table axes/merges on an LWW liveness register and
adding a general `invertChange` facet — proven by two island types (table + comment).

**Architecture:** `@zettel/island-table` gains per-id liveness registers (remove/revive symmetric);
`IslandModelFacet.invertChange` dispatches through one path in `invert`; the barrier lifts when the facet
can invert. Zero core convergence change. Governed by ADR 016.

**Tech Stack:** TypeScript, `@zettel/model`, `@zettel/island-table`, `@zettel/island-comment`, `@zettel/fuzz`, vitest.

## Global Constraints

- **This worktree's commands are the direct binaries** — `./node_modules/.bin/vitest run <path>` and
  `./node_modules/.bin/tsc -b`. Do NOT use `pnpm -w exec` (it trips on `main`'s stale lockfile, a
  collab-proto-merge artifact — not ours to fix here).
- **`livenessId` REQUIRED on remove construction** (ADR 016) — `removeRow`/`removeColumn`/`unmergeCells`
  take a livenessId; id-less remove is a construction error.
- **Legacy `deletedRows: [...]` reads as dead-at-−∞** — old-shape docs load, project identically,
  round-trip.
- **LWW by `pidCompare(livenessId)`** (ADR 012) — same-agent undo dominates; cross-agent ties by agent.
- **One `invert` dispatch path, NO per-island-type branch in core** — grep-gated.
- **Zero core convergence-semantics change** — all axis/merge changes in `@zettel/island-table`; core only
  gains the `invertChange` contract + the barrier-lift generalization.
- **Spans resolver logic + notes UNCHANGED** — readers consult the register; resolution is identical.

---

### Task 1: Axis/merge liveness registers (island-table convergence refactor)

**Files:**
- Modify: `packages/island-table/src/index.ts` (TableProps, applyTableChange, builders, liveIds readers, resolver reads)
- Test: `packages/island-table/src/liveness.test.ts` (new); update existing island-table tests whose `removeRow`/`unmergeCells` calls now need a livenessId
- Test (convergence): `packages/fuzz/src/table-liveness-convergence.test.ts` (new)

**Interfaces:**
- Consumes: `pidCompare`, `pidEquals`, `PositionId`.
- Produces: register-backed `TableProps`; `pidKey`, `isRowDead`/`isColDead`/`isMergeDead` readers; a
  liveness-write change (`setRowLiveness`/`setColLiveness`/`setMergeLiveness` with `{ id, deleted, livenessId }`);
  builders `removeRow(islandId, id, livenessId, path?)` (+ column/merge), `reviveRow(...)`, unchanged
  `addRow`/`mergeCells`.

- [ ] **Step 1: Write failing tests**

Register LWW + legacy + required-lid:
```ts
// removeRow writes a register entry; higher-livenessId wins (LWW); revive un-sets it; legacy
// deletedRows arrays read dead-at-−∞ (any real livenessId overrides).
test("removeRow then reviveRow (higher livenessId) makes the row live again", () => { /* apply setRowLiveness(id,true,lidA); then (id,false,lidB>lidA); liveRowIds includes id */ });
test("LWW: a lower-livenessId write loses to an existing higher one, regardless of order", () => { /* both orders converge */ });
test("legacy deletedRows array reads as dead-at-−∞; a real revive overrides it", () => { /* props with deletedRows:[id]; liveRowIds excludes id; after reviveRow(id,lid) includes it */ });
test("spans resolver output is unchanged: liveRowIds/resolveMerges read registers, same result as the old deleted-list on equivalent state", () => { /* build a register-state doc + the legacy-equivalent; resolveMerges identical */ });
```

- [ ] **Step 2: Run — verify fail.**

- [ ] **Step 3: Implement the register model**

Add to `TableProps` (keep legacy fields as read-only load-compat):
```ts
export interface LivenessEntry { readonly deleted: boolean; readonly livenessId: PositionId }
// New: per-id LWW liveness registers (keyed by pidKey). Legacy deletedRows/deletedCols/deletedMerges
// stay for load-compat (read as dead-at-−∞); new writes go here.
readonly rowLiveness?: Readonly<Record<string, LivenessEntry>>;
readonly colLiveness?: Readonly<Record<string, LivenessEntry>>;
readonly mergeLiveness?: Readonly<Record<string, LivenessEntry>>;
```
Helpers + LWW write + dead-at-−∞ read:
```ts
const pidKey = (id: PositionId): string => `${id.agent}:${id.counter}`;

// LWW register write: keep the entry whose livenessId wins pidCompare.
const writeLiveness = (reg: Readonly<Record<string, LivenessEntry>> | undefined, id: PositionId, deleted: boolean, livenessId: PositionId): Readonly<Record<string, LivenessEntry>> => {
  const k = pidKey(id); const cur = (reg ?? {})[k];
  if (cur && pidCompare(livenessId, cur.livenessId) <= 0) return reg ?? {}; // stale writer loses
  return { ...(reg ?? {}), [k]: { deleted, livenessId } };
};

// Dead iff the register says so; else fall back to the legacy list (dead-at-−∞).
const isDead = (id: PositionId, reg: Readonly<Record<string, LivenessEntry>> | undefined, legacy: readonly PositionId[] | undefined): boolean => {
  const e = (reg ?? {})[pidKey(id)];
  if (e) return e.deleted;
  return hasId(legacy, id);
};
```
`liveIds` becomes `all.filter((p) => !isDead(p, reg, legacy))`; `liveRowIds`/`liveColIds` pass
`p.rowLiveness`/`p.deletedRows` etc.; `resolveMerges`' `hasId(props.deletedMerges, merge.id)` becomes
`isDead(merge.id, props.mergeLiveness, props.deletedMerges)` (and live-row/col reads likewise). **Resolver
logic + notes otherwise untouched.**

`applyTableChange`: replace the `removeRow`/`removeColumn`/`unmergeCells` `addDead` branches with a single
liveness-write change per axis, and add the revive direction:
```ts
if (c.kind === "setRowLiveness")   return { ...island, props: { ...p, rowLiveness:   writeLiveness(p.rowLiveness,   c.id, c.deleted, c.livenessId) } };
if (c.kind === "setColLiveness")   return { ...island, props: { ...p, colLiveness:   writeLiveness(p.colLiveness,   c.id, c.deleted, c.livenessId) } };
if (c.kind === "setMergeLiveness") return { ...island, props: { ...p, mergeLiveness: writeLiveness(p.mergeLiveness, c.id, c.deleted, c.livenessId) } };
```
Change type + builders:
```ts
| { readonly kind: "setRowLiveness" | "setColLiveness" | "setMergeLiveness"; readonly id: PositionId; readonly deleted: boolean; readonly livenessId: PositionId }
// public sugar (livenessId REQUIRED on remove):
export const removeRow = (islandId, id, livenessId, path?) => change(islandId, { kind:"setRowLiveness", id, deleted:true,  livenessId }, path);
export const reviveRow = (islandId, id, livenessId, path?) => change(islandId, { kind:"setRowLiveness", id, deleted:false, livenessId }, path);
// removeColumn/reviveColumn -> setColLiveness; unmergeCells/reviveMerge -> setMergeLiveness (all take livenessId)
```
`addRow`/`addColumn`/`mergeCells` unchanged (id joins the grow-only set; alive by default).

- [ ] **Step 4: Update existing callers** — every `removeRow(islandId, id)` / `unmergeCells(islandId, id)`
  in island-table's own tests (and `@zettel/test-islands` re-exports if any) now passes a `livenessId`.

- [ ] **Step 5: Convergence gate** (`packages/fuzz/src/table-liveness-convergence.test.ts`) — concurrent
  `setRowLiveness`/`add`/`merge` writes from ≥2 agents, both delivery orders → identical `liveRowIds`/
  `resolveMerges` (register LWW converges). Re-run the **existing spans convergence fuzz + tiling
  invariant** — green, no assertion changes (pin 4).

- [ ] **Step 6: Run + `tsc -b`. Commit** — `feat(island-table): axis/merge LWW liveness registers (ADR 016)`

---

### Task 2: The general invert facet + barrier lift (model) + table invertChange

**Files:**
- Modify: `packages/model/src/island-registry.ts` (`IslandModelFacet.invertChange`)
- Modify: `packages/model/src/transaction.ts` (`opInvertible`/`invert` — island dispatch)
- Modify: `packages/island-table/src/index.ts` (implement `invertChange`)
- Test: `packages/model/src/island-invert.test.ts` (new)

**Interfaces:**
- Consumes: `getIslandModel`, `docAtPath`, `IslandRun`, `Allocator`, `pidCompare`.
- Produces: `invertChange(island, change, alloc) → change | null` on the facet; island ops invertible in `invert`.

- [ ] **Step 1: Failing tests** — a transaction with a single `removeRow` inverts (no longer a barrier); a
  `removeRow → invert → apply` round-trips the island's liveness to before; a redundant remove (already
  dead) inverts to a no-visible-change restore.

- [ ] **Step 2: Add the facet method + barrier lift**

`island-registry.ts`:
```ts
readonly invertChange?: (island: IslandRun, change: unknown, alloc: Allocator) => unknown | null;
```
`transaction.ts` — `opInvertible` and `invert` stop unconditionally barriering island ops. In `invert`'s
op loop, add the island branch (mirroring how `applyOp` reaches the island run — resolve via `islandId`/
`path`, fetch `getIslandModel(type)`):
```ts
// island op: invertible iff its model facet can invert the change against the PRE-op island state.
const islandBefore = /* the IslandRun at op.islandId within states[i] (via path) */;
const facet = getIslandModel(islandBefore.islandType);
const invChange = facet?.invertChange?.(islandBefore, (op as IslandChange).change, alloc) ?? null;
if (invChange === null) return { barrier: true }; // unregistered / non-invertible -> graceful barrier
inv.push({ op: "island", islandId: op.islandId, ...(path ? { path } : {}), change: invChange });
```
`opInvertible(op)` must correspondingly report island ops as invertible only when a facet+invertChange
exists (the barrier decision stays consistent between the `commit` probe and `invert`). Keep splice/mark
paths unchanged. **No per-island-type branch** — the dispatch is purely `getIslandModel(type).invertChange`.

- [ ] **Step 3: Implement table `invertChange`** (island-table) — base-diff style (restore before's
  value): for `setRowLiveness(id, deleted, lid)`, read the island's current effective liveness for `id`
  and emit `setRowLiveness(id, <before's deleted>, alloc.alloc(1)[0])`; for `addRow(id)`, emit
  `setRowLiveness(id, true, freshId)` (hide it); analogous for col/merge and `mergeCells → setMergeLiveness(id,true,freshId)`.
  The fresh livenessId dominates (allocator seeded past the agent's high-water, as History passes).

- [ ] **Step 4: Killer regression (pin 1)** — `removeRow → undo → removeRow` converges on every replica,
  both delivery orders (the atom-liveness counterexample at axis level). Via `History` and/or a fuzz
  differential.

- [ ] **Step 5: Grep-gate (pin 7)** — a test (or CI grep) asserting `transaction.ts` contains no island
  TYPE name (`"table"`, `"comment-thread"`, etc.) — the dispatch is type-agnostic.

- [ ] **Step 6: Run + `tsc -b`. Commit** — `feat(model): general invertChange facet + island-op barrier lift`

---

### Task 3: `island-comment` invertChange — the generality proof

**Files:**
- Modify: `packages/island-comment/src/index.ts` (implement `invertChange`)
- Test: `packages/island-comment/src/invert.test.ts` (new)

- [ ] **Step 1: Failing test** — `setResolved(true)` then undo restores the prior `resolved` value (via the
  same `invert` path); redo re-resolves. Assert the inverse is produced by `invertChange` (the facet), and
  that a `comment-thread` island op is no longer a barrier.

- [ ] **Step 2: Implement** — `invertChange(island, change, alloc)` for `setResolved(v)`: emit
  `setResolved(<island's current resolved value>, freshId)` — restore the prior LWW value with a fresh
  dominating id (base-diff). Routes through the identical `invert` dispatch as table (no core change).

- [ ] **Step 3: General-facet gate** — the SAME `invert(tx(setResolved(...)), before)` produces a working
  inverse with zero table involvement; combined with Task 2's grep-gate, proves the facet is general.

- [ ] **Step 4: Run + `tsc -b`. Commit** — `feat(island-comment): invertChange for the resolved register (general facet proof)`

---

### Task 4: Cross-cutting group-undo gates (composite, interleaved, rebase)

**Files:**
- Test: `packages/fuzz/src/island-undo-walk.test.ts` (new); `packages/model/src/history.island.test.ts` (new)

- [ ] **Step 1: Composite group-undo (pin 8)** — one transaction batch containing a table structural
  **remove** AND a comment **setResolved**; `invert` produces a single inverse tx that restores BOTH; undo
  → both reverted, redo → both reapplied. The two register families through one engine.

- [ ] **Step 2: Interleaved group-undo (pin 9)** — an undo-walk (via `History`) with island ops
  interleaved with text/mark ops in the same and adjacent transactions; each undo/redo step exact.

- [ ] **Step 3: Rebase / delivery-order for register writes (pin 10)** — concurrent register writes
  (remove/revive/add across agents) reconcile under both orders (the reconcile-over-live rules at axis
  level); a differential asserting convergence.

- [ ] **Step 4: Full suites** — `./node_modules/.bin/vitest run packages/model packages/island-table packages/island-comment packages/fuzz` + `./node_modules/.bin/tsc -b` — all green.

- [ ] **Step 5: Commit** — `test(island-undo): composite + interleaved + rebase group-undo gates`

---

## After all tasks
- Final whole-branch review (superpowers:requesting-code-review, most capable) over `main..HEAD`.
- Verdict: `docs/island-op-undo-barrier-verdict.md` — confirm the register refactor (axes converging on
  the atom precedent), the general facet (two island types, no per-type core branch), the killer
  regression, legacy round-trip, spans-resolver-unchanged, the composite table+comment undo, and the
  **zero-core headline** (pin 5). Then superpowers:finishing-a-development-branch (merge from the worktree).
