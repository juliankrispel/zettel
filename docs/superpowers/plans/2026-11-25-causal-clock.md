# Causal Clock Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every last-writer-wins register in Zettel is decided by a Lamport clock first and
the writer's name only on an exact tie, so any peer that has seen a value can overwrite it.

**Architecture:** The clock arrives on the transaction (`TxMeta.clock`). `apply` attaches it
to the op id each register already stores, turning that id into a `Stamp`. Every site that
picks a winner compares stamps with one function. The two engines in `@zettel/editor-core`
are the only code that chooses a clock.

**Tech Stack:** TypeScript (strict, `exactOptionalPropertyTypes`), pnpm workspaces, Vitest,
fast-check.

**Spec:** `docs/superpowers/specs/2026-11-25-causal-clock-design.md`

## Global Constraints

- `@zettel/model` uses no DOM or Node API and never chooses a clock; it only reads
  `tx.meta.clock`.
- A missing clock reads as `0`. A stamp's `clock` key is ABSENT when the clock is `0`
  (never `clock: 0`, never `clock: undefined`), so clockless documents serialize to the
  bytes they do today.
- Identity ignores the clock: `pidEquals` and `serializePositionId` are unchanged.
- `pidCompare` stays wherever it only sorts: `serialize.ts` mark-log order, table row
  ordering and `resolveMerges` in `island-table`, `rebase.ts`, `retirerMap` in `marks.ts`.
- Before each commit: `node scripts/typecheck-all.mjs` prints `typecheck-all: clean`, and
  `node scripts/with-fresh-tmpdir.mjs npx vitest run` has no failures.
- Stage files by explicit path. One commit per task.

## Review Focus

1. **Two peers pick the same clock.** Both saw clock 5 and both write at 6. Expected: the
   result is the same on every replica and decided by name, exactly as today. (Task 2 test.)
2. **A document built before this change is opened and edited.** Its stamps have no clock.
   Expected: it reads identically, and the first new write beats any old stamp regardless
   of names. (Task 2 and Task 5 tests.)
3. **Undo of an edit a higher-named peer has since touched.** Expected: the undo takes
   effect, because it is the later write. (Task 6 test.)
4. **A stamp hidden inside an island inside a slot.** Expected: `highClock` still sees it, so
   the next local write is not minted below it. (Task 5 test.)
5. **A third-party island that ignores the clock argument.** Expected: it still converges
   (it falls back to name order among its own writes) and nothing else breaks. (Task 4
   test with `@zettel/test-islands`.)

---

### Task 1: Stamp primitives

**Files:**
- Modify: `packages/model/src/ids.ts`
- Test: `packages/model/src/stamp.test.ts` (create)

**Interfaces:**
- Produces, exported from `@zettel/model`:
  - `type Stamp = PositionId & { readonly clock?: number }`
  - `clockOf(s: Stamp | undefined): number` — `0` when absent
  - `withClock<T extends PositionId>(id: T, clock: number | undefined): T & Stamp` — returns
    `id` itself when `clock` is `0`/`undefined`; otherwise a copy with `clock` set
  - `stampCompare(a: Stamp, b: Stamp): number` — `clockOf(a) - clockOf(b)`, then `pidCompare`
  - `stampEquals(a: Stamp | undefined, b: Stamp | undefined): boolean` — both absent, or
    `pidEquals` and equal `clockOf`

- [ ] **Step 1: Write the failing tests**

```ts
test("a higher clock beats a higher name", () => {
  expect(stampCompare(withClock(pid("a", 1), 2), withClock(pid("z", 9), 1))).toBeGreaterThan(0);
});
test("equal clocks fall back to pidCompare", () => {
  expect(stampCompare(withClock(pid("a", 1), 3), withClock(pid("z", 1), 3))).toBe(pidCompare(pid("a", 1), pid("z", 1)));
});
test("a missing clock is clock zero", () => {
  expect(stampCompare(pid("z", 9), withClock(pid("a", 1), 1))).toBeLessThan(0);
  expect(stampCompare(pid("a", 1), pid("z", 1))).toBe(pidCompare(pid("a", 1), pid("z", 1)));
});
test("withClock leaves the id untouched at clock zero", () => {
  const id = pid("a", 1);
  expect(withClock(id, 0)).toBe(id);
  expect(withClock(id, undefined)).toBe(id);
  expect("clock" in withClock(id, 0)).toBe(false);
});
test("identity ignores the clock", () => {
  expect(pidEquals(withClock(pid("a", 1), 7), pid("a", 1))).toBe(true);
  expect(serializePositionId(withClock(pid("a", 1), 7))).toBe(serializePositionId(pid("a", 1)));
  expect(stampEquals(withClock(pid("a", 1), 7), pid("a", 1))).toBe(false);
});
```

