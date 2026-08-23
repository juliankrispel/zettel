# Retire tools/collab-proto/web (Row 74) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the old browser client and seam demo (`tools/collab-proto/web/`) — ADR 023's last arrival-order materializer — after first moving `reliable-post.ts` and its behavioral gates into Newsprint, its only real consumer.

**Architecture:** `reliable-post.ts` has zero consumers inside `web/` and one production consumer in `tools/newsprint/web/main.ts` — it is a Newsprint module living in the wrong directory, so it MOVES (with its gates translated node:test → vitest). Everything else in `web/` is subject-dead: `main.ts` (second browser adapter), `seam-demo.ts` (the last `applyExternal` arrival-order fold), their HTML/build/serve/tsconfig, and the tests whose subject they are. ADR 023 §Scope pre-authorizes this and pre-rules the two pin files: when they go red because the demo is gone, DELETE them, never adjust an assertion. `tools/collab-proto/src` is preserved untouched.

**Tech Stack:** vitest (root config; `tools/newsprint/web/**/*.test.ts` is in its include), node:test for collab-proto (`node --import tsx --test test/*.test.ts`), Playwright for newsprint e2e.

**Spec:** Board row 74 (`docs/task-board.md:305`) is the spec; ADR 023 `docs/decisions/023-editor-derives-from-store.md:248-262` (Scope: the tripwire ruling); kickoff riders: readReplies comments update in the removal commit, the inversion plan/spec's per-project typecheck table loses its `(+ web)` row deliberately with a note.

## Global Constraints

- One branch: `cc/retire-collab-web`, worktree `.worktrees/retire-collab-web`. Never run pnpm in the worktree; workspace links verified inside it.
- Do not disturb the inversion's identical/zero-added baseline: **no transaction-byte or convergence behavior changes** — this slice deletes surfaces and moves one client-side module verbatim.
- `tools/collab-proto/src/**` is preserved. Rows 78–84 stay frozen; findings are reported, not fixed.
- Counted baselines, measured in the worktree at merge base `e7c7132b`: collab-proto **162**, newsprint `surface.e2e.ts` **9** (from row 73's post-merge run; re-run after changes), full vitest (measured in Task 0's background run — record before proceeding to deletion).
- No zettel-cli version bump: its only change is one stale build-comment; nothing user-visible.
- Comment policy (row-73 precedent): present-tense **reachability claims** naming the demo are updated; past-tense historical narrative may keep naming the dead.

---

### Task 1: Move reliable-post into Newsprint, gates first

