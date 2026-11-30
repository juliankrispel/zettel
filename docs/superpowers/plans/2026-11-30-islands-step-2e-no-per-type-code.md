# Islands Step 2e (no per-type code left in model and projection) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Core has two kinds of change, `splice` and `mark`. `op: "island"`, both island registries, the undo barrier, every `register*Island` function and the unread `doc` argument of the renderer are deleted.

**Architecture:** Nothing in the repository's shipped islands uses `op: "island"` any more (table: slots; figure: an attribute mark; file card: no changes at all). Its last users are the test probe island and the file card's do-nothing registration. The probe's `flag` becomes a declared island attribute set with `setIslandAttr`; then the op, its apply and invert branches, the model registry, the barrier and the projection registry have no subject and are deleted. Every island is read by what was the fallback: each stored slot projected under its key.

**Tech Stack:** TypeScript monorepo (`packages/*`), vitest, jsdom.

**Spec:** `docs/superpowers/specs/2026-11-28-islands-as-data-design.md` — "Steps" (step 2), "Step 2 corrected against the code", and the "as built" sections 2b, 2c, 2d (the later wins). Inventory, sections 1, 2, 3, 10, 11 and flags S6, S7 (line numbers predate six merged slices; find sites by symbol): `/Users/juliankrispel/projects/zettel/.superpowers/sdd/2026-11-30-islands-step-2a-cleanup-and-merges-out/step2-inventory.md`.

## Global Constraints

- Work on branch `islands-step-2e`. Never commit on `main`. Never push.
- Never run any `pnpm` command.
- Shell: one plain command per call. No `cd` prefix, no `;`, `&&` or pipes, no `node -e`.
- No scripted edits over source (`sed`, `perl`, codemods). Every change is an Edit or Write call, however many files. `git rm <path>` may delete a whole tracked file.
- Stage by explicit path. Never `git add -A`, `git add .` or `git add -u`. Check `git diff --cached --stat` before each commit. Leave the untracked `.claude/` directory alone.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Typecheck: `node scripts/typecheck-all.mjs` must print `typecheck-all: clean`. It covers `src` only; demos are edited by reading and Playwright is never run.
- Suite: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: the same command plus the path). Baseline at `6e2462a`: 252 files, 1986 passed, 6 skipped, 0 failed.
- Each task ends with typecheck clean and 0 failed. The report derives the new totals from the previous ones by naming each added, deleted and rewritten test. A file that reports `(0 test)` is a failure.
- `WIP:` commits after numbered steps are welcome (same trailer); do not squash.
- Delete what the change makes dead in the same task, including tests whose subject is deleted code. For each deleted test, name the fact it pinned and where that fact is pinned now, or say the fact no longer exists. No "removed" notes in code; no compatibility shims; no re-exports kept for old names. Less code is better. Cite tests by name, never by line.
- Every test that shows a rule holds is also shown red once (say how it was broken, restore).
- What a user sees and can do does not change in this plan.
- The probe's `flag` is an attribute only under a schema that declares it. EVERY `apply`, `project`, projector, `invert`, History, transaction loop and mount in a test or fuzz property that uses `setFlag` takes `testSchema`; under the default schema the readers drop the flag and a test asserting "absent" or "false" passes for the wrong reason. Each rewritten test sees `flag: true` at least once before it asserts false or absent.
- If a rewritten or ported property fails, that is a finding about core: minimise it, report it, do not weaken the property.
- Not in this plan: one export carrying an island's definition and view; paste and insertion supplied by the island packages; the two open mount notes (empty-document repair and undo; `handle.dispatch` routing).

## Review Focus

1. A transaction from a peer carrying an op kind this version does not know (`{ op: "island", … }` is the example at hand) arrives through `apply` and through `applyExternal`: it is skipped and reported through the skip sink with the new code `unknown-op`, nothing throws, the document is unchanged, and the other ops of that transaction still apply. A LOCAL commit of one is refused (`unknown-op` is in the loop's `REFUSALS`): `commit refused`, nothing changes. Every site that assumes "not a splice means a mark" is checked: `applyOpUncached` (top level and under a path), `idsInOp` in `txn-loop.ts`, the line in `scoped-reading.ts` that reads `islandId`, the clock carry in `transaction.ts`, `invert`. (Controller's call: if an unknown kind throws today, this tolerance is new behaviour.)
2. One transaction inserts an island AND writes inside one of its slots (a path splice and a path mark): commit does not throw, undo removes the island, redo restores island and inner content. (Inventory flag S7: `diffMarks` → `docAtPath(before, path)` used to be shielded by the barrier probe at commit, which was the only commit-time `invert`; with it gone, anything that makes `invert` throw surfaces at undo.) If this is red, the fix goes in the mark diff: a path that does not resolve in `before` has nothing to diff. Sibling case, same fix: a committed path mark whose island was absent and therefore skipped (reachable through remote ops and through `handle.dispatch` with the caret in a cell) — the next undo does not throw.
3. Undo of a unit that mixes a top-level text edit, a path splice into an island slot and an island attribute mark: one undo restores all three; redo re-applies all three. Nothing is "uncrossable" any more: no undo is a silent no-op while history is non-empty.
4. An island type nobody declared and nobody passed a view for: projected with every stored slot under its key, drawn as the placeholder, round-trips through `serialize`, and a path splice into its slot applies.
5. The allocator still never re-issues an id that arrived inside an inserted island's birth data (`props`) or its slots.

