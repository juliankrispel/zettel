# Islands Step 0: Comment Threads Out — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Delete `@zettel/island-comment` and everything in core that only it used, leaving the suite green and tables, figures and file cards untouched.

**Architecture:** Pure removal, in an order where every task ends green. First the tests that borrowed the comment island as "a second island type" move to a small test-only island, while the package still exists. Then the package goes, then the three core mechanisms only it used, innermost dependency last: the undo re-mint arm, the `island-file` operation, the `Doc.unplaced` field.

**Tech Stack:** TypeScript monorepo under `packages/`, vitest, `tsc -b`.

**Spec:** `docs/superpowers/specs/2026-11-28-islands-as-data-design.md` ("Steps", Step 0, and the list "Calls made for step 0"). Inventory with every file and line: `/private/tmp/claude-501/-Users-juliankrispel-projects-zettel/7058a50a-248a-4bfc-be64-75f5fd8c1cd5/scratchpad/step0-inventory.md`. Line numbers in this plan come from that inventory, taken at commit `4593c73`; they drift as tasks land, so find each site by its symbol.

## Global Constraints

- Branch: `islands-step-0`, created from `islands-b-design`. Never commit on `main`. Never push.
- Never run any `pnpm` command.
- Shell: one plain command per call. No `cd` prefix, no `;`, `&&` or pipes, no `node -e`. Use the Grep and Read tools for searching and reading.
- No scripted edits over source (no `sed`, `perl`, codemods). Every change is an Edit or Write call.
- Stage by explicit path. Never `git add -A` or `git add .`. Before every commit run `git diff --cached --stat` and check it lists only this task's files.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Typecheck: `node scripts/typecheck-all.mjs` must print `typecheck-all: clean`.
- Suite: `node scripts/with-fresh-tmpdir.mjs npx vitest run`. One file: the same command followed by the file path. Baseline on `islands-b-design`: 258 files, 1962 passed, 6 skipped, 0 failed.
- Every task ends with typecheck clean and the suite at 0 failed. The report states the new file and test totals and derives the change from the baseline by naming each deleted or added test. A file that reports `(0 test)` is a failure.
- Do not touch: mark retirement by name (`retireMark`, `retiredSet`, `isLiveClaim`, `MarkOp.target`); `op: "island"`, `IslandChange`, `invertChange` and the `{ barrier: true }` return for an island op with no usable inverse; `history.ts`; the table and figure packages' behaviour; the id-range scan in `propsIds` (`model/src/high-clock.ts`).
- Delete what a change makes dead in the same task: unused imports, comments that describe removed code, tests whose subject is gone. Do not leave "removed" notes behind.

## Review Focus

1. **A re-hosted test that passes without its subject.** Two tests need a registered facet that throws on malformed props, and stay green with no such facet. Task 1 proves each red by mutation.
2. **A Doc literal the compiler does not see.** An object literal with no `Doc` annotation compiles with a stray `unplaced` key. Task 5's completion check is a zero-hit search, not the typecheck.
3. **Undo of a mark retirement.** `invert` of a transaction holding `retireMark` must behave as before once the re-mint arm is gone. `model/src/mark-retirement.test.ts` ("a retirement is invertible", near line 109) pins it and must stay green unedited through Task 3.
4. **A record written with islands that had no position.** After Task 5 `deserialize` must refuse format version 2 with an error, not load it with those islands missing. Task 5 adds the test.
5. **Coverage lost by deleting instead of moving.** The byte-identity check against `model/test-fixtures/pre-ship.doc.json` lives in a file that is otherwise deleted. Task 5 moves it.

---

### Task 1: A test-only island, and the six consumers moved onto it

**Files:**
- Modify: `packages/test-islands/src/index.ts`
- Create: `packages/test-islands/src/probe-island.ts`
- Modify: `packages/model/src/history.island.test.ts`, `packages/fuzz/src/high-clock-registry.test.ts`, `packages/fuzz/src/allocator-props-ids.test.ts`, `packages/projection/src/island-slot-reuse.test.ts`, `packages/projection/src/island-slot-schema.test.ts`, `packages/fuzz/src/arbitraries.ts`, `packages/fuzz/src/clock-reachability.test.ts`