**Files:**
- Create: `tools/newsprint/web/reliable-post.ts` (moved verbatim from `tools/collab-proto/web/reliable-post.ts`, header comment updated to name Newsprint as owner)
- Create: `tools/newsprint/web/reliable-post.test.ts` (the 2 gates from `tools/collab-proto/test/reliable-post.test.ts`, translated to vitest: `import { test, expect } from "vitest"` — keep the assertions' meaning byte-equivalent: "flushForUnload sends still-pending writes through sendBeacon" and "flushForUnload stops at the first rejected beacon and keeps that write queued")
- Modify: `tools/newsprint/web/main.ts:100` — import becomes `./reliable-post.ts`
- Modify: `tools/newsprint/web/commit-scheduler.ts:24` — if its own `WireFile` is shape-identical, replace with `import type { WireFile } from "./reliable-post.ts"`; if it differs in any member, LEAVE IT and note the difference in the receipt
- Delete: `tools/collab-proto/web/reliable-post.ts`, `tools/collab-proto/test/reliable-post.test.ts` (`git rm`)

- [ ] **Step 1:** `git mv tools/collab-proto/web/reliable-post.ts tools/newsprint/web/reliable-post.ts`; adjust its header comment (owner is Newsprint; the butler POST queue serves the maintained surface).
- [ ] **Step 2:** Rewrite the 2 gates as `tools/newsprint/web/reliable-post.test.ts` under vitest; `git rm tools/collab-proto/test/reliable-post.test.ts`.
- [ ] **Step 3:** Update `main.ts:100` and reconcile `commit-scheduler.ts`'s `WireFile` per the rule above.
- [ ] **Step 4:** Run: `node_modules/.bin/vitest run tools/newsprint/web/reliable-post.test.ts` (expect 2/2) and the full newsprint-web vitest slice `node_modules/.bin/vitest run tools/newsprint/web` (expect no regressions); `node --import tsx --test test/*.test.ts` in `tools/collab-proto` (expect 160 = 162 − 2).
- [ ] **Step 5:** Commit: `git commit -m "newsprint: reliable-post moves home — its one consumer owns it, gates ride along as vitest (row 74)"`.

### Task 2: The deletion — web/ dies, tripwires fire and are deleted per their own ruling

**Files:**
- Delete (`git rm`): `tools/collab-proto/web/main.ts`, `web/index.html`, `web/seam-demo.ts`, `web/seam-demo.html`, `web/seam-demo-doors.ts`, `web/build.mjs`, `web/serve.mjs`, `web/tsconfig.json`; `tools/collab-proto/test/seam-demo-doors.test.ts` (7 tests), `tools/collab-proto/test/web-door-provenance.test.ts` (2 tests); `packages/view-dom/src/mount.sibling-order.test.ts` (2 tests — its own header rules whole-file deletion; before deleting, READ its second test: if "anchor-local order-free" asserts a property of the mount independent of the seam demo, move that one test into an existing view-dom mount test file instead of losing it, and say so in the receipt)
- Delete: `tools/collab-proto/test/jsdom.d.ts` IF nothing but seam-demo-doors.test.ts references it (grep first); `rm -rf tools/collab-proto/web/dist` (untracked build output); `tools/collab-proto/demo/` + the `seed` script IF `demo/base.json` has no consumer outside the deleted web surface (grep first — if anything else reads it, leave both and note)
- Modify: `tools/collab-proto/test/sibling-order-live.test.ts` — delete rows 2 and 3 (`:88`, `:106`, the seam-demo pins); keep row 1 (the Store leg, held indefinitely); update its header per its own L34-35 instruction
- Modify: `tools/collab-proto/package.json` — drop scripts `build:web`, `web`, `typecheck:web` (and `seed` if demo/ dies); description loses "and the browser client"
- Modify: `scripts/typecheck-all.mjs:37` — remove the `collab-proto (web)` target
- Modify (comment/instruction sweep, same commit — these are the present-tense reachability claims): `CLAUDE.md:112` (Julian edits live in Newsprint via `zettel edit`/`zettel serve`, not `tools/collab-proto/web` + butler :4321), `tools/collab-proto/README.md:3` (drop the browser-client clause), `packages/marginalia/src/comments.ts:1283` and `packages/marginalia/src/reply-boundary.test.ts:165` (readReplies reachability: now `zettel read --comments --show-deleted` and Newsprint only), `tools/newsprint/web/boot.ts:24` (drop `tools/collab-proto/web/main.ts` from the carriers list), `tools/zettel-cli/build.mjs:112` (the "three web/ surfaces" note is two retirements stale — reword to Newsprint-only), `tools/butler/test/butler.test.ts:612` (playground clause goes past-tense)
- Leave (historical narrative): `packages/view-dom/src/mount.ts:1078`, `packages/editor/src/editor.ts:100`, `packages/view-dom/src/mount.selection-offsets.test.ts:10`, `docs/collab-proto-report.md`, verdict docs, old specs

- [ ] **Step 1:** The conditional greps: `jsdom.d.ts` references; `demo/base.json` consumers. Decide and record.
- [ ] **Step 2:** `git rm` the file list; apply the two test-file surgeries (sibling-order-live rows; view-dom pin per its reading); package.json + typecheck-all.mjs; the comment sweep.
- [ ] **Step 3:** Run: collab-proto suite (expect 149 = 160 − 7 − 2 − 2); `node_modules/.bin/vitest run` full (expect baseline − 2 view-dom pins + 2 reliable-post, net unchanged — unless the anchor-local test moved, then state the arithmetic); `node_modules/.bin/tsc --noEmit -p tools/collab-proto/tsconfig.json` clean; root `node_modules/.bin/tsc -b` clean; `node scripts/typecheck-all.mjs` green with 3 targets.
- [ ] **Step 4:** Sweep: `grep -rn "collab-proto/web" tools/ packages/ scripts/ CLAUDE.md package.json tsconfig.json vitest.config.ts` — hits may remain only in historical narrative and docs/ (list them in the receipt).
- [ ] **Step 5:** Commit: `git commit -m "retire: tools/collab-proto/web — the last arrival-order materializer dies, tripwires fired and deleted per ADR 023's own ruling (row 74)"`.

### Task 3: ADR 023 third amendment + the typecheck table loses its (web) row

**Files:**
- Modify: `docs/decisions/023-editor-derives-from-store.md:248-262` — append a dated Scope amendment: the seam demo retired by deletion (row 74, date, merge pending), the divergence class is now unconstructible on every surface, both pin files fired and were deleted per this section's own ruling; the Store (`packages/editor-core/src/store.ts`) is the only materializer.
- Modify: `docs/superpowers/specs/2026-08-18-unplaced-islands-design.md:372` — `tools/collab-proto` (+ web) row loses the `(+ web)` half, with an inline note "(web retired by row 74, 2026-08-23)".
- Modify: `docs/superpowers/plans/2026-08-18-unplaced-islands.md:36-39` and `:927-930` — same deliberate note on the per-project typecheck lists.

- [ ] **Step 1:** Write the three edits.
- [ ] **Step 2:** Commit: `git commit -m "docs: ADR 023 scope amendment + typecheck tables lose the (web) row deliberately (row 74)"`.

### Task 4: Whole-branch verification and receipt

- [ ] **Step 1:** Full suites, counted: collab-proto 149; vitest full (stated arithmetic); newsprint `surface.e2e.ts` 9/9 (repo root, `ZETTEL_NO_BROWSER=1`); zettel-cli 1073 (background, untouched but the wave law counts it); butler 160 (untouched; cheap).
- [ ] **Step 2:** Whole-branch diff read (`git diff main...HEAD`): no `tools/collab-proto/src` production change beyond zero; no assertion weakened in a surviving test; the moved module byte-diff is header-comment-only.
- [ ] **Step 3:** Mutation spot-check on the moved gates: break `flushForUnload`'s stop-at-first-rejection (make it continue past a rejected beacon) and confirm the translated vitest gate reds; revert.
- [ ] **Step 4:** Receipt: what died (each file), why (ADR 023's own scope ruling + row 74), where each gate went (moved: reliable-post ×2 → newsprint vitest; expired by their own ruling: view-dom pin file, sibling-order-live rows 2-3, seam-demo-doors ×7, web-door-provenance ×2), counted arithmetic, sweep residue list. STOP for Julian's merge word.