- [ ] **Step 2: Run and confirm they fail** — `npx vitest run packages/model/src/stamp.test.ts`; expected: the imports do not resolve.
- [ ] **Step 3: Implement the five exports in `ids.ts`.**
- [ ] **Step 4: Run the test file; expected: 5 passed.**
- [ ] **Step 5: Commit** — `git add packages/model/src/ids.ts packages/model/src/stamp.test.ts && git commit -m "model: Stamp and stampCompare"`

---

### Task 2: Text liveness decided by stamp

**Files:**
- Modify: `packages/model/src/transaction.ts` (`TxMeta`, `apply`)
- Modify: `packages/model/src/ops.ts` (`applyOp`, `applyOpUncached`, `spliceRunsWith`, `livenessEq`, `Atom`)
- Modify: `packages/model/src/runs.ts` (`livenessId?: Stamp` on all three run kinds)
- Modify: `packages/model/src/sumtree.ts` (run-equality check near line 154)
- Modify: `packages/model/src/reading-index.ts` (`setLiveness`, `applySpliceOp`, `foldTxn`, `MarkerRunFacts.livenessId`)
- Test: `packages/model/src/liveness-clock.test.ts` (create)

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `TxMeta` gains `readonly clock?: number`
  - `applyOp(doc: Doc, op: Op, onSkip?: SkipSink, clock?: number): Doc`. `apply` passes
    `t.meta.clock`. The slot-recursion call inside `applyOpUncached` forwards `clock`.
  - For a splice, `applyOp` passes `withClock(op.livenessId, clock)` as the `livenessId`
    argument of `RunStore.applySplice`. **`RunStore.applySplice`'s signature does not
    change**; the stamp travels in the existing parameter, so both backends and the
    sum-tree fast paths carry it with no edits of their own.
  - `spliceRunsWith` takes the register only when
    `current === undefined || stampCompare(opLivenessId, current) > 0`.
  - `livenessEq` becomes `stampEquals`. The sum-tree run-equality check uses it too.
  - In `reading-index.ts`, `foldTxn` stamps with `txn.meta.clock` before calling
    `setLiveness`, and `setLiveness` uses `stampCompare`.

- [ ] **Step 1: Write the failing tests.** Helper: `del(agent, counter, clock)` builds a
  transaction with `meta: { origin: "t", agent, clock }` whose single splice deletes one
  position `P` with `livenessId: pid(agent, counter)`; `rev(...)` likewise revives it.
  Run every test against both `arrayStore` and `sumTree`.

```ts
test("a lower-named peer with a later clock deletes over a higher-named stamp", () => {
  const d = apply(apply(base, rev("z", 1, 1)), del("a", 1, 2));
  expect(isDeleted(d, P)).toBe(true);
});
test("the result does not depend on arrival order", () => {
  const ab = apply(apply(base, rev("z", 1, 1)), del("a", 1, 2));
  const ba = apply(apply(base, del("a", 1, 2)), rev("z", 1, 1));
  expect(serialize(ab)).toBe(serialize(ba));
});
test("equal clocks are settled by name, as before", () => {
  const d = apply(apply(base, del("a", 1, 6)), rev("z", 1, 6));
  expect(isDeleted(d, P)).toBe(false);
});
test("a clockless stamp loses to any clocked write, whatever the names", () => {
  const d = apply(apply(base, rev("z", 1, undefined)), del("a", 1, 1));
  expect(isDeleted(d, P)).toBe(true);
});
test("clockless transactions behave exactly as before", () => {
  const d = apply(apply(base, del("a", 1, undefined)), rev("z", 1, undefined));
  expect(isDeleted(d, P)).toBe(false);
  expect(serialize(d)).not.toContain('"clock"');
});
test("a position inside an island slot follows the same rule", () => { /* same as test 1 with op.path set */ });
test("the incremental reading index agrees with a fresh recompute", () => {
  /* marker position: fold rev(z,1,1) then del(a,1,2) with foldTxn; compare to recomputeIndex(doc) */
});
```

