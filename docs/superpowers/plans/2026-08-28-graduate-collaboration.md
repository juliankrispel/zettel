# Graduate the Collaboration Kernel as @zettel/collaboration (Row 76) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the kernel five (`client-core`, `doc-dir`, `txn-io`, `seat-grammar`, `liveness-guard`) from `tools/collab-proto/src` into `packages/collaboration`, update every caller, fix all 16 test type errors, put the graduated project (tests included) inside the root `tsc -b`, and delete `tools/collab-proto` entirely — with transaction bytes and convergence gates identical, proven by the 62 characterization goldens, the 17-row refuser gate, `store-oracle`, and `docat-equivalence`.

**Architecture:** `src/` IS the kernel — five files, no barrel, nothing else. Tests move into `packages/collaboration/src/*.test.ts` under vitest (the repo's only `packages/*` idiom), which is what closes the false-green gap: root `tsc -b` then typechecks kernel AND tests, and `vitest.config.ts`'s existing `packages/*/src/**/*.test.ts` glob collects them with no config change. A composite project cannot relatively import other tools, which forces three honest decouplings: the 10 `md-import` corpus imports become **vendored frozen base.json fixtures** (generated once by today's `importMarkdown`, byte-preserved — also row 77's "preserve the corpus" head start); `gates.test.ts` (subject: the kernel over a REAL record server) relocates to `tools/butler/test/` where its `serveOne` helper lives; `reactions.test.ts`'s import of `zettel-cli/src/args.ts` (which inverts the layering rule `client-core.ts:375` states) is inlined away. Butler keeps relative leaf imports — its zero-dep gate requires `dependencies === undefined` forever — while zettel-cli, newsprint, and scripts consumers move to the `@zettel/collaboration` bare specifier via a new barrel.

**Spec:** Board row 76 (`docs/task-board.md:306`) · ADR 017 · ADR 023 · row 63's collab-proto half · `docs/superpowers/audits/2026-08-15-builder-refusal-table.md` §9 (the 17-row table) · the four blessing comments in `client-core.ts:844-852,1083-1092,1119-1125,1133-1140` ("extraction is deliberately NOT this slice" — this is the deferred slice, by name).

## Global Constraints

- Branch `cc/graduate-collaboration`, worktree `.worktrees/graduate-collaboration`; no pnpm anywhere; all node_modules wiring by hand-made additive symlinks (worktree now, primary at merge time); `pnpm-lock.yaml` intentionally NOT regenerated — Julian's one interactive `pnpm install` post-merge relinks and refreshes it (already-flagged machine constraint).
- **Zero behavior change in the kernel five** — `git mv` only, plus comment updates. Any assertion or golden that moves does so byte-preserving; NO bulk regex over assertions (the no-bulk-substitution law) — conversions are per-file with a run after each file.
- Butler's gates are law: `tools/butler/package.json` gains NOTHING; `seat-grammar.ts` stays import-free and bare-node-parseable; the drift-gate regex and FS path in `butler/test/seat-grammar.test.ts:88,104` update in the same commit as `server.ts`.
- Rows 77–85 stay frozen. Baselines (measured in this worktree at merge base `6bcf6939`): vitest **2693 pass / 6 skip / 334 files** (one unreproduced flake in the first run under contention — two clean runs since), zettel-cli **1075**, collab-proto **149** (169 `test(` calls — reconcile the delta when counting the migration), butler **160**, newsprint `surface.e2e.ts` **9** (run from repo root with the pre-started demo server if pnpm's webServer chain still refuses).
- No zettel-cli version bump: nothing user-visible moves (goldens are path-clean — verified: zero `collab-proto` hits in fixtures).
- `scripts/test-files-are-reachable.test.ts` has NO allowlist: every moved test file must be reachable via vitest include, playwright projects, or a package.json script glob **on the same commit that moves it**.

---

### Task 1: The package — kernel five moved, composite, in the root references

**Files:**
- Create: `packages/collaboration/package.json`, `packages/collaboration/tsconfig.json`, `packages/collaboration/src/index.ts` (barrel), `packages/collaboration/README.md` (carry the tv:0 provisional-wire warning from collab-proto's README), `packages/collaboration/node_modules/@zettel/*` symlinks (hand-made, mirroring what `tools/collab-proto/node_modules/@zettel/` held, pointing at `../../../packages/*`)
- `git mv`: `tools/collab-proto/src/{client-core,doc-dir,txn-io,seat-grammar,liveness-guard}.ts` → `packages/collaboration/src/`
- Modify: root `tsconfig.json` references (add `{ "path": "packages/collaboration" }` after `editor-core`), the four blessing comments in `client-core.ts` (record "moved here by row 76, blessing intact" — the deferral clause is now discharged, not false)

- [ ] **Step 1: package.json** (marginalia's peer+dev pattern; deps are what src imports — model, editor-core, text-diff):

```json
{
  "name": "@zettel/collaboration",
  "private": true,
  "version": "0.0.0",
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "peerDependencies": {
    "@zettel/editor-core": "workspace:*",
    "@zettel/model": "workspace:*",
    "@zettel/text-diff": "workspace:*"
  },
  "devDependencies": {
    "@zettel/editor-core": "workspace:*",
    "@zettel/island-comment": "workspace:*",
    "@zettel/marginalia": "workspace:*",
    "@zettel/markdown": "workspace:*",
    "@zettel/model": "workspace:*",
    "@zettel/projection": "workspace:*",
    "@zettel/text-diff": "workspace:*"
  }
}
```

(dev list = what the tests import; verify against actual test imports during Task 3 and trim/add.)

- [ ] **Step 2: tsconfig.json** (marginalia-style):

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src", "types": ["node"] },
  "include": ["src"],
  "references": [
    { "path": "../model" }, { "path": "../editor-core" }, { "path": "../text-diff" },
    { "path": "../marginalia" }, { "path": "../island-comment" }, { "path": "../markdown" },
    { "path": "../projection" }
  ]
}
```

- [ ] **Step 3: the barrel** — `src/index.ts` re-exporting all five leaves (check for export-name collisions first: `grep -h "^export" src/*.ts | sort`; if two modules export the same name, the barrel re-exports explicitly rather than `export *`):

```ts
export * from "./client-core.ts";
export * from "./doc-dir.ts";
export * from "./txn-io.ts";
export * from "./seat-grammar.ts";
export * from "./liveness-guard.ts";
```

  CAUTION: `tsconfig.base.json` has `verbatimModuleSyntax` and composite emit — `.ts` extension imports are illegal under emit (`allowImportingTsExtensions` requires `noEmit`). Check how sibling packages import their own files (marginalia uses `./comments.js` suffixes). The five moved files' intra-kernel imports (`./doc-dir.ts` etc.) must switch to the package idiom (`.js` suffix) — that is the ONE mechanical source change the move requires; behavior identical.
- [ ] **Step 4:** `git mv` the five; fix intra-kernel import suffixes; add the root reference; make the node_modules symlinks. Run `node_modules/.bin/tsc -b tsconfig.json` from the worktree root — expected green (src only; tests not yet present). If composite emit surfaces new strictness errors in the kernel five (base config is stricter than collab-proto's old NodeNext config: `exactOptionalPropertyTypes` etc.), fix them as TYPE-ONLY edits, each named in the receipt; any fix that would change runtime behavior is a STOP-and-report.
- [ ] **Step 5:** Update the four blessing comments + `client-core.ts:375`'s layering note (now "this package never depends on zettel-cli"). Commit: `git commit -m "feat(collaboration): the kernel five graduate as @zettel/collaboration — composite, in the root build (row 76)"`. (Suite-red intermediate state is expected — callers still point at the old paths; Tasks 1–3 land as commits but the branch is verified whole at Task 5. Alternative if a green-per-commit ordering proves cheap: fold Tasks 1–2 into one commit.)

### Task 2: The caller sweep (~95 sites, four consumers)

**Files:**
- Modify (zettel-cli src, 21 sites in 11 files): every `../../collab-proto/src/<leaf>.ts` → `@zettel/collaboration` (and `../../../collab-proto/...` in `src/watch/index.ts:7`); `tools/zettel-cli/package.json` devDependencies gains `"@zettel/collaboration": "workspace:*"`; hand-symlink `tools/zettel-cli/node_modules/@zettel/collaboration → ../../../packages/collaboration`
- Modify (zettel-cli tests, 27 sites): same specifier swap
- Modify (newsprint, 9 prod + 30 test/e2e sites): same; `tools/newsprint/package.json` dependencies gains the entry; symlink `tools/newsprint/node_modules/@zettel/collaboration`
- Modify (butler, relative): `src/clients.ts:2`, `src/server.ts:7` → `../../../packages/collaboration/src/seat-grammar.ts`; `test/branch-routing.test.ts:8,29` → `../../../packages/collaboration/src/{doc-dir,client-core}.ts`; `test/seat-grammar.test.ts:88` regex and `:104` path updated in the same edit
- Modify (scripts): `scripts/docat-equivalence.test.ts:28-29` → `../packages/collaboration/src/{doc-dir,txn-io}.ts` (relative, vitest-run — no resolution question)

- [ ] **Step 1:** Apply the sweep with a python script that asserts each old specifier count per file before replacing (the anchors are exact strings from the inventory) — symbols never change, only specifiers.
- [ ] **Step 2:** Butler check first (fast, and its gates are the strictest): `node --test test/*.test.ts` in `tools/butler` — 160/160, including the updated drift gate. Verify `branch-routing.test.ts`'s dynamic `Client` import still resolves under bare node (client-core's own `@zettel/*` imports resolve through `packages/collaboration/node_modules`).
- [ ] **Step 3:** zettel-cli full suite (1075 expected — the char 62 and refuser 17 are inside it), newsprint vitest slice (`node_modules/.bin/vitest run tools/newsprint/web`, 997 expected), `node_modules/.bin/vitest run scripts/` (docat-equivalence green).
- [ ] **Step 4:** Commit: `git commit -m "refactor: every caller rides @zettel/collaboration — butler by relative leaf path per its zero-dep law (row 76)"`.

### Task 3: The tests graduate — vitest in src/, 16 errors fixed, three decouplings

**Files:**
- `git mv` 25 of the 27 test files → `packages/collaboration/src/` (all except `gates.test.ts` → `tools/butler/test/collab-gates.test.ts`, and `reactions.test.ts` which moves but loses its CLI import)
- Create: `packages/collaboration/src/fixtures/*.base.json` (vendored corpus) + a 6-line loader in a shared test helper
- Modify: each moved file — runner conversion + import updates; the 5 error-bearing files get their type fixes

- [ ] **Step 1: Vendor the corpus.** For each of the 10 md-import-importing files, extract every `importMarkdown(<arg>)` call site; generate its base.json NOW with the current `importMarkdown` (a throwaway script run once in the worktree), committed under `src/fixtures/` with names tied to content (`first-principles.base.json`, `small-seed.base.json`, …); replace the calls with `readFileSync` of the fixture. The fixture bytes are today's importer output, frozen — tests assert on the same docs they always did, and row 77 can no longer break them.
- [ ] **Step 2: Per-file conversion recipe** (one file at a time, run after each — never a tree-wide regex):
  - `import { test } from "node:test"` → `import { test } from "vitest"` (keep `node:assert/strict` — vitest fails on any throw; assertions stay byte-identical).
  - `test("name", { timeout: N }, fn)` → `test("name", { timeout: N }, fn)` (vitest supports the options form; verify once on the first file).
  - `t.after(cleanup)` / `TestContext` → try/finally or vitest `onTestFinished` — per-file judgment, no pattern-blind rewrite.
  - Intra-package imports `../src/x.ts` → `./x.js`; cross-package bare specifiers stay.
- [ ] **Step 3: The 16 errors, by root cause:** reply-render.test.ts ×6 → add `kind: "paragraph"` to each `ReplyBlock` literal; append-vocabulary.test.ts ×7 → narrow `ChildNode` with the `revise-containment.test.ts:4` idiom (the 3 TS7006s cascade-clear); append-body-end.test.ts ×1 and reply-blocktype-roundtrip.test.ts ×1 → use the public `edit()` (`client-core.ts:840`) instead of reaching `private commit` (the roundtrip file also gets the real `Allocator` type from `@zettel/model`); id-allocation-reload.test.ts ×1 → handle the `noUncheckedIndexedAccess` undefined arm.
- [ ] **Step 4: The decouplings:** `reactions.test.ts` — read what `readAgent` does and inline its 2–3 relevant lines (or pass the agent explicitly); `gates.test.ts` → `tools/butler/test/collab-gates.test.ts` staying node:test, its `@zettel/*` imports converted to relative `../../../packages/*/src/` paths (bare specifiers are unresolvable in butler), its corpus call replaced by the vendored fixture, its `one-record.ts` import now `./one-record.ts`.
- [ ] **Step 5: Counted runs:** `node_modules/.bin/vitest run packages/collaboration` — expect the moved test population (reconcile the 169-`test(`-calls vs 149-passes delta and STATE it: subtests/describes/skips, whatever it turns out to be); full vitest = 2693 + (moved population) expected, measured; butler = 160 + 3 (`collab-gates`); root `tsc -b` green WITH the tests now inside the project — this line is the row's false-green closure.
- [ ] **Step 6:** Commit: `git commit -m "test(collaboration): the kernel's gates graduate into the root build and the vitest run — 16 type errors fixed, md-import corpus vendored frozen, transport gate lives with the transport (row 76)"`.

### Task 4: Delete tools/collab-proto; the address book updates

**Files:**
- Delete: `tools/collab-proto/` entirely (`git rm -r` the 3 remaining tracked files; `rm -rf` untracked web/dist residue + stale node_modules)
- Modify: `scripts/typecheck-all.mjs:36` (drop the collab-proto target — root `tsc -b` now owns it; fix the `:5` prose that says root has "never once compiled" the kernel), `packages/marginalia/src/comments.ts:154` (cite `packages/collaboration/src/client-core.ts` — re-derive the line numbers), prose sweep of the ~10 comment-only references (`editor-core/store.ts:24,56`, `store.skips.test.ts:5`, `store.test.ts:93`, `island-comment/src/index.ts:273`, `marginalia.test.ts:18`, `mentions.test.ts:313`, `text-diff/src/index.ts:5`, `builder-is-the-only-refuser.test.ts:24,33,37,131` — line 131's restore command must name the NEW path, it is an operational instruction, not history) — present-tense claims update, history stays

- [ ] **Step 1:** Apply; grep sweep `grep -rn "collab-proto" packages/ tools/ scripts/ docs/agents/ CLAUDE.md AGENTS.md *.json *.ts *.yaml` → hits only in history (board receipts, old specs/plans, row-74/75 prose, CLAUDE.md's row-74 line).
- [ ] **Step 2:** `node scripts/typecheck-all.mjs` — green, 2 targets (root now carries the kernel); full vitest; zettel-cli suite.
- [ ] **Step 3:** Commit: `git commit -m "retire: tools/collab-proto — the provisional identity dies with its directory; row 63's collab-proto half discharged (row 76)"`.

### Task 5: Whole-branch verification, mutation, receipt

- [ ] **Step 1:** All suites, counted: root `tsc -b` (kernel + tests inside), `typecheck-all` (2 targets), full vitest (stated arithmetic), zettel-cli **1075** with char **62/62** and refuser **17/17** named explicitly, butler **163**, newsprint `surface.e2e.ts` **9/9**, `docat-equivalence` green.
- [ ] **Step 2:** Whole-branch diff read: the kernel five's diff vs their old selves must be **imports/comments only** (`git diff main:tools/collab-proto/src/client-core.ts HEAD:packages/collaboration/src/client-core.ts` — every hunk is a specifier suffix or a comment); no surviving assertion weakened; the vendored fixtures byte-match a fresh `importMarkdown` run (generate again, `cmp`).
- [ ] **Step 3:** Mutation spot-check: break `doc-dir.ts`'s canonical replay sort (drop the `(seq, agent, counter)` ordering) → expect `store-oracle` AND `docat-equivalence` red; revert. Break `seat-grammar.ts`'s txn-name rule → butler's POST gate red; revert.
- [ ] **Step 4:** Receipt: old package name, `@zettel/collaboration`, every moved gate's new home (the 62/17/store-oracle/docat quartet unchanged in place, the 25 graduated files, `collab-gates` in butler), the 16 errors' five root causes fixed, the three decouplings, the false-green closure line ("root tsc -b now typechecks what it never compiled"), counted arithmetic, the pnpm-install-owed note. STOP for Julian's merge word.