**Interfaces:**
- Consumes: `defineIslandModel`, `withClock`, `stampCompare` from `@zettel/model`; `defineIslandProjection` from `@zettel/projection`. Read `packages/island-comment/src/index.ts` for the shapes to copy: `applyComment`'s `setResolved` arm, `invertCommentChange`'s last two lines, and the projection registration in `registerCommentIsland`.
- Produces, exported from `@zettel/test-islands`:
  - `PROBE_TYPE = "test-probe"`
  - `interface ProbeProps { readonly flag?: boolean; readonly flagBy?: Stamp; readonly ranges?: readonly { readonly id: PositionId; readonly length: number }[] }`
  - `probeIsland(id: PositionId, body: Doc, props?: ProbeProps): IslandRun` with one slot, `body`
  - `setFlag(islandId: PositionId, id: PositionId, value: boolean, path?: Path): IslandChange`, change payload `{ kind: "setFlag", id, value }`
  - `registerProbeIsland(): void`, also called by `registerBuiltinIslandsForTest`

The probe's model facet: `applyChange` is a last-writer-wins register on `flag`/`flagBy` decided by `stampCompare` on `withClock(id, clock)`, identity for any other change; `invertChange` returns `setFlag` with a fresh id from `alloc` and the prior `flag ?? false`; `idsInChange` returns `[c.id]`; `idsInProps` returns `flagBy` plus both ends of every entry in `ranges`. When `ranges` is present it iterates it with `for (const r of [...props.ranges])` and no array check, so malformed props `{ ranges: {} }` throw, as the comment island's did on `{ proposal: {} }`; `fieldTouches` is `{ setFlag: ["flag", "flagBy"] }`. Its projection facet projects the `body` slot the way the comment island's does. No view facet: none of the six consumers mounts.

- [ ] **Step 1:** Write `probe-island.ts` and export it from `index.ts`; add `registerProbeIsland()` to `registerBuiltinIslandsForTest`. Leave the comment exports in place for now.
- [ ] **Step 2:** In each consumer replace `commentThreadIsland` → `probeIsland`, `setResolved` → `setFlag`, `registerCommentIsland` → `registerProbeIsland`, `CommentProps` → `ProbeProps`, `"comment-thread"` → `PROBE_TYPE`, props `resolved`/`resolvedBy` → `flag`/`flagBy`, malformed props `{ proposal: {} }` → `{ ranges: {} }`, and proposal `removes`/`inserts` ranges → `ranges`. In `arbitraries.ts` and `clock-reachability.test.ts` rename the `resolved` write kind and final to `flag`. Fix test titles and comments that say "comment" or "thread".
- [ ] **Step 3:** `allocator-props-ids.test.ts`, row by row:
  - the test that calls `getIslandModel("comment-thread")!.idsInProps!` and expects a throw calls the probe's and still expects a throw;
  - `resolvedByU40` builds `{ flag: true, flagBy: pid("u", 40) }`; the two case names say "probe" instead of "comment";
  - the "proposal range" describe builds `{ ranges: [{ id: pid("u", 5), length: 4 }] }` and is retitled "an id range's last counter is never re-minted";
  - in "dominates every built-in idsInProps" the `thread` fixture becomes `probeIsland(pid("c", 1), doc(), { flag: true, flagBy: pid("a", 3), ranges: [{ id: pid("f", 10), length: 3 }, { id: pid("g", 30), length: 7 }] })`;
  - in "dominates every built-in idsInChange" the three `comment-thread` rows become one row, `[PROBE_TYPE, { kind: "setFlag", id: pid("a", 4), value: true }]`. This removes two tests.
