# Retire the Homepage-Only Gloss Tail (Row 75) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove `packages/island-gloss`, `packages/marginalia/src/annotations.ts` (`readGlosses`/unified annotation affordances), the CLI's gloss registration and dependencies, and the obsolete gloss tests — under a byte gate proving the frozen `site/homepage.zettel` reads, serializes, and digests identically before and after, and with ADR 019's headline behavior keeping named, maintained, executable gates.

**Architecture:** The registration is behaviorally inert by construction — the projection's unregistered-island fallback (`projector.ts:252-262`, `repairs.ts:58-60`) is byte-equal to gloss's own pass-through facet, and the CLI renderer never consults `islandType` (`reading.ts:33` collapses every island to `🗨`). So the double characterization is expected green on both arms; ANY red is a stop-and-report, never a gate adjustment. ADR 019's proof does not need porting: `gloss-migration-lww.test.ts` already left the primary with the homepage tool, and the headline behavior is gated island-free by `packages/fuzz/src/retirement-convergence.test.ts` (serialize/deserialize under agent-order permutations, 300 runs) and against the MAINTAINED comment island by `retract-honesty.test.ts`'s comment arm — the deliverable is naming them in ADR 019 and the receipt, since ADR 019 currently cites a file that no longer exists.

**Spec:** Board row 75 (`docs/task-board.md:305`) · ADR 019 (`docs/decisions/019-retirement-by-name.md`) · inventory: rows §1-7 of this session's recon (importers, fallback layers, digest machinery).

## Global Constraints

- Branch `cc/retire-gloss-tail`, worktree `.worktrees/retire-gloss-tail`; no pnpm in the worktree; workspace links verified in-worktree.
- **Nothing under `site/` is touched, ever.** The bytes-on-disk digest gate proves it.
- If ANY characterization byte moves: STOP and report; do not weaken the gate. Rows 78-85 stay frozen.
- Baselines (measured post-row-74 on main): vitest **2702 pass / 6 skip**, zettel-cli **1073**, collab-proto **149**, butler **160**.
- Goldens, measured 2026-08-23 in this worktree at merge base `d4e588fa` (deterministic: two byte-equal runs verified):
  - bytes-on-disk `digestOf(site/homepage.zettel)` = `976c8ee4a85fff5746f74dff209a8f6b423d174c08da8b724110c63ed0f43afb` (165 txn files + base.json)
  - `read` stdout sha256 = `524f9497e3241bb58e50b6e62d420e0a1e56248af07441af2b4d3c0e3d7a8cbd`
  - `read --show-deleted` = same as `read` (the flag is inert without `--comments`; recorded as a finding, not changed)
  - `read --comments` = `84d1d0e4d18ff4745a0f9658155f223ea5bf10155dd7073f00b3db1cbf383100`
  - `read --comments --show-deleted` = `2043ca1d57557c060298489e00e5224f9b6da85c3dc2a10b4fee0fc0231035ae` (differs from plain `--comments`: 23,627 vs 19,535 bytes — the flag is live here)
  - serialization: the `--handles --json` reading token = `r1:177:1c002b4353901cb8ac9fd728bf2f55e5906b5310163a5233b416319b7d8a53fb` (`sha256(serialize(doc))`)
- No zettel-cli version bump unless a characterization surprises us: the registration removal is observable by nothing the gate can't see (proven, not assumed) and `@zettel/island-gloss` was never published (`publish-fences` guards it private).

---

### Task 1: The freeze gate, committed green on the WITH-registration arm

**Files:**
- Create: `tools/zettel-cli/test/homepage-frozen.test.ts` (node:test)