- [ ] **Step 2: Run and confirm tests 1, 2, 4, 6, 7 fail** (name order still decides).
- [ ] **Step 3: Implement the Interfaces block above.**
- [ ] **Step 4: Run the new file plus `npx vitest run packages/model packages/fuzz`; expected: no failures.**
- [ ] **Step 5: Commit** — `model: text liveness is decided by clock, then name`

---

### Task 3: Marks decided by stamp

**Files:**
- Modify: `packages/model/src/marks.ts` (`MarkOpId` becomes `Stamp`; `attributesAt` fold near line 111)
- Modify: `packages/model/src/ops.ts` (the `op.op === "mark"` branch)
- Modify: `packages/model/src/attribution.ts` (winner picks near lines 50 and 109)
- Modify: `packages/model/src/reading-index.ts` (`winner`, `applyMarkOp`, `Claim.opId`)
- Modify: `packages/projection/src/mark-index.ts` (winner picks near lines 45 and 192)
- Modify: `packages/editor/src/editor.ts` (winner pick near line 230)
- Test: `packages/model/src/marks-clock.test.ts` (create), `packages/projection/src/mark-index-clock.test.ts` (create)

**Interfaces:**
- Consumes: Tasks 1–2 (`applyOp`'s `clock` parameter).
- Produces: the mark branch of `applyOp` appends
  `{ ...op.markOp, id: withClock(op.markOp.id, clock) }`. Every winner pick listed above
  uses `stampCompare(op.id, cur.id) > 0`. `foldTxn` attaches the transaction clock to a
  mark op's id before `applyMarkOp`. `retirerMap` and `serialize.ts` keep `pidCompare`.

- [ ] **Step 1: Write the failing tests.** Two competing adds of type `bold` over the same
  range, values `"low"` (agent `a`) and `"high"` (agent `z`).

```ts
test("the later clock wins a mark, whatever the names", () => {
  const d = apply(apply(base, add("z", 1, 1, "high")), add("a", 1, 2, "low"));
  expect(attributesAt(d, 1)["bold"]).toBe("low");
});
test("order of arrival does not change the winner", () => { /* both orders, attributesAt equal */ });
test("equal clocks fall back to name", () => { /* clock 4 both: "high" wins */ });
test("attribution names the clock winner", () => { /* markAuthorOf-style fold returns agent "a" */ });
test("the reading index picks the clock winner for blockType", () => { /* effective block type via foldTxn === via recomputeIndex */ });
test("retirement by name still retires regardless of clock", () => {
  /* add at clock 9 by z; remove{target} at clock 1 by a; attribute absent */
});
```

In `mark-index-clock.test.ts`: the projection's per-offset attributes and its incremental
path both report `"low"` for the first case.

- [ ] **Step 2: Run and confirm the winner tests fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npx vitest run packages/model packages/projection packages/editor packages/fuzz`; expected: no failures.**
- [ ] **Step 5: Commit** — `marks: winner is decided by clock, then name`

---

### Task 4: Island properties decided by stamp

**Files:**
- Modify: `packages/model/src/island-registry.ts` (`IslandModelFacet.applyChange`)
- Modify: `packages/model/src/ops.ts` (the `op.op === "island"` branch)
- Modify: `packages/island-table/src/index.ts` (`writeLiveness` near line 117 and its callers)
- Modify: `packages/island-figure/src/index.ts` (width register near line 254)
- Modify: `packages/island-comment/src/index.ts` (registers near lines 126, 140, 145)
- Test: add cases to `packages/island-table/src/*.test.ts`, `packages/island-figure/src/width.test.ts`, `packages/island-comment/src/index.test.ts`; create `packages/model/src/island-clock.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: `applyChange: (island: IslandRun, change: unknown, clock: number) => IslandRun`.
  `applyOp` passes `clock ?? 0`. Each island stores `withClock(changeId, clock)` wherever
  it stores a register's op id today, and compares with `stampCompare`. Each island's
  `idsInProps` already returns those stored ids; confirm it returns the stamped objects
  unchanged (Task 5 reads their clocks).

- [ ] **Step 1: Write the failing tests**, one per register: table row liveness, table
  column liveness, table merge liveness, figure width, comment resolved, comment proposal
  decision, comment reaction. Each: agent `z` writes at clock 1, agent `a` writes the
  opposite value at clock 2, in both arrival orders; assert `a`'s value stands and both
  orders serialize identically. In `island-clock.test.ts`: an island from
  `@zettel/test-islands` whose `applyChange` ignores the third argument still converges in
  both orders (Review Focus 5).
- [ ] **Step 2: Run and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npx vitest run packages/model packages/island-table packages/island-figure packages/island-comment packages/fuzz`; expected: no failures.**
- [ ] **Step 5: Commit** — `islands: property registers are decided by clock, then name`

---

### Task 5: `highClock`

**Files:**
- Create: `packages/model/src/high-clock.ts`
- Modify: `packages/model/src/index.ts` (export), `packages/model/src/transaction.ts` (`apply` carries the memo)
- Test: `packages/model/src/high-clock.test.ts` (create)

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces: `highClock(doc: Doc): number` — the maximum `clockOf` over every run's
  `livenessId`, every mark op's `id`, every id returned by a registered island's
  `idsInProps`, recursively through every slot of every placed and unplaced island. `0` for
  a clockless document. Memoized in a `WeakMap<Doc, number>`. After `apply(doc, t)`, if
  `doc`'s value was already memoized, the result's value is set to
  `max(memo, t.meta.clock ?? 0)` without a walk.

- [ ] **Step 1: Write the failing tests**

```ts
test("a clockless document is zero", () => { expect(highClock(base)).toBe(0); });
test("it sees a liveness stamp", () => { expect(highClock(apply(base, del("a", 1, 4)))).toBe(4); });
test("it sees a mark stamp", () => { /* add at clock 7 -> 7 */ });
test("it sees a stamp in island props inside a slot inside an island", () => { /* nested figure width at clock 9 -> 9 */ });
test("it survives a serialize round-trip", () => {
  expect(highClock(deserialize(serialize(apply(base, del("a", 1, 4)))))).toBe(4);
});
test("apply carries it forward without walking", () => {
  /* spy on store.runs(): highClock(d0); d1 = apply(d0, tx@5); highClock(d1) === 5 with zero further runs() calls */
});
```

- [ ] **Step 2: Run and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the file and `npx vitest run packages/model`; expected: no failures.**
- [ ] **Step 5: Commit** — `model: highClock, the document's high-water mark`