- [ ] **Step 4: Prove the throwing-facet tests red.** Temporarily make the probe's `idsInProps` return `[]` for malformed props. Expected: the "facet really does throw" test in `allocator-props-ids.test.ts` fails. Restore. Then, separately, temporarily make `propsIds` in `model/src/high-clock.ts` call the registered facet's `idsInProps` instead of scanning. Expected to fail: in `allocator-props-ids.test.ts`, "createTxnLoop on a base holding the malformed thread does not throw" and "loop.applyExternal of a transaction inserting it does not throw and leaves the loop consistent"; in `high-clock-registry.test.ts`, "a seed holding an island with malformed props does not make createTxnLoop throw". Restore. Report the red output for each. If the second mutation cannot be made in under ten lines, or any of the three stays green under it, stop and report: that test has lost its subject.
- [ ] **Step 5:** Confirm by search that no file outside `packages/island-comment` and `packages/test-islands/src/index.ts` contains `commentThreadIsland`, `setResolved(`, `registerCommentIsland` or `CommentProps`.
- [ ] **Step 6:** Typecheck and suite. Expected totals: 258 files, 1960 passed, 6 skipped (the two change rows merged in Step 3, nothing else). Commit: `test: second island type for core tests is a test-only probe`.

### Task 2: Delete the package

**Files:**
- Delete: `packages/island-comment/` (7 tracked files)
- Modify: `packages/test-islands/src/index.ts`, `packages/test-islands/package.json` (two dependency entries), `tsconfig.json` (root, the `packages/island-comment` reference), `pnpm-lock.yaml` (the `packages/island-comment` importer block and the `@zettel/island-comment` entry under `packages/test-islands`)

- [ ] **Step 1:** Before deleting, run the suite on `packages/island-comment` alone and record its test count; that number is the expected drop.
- [ ] **Step 2:** `git rm -r packages/island-comment`. Then `git clean -fdx packages/island-comment` to remove the untracked `dist/`, `node_modules/` and build info left on disk; check first with `git clean -ndx packages/island-comment` that it lists only paths inside that directory.
- [ ] **Step 3:** Remove the import, the `registerCommentIsland()` call, the comment re-export line and the header comment's mentions from `test-islands/src/index.ts`. Remove the two `package.json` entries, the root `tsconfig.json` reference and the two lockfile blocks by hand. The lockfile is edited by hand because `pnpm` must not run; say so in the report.
- [ ] **Step 4:** Fix the library comments that name the comment island as if it existed: `editor-core/src/txn-loop.ts`, `editor/src/editor.ts`, `projection/src/projector.ts`, `model/src/skip.ts`, `fuzz/src/op-corpus.ts`, `model/src/island-registry.ts`. Reword or delete; change no code.
- [ ] **Step 5:** Search for `island-comment` across `packages/`, `scripts/` and the root config files, excluding `node_modules` and `dist`. Expected: zero hits.
- [ ] **Step 6:** Typecheck and suite. Expected: 254 files; passed count down by exactly the number from Step 1. Thirty test files call `registerBuiltinIslandsForTest` and so had `"comment-thread"` registered until now; if one of them fails, it depended on that registration, and the fix is to use `PROBE_TYPE`, reported by name. Commit: `Remove @zettel/island-comment`.

### Task 3: Remove undo's re-mint arm and island retirement

**Files:**
- Modify: `packages/model/src/transaction.ts`, `packages/model/src/island-registry.ts`, `packages/model/src/marks.ts`, `packages/model/src/schema.ts`, `packages/model/src/path-invert.test.ts`, `packages/model/src/schema.test.ts`, `packages/model/src/default-schema.test.ts`
- Delete: `packages/model/src/retire-island.test.ts`

**Interfaces:**
- Produces: `invertWith` with no `opInvertible` check, no `claimed` set and an unfiltered `diffMarks(before, D, t.ops, a, mode, schema)` call. `needsStates` is `t.ops.some((op) => op.op === "island")`.
- Removed exports of `@zettel/model`: `opInvertible`, `IslandReMint`, `IslandModelFacet.reMint`, `ISLAND_RETIRE`, `retireIsland`, `retirerMap`, `retirerOf`.