- [ ] **Step 1:** Write the gate — five assertions against the goldens above, driving the real CLI over `site/homepage.zettel` resolved from the repo root (pattern: `gloss-island.test.ts`'s `run()` helper; `digestOf` from `./txn-digest.ts`). Header states: this is row 75's byte gate; the record is frozen by CLAUDE.md decree, so pinning exact digests to it is pinning our own frozen data, and a red here means STOP AND REPORT, never re-record.
- [ ] **Step 2:** Run it: `node --import tsx --test test/homepage-frozen.test.ts` — 5/5 green with gloss registration still present (arm one of the double characterization).
- [ ] **Step 3:** Commit: `git commit -m "test(cli): freeze gate over site/homepage.zettel — arm one, gloss registered (row 75)"`.

### Task 2: The deletion — arm two must hold byte-for-byte

**Files:**
- Delete (`git rm`): `packages/island-gloss/` (package.json, src/index.ts, src/index.test.ts [5 tests], tsconfig.json, tsbuildinfo), `packages/marginalia/src/annotations.ts`, `packages/marginalia/src/annotations.test.ts` [3 tests], `tools/zettel-cli/test/gloss-island.test.ts` [3 tests], `tools/zettel-cli/test/registration-probe.mjs`
- Modify: `tools/zettel-cli/src/index.ts:15` (drop the import) and `:77` (drop `registerGlossIsland()`); `packages/marginalia/src/index.ts:5` (drop the annotations re-export); `packages/marginalia/src/retract-honesty.test.ts` (drop the gloss import at `:7`, the `registerGlossIsland()` in `beforeAll` at `:22`, and the one gloss test at `:104` — the four comment tests stay byte-untouched); `packages/marginalia/package.json:11,18` and `tools/zettel-cli/package.json:29` (drop the `@zettel/island-gloss` declarations); `scripts/publish-fences.test.ts:72,77` ("eleven" → "ten", drop `"island-gloss"` from the exhaustive `fenced` array)
- Untouched, by name: everything under `site/`; `packages/model/src/mark-retirement.test.ts`, `packages/projection/src/mark-index-retirement.test.ts` (their `"gloss"` strings are arbitrary mark-type vocabulary, not claims — noted in receipt, not renamed); `packages/fuzz/src/retirement-convergence.test.ts`; `tools/zettel-cli/test/mark-set-retires.test.ts`; `tools/collab-proto/test/seat-grammar.test.ts` (reads the frozen record's txns — must stay green)

- [ ] **Step 1:** Apply the deletions and edits. Also update the one prose mention: `tools/zettel-cli/test/unplaced-threads.test.ts:88` (comment naming `readGlosses` among reader implementations).
- [ ] **Step 2:** **Arm two:** re-run `test/homepage-frozen.test.ts` — 5/5 green with registration gone. Any red → stop, report, revert nothing.
- [ ] **Step 3:** Counted suites: vitest full = 2702 − 5 (island-gloss) − 3 (annotations) − 1 (retract-honesty gloss arm) = **2693** expected (publish-fences edited in place, count unchanged); zettel-cli = 1073 − 3 (gloss-island) + 5 (homepage-frozen) = **1075** expected; collab-proto **149**; butler **160**. Typecheck: root `tsc -b` (marginalia is referenced) and `pnpm`-free per-package `tsc --noEmit -p` for zettel-cli. Grep sweep: `grep -rn "island-gloss\|registerGlossIsland\|readGlosses\|readMarginalia" packages/ tools/ scripts/` → hits only in history/receipt docs.
- [ ] **Step 4:** Commit: `git commit -m "retire: the homepage-only gloss tail — island-gloss, annotations reader, CLI registration; the frozen record reads byte-identical without it (row 75)"`.

### Task 3: ADR 019 keeps a named executable heir

**Files:**
- Modify: `docs/decisions/019-retirement-by-name.md` — dated amendment to the Gates section: `gloss-migration-lww.test.ts` retired with the homepage tool (2026-08-19) and the gloss island retired in row 75; the headline behavior — retirement wins across serialize/deserialize regardless of agent ordering — is gated by `packages/fuzz/src/retirement-convergence.test.ts` (property-based, 300 runs, four agents spanning the pidCompare range, canonical-serialize order included by name) and `packages/marginalia/src/retract-honesty.test.ts` (the same failure shape against the maintained comment island, full round trip, below-sorting re-anchoring agent), with `packages/model/src/mark-retirement.test.ts`, `packages/projection/src/mark-index-retirement.test.ts`, and `tools/zettel-cli/test/mark-set-retires.test.ts` holding the permutation/index/CLI arms.

- [ ] **Step 1:** Run the named heirs and record counts: `node_modules/.bin/vitest run packages/fuzz/src/retirement-convergence.test.ts packages/model/src/mark-retirement.test.ts packages/projection/src/mark-index-retirement.test.ts packages/marginalia/src/retract-honesty.test.ts` and `node --import tsx --test test/mark-set-retires.test.ts` in zettel-cli.
- [ ] **Step 2:** Write the amendment; commit: `git commit -m "docs(ADR 019): gates section names the maintained heirs — the gloss-era gate files are retired by name (row 75)"`.

### Task 4: Whole-branch verification and receipt

- [ ] **Step 1:** Whole-branch diff read; `git diff main...HEAD -- site/` must be EMPTY.
- [ ] **Step 2:** Mutation spot-check on the freeze gate: temporarily append a byte to a COPY-based fixture? No — the gate reads the real frozen record, and mutating it is forbidden. Instead prove the gate watches the record by pointing it at a tampered COPY in a temp dir (copy record, flip one byte in one txn, run the gate's helper functions against the copy, expect the digest/read hashes to differ). This proves red-capability without touching `site/`.
- [ ] **Step 3:** Receipt: what died, the double-characterization result (both arms green, goldens quoted), ADR 019's named heirs, counted arithmetic, the `--show-deleted`-is-inert-without-`--comments` finding (frozen, not fixed), fossil `"gloss"` vocabulary noted. STOP for Julian's merge word.