---

### Task 1: `op: "island"` out of the model

**Files:**
- Modify: `packages/model/src/ops.ts` (`IslandChange`, `Op`, the apply branch), `packages/model/src/transaction.ts` (`Inverted`, `invertWith`, `invert`), `packages/model/src/history.ts` (`invertible`, barrier handling in `commit`, `topUnit`, `undo`, `redo`, `topUnitToUndo`, `topUnitToRedo`), `packages/model/src/scoped-reading.ts`, `packages/model/src/resolve-island.ts` (comments; `findIslandAt` callers), `packages/model/src/index.ts`, `packages/editor-core/src/txn-loop.ts` (`idsInOp`'s island branch and its comments), `packages/model/src/high-clock.ts`, `packages/island-figure/src/file.ts` (its `defineIslandModel` line only; the projection half stays until Task 2), `packages/test-islands/src/probe-island.ts`, `packages/test-islands/src/index.ts` (`testSchema`), `packages/fuzz/src/arbitraries.ts`, `packages/fuzz/src/invert-bench.ts`, every caller of `invert` that reads `.barrier`
- Delete: `packages/model/src/island-registry.ts`, `packages/model/src/island-registry.test.ts`
- Test: model, editor-core, fuzz

**Interfaces:**
- Produces: `type Op = Splice | MarkChange`. `invert(t, before, alloc?, schema?)` and `invertWith(...)` return a `Transaction` (the `Inverted` type is deleted). `HistoryEntry` has no `invertible` field. `@zettel/model` no longer exports `IslandChange`, `defineIslandModel`, `getIslandModel`, `IslandModelFacet`.
- Probe island: `probeDefinition = defineIsland("test-probe", { attrs: { flag: "boolean" } })`, listed in `testSchema`. `setFlag(islandId, id, value)` keeps its argument list and returns `setIslandAttr(islandId, "flag", value, id)` (a `MarkChange`). `probeIsland(id, body, props?)` keeps its shape minus `flag`/`flagBy` in `ProbeProps` (`ranges` stays: it is birth data carrying ids). The probe's projection half stays registered until Task 2.

- [ ] **Step 1: Tests first** (model package unless said):
  - Review Focus 1: `an op of a kind this version does not know is skipped, reported, and the rest of the transaction applies` (through `apply`, top level and under a path), the same through the loop's `applyExternal`, and `a local commit of an unknown op kind is refused` (editor-core).
  - Review Focus 2: `a transaction that inserts an island and writes inside its slot commits, undoes and redoes` (History), and `undo after a skipped path mark does not throw`.
  - Review Focus 3: `one undo restores a text edit, a slot edit and an island attribute made in one unit`.
  - `setFlag is an attribute mark: last writer by clock wins, both delivery orders` (test-islands or model), and `undo of setFlag restores the earlier value`.
- [ ] **Step 2: Run; record red** (2 and 3 may already pass: say so; they are guards).
- [ ] **Step 3: Move the probe's flag to an attribute**, with `testSchema` declaring it. Tests that read `props.flag` read the island node's `attrs.flag` through the projection (`project(doc, testSchema)`), or the winning mark where a model-level test has no projection. Fuzz: the `flag` case in `arbitraries.ts` generates the mark; properties that compared `props` compare the projection and `serialize`.
- [ ] **Step 4: Delete the op.** `IslandChange`, the apply branch, the invert branch and its `states` array (`needsStates` and the per-op forward walk exist only for island ops), `Inverted` (callers take the transaction directly), `invertible` and every barrier branch in `history.ts`, the model registry file, `idsInOp`'s island branch in `txn-loop.ts`, the `Extract<Op, { op: "island" }>` cast in `scoped-reading.ts`, skip codes only an island op could produce (`unregistered-island-type` and any sibling: check each has no other producer). `propsIds(r.props)` for an inserted island's birth data STAYS (Review Focus 5). The clock walk over stamps inside `props` in `high-clock.ts` (`propsHigh` or its like) is DELETED with its tests: only reducers wrote a clocked stamp into props and there are none left; birth data carries ids, not clocks. If `propsIds` shared a helper with it, keep only what `propsIds` needs. If you find a live writer of a clock into props, stop and report instead.
- [ ] **Step 5: Tests.** Tests whose subject was the island op, the model facet, the barrier or "uncrossable" undo are deleted or rewritten onto the attribute, per the Global Constraints' accounting rule. Expect most of `island-invert.test.ts`, `island-clock.test.ts`, the barrier cases of `history.test.ts` / `history.island.test.ts` / `transaction.test.ts`, `high-clock-registry.test.ts`, and the `setFlag` barrier use in `undo-walk.test.ts` (which should now walk THROUGH island attribute changes instead of stopping at them).
- [ ] **Step 6: Sweep.** `git grep` across `packages` and `scripts` for `"island"` as an op kind (`op: "island"`, `op === "island"`), `IslandChange`, `defineIslandModel`, `getIslandModel`, `barrier`, `invertible`, `uncrossable`: no hit outside comments in `scripts/island-gates.sh` (Task 2 deletes it) and the one new unknown-op test. Comments describing island ops, facets or barriers are corrected or cut.
- [ ] **Step 7: Typecheck, full suite, commit.** Report `git diff --numstat` for non-test source. Subject: `Two kinds of change: op "island", its registry and the undo barrier are gone`

---

### Task 2: No island registers anything

**Files:**
- Modify: `packages/projection/src/segment.ts`, `packages/projection/src/projector.ts`, `packages/projection/src/repairs.ts` (each reads the registry and falls back; the fallback becomes the only path), `packages/projection/src/index.ts`, `packages/island-figure/src/file.ts`, `packages/island-figure/src/index.ts`, `packages/test-islands/src/probe-island.ts`, `packages/test-islands/src/index.ts`, `packages/editor/src/editor.ts` (`registerBuiltinIslands`), the three demos that call a `register*Island`, about 44 test files that call `registerBuiltinIslandsForTest()` or a `register*Island()`
- Delete: `packages/projection/src/island-registry.ts`, `scripts/island-gates.sh` (wired to nothing; its one mention in a comment of `packages/editor-core/src/txn-loop.purity.test.ts` goes too)
- Test: projection, editor, view-dom

**Interfaces:**
- Produces: `@zettel/projection` no longer exports `defineIslandProjection`, `getIslandProjection`, `IslandProjectionFacet`. `@zettel/island-figure` no longer exports `registerFileIsland`. `@zettel/test-islands` no longer exports `registerBuiltinIslandsForTest`, `registerProbeIsland`. `createEditor`'s options have no `registerBuiltinIslands`; the editor always passes its built-in views, and a host's `views` entry of the same name replaces one (as today).
- The probe's `body` slot: its facet invented an empty `body` when none was stored. `probeIsland(id, body)` always stores one, so nothing changes; if a test builds a probe with no body and relied on the invented one, it stores a body.

- [ ] **Step 1: Tests first:** Review Focus 4 as `an island type nobody declared is projected by its stored slots, drawn as the placeholder, and takes a path splice` (projection + view-dom); `a file card is projected with no slots and drawn by its view with nothing registered`; `createEditor draws a table, a figure and a file card with no option` and `a host view replaces a built-in one` (editor; adapt the existing tests of `registerBuiltinIslands` rather than adding beside them).
- [ ] **Step 2: Run; record red or guard.**
- [ ] **Step 3: Delete the registry and its three read sites' branches**, the facet type, both remaining registrations, the option, the helper. A `beforeAll`/`beforeEach` that only called a register function is deleted whole; an import left unused is deleted.
- [ ] **Step 4: Sweep.** `git grep` for `register\w*Island`, `registerBuiltinIslands`, `defineIslandProjection`, `getIslandProjection`, `IslandProjectionFacet`, `island-gates`, `liveSlots`, `corrections(` (the facet method; core's own repair functions keep their names): no hit in `packages` or `scripts`. Header comments of the island packages, `test-islands` and `packages/view-dom/src/index.ts` say what is true now.
- [ ] **Step 5: Typecheck, full suite, commit.** Subject: `No island registers anything: the projection registry and register functions are gone`

---

### Task 3: The renderer takes no document

**Files:**
- Modify: `packages/view-dom/src/render.ts` (`render(_doc, tree, opts)`, `renderInert(_doc, tree, opts)`), `packages/view-dom/src/reconcile.ts` (`reconcile(root, tree, prev?, _doc?, opts?)`), their two real callers in `packages/view-dom/src/mount.ts`, `packages/view-dom/demo/playground.ts`, and about 190 test call sites (view-dom, island packages, editor)
- Test: none new; this is a signature change the type checker verifies

**Interfaces:**
- Produces: `render(tree, opts?)`, `renderInert(tree, opts?)`, `reconcile(root, tree, prev?, opts?)`. Check first that each `_doc` parameter really is unread in the function body and in anything it is passed on to; if one is read, stop and report.

- [ ] **Step 1: Change the three signatures and the source callers.** Typecheck now lists every test call site.
- [ ] **Step 2: Edit each call site by hand.** Where dropping the argument leaves a test-local `doc` unused, delete it only if nothing else in the test uses it. `reconcile`'s options move from fifth to fourth position: every `reconcile(root, tree, prev, doc, { … })` becomes `reconcile(root, tree, prev, { … })` — check each by reading, since `reconcile(root, tree, prev, doc)` with no options would still compile if `doc` were structurally an options object (it is not, but say you checked the type rejects it).
- [ ] **Step 3: Demos by reading** (`git grep -n -E "\b(render|renderInert|reconcile)\(" -- "packages/*/demo"`).
- [ ] **Step 4: Typecheck, full suite, commit.** The totals do not change. Subject: `render, renderInert and reconcile take no document`

---

After Task 3: whole-branch review, then the branch report and the merge question to Julian. Do not merge or push without his answer.