- [ ] **Step 1:** In `transaction.ts` delete: the `retireIsland` import; `opInvertible`, its comment and the check that calls it; `isIdFormRemove`; the `claimed` set; the whole `if (op.op === "mark" && isIdFormRemove(op))` arm; `isClaimed`, `claimedTypes` and the shared-type barrier. Leave the `island-file` arm's body as a bare `continue;` with no `retireIsland` call (Task 4 deletes the arm). Remove imports this leaves unused.
- [ ] **Step 2:** In `island-registry.ts` delete `IslandReMint`, `reMint` and its comment, and the two type imports only they used.
- [ ] **Step 3:** In `marks.ts` delete `ISLAND_RETIRE`, `retireIsland`, `retirerMap`, `retirerOf`, their comments, and the `pidCompare` import if nothing else uses it. In `schema.ts` remove `"island-retire"` from `RESERVED_MARKS`.
- [ ] **Step 4:** Delete `retire-island.test.ts`. In `path-invert.test.ts` remove the `opInvertible` assertion. In `schema.test.ts` and `default-schema.test.ts` remove `"island-retire"` from the pinned lists.
- [ ] **Step 5:** Run `packages/model/src/mark-retirement.test.ts` alone. Expected: all pass, file unedited.
- [ ] **Step 6:** Search `packages/` (no `dist`, no `node_modules`) for `reMint`, `retireIsland`, `ISLAND_RETIRE`, `island-retire`, `opInvertible`, `retirerMap`, `retirerOf`, `claimedTargets`, `isIdFormRemove`. Expected: zero hits.
- [ ] **Step 7:** Typecheck and suite. Expected: 253 files; passed down by the tests in `retire-island.test.ts` (3) and nothing else unless an assertion removed in Step 4 was a whole test, which the report names. Commit: `Remove undo re-mint and island retirement`.

### Task 4: Remove `op: "island-file"`

**Files:**
- Modify: `packages/model/src/ops.ts` (the `IslandFile` interface, the `Op` union, the apply arm), `transaction.ts` (the arm left in Task 3), `high-clock.ts` (`insertedHigh` arm), `scoped-reading.ts` (`touchedReadingScopes` arm), `reading-index.ts` (early return in `applyOne`), `mark-invert.ts` (skip in `diffMarks`), `skip.ts` (`"island-file-duplicate"`), `packages/editor-core/src/txn-loop.ts` (`idsInOp` arm and the guard after it), `packages/projection/src/repairs.ts` (`prefixPath`), `packages/view-dom/src/mount.ts` (host binding pass-through), `packages/fuzz/src/delivery-order.ts` (guard), `packages/projection/src/repairs.test.ts` (two narrowing guards), `packages/model/src/high-clock.test.ts` (the filed-island case), `packages/editor-core/src/txn-loop.seed.test.ts` (the "an unplaced island" row)
- Delete: `packages/model/src/island-file.test.ts`
- Rename and rewrite: `packages/fuzz/src/regressions/002-unplaced-rebase-convergence.test.ts` → `002-mark-splice-convergence.test.ts`; `packages/editor-core/src/txn-loop-unplaced.test.ts` → `txn-loop.observe-slot-ids.test.ts`

- [ ] **Step 1:** Remove `IslandFile` from the `Op` union and delete the interface. Let the typecheck list every site that named `"island-file"`; fix each by deleting the arm or guard. The doc still has `unplaced` after this task: `applyOpUncached` keeps carrying `doc.unplaced` forward, and its two "fold back into unplaced" branches stay until Task 5.
- [ ] **Step 2:** Rewrite regression 002 as a mark and a concurrent splice: transaction A holds only the `test-anchor` mark; keep transaction B, the two-order `serialize` equality and the `{ from: 5, to: 10 }` assertions; drop the island and the two `unplaced.size` assertions. Title: `regression 002: a mark and a concurrent splice converge`.
- [ ] **Step 3:** Rewrite `txn-loop-unplaced.test.ts` under its new name. Its first test guards something that stays: the ids inside an arriving island's slots are observed, so this peer's next id lands above them. No other test pins that for an island that arrives by splice. Keep the island (id `peer@2`, body slot holding `peer@5`), deliver it with `spliceAt(base, positionCount(base), 0, [isl])` into a one-paragraph base instead of `island-file`, and keep the gate `loop.alloc.alloc(1)[0]!.counter > 5`. Prove it red once: temporarily stop `idsInRun` in `txn-loop.ts` from walking slots, see the test fail, restore, report the output. Delete the file's second test.
- [ ] **Step 4:** Delete `island-file.test.ts`. Trim the listed tests.
- [ ] **Step 5:** Search `packages/` for `island-file` and `IslandFile`. Expected: zero hits.
- [ ] **Step 6:** Typecheck and suite. Expected: 252 files; passed down by `island-file.test.ts` (3), the second test of the old `txn-loop-unplaced.test.ts` (1), and each trimmed case, named in the report. Commit: `Remove the island-file operation`.

