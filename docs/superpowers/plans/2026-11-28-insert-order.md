# Insert Order Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two peers inserting at the same place converge through plain `apply`, each insert stays next to its anchor, and the replay store and `rebase` are removed.

**Architecture:** `applyOp` resolves an effective anchor before calling the unchanged store splice: it steps past atoms after the anchor whose id outranks the new content's first id (counter first, then peer). Allocators observe every peer's ids and `createTxnLoop` observes its starting doc, so a peer's ids outrank everything it has seen. With inserts order-independent, `rebase` and `editor-core/src/store.ts` have no job left.

**Tech Stack:** TypeScript, vitest, fast-check (in `packages/fuzz`).

**Spec:** `docs/superpowers/specs/2026-11-27-insert-order-design.md`

## Global Constraints

- Never run any `pnpm` command. Never push. Never `git add -A` or `git add .`; stage paths explicitly, and check `git diff --cached --stat` before committing.
- No scripted or bulk edits of source or tests (no sed, perl, python or heredoc rewrites). Use targeted edits.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- `@zettel/model` imports no other `@zettel/*` package.
- Verification commands: `node scripts/typecheck-all.mjs` (expect `typecheck-all: clean`) and `node scripts/with-fresh-tmpdir.mjs npx vitest run`. Baseline on `main`: `1975 passed | 6 skipped`.
- Source in `packages/editor-core/src` must not contain DOM identifiers, comments included. The word `document` in a comment fails `txn-loop.purity.test.ts`. Write "doc".
- Less code is better. Each task's report states code lines added and removed (comments excluded) in non-test source. New comments are short and say why, never history.
- A test that fails under the new rule is changed only after deciding which of these it is: (a) it used hand-written ids that do not outrank what their author saw: fix the ids, keep the assertion; (b) it pinned the old order of concurrent inserts: change the assertion to the new converged order; (c) it shows a real defect: stop and report. The report lists every changed test by name with its class.
- The ordering comparator is new. `pidCompare` keeps every current use.

## Review Focus

- **An insert at `doc-start` by a low-ranked id.** It must still converge in both orders; the test in Task 1 covers it.
- **A sibling run longer than one store leaf.** The step-over must cross leaves on the fast store (`sumTree`), not only on `arrayStore`. Task 1 has a test with a 3,000-atom sibling.
- **Typing cost.** Appending must look at no atoms after the anchor and mid-text typing at one. Task 1 pins this with a counter test if a counting seam exists; otherwise the existing scaling gates must stay green.
- **Content whose ids do not ascend.** Refused and reported, not applied in part. Task 1.
- **A peer that starts on a doc written by others.** Its first insert must outrank the doc's ids. Task 1 (txn-loop seeding test).

## Measured before this plan

A throwaway trial of the rule (effective anchor in `applyOp`, `observe` for all peers, `createTxnLoop` seeding) was run against the suite: 48 of 1,981 tests failed, in 30 files. The list with first failure lines is at
`/private/tmp/claude-501/-Users-juliankrispel-projects-zettel/7058a50a-248a-4bfc-be64-75f5fd8c1cd5/scratchpad/trial-failures.txt`
and the trial diff at `trial.diff` beside it. The trial did not include the ascending-ids refusal or the new skip reports, so Task 1 may find more.

---

### Task 1: The ordering rule, ranked ids, and their fallout outside fuzz

**Files:**
- Modify: `packages/model/src/ids.ts`, `packages/model/src/ops.ts`, `packages/model/src/skip.ts`, `packages/model/src/index.ts`, `packages/editor-core/src/txn-loop.ts`
- Create: `packages/model/src/insert-order.test.ts`, `packages/editor-core/src/txn-loop.seed.test.ts`
- Modify: failing tests under `packages/model`, `packages/projection`, `packages/markdown`, `packages/view-dom`, `packages/editor-core` (not `store*.test.ts`, not `packages/fuzz`, not `rebase.test.ts`)

**Interfaces:**
- Produces: `export const rankCompare: (a: PositionId, b: PositionId) => number` in `ids.ts` (counter, then peer name), exported from the model index.
- Produces: `Allocator.observe(id)` raises the next counter above `id.counter` for an id of ANY peer.
- Produces: three new `SkipCode`s: `"insert-ids-not-ascending"`, `"anchor-absent"`, `"target-absent"`.
- Produces: `createTxnLoop` observes every id in `initialDoc` into its allocator (default or injected) before anything else.

- [ ] **Step 1: Write the failing tests in `packages/model/src/insert-order.test.ts`**

