# Mount transaction seam — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use
> checkbox (`- [ ]`) syntax.

**Goal:** Add `dispatch` / `onCommit` / `applyExternal` to `MountHandle` (re-exposed on `Editor`) so the
collab prototype's `client-core` drops its parallel doc/commit loop and drives the real editor.

**Architecture:** Three capabilities layered on mount's existing commit → history → render → selection
loop; external txns bypass History but advance the clock; caret preserved across remote edits via an
anchor snapshot. Governed by ADR 017.

**Tech Stack:** TypeScript, `@zettel/view-dom`, `@zettel/editor`, `@zettel/model`, `tools/collab-proto`, vitest + jsdom.

## Global Constraints

- **Worktree commands are the direct binaries** — `./node_modules/.bin/vitest run <path>`,
  `./node_modules/.bin/tsc -b`. NOT `pnpm -w exec` (main's lockfile is stale).
- **External txns bypass History, never the clock** (ADR 017 pin 1) — `applyExternal` advances the shared
  allocator's high-water per agent past every integrated op id.
- **`onCommit` fires only on LOCAL commits** (edit/dispatch/undo/redo); `applyExternal` fires `subscribe`
  (repaint) but NOT `onCommit` (no echo).
- **Re-entrancy:** a listener-initiated `dispatch`/`applyExternal` is QUEUED to run after the current loop.
- **Causal ordering is the caller's contract** — the seam applies txns in the order given.
- **The headline is a deletion** — `client-core`'s loop dies; the verdict quotes lines deleted.

---

### Task 1: `dispatch` (commands in) + Editor re-expose + spans demo off the remount hack

**Files:** Modify `packages/view-dom/src/mount.ts` (MountHandle `dispatch`); `packages/editor/src/editor.ts` (Editor re-expose); `packages/view-dom/demo/spans.ts` (drive via dispatch); tests.

- [ ] **Step 1:** Failing test — `handle.dispatch(mergeCells(...))` merges (renders), is a single undo unit (`undo()` reverts), and places the caret sensibly. A structural + a text `dispatch` both work.
- [ ] **Step 2:** Implement `dispatch(op | readonly Op[]): void` — wrap ops in a `tx({origin:"user", agent, undoGroup})`, run the existing `commit` + `syncDom` + `writeSelection` + `pushUndo` tail (the same path gestures use); selection policy: preserve caret if still valid, else place in the op's neighborhood. Re-expose on `Editor`.
- [ ] **Step 3:** Rewrite the spans demo's merge/unmerge to `handle.dispatch(mergeCells(...))` / `dispatch(unmergeCells(..., livenessId))` — delete the `destroy()`+`mount(apply(...))` remount. Rebuild the bundle.
- [ ] **Step 4:** Run view-dom + editor suites + `tsc -b` green. Commit — `feat(view-dom): MountHandle.dispatch (commands in), Editor re-expose, spans demo off remount`.

---

### Task 2: `onCommit` (transactions out) + origin tagging + re-entrancy queue

**Files:** Modify `packages/view-dom/src/mount.ts`; `packages/editor/src/editor.ts`; tests.

- [ ] **Step 1:** Failing tests — `onCommit((txn, meta) => …)` fires with the exact committed txn + `meta.origin ∈ {edit,dispatch,undo,redo}` for each; does NOT fire for `applyExternal` (Task 4); an `onCommit` listener that synchronously calls `dispatch` has its commit run AFTER the current one (both land, in order, no recursion).
- [ ] **Step 2:** Implement `onCommit(listener): () => void`. Thread `origin` from each commit site (edit/dispatch/undo/redo) into a notify after the loop completes. **Re-entrancy queue:** a flag guards the loop; a listener-initiated commit is pushed to a microtask/queue drained after the current loop unwinds. Re-expose on `Editor`.
- [ ] **Step 3:** Run + `tsc -b`. Commit — `feat(view-dom): MountHandle.onCommit (local txns out, origin-tagged, re-entrancy-safe)`.

---

### Task 3: Anchor-based caret snapshot across an edit (amendment 3 — its own task + gate)

**Files:** Modify `packages/view-dom/src/mount.ts` (a `snapshotCaretAsAnchor()` / `restoreCaretFromAnchor()` pair); tests.

Mount's `Sel` is OFFSET-based, so a remote edit before the caret would shift it. Add a caret-preservation
primitive that survives an arbitrary intervening edit: read the live caret offset → `anchorAt(doc, off)`
→ (edit applied) → `resolveAnchor(newDoc, anchor)` → `writeSelection`.

- [ ] **Step 1:** Failing test — the three rows: a simulated edit (splice) lands **before**, **inside**,
  and **after** a caret/selection; after the primitive round-trips the caret through the anchor, the caret
  is on the SAME logical position (character) it named, not the same numeric offset.
- [ ] **Step 2:** Implement the snapshot/restore pair using `anchorAt`/`resolveAnchor` (model). Collapsed
  caret and a real range (two anchors). This is the mechanism `applyExternal` (Task 4) uses.
- [ ] **Step 3:** Run + `tsc -b`. Commit — `feat(view-dom): anchor-based caret snapshot across edits`.

---

### Task 4: `applyExternal` (transactions in) — clock-advance, no History, bulk, selection-preserving

**Files:** Modify `packages/view-dom/src/mount.ts`; `packages/editor/src/editor.ts`; tests.

- [ ] **Step 1:** Failing tests — `applyExternal(txn)` applies the ops + re-renders + fires `subscribe`
  (not `onCommit`) + adds NO History entry (undo stack unchanged); the caret is preserved (via Task 3)
  when the remote edit lands before the caret; `applyExternal([t1..tN])` renders **once** (assert a single
  reconcile pass); the shared allocator's high-water advanced past every integrated op id (**pin 1**).
- [ ] **Step 2:** Implement `applyExternal(txn | readonly Transaction[]): void` — snapshot caret (Task 3),
  `apply` each txn's ops to the doc (in given order — caller's causal contract), advance the allocator
  high-water per agent from the integrated op ids, `syncDom` ONCE at the end, restore caret, fire
  `subscribe` (NOT `onCommit`), leave History untouched. Re-expose on `Editor`.