### Task 5: Remove `Doc.unplaced`, format version 2 and `IslandHit.placement`

**Files:**
- Modify: `packages/model/src/doc.ts`, `ops.ts`, `resolve-island.ts`, `serialize.ts`, `high-clock.ts`, `islands.ts`, `fixtures.ts`, `packages/editor-core/src/txn-loop.ts` (`observeDoc`), `packages/projection/src/block-reading.ts`, `packages/editor/src/editor.ts`, `packages/island-table/src/index.ts`, `packages/island-figure/src/index.ts`, `packages/view-dom/demo/entry.ts`, the fuzz sources and benches and every test listed in section 8 of the inventory (about 102 literals in 47 files), `packages/view-dom/src/mount.undo.test.ts` (three `Object.keys(getDoc())` assertions become `["markOps", "store"]`), `packages/model/src/resolve-island.test.ts`, `packages/model/src/serialize.test.ts`, `packages/model/src/high-clock.test.ts`
- Delete: `packages/model/src/unplaced-field.test.ts`, `packages/model/src/serialize-unplaced.test.ts` (after moving its first test)

**Interfaces:**
- Produces: `interface Doc { readonly store: RunStore; readonly markOps: readonly MarkOp[] }`. `interface IslandHit { readonly island: IslandRun }`. `deserialize` accepts `v: 1` only and throws on any other version; `serialize` always writes `v: 1`; `FORMAT_VERSION` is `1`.

- [ ] **Step 1: Write the failing test.** In `serialize.test.ts`, replace the existing "unknown version" case with two: a body with `"v":2` throws, and a body with `"v":1` plus an `unplaced` key throws. Run the file. Expected: both fail (version 2 is accepted today).
- [ ] **Step 2:** Move the first test of `serialize-unplaced.test.ts` (byte identity against `test-fixtures/pre-ship.doc.json`) into `serialize.test.ts` unchanged, then delete `serialize-unplaced.test.ts` and `unplaced-field.test.ts`.
- [ ] **Step 3:** Remove the field from `Doc`; in `serialize.ts` remove `DocBody.unplaced`, its emit and rebuild, and make an `unplaced` key an error; in `ops.ts` delete both fold-back branches and every `unplaced:` carry; in `resolve-island.ts` delete the `doc.unplaced` lookup and the `placement` field and fix the error text; in `high-clock.ts` and `txn-loop.ts` delete the walks over `doc.unplaced`.
- [ ] **Step 4:** In `resolve-island.test.ts` delete the tests about unplaced islands, drop `placement` from the rest, and point the `docAtPath` test at the placed fixture. In `high-clock.test.ts` drop the unplaced document and fix the title.
- [ ] **Step 5:** Remove `unplaced: new Map()` (and the three `unplaced: x.unplaced` carries in fuzz tests) from every literal, one Edit per site, working through inventory section 8 file by file.
- [ ] **Step 6: Completion check.** Search `packages/` and `scripts/` (no `dist`, no `node_modules`, no `*.bundle.js`) for `unplaced` and for `placement`. Expected: zero hits for `unplaced`; `placement` hits only where the word means something else, each listed in the report.
- [ ] **Step 7:** Run `serialize.test.ts`. Expected: pass, including Step 1's two tests and the moved byte-identity test.
- [ ] **Step 8:** Typecheck and suite. Expected: 250 files, 0 failed; the report derives the passed count from the named tests deleted and added. Commit: `Remove Doc.unplaced, format version 2 and IslandHit.placement`.

---

## After the last task

Report for the whole branch: library code lines added and removed (`git diff --numstat islands-b-design..HEAD`, excluding test files), files and tests before and after, and the list of names removed from `@zettel/model`'s public API. Merging to `main` is Julian's decision; stop and ask.