Each case builds a base doc and two (or three) transactions by different peers with ids that outrank the base, applies them in every order with plain `apply`, and asserts that `serialize` output is identical across orders and that the stated text results. Use both `arrayStore` and `sumTree` backends where the helper allows.

  - `two characters after the same anchor converge` : base `xy`, A and B after `x`; both orders equal.
  - `two block markers after the same anchor converge`
  - `a multi-character run and a single character converge and the run stays contiguous`
  - `two inserts at doc-start converge`
  - `two inserts after an anchor a third peer deleted converge` : all 6 orders.
  - `two inserts at the same anchor inside a slot converge`
  - `a later insert by a peer who saw the first lands next to the anchor` : peer B observes A's insert, then inserts after the same anchor; result has B's text directly after the anchor, for both peer-name orderings (A<B and B<A).
  - `an insert steps over a 3,000-atom concurrent sibling on sumTree` : both orders equal.
  - `content whose ids do not ascend is refused and reported` : doc unchanged, sink received `insert-ids-not-ascending`.
  - `an insert after an absent anchor is reported` : sink received `anchor-absent`, doc unchanged.
  - `a delete of an absent id is reported` : sink received `target-absent`.
  - `observe raises the counter for another peer's id` : `createAllocator("a", 0)`, observe `pid("b", 41)`, `alloc(1)` gives counter 42.

- [ ] **Step 2: Write the failing test in `packages/editor-core/src/txn-loop.seed.test.ts`**

  - `a loop started on a doc written by others mints above every id in it` : doc holds ids up to counter 50 by peer `m`, including ids inside an island slot and island props; `createTxnLoop(doc, { peer: "u" })` then a commit that inserts one character: its id counter is greater than 50.
  - `an injected allocator is seeded the same way`.
  - `two loops given the same two concurrent same-anchor inserts in different orders end identical` (compare `serialize`).

- [ ] **Step 3: Run both files, confirm they fail for the stated reasons**

Run: `node scripts/with-fresh-tmpdir.mjs npx vitest run packages/model/src/insert-order.test.ts packages/editor-core/src/txn-loop.seed.test.ts`

- [ ] **Step 4: Implement**

  - `ids.ts`: `rankCompare`; `observe` no longer returns early for another peer.
  - `ops.ts`, in the top-level splice branch of `applyOpUncached` (the path branch recurses into it, so slots are covered): if the op inserts content, (1) refuse with `insert-ids-not-ascending` unless every content atom's id outranks the previous one by `rankCompare`; (2) resolve the effective anchor by iterating `doc.store.runsFrom(after)` (or `runs()` for `doc-start`) from the atom after the anchor while `rankCompare(atomId, firstContentId) > 0`; (3) call `applySplice` with the effective anchor. Do not change `spliceRunsWith` or any store backend. Report `anchor-absent` when the anchor is not in the store and `target-absent` when a delete or revive id is not; use an id lookup the store already has, never a whole-doc walk on the typing path.
  - `txn-loop.ts`: after the allocator is chosen, observe every id of `initialDoc` (runs, island props, slots, mark op ids). For a text run observe only its last id.

- [ ] **Step 5: Run the two new files; expect pass. Run typecheck; expect clean.**

- [ ] **Step 6: Run the whole suite and work through every failure outside `packages/fuzz`, `store*.test.ts` and `rebase.test.ts`**, classifying each as (a), (b) or (c) per Global Constraints. `ids.test.ts` "observe is a no-op for a different peer" is class (b): it now asserts the counter rises. `fuzz/src/allocator-props-ids.test.ts` "a DIFFERENT peer at S does not exhaust this peer" is left for Task 2.

- [ ] **Step 7: Run the whole suite. Expected: the only failures are in `packages/fuzz`, `packages/editor-core/src/store*.test.ts` and `packages/model/src/rebase.test.ts`.** List them by name in the report.

- [ ] **Step 8: Commit** (explicit paths).

### Task 2: Fuzz properties through plain apply; history pinned

**Files:**
- Modify: `packages/fuzz/src/properties.ts`, `properties.test.ts`, `delivery-order.test.ts`, `collab-interleave.test.ts`, `serialize-convergence.test.ts`, `clock-reachability.test.ts`, `regressions/001-coincident-insert-tiebreak.test.ts`, `allocator-props-ids.test.ts`, `arbitraries.ts` (only where generated ids must outrank the base), and the two `*undo-regressions.test.ts` files if still failing.
- Create: `packages/fuzz/src/history-subset.test.ts`