- [ ] **Step 3:** Run + `tsc -b`. Commit — `feat(view-dom): MountHandle.applyExternal (txns in, bypass History not clock, bulk, caret-safe)`.

---

### Task 5: The interleaving + undo-over-remote gates (pins 1–3)

**Files:** `packages/model/src/history.collab.test.ts` (new); `packages/fuzz/src/collab-interleave.test.ts` (new).

- [ ] **Step 1 (pin 1 clock):** local edit → `applyExternal` remote → local `undo`; the undo's counter-ops
  DOMINATE the overlapping remote op (LWW winner is the undo) — asserted at the id level.
- [ ] **Step 2 (pin 2 interleaving fuzz):** `local edit → remote applyExternal → local undo → both
  replicas converge`, and the redo cycle. **Include the coincident-insert-anchor family** (the Bucket-2
  divergence class — reuse the delivery-order harness). Generous `numRuns`.
- [ ] **Step 3 (pin 3 named test):** local mark edit → overlapping remote mark via `applyExternal` → local
  undo → the base-diff restores the entry's base over the overlap; the remote mark's survival by LWW is
  the asserted, documented outcome.
- [ ] **Step 4:** Run + `tsc -b`. Commit — `test(collab): interleaving convergence + clock dominance + undo-over-remote-marks (pins 1-3)`.

---

### Task 6: The loop moves to a DOM-free module + grep gate (teeth for the deferral)

**Why:** the transaction loop (commit → history → clock → notify) contains nothing DOM-shaped; it is
DOM-welded by construction history only. This task makes the *implementation* match the already-DOM-free
public signatures so the future headless-core extraction is a **file move, not a refactor** — the
difference between a documented follow-up (vapor) and a scheduled mechanical slice.

**Files:** Create `packages/view-dom/src/txn-loop.ts` (the DOM-free loop); modify `packages/view-dom/src/mount.ts` (delegate into it); test/gate: a purity grep gate.

