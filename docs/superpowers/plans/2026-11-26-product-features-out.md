# Product Features Out of Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove question cards, marginalia, the seat-name grammar and old-product references from `packages/`, leaving everything else behaving exactly as before.

**Architecture:** Pure deletion and rewording. Each task removes one feature end to end (source, options, exports, tests, fence rows) so the tree is green after every task. No new extension points.

**Tech Stack:** TypeScript, pnpm workspace, vitest. Checks: `node scripts/typecheck-all.mjs` and `node scripts/with-fresh-tmpdir.mjs npx vitest run`.

**Spec:** `docs/superpowers/specs/2026-11-26-product-features-out-design.md`

## Global Constraints

- Typecheck prints `typecheck-all: clean`; full suite has 0 failed, after every task.
- A test is deleted only when it exists solely for a removed feature. No other test changes an assertion. A test that mixes a removed feature with something kept loses only the removed cases.
- No behaviour change to what remains. Suggested edits, attribution rendering, show-deleted, `in-reply-to`, the comment/table/figure packages: untouched.
- No new exports, options or extension points.
- `@zettel/model` stays free of DOM and Node APIs. The editor-core purity gate (`packages/editor-core/src/txn-loop.purity.test.ts`) scans source text, comments included, for DOM identifiers such as the word "document": write "doc" in editor-core comments.
- The fences in `scripts/` stay green (`whole-record-scan.ts` with `whole-record-allowlist.ts`, `test-files-are-reachable.test.ts`, `reading-hint-sites.test.ts`); an allowlist row that names removed code is removed in the same task.
- Targeted edits only. No sed/perl/scripted sweeps over source.
- Stage paths explicitly; never `git add -A` or `git add .`. Never push. Do not run `pnpm` commands.
- `packages/*/dist` is build output and is not edited.
- Every commit message ends with the trailer `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.

## Review Focus

1. A mount or editor option that survives with no implementation behind it (for example `onOptionTap` still in an options type) — expected: gone from types, exports and docs together.
2. A list item carrying leftover `kind` / `status` / `chosen` / `recommended` attributes — expected: it renders as an ordinary list item, with no card DOM and no error.
3. A document containing a block of type `marginalia` — expected: treated like any unknown block type by containment (the existing invalid-nesting repair), never a crash.
4. An agent name with characters unsafe in a CSS class (`cc/perf`, spaces, non-ASCII, empty) — expected: the author class on inserted/deleted text is still a valid, stable class token.
5. A figure whose `src` is not under `assets/` — expected: it exports as a markdown image with that `src`.

---

### Task 1: Remove question cards

**Files:**
- Delete: `packages/view-dom/src/question-card.test.ts`, `packages/view-dom/src/question-card.perf.test.ts`, `packages/view-dom/src/question-tap.test.ts`
- Modify: `packages/view-dom/src/render.ts`, `packages/view-dom/src/reconcile.ts`, `packages/view-dom/src/mount.ts`, `packages/view-dom/src/input.ts`, `packages/view-dom/src/index.ts`, `packages/editor/src/editor.ts`, `packages/editor/src/block-insertion.ts`, `packages/model/src/attribution.ts`, `packages/model/src/reading.ts`
- Modify (question cases only): `packages/view-dom/src/incremental-gate.test.ts`, `packages/view-dom/src/render.test.ts`, `packages/view-dom/src/reading-migration.test.ts`, `packages/view-dom/src/mount.gboard.test.ts`, `packages/model/src/reading.test.ts`, `packages/model/src/marks.test.ts`, `packages/model/src/attribution.test.ts`, `packages/markdown/src/round-trip.test.ts`, `packages/fuzz/src/projector-fallback.test.ts`, `packages/editor/src/input-rule-ops.test.ts`
- Modify: `scripts/whole-record-allowlist.ts` (the `packages/view-dom/src/render.ts :: doc.markOps` row for `mayHoldAQuestion`, if that read goes away)

**Interfaces:**
- Consumes: nothing.
- Produces: `MountOptions` without `onOptionTap` / `onQuestionOther`; no `QuestionTarget` type; `Editor` without the question pass-throughs; `view-dom`'s index without question exports. Later tasks rely on `render.ts` no longer containing `decorateQuestion`.

- [ ] **Step 1: Write the test that pins the after-state.** In `packages/view-dom/src/render.test.ts`, add `test("a list item with leftover question attributes renders as an ordinary list item")`: build a doc with a list item whose marker carries marks `kind="question"`, `status="open"`, and two child items with `recommended` / `chosen`; render; assert the list item element has no descendant with a `data-z-card` or card-part attribute, no `<button>` other than what an ordinary list item has, and its text content equals the item's text.
- [ ] **Step 2: Run it.** `npx vitest run packages/view-dom/src/render.test.ts` — expected: FAIL (card DOM present).
- [ ] **Step 3: Remove the feature.** Delete `decorateQuestion` and everything only it uses in `render.ts` (including `CARD_PART_ATTR` and the `mayHoldAQuestion` gate), the card-part cases in `reconcile.ts`, `QuestionTarget` + the two options + their handlers + the question branches of the click handler in `mount.ts`, the pass-throughs in `editor.ts`, the `kind=question` exclusion in `block-insertion.ts`, and any question-only export. In `model/src/attribution.ts` remove `resolveAmongSiblings` only if no non-test caller remains; same test for the question-related code in `model/src/reading.ts`. Delete the three question test files. In the mixed test files, remove only the question cases.
- [ ] **Step 4: Verify.** `node scripts/typecheck-all.mjs` → `typecheck-all: clean`; `node scripts/with-fresh-tmpdir.mjs npx vitest run` → 0 failed. `grep -rIn "[Qq]uestion" packages --include='*.ts' | grep -v /dist/` shows only the new test and uses of the word unrelated to the card feature; list what remains in the report.
- [ ] **Step 5: Commit** `view-dom, editor, model: remove question cards`.

### Task 2: Remove marginalia

**Files:**
- Modify: `packages/projection/src/corrections.ts`, `packages/editor/src/block-insertion.ts`, and every other non-dist file under `packages/` and `scripts/` that mentions `marginalia` (about 20 files; most are comments).

**Interfaces:** Consumes Task 1's tree. Produces a `CONTAINMENT` root row without `marginalia`.

- [ ] **Step 1: Write the failing test.** In the projection package's corrections test file, add `test("a marginalia block is an unknown type: it is not a valid child of root by name")`: assert `canContain("root", "marginalia")` equals `canContain("root", "no-such-type")`, and that projecting a doc with one `marginalia` marker does not throw.
- [ ] **Step 2: Run it** — expected: FAIL on the first assertion.
- [ ] **Step 3: Remove** the `marginalia` entry from `CONTAINMENT`, the exclusion in `block-insertion.ts`, and reword or delete each comment that mentions it. If a test exists solely for marginalia, delete it; if a test uses `marginalia` merely as a sample block type, leave the test and say so in the report.
- [ ] **Step 4: Verify** typecheck and suite as in Task 1; `grep -rIn marginalia packages scripts | grep -v /dist/` shows only the new test.
- [ ] **Step 5: Commit** `projection, editor: remove the marginalia block type`.

### Task 3: Seat grammar out of rendering; figure export without the asset-path rule

**Files:**
- Modify: `packages/view-dom/src/render.ts` (mention chip, author class slug), `packages/markdown/src/from-doc.ts` (figure-as-image rule)
- Test: `packages/view-dom/src/render.test.ts`, the markdown package's from-doc test file

**Interfaces:** Consumes Task 1's `render.ts`. Produces `authorClassSlug(agent: string): string` (module-private unless a test needs it exported from the file, never from the package index).

- [ ] **Step 1: Write the tests.**
  - `test("the author class is a valid class token for any agent name")`: for agents `"cc/perf"`, `"Ada Lovelace"`, `"é"`, `""`, `"a.b:c"`, render deleted text by that agent with show-deleted on; assert the `<del>` element's author class matches `/^del-author-[a-z0-9_-]+$/`, that two different agents get different classes, and that the same agent gets the same class on two renders.
  - `test("a figure exports as a markdown image whatever its src path")`: a figure island with `src: "https://example.test/x.png"` and one with `src: "assets/abc.png"` both export as `![…](src)`.
- [ ] **Step 2: Run them** — record which fail before the change (the second is expected to fail for the non-`assets/` path; the first may already pass for some names).
- [ ] **Step 3: Implement.** Derive the author class from the raw agent name with one small slug function that needs no knowledge of any name grammar (lower-case ASCII letters and digits kept, every other run of characters becomes `-`, plus a short stable hash suffix of the full name so distinct names never collide and the empty name is still a token). Remove comments and code in the mention-chip path that assume a `cc/perf`-style grammar; the chip stays keyed by its props. In `from-doc.ts`, drop the `assets/<sha256>` pattern test: a figure with a `src` exports as an image.
- [ ] **Step 4: Verify** typecheck and suite. If an existing test pinned the old class string for a specific agent, update that expected string only and list it in the report.
- [ ] **Step 5: Commit** `view-dom, markdown: author classes and figure export without product conventions`.

### Task 4: Old-product names out of comments and strings

**Files:** every non-dist file under `packages/` and `scripts/` matching `newsprint`, `colophon`, `meki`, `zettel-cli`, `tools/zettel` (case-insensitive; about 50 files, about 80 lines).

**Interfaces:** none. Comments and strings only; no code path changes.

- [ ] **Step 1: List the sites.** `grep -rIniE "newsprint|colophon|meki|zettel-cli|tools/zettel" packages scripts | grep -v /dist/ | grep -v node_modules` — save the count.
- [ ] **Step 2: Reword each one by hand.** A comment that explains the code keeps its explanation without the product name ("the host app", "a CLI"). A comment that only narrates history is deleted. A string literal that is a test fixture name may stay only if changing it would change an assertion's meaning; list any that stay.
- [ ] **Step 3: Verify.** The grep from Step 1 returns nothing (or only the listed exceptions). Typecheck and suite green. `git diff --stat` shows no file under a `dist/` directory.
- [ ] **Step 4: Commit** `comments: describe the code, not the product it came from`.

### Task 5: ADR citations

**Files:** every non-dist file under `packages/` and `scripts/` matching `ADR [0-9]` (about 115 files, about 330 lines). Do it in two commits: (a) `model`, `projection`, `editor-core`, `text-diff`, `scripts`; (b) `view-dom`, `editor`, `markdown`, the three island packages, `test-islands`, `fuzz`.

**Interfaces:** none. Comments only.

- [ ] **Step 1: Confirm the premise.** `ls docs` shows no `decisions` or `adr` directory. If one exists, stop and report: citations to ADRs that exist stay.
- [ ] **Step 2: Rewrite each citation by hand.** Where the comment already states the rule and merely cites the ADR, drop the citation ("— see ADR 004" removed; "Frozen — see ADR 004" becomes a sentence saying what must not change and why, if the surrounding comment gives the why, otherwise just "Stable contract: island packages depend on this shape."). Where the comment is ONLY a citation, replace it with one sentence stating the rule, taken from the code it sits on; if the rule cannot be read off the code, leave the comment unchanged and list the file:line in the report under "could not restate".
- [ ] **Step 3: Verify.** `grep -rIn "ADR [0-9]" packages scripts | grep -v /dist/` returns only the "could not restate" list. Typecheck and suite green.
- [ ] **Step 4: Commit** twice, as split above: `comments: state the rule instead of citing a decision record (core)` and `… (view, editor, islands, fuzz)`.

### Task 6: Final sweep

**Files:** `scripts/whole-record-allowlist.ts` and any file a previous task left inconsistent.

- [ ] **Step 1: Search.** Run the spec's final search over `packages/` and `scripts/` (non-dist): `question`, `marginalia`, `newsprint`, `colophon`, `meki`, `zettel-cli`, and the seat grammar (`cc/`). Report every remaining hit with a reason.
- [ ] **Step 2: Dead code.** For each symbol removed in Tasks 1–3, confirm no export, type, option, CSS class name or test helper for it remains (`grep` the symbol names from the task reports).
- [ ] **Step 3: Fences and checks.** `node scripts/typecheck-all.mjs`; `node scripts/with-fresh-tmpdir.mjs npx vitest run`; paste both summary lines. Report the test count against the count before Task 1 and account for the difference by deleted file.
- [ ] **Step 4: Commit** anything fixed: `sweep: nothing left of the removed features`.