**Interfaces:**
- Consumes: Task 1's rule; `rawDeliver` and the valid-order generation already in `packages/fuzz/src/delivery-order.ts`.
- Produces: convergence properties that compare plain `apply` over two different valid delivery orders. No property in `properties.ts` calls `rebase` after this task.

- [ ] **Step 1:** Change the test `regression: raw delivery diverges on two concurrent same-anchor inserts (coincident-insert minimal case)` to assert the two orders are EQUAL, and rename it `raw delivery converges on two concurrent same-anchor inserts`. Fix its hand-written ids so they outrank the base. Run it: expect pass.
- [ ] **Step 2:** Rewrite each property in `properties.ts` that compares `apply(apply(base, t1), rebase(t2, t1))` with its mirror so that it compares `apply(apply(base, t1), t2)` with `apply(apply(base, t2), t1)`. Keep each property's name and what it checks (convergence, mark convergence, nested, table, non-interleaving, byte-identical serialize). Where an arbitrary generates ids that do not outrank the base, fix the arbitrary.
- [ ] **Step 3:** `collab-interleave.test.ts` "PIN 2 redo-of-coincident-insert": assert raw delivery now converges across causal orders; drop the rebase half if it no longer says anything different.
- [ ] **Step 4:** `allocator-props-ids.test.ts` "a DIFFERENT peer at S does not exhaust this peer": the behaviour is reversed on purpose (spec, "The counter ceiling: an accepted limit"). Replace it with a test named `an id at the largest counter from any peer leaves every allocator with no ids left`.
- [ ] **Step 5:** Create `history-subset.test.ts` with one property, `any valid subset of transactions, applied in any valid order, gives one doc`: generate a multi-peer history, pick a subset closed under "arrived after what it names" using the existing delivery helper, apply it in two different valid orders, assert identical `serialize`.
- [ ] **Step 6:** Run `node scripts/with-fresh-tmpdir.mjs npx vitest run packages/fuzz`. Expected: all pass except tests that import `createStore` (`store-scaling.test.ts`, `order-free.test.ts`, and any other; list them).
- [ ] **Step 7:** Commit.

### Task 3: Remove the replay store and rebase

**Files:**
- Delete: `packages/editor-core/src/store.ts` and `store.test.ts`, `store.clock.test.ts`, `store.docat.test.ts`, `store.skips.test.ts`, `store.suffix-replay.test.ts`; `packages/model/src/rebase.ts`, `rebase.test.ts`; `packages/fuzz/src/store-scaling.test.ts`, `order-free.test.ts`.
- Modify: `packages/editor-core/src/index.ts`, `packages/model/src/index.ts`, `packages/model/src/history.ts` (`reconcileOverLive`), and every remaining reference found by searching for `createStore`, `rebase`, `reconcileOverLive` and `store.js` across `packages/` (source, tests, demos, comments): at plan time these included `model/src/transaction.ts`, `sumtree.ts`, `island-registry.ts`, `reading.ts`, `island-table/src/index.ts`, `fuzz/src/delivery-order.ts`, `playground.ts`, `view-dom/demo/table.ts`, `view-dom/src/setdoc-scaling.test.ts`, `editor-core/src/clock-ceiling.test.ts`, `txn-loop.schema.test.ts`, and fuzz `high-clock-registry` and `reading-fallback` tests.

**Interfaces:**
- Consumes: Tasks 1 and 2 (no property depends on `rebase`).
- Produces: no export named `createStore`, `rebase` or `reconcileOverLive` anywhere in `packages/*/src`.

- [ ] **Step 1:** For each reference, decide: a real use (rewrite it against `createTxnLoop` or plain `apply`, keeping what the test pins), or a mention in a comment (delete or reword the sentence). A test whose only subject was the store is deleted. `clock-ceiling.test.ts` keeps its txn-loop half.
- [ ] **Step 2:** Check whether `setDoc` on the txn loop and the mount has any caller left other than its own tests. If none, remove it and its tests (`mount.setdoc.test.ts`, `setdoc-scaling.test.ts`) and the `hints = null` branch that exists for it. If something still needs it, leave it and say what.
- [ ] **Step 3:** Delete the files. Run typecheck: expect clean.
- [ ] **Step 4:** Run the whole suite. Expected: zero failures. Report the totals and compare with the baseline `1975 passed | 6 skipped`, accounting for every removed and added test file.
- [ ] **Step 5:** Add a short "What was built" section to the end of `docs/superpowers/specs/2026-11-27-insert-order-design.md`: code lines added and removed in non-test source for the whole branch (from `git diff main --stat` plus a comment-stripped count), test lines removed, whether `setDoc` went, and anything the spec said that turned out different.
- [ ] **Step 6:** Commit.