- [ ] **Step 1:** Move the three-capability loop core into `txn-loop.ts` — it owns: the authoritative doc,
  `History`, the allocator, `commit(txn, origin)` (→ history + notify), the `onCommit` listener set + the
  re-entrancy queue, and `applyExternal`'s integrate + `observe`-clock-advance + no-History semantics.
  **Zero DOM imports** — `Transaction`/`Op`/`Doc` in, `Transaction` out. It exposes hooks the DOM layer
  supplies (e.g. an `onAfterApply` the mount uses for `syncDom`, and caret snapshot/restore callbacks) —
  the module must never import or reference DOM types.
- [ ] **Step 2:** `mount.ts` calls INTO `txn-loop.ts`, never the reverse: mount keeps rendering
  (`syncDom`), selection/caret (the anchor snapshot uses the DOM Selection), and host wiring, and passes
  them to the loop as callbacks. `dispatch`/`onCommit`/`applyExternal` on `MountHandle` become thin
  delegations.
- [ ] **Step 3: the grep gate** (mirroring `scripts/island-gates.sh`'s reference-module purity gates): a
  test (or script) asserting `packages/view-dom/src/txn-loop.ts` contains **no DOM identifiers**
  (`document`, `window`, `HTMLElement`, `Node`, `Selection`, `Range`, `Element`, …) and **no import from a
  DOM-typed module** (`./mount.js`, `./selection.js`, `./render.js`) — i.e. the dependency arrow points
  one way only.
- [ ] **Step 4:** Full suites + `tsc -b` green (all of Tasks 1-5's tests must pass unchanged — this is a
  pure move/delegate, no behavior change). Commit — `refactor(view-dom): transaction loop into a DOM-free module (grep-gated) — extraction becomes a file move`.

---

### Task 7: Acceptance — the BROWSER client on the real seam (the deletion headline)

**SCOPE (an honest miss vs the spec's named gate — recorded, not hidden):** the spec named
*`client-core` drops its loop* as THE acceptance. `client-core` is **headless** (model-only, used by
`zettel-cli` + the node:test gates) and cannot drive the DOM-bound seam, so that gate is **NOT met** this
slice. What ships is the **browser client** driving the seam — weaker but real. The verdict states the
miss in its misses section.

**Files:** Modify `tools/collab-proto/web/main.ts` (delete the page's parallel loop; drive the seam);
update the stale comment in `tools/collab-proto/src/client-core.ts:10`; keep `txn-io.ts` and `class Client`'s
headless loop intact (the headless consumers still need it — its removal is the named follow-up slice).

- [ ] **Step 1:** Rewrite `web/main.ts` to mount the editor and drive the seam: local edits/comments →
  `handle.dispatch(...)`; `handle.onCommit((txn, meta) => …)` → `txn-io` serialize → persist/broadcast;
  incoming → `txn-io` deserialize → `handle.applyExternal(txn)`. **Delete** the page's own doc-ownership /
  commit / re-render plumbing and the now-false header comment (`web/main.ts:8`). Keep the comment-rail UI
  behavior working.
- [ ] **Step 2:** Update `client-core.ts:10`'s comment to the truth: mount NOW exposes the seam (ADR 017),
  but `Client` is the HEADLESS path and keeps its loop until the headless-core slice — **debt on the
  books**, with the Task-6 grep gate making that extraction a file move.
- [ ] **Step 3:** Verify: `node web/build.mjs` (from `tools/collab-proto`) BUILDS; the collab-proto gates
  stay **17/17** (`node --import tsx --test test/txn-io.test.ts test/collab.test.ts test/gates.test.ts`
  from `tools/collab-proto/`). If driving the seam reveals a genuine GAP, STOP and report it — do not
  patch around the seam in the page.
- [ ] **Step 4:** Record the deleted line count (`git diff --stat web/main.ts`) for the verdict.
- [ ] **Step 5:** Full suites + `tsc -b`. Commit — `refactor(collab-proto): browser client drives the real mount transaction seam (delete the page's parallel loop)`.

---

## After all tasks
- Final whole-branch review (superpowers:requesting-code-review, most capable) over `main..HEAD`.
- Verdict: `docs/mount-transaction-seam-verdict.md` — the three capabilities, the bypass-History-not-clock
  proof, the interleaving/undo pins, and **the deletion headline** (lines of `client-core` removed, quoted
  with the pride the others quote tests added). Then superpowers:finishing-a-development-branch (merge
  from the worktree; handle the concurrent-session collision as before).