---

### Task 6: Undo and redo take a clock

**Files:**
- Modify: `packages/model/src/history.ts` (`undo`, `redo`)
- Modify: `packages/model/src/transaction.ts` (`invertWith`'s internal trial applies)
- Modify: every caller of `undo`/`redo` in `packages/*/src` (the two engines are rewired in Task 7; here pass `highClock(doc) + 1` so the suite stays green)
- Test: `packages/model/src/history-clock.test.ts` (create)

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces:
  - `undo(h: History, doc: Doc, alloc: Allocator, clock: number): { doc; history }`
  - `redo(h: History, doc: Doc, alloc: Allocator, clock: number): { doc; history }`
  - The transaction each produces has `meta.clock === clock` and is what the history entry
    stores.
  - Inside `invertWith`, every trial application of `t`'s ops uses `t.meta.clock`, so the
    "what did this transaction actually win" comparison sees the real outcome.

- [ ] **Step 1: Write the failing tests**

```ts
test("an undo carries the clock it was given", () => {
  const r = undo(h, d, alloc, 9);
  expect(lastEntry(r.history).tx.meta.clock).toBe(9);
});
test("undo of an edit a higher-named peer has since stamped takes effect", () => {
  /* a deletes P at clock 1 (committed to a's history); z revives then re-deletes P at clocks 2,3;
     a undoes at clock 4 -> P is live */
});
test("undoing a mark that won only by clock removes it", () => {
  /* z adds bold at clock 1; a adds bold="low" at clock 2 (a's history); undo at clock 3 -> bold is z's value */
});
test("redo carries its clock and wins", () => { /* redo at clock 5 restores a's value */ });
```

- [ ] **Step 2: Run and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npx vitest run packages/model packages/editor-core packages/fuzz`; expected: no failures.**
- [ ] **Step 5: Commit** — `model: undo and redo are stamped with a fresh clock`

---

### Task 7: The engines choose the clock

**Files:**
- Modify: `packages/editor-core/src/txn-loop.ts` (`commit`, the undo/redo path near line 408, `TxnLoop` interface)
- Modify: `packages/editor-core/src/store.ts` (`commit`, `undo`, `redo`)
- Modify: `packages/view-dom/src/mount.ts` and `packages/view-dom/src/input.ts` (trial applies)
- Test: `packages/editor-core/src/txn-loop.clock.test.ts`, `packages/editor-core/src/store.clock.test.ts` (create)

**Interfaces:**
- Consumes: Tasks 1–6.
- Produces:
  - `TxnLoop` gains `nextClock(): number` — `highClock(currentDoc) + 1`.
  - `txn-loop` `commit(txn, origin)` replaces `txn.meta` with `{ ...txn.meta, clock: nextClock() }`
    before applying; commit listeners receive the stamped transaction. Undo and redo pass
    `nextClock()` to the model. `applyExternal` and `setDoc` need no clock code: the mark is
    read from the document.
  - `store` `commit(seq, build)`, `undo(seq)`, `redo(seq)` keep their signatures and write
    `meta.clock = seq`. Each throws
    `Error("store: seq <seq> does not exceed the document's clock <high>")` when
    `highClock(doc) > 0 && seq <= highClock(doc)`. A peer's transaction is logged and
    replayed with the `meta` it arrived with.
  - In `view-dom`, every trial application of a not-yet-committed transaction stamps it
    with the loop's `nextClock()` first.

- [ ] **Step 1: Write the failing tests**

```ts
// txn-loop
test("each local commit is stamped one past the document's clock", () => { /* 1, then 2 */ });
test("after applyExternal at clock 10 the next local commit is 11", () => {});
test("after setDoc to a document whose highClock is 20 the next local commit is 21", () => {});
test("a local delete lands over a higher-named peer's stamp received earlier", () => {});
test("undo is stamped past everything applied since the edit", () => {});
// store
test("commit(seq) writes seq as the transaction's clock", () => {});
test("commit refuses a seq that does not exceed the document's clock", () => {
  expect(() => store.commit(3, build)).toThrow("store: seq 3 does not exceed the document's clock 3");
});
test("a seq of 0 on a clockless document is accepted and stays clockless", () => {});
test("a peer transaction with no clock is replayed at clock zero even with a seq", () => {});
test("two replicas given the same transactions in different arrival order serialize identically", () => {});
```

- [ ] **Step 2: Run and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npx vitest run packages/editor-core packages/view-dom packages/editor`; expected: no failures.**
- [ ] **Step 5: Commit** — `editor-core: the engines stamp every local transaction`

---

### Task 8: Fuzz property and whole-suite check

**Files:**
- Modify: `packages/fuzz/src/properties.ts`, `packages/fuzz/src/arbitraries.ts`
- Test: `packages/fuzz/src/clock-reachability.test.ts` (create)

**Interfaces:**
- Consumes: Tasks 1–7.
- Produces: `clockReachability` in `properties.ts`.

- [ ] **Step 1: Write the property.** Generate a base document, 2–4 agents with arbitrary
  names, and a sequence of clocked delete/revive/mark/island-prop transactions over shared
  targets with strictly increasing clocks assigned in causal order. Then the agent whose
  name sorts LOWEST issues one more write to each target at `max clock + 1`. Assert, for
  every permutation of delivery order fast-check draws: (a) all replicas serialize
  identically, and (b) the lowest-named agent's final value stands on every target.
  Also extend the existing convergence generators so transactions carry arbitrary clocks
  (including equal clocks and absent clocks) and confirm `convergence`,
  `reviveRegisterConvergence` and the serialize round-trip still hold.
- [ ] **Step 2: Prove the property can fail.** Temporarily change `stampCompare` to ignore
  the clock; expected: `clockReachability` fails with a counterexample. Restore it.
- [ ] **Step 3: Run the whole suite and the typecheck**

Run: `node scripts/typecheck-all.mjs && node scripts/with-fresh-tmpdir.mjs npx vitest run`
Expected: `typecheck-all: clean`; no failed tests.

- [ ] **Step 4: Run the exhaustive fuzz once** — `pnpm fuzz:exhaustive`; expected: no failures.
- [ ] **Step 5: Commit** — `fuzz: any peer that has seen a value can overwrite it`
