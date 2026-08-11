# The whole-record door and the grandfather ratchet — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make an unbounded read on the keypress surface *unwritable* rather than merely detected, by shipping a named whole-record door, a grandfathered allowlist that can only shrink, and a scan gate proven to fail in both directions.

**Architecture:** A denylist of receipted banned names is scanned across four fenced directories on every test run. Every existing call site is enumerated in a typed allowlist with a class (`migrate` / `by-design`) and, for by-design rows, a `expiresWith` token the gate resolves against real source observables — so a justification that dies takes its row's class with it. The allowlist is the migration backlog; each future migration is a ratchet turn.

**Tech Stack:** TypeScript (ES2022 lib), vitest, pnpm workspaces. Repo-level gate lives in `scripts/` (already collected by `vitest.config.ts`'s `scripts/**/*.test.ts` include).

**Spec:** [docs/superpowers/specs/2026-08-11-whole-record-door-design.md](../specs/2026-08-11-whole-record-door-design.md). Read it before Task 0. Its Decisions section is the authority on *why*; this plan is only *how*.

## SCOPE CALL — overrule this first if you disagree

The spec does not say whether the door module ships with callers. This plan takes the smallest
honest reading: **the module is created and given exactly one real caller, outside the fence** —
the CLI's `stat` verb (`tools/zettel-cli/src/index.ts:539-546`), which counts runs and mark ops and
is a whole-record read by definition. `fsck` / `stat` is named in the roadmap's own door task.

Why not zero callers: a door nothing walks through is not proven to open, and D6's deferral of the
runtime sink rests on the module being a real single insertion point.
Why not many: migrating fenced files is migration, which this slice excludes by its own doctrine.

If you want the module deferred entirely to the first graduation (D5), delete Task 2 and the plan
still stands — the ratchet does not depend on it.

## Global Constraints

- **Branch:** `agent/whole-record-door`, off `origin/main` at `e08f336`, in the worktree
  `/Users/juliankrispel/projects/zettel/.worktrees/whole-record-door`. Upstream is deliberately
  unset. **Nothing is pushed** — pushing is Julian's call alone, in his own words.
- **Measured baseline, verified in this worktree before any edit:** `tsc -b` exit 0 (run it
  unpiped), suite 246 files / 1886 tests passed, 1 file + 6 tests skipped, 124s.
- **The allowlist counts CALL SITES (regex occurrences after comment-stripping), never lines.**
  Three different numbers appeared while scoping this — 15, 46, 44 — and each measured a different
  thing. `grep -c` counts *lines containing a match*; a line carrying two sites counts once
  (`threads.ts` is exactly such a line). **44 is the baseline.** If your first scan reports 46, you
  built a line-counter.
- **Do not touch the shipped exact-zero gates.** `packages/view-dom/src/reading-migration.test.ts`
  and `packages/model/src/reading.test.ts` assert `runs()` at exactly zero. Where a count is already
  zero, exact-zero is stronger than a ratchet and this slice adds nothing to it.
- **No runtime sink.** No `WholeRecordSink`, no optional sink parameters, no shadow of the
  mechanism (spec D6). The successor slice is pre-ruled: a separate sink, never `FallbackSink`.
- **No migrations.** Row 2 and `enumerateHostBindings` are the *next* slices. If you find yourself
  editing `mount.ts` or `editor.ts` to reduce a count, stop — you are doing the next slice.
- **Prove every gate red first**, then prove it red *for the right reason* by deleting the guarded
  line. A gate that has never been observed failing is not a gate.
- **`cd X && cmd` is banned.** The nvm-wrapped `cd` exits non-zero without a `.nvmrc` and silently
  skips the command — this fired twice while setting up this very worktree. Use `pnpm -C <dir>`,
  `git -C <dir>`, absolute paths, or `;`.
- **Never read an exit status through a pipe.** `cmd | tail; echo $?` reports `tail`'s status. Run
  the command unpiped when you need its status. This also fired during setup.
- **Never `git add -A` or `git add .`** — stage paths explicitly. Record files may appear at any
  moment from other live seats.
- **The code in this plan is UNVERIFIED against the toolchain.** It was written by reading the repo,
  not by running it. On this project, plan snippets caused four of one slice's defects. If a snippet
  does not compile or contradicts the code you find, **the plan is wrong, not the repo.** Fix it,
  keep going, and say so in the task report.

**Run the suite:** `pnpm -C <worktree> test` · **one file:** `pnpm -C <worktree> exec vitest run <path>` · **one test:** `pnpm -C <worktree> exec vitest run <path> -t "<name>"` · **typecheck:** `pnpm -C <worktree> exec tsc -b` (unpiped)

## File Structure

| file | responsibility |
|---|---|
| `packages/model/src/whole-record.ts` (create) | The door. Named wrappers for whole-record reads; the single future sink insertion point |
| `packages/model/src/whole-record.test.ts` (create) | The door's behaviour: wrappers return what the raw reads return |
| `packages/model/src/index.ts` (modify) | Export the door |
| `tools/zettel-cli/src/index.ts` (modify) | `stat` becomes the door's first caller |
| `scripts/whole-record-allowlist.ts` (create) | The typed allowlist: rows, classes, expiry anchors, receipts. **Data only, no logic** |
| `scripts/whole-record-scan.ts` (create) | The scanner: strip comments, count occurrences per (file, callee). **Logic only, no data** |
| `scripts/whole-record-fence.test.ts` (create) | The gate: ratchet comparison, anchor resolution, both injection proofs |

Allowlist and scanner are split deliberately: the data file is edited by every future ratchet turn,
the logic file should not be. A reviewer of a migration diff should see only row counts change.

---

### Task 1: The scanner — count call sites, not lines

**Files:**
- Create: `scripts/whole-record-scan.ts`
- Test: `scripts/whole-record-fence.test.ts` (created here, grows through Task 5)

**Interfaces:**
- Produces: `BANNED_NAMES: readonly BannedName[]`, `type BannedName`, `FENCED_DIRS: readonly string[]`, `stripComments(src: string): string`, `scanFence(repoRoot: string): ScanRow[]` where `ScanRow = { file: string; callee: BannedName; count: number }` (file is repo-relative, POSIX separators; rows sorted by file then callee).

- [ ] **Step 1: Write the failing test**

```ts
// scripts/whole-record-fence.test.ts
import { test, expect } from "vitest";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments, scanFence, BANNED, BANNED_NAMES } from "./whole-record-scan.js";
// BANNED / BANNED_NAMES are unused until Task 5's injection proofs. Imported here so the import
// line is written once; if your linter objects to unused imports, add them in Task 5 instead.

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// A REGEX IS AN IMPLEMENTATION; THE CORPUS IS THE CONTRACT. These assert what the module's own
// entry point does to known lines -- never what its pattern text looks like. An earlier draft of
// this plan re-typed the regex inside the test, which verifies the author's memory rather than
// the module: change BANNED["doc.markOps"] to something wrong and that test stayed green.
const countIn = (line: string, callee: BannedName): number =>
  stripComments(line).match(new RegExp(BANNED[callee].source, "g"))?.length ?? 0;

test("a line carrying two sites counts as two -- grep -c would say one", () => {
  expect(countIn("for (const op of doc.markOps) out.push(other.markOps.length);", "doc.markOps")).toBe(2);
});

test("a comment that merely mentions a door is not a call site", () => {
  expect(countIn("// doc.store.runs() is the door", "store.runs()")).toBe(0);
});

test("markOps CONSTRUCTION is a write, and the scanner must not count it", () => {
  // Verbatim from packages/marginalia/src/comments.ts -- the exact line an earlier looser scan
  // wrongly counted, which is where this slice's 15-vs-13 correction came from.
  expect(countIn("const markOps: MarkChange[] = markSpecs.map((m) => addMark(postSlot, m.from, m.to, m.type, alloc.alloc(1)[0]!, m.value, path));", "doc.markOps")).toBe(0);
});

test("the fence's measured baseline is 44 sites across 8 files in 13 rows", () => {
  const rows = scanFence(REPO);
  const total = rows.reduce((n, r) => n + r.count, 0);
  expect(total).toBe(44);
  expect(new Set(rows.map((r) => r.file)).size).toBe(8);
  expect(rows.length).toBe(13);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door exec vitest run scripts/whole-record-fence.test.ts`
Expected: FAIL — cannot resolve `./whole-record-scan.js`.

- [ ] **Step 3: Write the scanner**

```ts
// scripts/whole-record-scan.ts
import { globSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * THE BANNED NAMES, each admitted by a RECEIPTED cost class -- never by anyone's sense of
 * "record-wide" (spec D1). A fifth name needs a citation, not a discussion.
 *
 *   store.runs()        -- the door `Reading` structurally lacks; O(record), store.ts's own header
 *   store.chunks()      -- O(chunks); banned beside runs() so a rename is not an escape
 *   x.markOps           -- O(mark log); audit rows 1 and 8
 *   effectiveBlockTypes -- O(record) fold; audit row 2 states the cost class
 *
 * `markOps` is banned as a READ OF THE RECORD'S MARK LOG -- `x.markOps`, with a receiver. It is
 * NOT banned as a local identifier: `const markOps: MarkChange[] = ...` and `markOps.push(...)`
 * BUILD a transaction and are writes. An earlier count that missed this over-reported
 * comments.ts by two sites; Task 5 pins that distinction with those exact lines.
 */
export const BANNED = {
  "store.runs()": /\.store\.runs\(\)/g,
  "store.chunks()": /\.store\.chunks\(\)/g,
  "doc.markOps": /[A-Za-z_$][\w$]*\.markOps\b/g,
  effectiveBlockTypes: /\beffectiveBlockTypes\b/g,
} as const;

export type BannedName = keyof typeof BANNED;
export const BANNED_NAMES = Object.keys(BANNED) as readonly BannedName[];

/**
 * The fence is DIRECTORIES, not a file list (spec D2). A curated file list cannot fence a file
 * that does not exist yet, and "new offenders unwritable" is the whole point.
 *
 * `packages/projection/src` is EXCLUDED and the exclusion has an owner: row 10 / `projectBase`
 * belongs to its own milestone. A named edge is a deferral; an unnamed one is a hole.
 *
 * KNOWN HOLE, stated: this cannot see a NEW DIRECTORY. The first future arrival is named rather
 * than left as an abstract duty -- the WORKSPACE-SHELF slice will create read-side surface code,
 * and that directory joins this list AT BIRTH.
 */
export const FENCED_DIRS = [
  "packages/view-dom/src",
  "packages/editor/src",
  "packages/marginalia/src",
  "tools/newsprint/web",
] as const;

/**
 * Same discipline as sel-rebuilders.scan.gate.test.ts. KNOWN LIMITATION, stated not fixed: this
 * is a regex, not a lexer. A `//` inside a string literal would be treated as a comment start and
 * the rest of the line dropped. The failure direction is toward stripping too much -- a false
 * PASS -- so if that ever changes, this gate weakens quietly.
 */
export const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

export interface ScanRow {
  readonly file: string;
  readonly callee: BannedName;
  readonly count: number;
}

export const scanFence = (repoRoot: string): ScanRow[] => {
  const rows: ScanRow[] = [];
  for (const dir of FENCED_DIRS) {
    const files = globSync(join(repoRoot, dir, "**", "*.ts")).sort();
    for (const abs of files) {
      if (abs.endsWith(".test.ts")) continue;
      const src = stripComments(readFileSync(abs, "utf8"));
      const file = relative(repoRoot, abs).split(sep).join("/");
      for (const name of BANNED_NAMES) {
        const count = src.match(new RegExp(BANNED[name].source, "g"))?.length ?? 0;
        if (count > 0) rows.push({ file, callee: name, count });
      }
    }
  }
  return rows.sort((a, b) => a.file.localeCompare(b.file) || a.callee.localeCompare(b.callee));
};
```

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `pnpm -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door exec vitest run scripts/whole-record-fence.test.ts`
Expected: PASS, 3 tests.

If the total is 46 rather than 44, you are counting lines. If it is 47, you are not stripping
comments. Both are the scanner's bug, not the repo's.

- [ ] **Step 5: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door add scripts/whole-record-scan.ts scripts/whole-record-fence.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door commit -m "feat(fence): the scanner counts call sites, and says why a line count is wrong

44 sites across 8 files in 13 rows. grep -c reports 46 because it counts
lines containing a match, and threads.ts carries a line with two."
```

---

### Task 2: The door, and its first real caller

**Files:**
- Create: `packages/model/src/whole-record.ts`, `packages/model/src/whole-record.test.ts`
- Modify: `packages/model/src/index.ts`, `tools/zettel-cli/src/index.ts:539-546`

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces: `allRuns(doc: Doc): readonly Run[]`, `allMarkOps(doc: Doc): readonly MarkOp[]`. Exported from `@zettel/model`.
- **Verified against the tree, because the first draft of this plan got it wrong:** `Doc` lives in `doc.ts` (there is NO `types.ts`), `Run` in `runs.ts`, and `Doc.markOps` is `readonly MarkOp[]` from `marks.ts` — **not** `MarkChange` (which is `ops.ts`'s type for *building* a transaction, a different thing entirely).

**Read first:** `packages/model/src/index.ts` to match its export style, and
`tools/zettel-cli/src/index.ts:530-550` for the `stat` verb's current shape. If `stat`'s shape
differs from what this task assumes, follow the repo.

- [ ] **Step 1: Write the failing test**

```ts
// packages/model/src/whole-record.test.ts
import { test, expect } from "vitest";
import { arrayStore } from "./array-store.js";
import { allRuns, allMarkOps } from "./whole-record.js";
import type { Doc } from "./doc.js";

const empty = (): Doc => ({ store: arrayStore([]), markOps: [] });

test("allRuns returns exactly what the raw door returns -- the wrapper renames, it does not filter", () => {
  const doc = empty();
  expect(allRuns(doc)).toEqual([...doc.store.runs()]);
});

test("allMarkOps returns the record's mark log", () => {
  const doc = empty();
  expect(allMarkOps(doc)).toEqual(doc.markOps);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door exec vitest run packages/model/src/whole-record.test.ts`
Expected: FAIL — cannot resolve `./whole-record.js`.

- [ ] **Step 3: Write the door**

```ts
// packages/model/src/whole-record.ts
import type { Doc } from "./doc.js";
import type { Run } from "./runs.js";
import type { MarkOp } from "./marks.js";

/**
 * THE WHOLE-RECORD DOOR -- the sanctioned home for reads that are O(record) BY INTENT: find,
 * export, fsck, stat, audits. Not a fast path, not a fallback, not an apology.
 *
 * NAMING: this is NOT "the unbounded door". That name is already occupied, correctly, by
 * `store.runs()` -- the door `Reading` structurally lacks, asserted at EXACTLY ZERO calls in
 * reading-migration.test.ts and reading.test.ts. Second arrival renames.
 *
 * NOT A FALLBACK, AND DELIBERATELY NOT ROUTED THROUGH `FallbackSink`. A `Fallback` means a fast
 * path DECLINED; fallback.ts is explicit that a count is meaningful only relative to the fast
 * path that declined. A sanctioned whole-record read declines nothing -- there was never a fast
 * path it fell back from. Routing these through FallbackSink would be a category error with a
 * counter attached, and would start feeding sanctioned traffic into every zero-assertion that
 * did not get amended -- quietly wrong in the permissive direction. When a runtime count is
 * wanted, it gets its OWN sink; that decision is already made (spec D6), so do not re-derive it.
 *
 * WHY THIS MODULE EXISTS BEFORE IT HAS MANY CALLERS: its singleness IS the future sink's
 * insertion point. One named door means adding a count later is one edit at one site, by
 * construction. That is what makes the deferral free rather than merely small. Do not add an
 * optional sink parameter now "so it's ready" -- the door itself is the provision.
 */

/** Every run in the record, tombstones included. O(record), by intent. */
export const allRuns = (doc: Doc): readonly Run[] => [...doc.store.runs()];

/** The record's whole mark log. O(mark log), by intent. */
export const allMarkOps = (doc: Doc): readonly MarkOp[] => doc.markOps;
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door exec vitest run packages/model/src/whole-record.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Export it, and give it its first caller**

Add to `packages/model/src/index.ts`, matching the file's existing export style:

```ts
export { allRuns, allMarkOps } from "./whole-record.js";
```

In `tools/zettel-cli/src/index.ts`, the `stat` verb currently reads the record directly at
:539-546 (`const runs = [...doc.store.runs()];` and `markOps: doc.markOps.length,`). Route both
through the door — add `allRuns`, `allMarkOps` to the existing `@zettel/model` import, then:

```ts
  const runs = [...allRuns(doc)];
```
```ts
    markOps: allMarkOps(doc).length,
```

`stat` is a whole-record read by definition — it exists to count the record — so it is the door's
honest first caller and touches no fenced file.

- [ ] **Step 6: Verify nothing regressed**

Run unpiped: `pnpm -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door exec tsc -b` — expect exit 0.
Run: `pnpm -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door exec vitest run tools/zettel-cli` — expect the CLI's suite green.

Then confirm `stat` still prints the same numbers against a real record:
`pnpm -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door exec tsx tools/zettel-cli/src/index.ts stat docs/margin.zettel`
Expected: identical output to the same command run on `origin/main`. Capture BOTH and diff them —
a wrapper that quietly changes a number is the one failure this task can produce.

- [ ] **Step 7: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door add packages/model/src/whole-record.ts packages/model/src/whole-record.test.ts packages/model/src/index.ts tools/zettel-cli/src/index.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door commit -m "feat(model): the whole-record door, and stat walks through it

A read that is O(record) BY INTENT now has a name and one home. Not the
unbounded door -- that name is taken by runs() and its exact-zero gates.
Not FallbackSink either: a sanctioned read declines nothing, and counting
it as a decline would feed sanctioned traffic into every zero-assertion."
```

---

### Task 3: The allowlist — typed rows, receipts, and a resolvable expiry

**Files:**
- Create: `scripts/whole-record-allowlist.ts`

**Interfaces:**
- Consumes: `BannedName` from Task 1.
- Produces: `ALLOWLIST: readonly AllowRow[]` with `AllowRow = { file; callee; count; rowClass: "migrate" | "by-design"; receipt: string; expiresWith?: ExpiryToken }`, and `EXPIRY_ANCHORS: Record<ExpiryToken, readonly Anchor[]>` with `Anchor = { file: string; needle: string }`.

**Classification is from receipts, never assumption.** Before writing a row's class, open the file
and the audit table. `annotations.ts` and `mentions.ts` were swept in by the directory rule and
were NOT part of the audit's keypress discussion — classify them from what you find, and if the
receipt is thin, `migrate` is the honest default (it obliges someone to look later; `by-design`
forgives forever).

- [ ] **Step 1: Write the allowlist**

```ts
// scripts/whole-record-allowlist.ts
//
// THE GRANDFATHER ALLOWLIST -- data only, no logic. Every future ratchet turn edits THIS file and
// nothing else, so a migration diff shows row counts changing and nothing more.
//
// ROWS ARE (file, callee, count) -- NEVER line numbers. A line-anchored allowlist rots on every
// unrelated edit. Per-file-per-callee counts, shrink-only, is the proportional-bound idiom the
// house already uses.
//
// COUNTS ARE CALL SITES, not lines. `grep -c` reports 46 for this fence; the truth is 44.
import type { BannedName } from "./whole-record-scan.js";

export type RowClass = "migrate" | "by-design";
export type ExpiryToken = "audit-row-1-fallback";

export interface AllowRow {
  readonly file: string;
  readonly callee: BannedName;
  readonly count: number;
  readonly rowClass: RowClass;
  /** Why this row is allowed. A citation, not a feeling. */
  readonly receipt: string;
  /** by-design rows whose justification has a KNOWN DEATH carry it as a resolvable token. */
  readonly expiresWith?: ExpiryToken;
}

export interface Anchor {
  readonly file: string;
  readonly needle: string;
}

/**
 * EXPIRY ANCHORS -- ADR 024 applied to allowlist rows. A by-design row does not carry its
 * justification as prose (prose is a comment wearing a checksum); it carries a token the gate
 * RESOLVES on every run. Unresolvable => refused, never repaired.
 *
 * Anchored to the most FUNCTIONAL observables available (spec D4's ranking): the pin that asserts
 * the fallback FIRES, and the ADR 022 sink registration that counts it. Not a comment, not a
 * symbol name -- those survive refactors that kill the functionality.
 *
 * RESIDUAL, stated: an anchor can outlive its meaning if the fallback is KEPT BUT BYPASSED. That
 * hole closes at the C-flip, the same place the denylist's does.
 */
export const EXPIRY_ANCHORS: Record<ExpiryToken, readonly Anchor[]> = {
  "audit-row-1-fallback": [
    {
      file: "tools/newsprint/web/thread-cache.test.ts",
      needle: '"cold start: the first classify of a session reports cold-start, on the threads layer"',
    },
    { file: "tools/newsprint/web/threads.ts", needle: 'fallbackSink({ layer: "threads"' },
  ],
};

const ROW1_FALLBACK_BODY =
  "audit row 8: comments.ts IS row 1's fallback body -- threads.ts:3 imports readThreads from " +
  "@zettel/marginalia and binds it at :21 as the full-read path behind its sink";

export const ALLOWLIST: readonly AllowRow[] = [
  { file: "packages/editor/src/editor.ts", callee: "doc.markOps", count: 2, rowClass: "migrate", receipt: "audit row 2 -- decorationsProvider / walkBlocks, separately scheduled" },
  { file: "packages/editor/src/editor.ts", callee: "effectiveBlockTypes", count: 2, rowClass: "migrate", receipt: "audit row 2 -- O(record) fold, cost class stated in the row" },
  { file: "packages/editor/src/editor.ts", callee: "store.runs()", count: 1, rowClass: "migrate", receipt: "audit row 2" },
  { file: "packages/marginalia/src/annotations.ts", callee: "doc.markOps", count: 2, rowClass: "migrate", receipt: "swept in by the directory fence; not in the audit's keypress discussion -- migrate is the honest default until someone reads it" },
  { file: "packages/marginalia/src/annotations.ts", callee: "store.runs()", count: 2, rowClass: "migrate", receipt: "swept in by the directory fence; see above" },
  { file: "packages/marginalia/src/comments.ts", callee: "doc.markOps", count: 8, rowClass: "by-design", receipt: ROW1_FALLBACK_BODY, expiresWith: "audit-row-1-fallback" },
  { file: "packages/marginalia/src/comments.ts", callee: "store.runs()", count: 5, rowClass: "by-design", receipt: ROW1_FALLBACK_BODY, expiresWith: "audit-row-1-fallback" },
  { file: "packages/marginalia/src/mentions.ts", callee: "doc.markOps", count: 1, rowClass: "migrate", receipt: "swept in by the directory fence; mentionableSeats is ADR 022's own named exemplar" },
  { file: "packages/marginalia/src/mentions.ts", callee: "store.runs()", count: 1, rowClass: "migrate", receipt: "swept in by the directory fence; see above" },
  { file: "packages/view-dom/src/mount.ts", callee: "store.runs()", count: 10, rowClass: "migrate", receipt: "audit row 5 -- enumerateHostBindings is the NEXT slice; erratum (c) refuted its deferral ground" },
  { file: "tools/newsprint/web/attribution.ts", callee: "store.runs()", count: 2, rowClass: "migrate", receipt: "audit row 4" },
  { file: "tools/newsprint/web/main.ts", callee: "store.runs()", count: 1, rowClass: "migrate", receipt: "audit row 6 -- half-paid, remaining half owned by ADR 023 as an amendment to itself" },
  { file: "tools/newsprint/web/threads.ts", callee: "doc.markOps", count: 7, rowClass: "migrate", receipt: "audit row 1 -- the layer whose fallback comments.ts is; migrating this is what expires the by-design rows" },
];
```

- [ ] **Step 2: Verify the allowlist matches reality before trusting it**

**`tsc -b` does NOT check this file.** `scripts/` appears in no tsconfig — the root is
`"files": []` with references only — and vitest type-strips rather than typechecks. So the typed
row shape is documentation until something asserts it, which is why Task 4 carries a row-shape
test. Do not report "tsc clean" as evidence that the allowlist is well-formed; it is evidence
about the packages, and nothing about `scripts/`.

Sanity-check the arithmetic by hand: the `count` fields must sum to **44**, with **13** rows
and **8** distinct files. If your classification differs from this plan's, that is fine and
expected — the *counts* must not.

- [ ] **Step 3: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door add scripts/whole-record-allowlist.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door commit -m "feat(fence): the grandfather allowlist, with receipts and a resolvable expiry

44 sites, 13 rows, every one carrying why it is allowed. The by-design
rows carry a token the gate resolves rather than prose it cannot check:
when row 1's fallback dies, its justification stops resolving and the
rows reclassify. ADR 024 applied to allowlist rows -- unresolvable is
refused, never repaired."
```

---

### Task 4: The gate — the ratchet turns one way

**Files:**
- Modify: `scripts/whole-record-fence.test.ts`

**Interfaces:**
- Consumes: `scanFence`, `BANNED_NAMES` (Task 1); `ALLOWLIST`, `EXPIRY_ANCHORS` (Task 3).
- Produces: nothing — this is a leaf gate.

- [ ] **Step 1: Write the failing tests**

Append to `scripts/whole-record-fence.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ALLOWLIST, EXPIRY_ANCHORS } from "./whole-record-allowlist.js";

const key = (r: { file: string; callee: string }) => `${r.file} :: ${r.callee}`;

test("no unbounded read exists in the fence that the allowlist does not already grandfather", () => {
  const allowed = new Set(ALLOWLIST.map(key));
  const unlisted = scanFence(REPO).filter((r) => !allowed.has(key(r)));
  expect(
    unlisted.map(key),
    "A NEW unbounded read entered a fenced directory. The allowlist grandfathers what already " +
      "existed; it does not accept new entries. Use a bounded Reading method, or if this read is " +
      "O(record) BY INTENT, move it behind the whole-record door in @zettel/model.",
  ).toEqual([]);
});

test("the ratchet turns one way: every row's count matches, and a SMALLER count must be banked", () => {
  const measured = new Map(scanFence(REPO).map((r) => [key(r), r.count]));
  const grew: string[] = [];
  const shrank: string[] = [];
  for (const row of ALLOWLIST) {
    const now = measured.get(key(row)) ?? 0;
    if (now > row.count) grew.push(`${key(row)}: allowed ${row.count}, found ${now}`);
    if (now < row.count) shrank.push(`${key(row)}: allowed ${row.count}, found ${now} -- PAID, tighten the row to ${now}`);
  }
  expect(grew, "An allowlisted site GREW. The ratchet only shrinks.").toEqual([]);
  expect(
    shrank,
    "A count got SMALLER, which means someone paid it. That is good news and still a red gate: " +
      "bank it by tightening the row, or the slack silently re-admits an offender later.",
  ).toEqual([]);
});

test("every by-design justification still resolves -- the referent's death is the notification", () => {
  const dead: string[] = [];
  for (const row of ALLOWLIST) {
    if (row.expiresWith === undefined) continue;
    for (const anchor of EXPIRY_ANCHORS[row.expiresWith]) {
      const src = readFileSync(join(REPO, anchor.file), "utf8");
      if (!src.includes(anchor.needle)) {
        dead.push(
          `justification \`${row.expiresWith}\` no longer resolves (${anchor.file} no longer ` +
            `contains ${anchor.needle}) -> reclassify ${row.count} rows in ${row.file} from ` +
            `by-design to migrate`,
        );
      }
    }
  }
  expect(dead, "ADR 024: a reference that cannot be resolved is refused, never repaired.").toEqual([]);
});

test("every row's shape is valid -- scripts/ is typechecked by NOTHING, so the gate checks it", () => {
  // `scripts/` appears in no tsconfig (the root is `files: []` with references only), and vitest
  // TYPE-STRIPS rather than typechecks. So the allowlist's types are documentation until asserted.
  for (const row of ALLOWLIST) {
    expect(BANNED_NAMES, `unknown callee in ${row.file}`).toContain(row.callee);
    expect(["migrate", "by-design"], `bad class in ${row.file}`).toContain(row.rowClass);
    expect(row.count, `non-positive count in ${row.file}`).toBeGreaterThan(0);
    expect(row.receipt.length, `empty receipt in ${row.file}`).toBeGreaterThan(0);
    if (row.rowClass === "by-design") {
      expect(row.expiresWith ?? null, `by-design row with no expiry token in ${row.file}`).not.toBeNull();
    }
  }
});

test("migrate progress is REPORTED, never pinned -- by-design rows cannot hold the flip hostage", () => {
  const sum = (c: RowClass) =>
    ALLOWLIST.filter((r) => r.rowClass === c).reduce((n, r) => n + r.count, 0);
  const outstanding = sum("migrate");
  // DELIBERATELY NOT `expect(outstanding).toBe(31)`, and deliberately not a pinned grand total
  // either -- BOTH rot, one level apart. Pinning 31 reds on a reclassification this plan invites;
  // pinning `migrate + byDesign === 44` reds on the FIRST COMPLETED MIGRATION, which is the most
  // legitimate event in the whole slice. The ratchet is the PER-ROW equality above: every number
  // in the allowlist must track reality, in both directions. There is no global total left for
  // anyone to edit until green.
  console.log(`[whole-record fence] outstanding migrate sites: ${outstanding}; by-design: ${sum("by-design")}`);
  expect(outstanding).toBeGreaterThanOrEqual(0);
  // The flip to an import rule happens at outstanding === 0 -- NOT at allowlist-empty.
});
```

- [ ] **Step 2: Run to verify they pass on a clean tree**

Run: `pnpm -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door exec vitest run scripts/whole-record-fence.test.ts`
Expected: PASS, 7 tests. (If `outstanding` is not 31, your Task 3 classification differs — update
the number to your measured total and say so in the report. 31 + 13 must equal 44.)

- [ ] **Step 3: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door add scripts/whole-record-fence.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door commit -m "feat(fence): the ratchet turns one way, and a paid count is banked not pocketed

A count that GREW is an offender. A count that SHRANK is a red gate too:
good news that must be banked into the row, because unbanked slack
re-admits an offender later without anyone editing a number."
```

---

### Task 5: Injection proofs — both directions

**Files:**
- Modify: `scripts/whole-record-fence.test.ts`

A gate verified by reading its regex has been wrong twice this month. These prove it by running it.

- [ ] **Step 1: Build the certified injection corpus**

The by-hand proof an earlier draft specified (append to `mount.ts`, run, revert) exercises the gate
**once, at implementation time, and never again**. A fixture tree pointed at by `scanFence` makes
the same proof CI-resident and end-to-end — the whole gate, not its regexes in isolation.

`scanFence(root)` already takes its root, so the fixture only has to mirror one fenced path.

Create `scripts/fixtures/whole-record-injection/README.md`:

```markdown
# Certified offender / non-offender corpus — do not "clean up"

These files exist to be SCANNED, never imported, never run, never compiled. They are the
permanent injection proof for `scripts/whole-record-fence.test.ts`: the offender file must be
caught, the non-offender file must not be. Deleting them turns the fence into a gate that has
never been observed failing.

The non-offender lines are verbatim from `packages/marginalia/src/comments.ts` — they are the
exact `markOps` CONSTRUCTION sites an earlier looser scan wrongly counted as reads (this slice's
15-vs-13 correction). They are writes. If the scanner ever counts them, it is over-reporting, the
allowlist inflates, and a moved write site silently steals migration credit.
```

Create `scripts/fixtures/whole-record-injection/packages/view-dom/src/planted-offender.ts`:

```ts
// PLANTED OFFENDER -- scanned, never imported. Two banned names, three sites, one line carrying two.
declare const doc: { store: { runs(): Iterable<unknown>; chunks(): Iterable<unknown> }; markOps: readonly unknown[] };
export const planted = (): number =>
  [...doc.store.runs()].length + doc.markOps.length + [...doc.store.chunks()].length;
```

Create `scripts/fixtures/whole-record-injection/packages/marginalia/src/planted-non-offender.ts`:

```ts
// PLANTED NON-OFFENDER -- markOps CONSTRUCTION, verbatim in shape from comments.ts. These are
// WRITES. The scanner must count ZERO here.
declare const markSpecs: readonly { from: number }[];
declare const blockKindMarks: (...a: unknown[]) => unknown[];
type MarkChange = { readonly from: number };
export const build = (): unknown[] => {
  const markOps: MarkChange[] = markSpecs.map((m) => ({ from: m.from }));
  markOps.push(...(blockKindMarks() as MarkChange[]));
  // the slot's own `markOps`, then isLiveClaim per op -- prose, not a read
  return markOps;
};
```

These are valid standalone TypeScript, and `scripts/` is in no tsconfig, so `tsc -b` never compiles
them. That is deliberate on both counts: they must parse like real code to be a fair test, and they
must not join any compile unit.

- [ ] **Step 2: Write both injection proofs against the corpus**

```ts
const FIXTURE = join(REPO, "scripts/fixtures/whole-record-injection");

test("INJECTION, red: the WHOLE gate catches a planted offender, not just the regexes", () => {
  const rows = scanFence(FIXTURE);
  const byCallee = new Map(rows.map((r) => [r.callee, r.count]));
  expect(rows.map((r) => r.file)).toContain("packages/view-dom/src/planted-offender.ts");
  expect(byCallee.get("store.runs()")).toBe(1);
  expect(byCallee.get("store.chunks()")).toBe(1);
  expect(byCallee.get("doc.markOps")).toBe(1);
  // And the gate's own refusal predicate fires: none of these are in the real allowlist.
  const allowed = new Set(ALLOWLIST.map(key));
  expect(rows.filter((r) => !allowed.has(key(r))).length).toBeGreaterThan(0);
});

test("INJECTION, green: the planted WRITE corpus contributes nothing -- false positives are a failure", () => {
  const rows = scanFence(FIXTURE);
  const fromNonOffender = rows.filter((r) => r.file.endsWith("planted-non-offender.ts"));
  expect(
    fromNonOffender,
    "counted a markOps CONSTRUCTION site as a read -- the allowlist would inflate and a moved " +
      "write site would steal migration credit",
  ).toEqual([]);
});
```

- [ ] **Step 3: Prove the fixture itself is load-bearing**

A fixture that would pass even if empty proves nothing. Verify by deleting the offender file and
confirming the red-direction test fails, then restore it:

```bash
W=/Users/juliankrispel/projects/zettel/.worktrees/whole-record-door
mv $W/scripts/fixtures/whole-record-injection/packages/view-dom/src/planted-offender.ts /tmp/po.ts
pnpm -C $W exec vitest run scripts/whole-record-fence.test.ts   # MUST be red
mv /tmp/po.ts $W/scripts/fixtures/whole-record-injection/packages/view-dom/src/planted-offender.ts
pnpm -C $W exec vitest run scripts/whole-record-fence.test.ts   # green again
```

Quote both runs verbatim in the task report.

- [ ] **Step 4: Confirm the real fence still reads the real tree**

Run: `pnpm -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door exec vitest run scripts/whole-record-fence.test.ts`
Expected: all tests pass. State the count in the report.

The fixture tree lives under `scripts/`, which is NOT in `FENCED_DIRS`, so the planted offender must
NOT appear in the real scan. Confirm that explicitly — a fixture that leaks into the real count
would inflate the allowlist permanently:

```bash
pnpm -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door exec vitest run scripts/whole-record-fence.test.ts -t "no unbounded read exists in the fence"
```
Expected: PASS — the real scan is unchanged at 44 sites and never sees `planted-offender.ts`.

- [ ] **Step 5: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door add scripts/whole-record-fence.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door commit -m "test(fence): prove the scan in both directions, and the anchor's death

The green direction is not optional. Its corpus is this slice's own
15-vs-13 correction, verbatim: two markOps CONSTRUCTION sites an earlier
scan counted as reads. False positives inflate the allowlist and steal
credit when a write site merely moves."
```

---

### Task 6: The banner, and the record corrections owed

**Files:**
- Modify: `scripts/whole-record-fence.test.ts` (header banner)
- Modify: `docs/superpowers/audits/2026-08-03-keypress-fallback-audit.md` (pointer)

- [ ] **Step 1: Write the gate's banner**

At the top of `scripts/whole-record-fence.test.ts`, in the house's blunt style — state what the
gate IS, and what it cannot see:

```ts
// THE WHOLE-RECORD FENCE -- a shrinking DENYLIST with a known hole, not a proof of boundedness.
//
// WHAT IT IS: 44 grandfathered call sites of 4 receipted banned names across 4 fenced directories,
// each row (file, callee, count). New sites are refused. Existing counts may only shrink, and a
// shrink must be banked into the row.
//
// WHAT IT CANNOT SEE, and this is not a hypothetical -- the sel-rebuilders slice paid to learn it
// twice on one branch:
//   1. A NEW HELPER THAT WRAPS A DOOR is invisible until someone names it. Enumerate-the-bad leaks
//      by nature. `const peek = (d: Doc) => [...d.store.runs()]` inside packages/model, called from
//      a fenced file, passes this gate completely.
//   2. A NEW DIRECTORY is outside the fence until added. The first known future arrival is the
//      WORKSPACE-SHELF slice -- its read-side surface directory joins FENCED_DIRS at birth.
//   3. A regex is not a lexer (see stripComments' own limitation note).
//
// WHAT ACTUALLY CLOSES THOSE: the C-flip. When a banned name's fenced count reaches zero it
// graduates to an import rule, and when every name has graduated the fence inverts -- fenced paths
// import from a bounded set and everything else is unwritable, which fails CLOSED where this fails
// open. This gate is the ratchet that gets us there; it is not the destination. Do not describe it
// as "unbounded reads are now impossible". They are now COUNTED, REFUSED WHEN NEW, and SHRINKING.
```

- [ ] **Step 2: Point the audit at its enforcement**

Add one line near the audit table's errata, so the table's readers find the gate:

```markdown
> ### Enforcement 2026-08-11 — the fence
>
> The rows above are now machine-checked. `scripts/whole-record-fence.test.ts` grandfathers 44 call
> sites across the fenced directories and refuses new ones; the allowlist in
> `scripts/whole-record-allowlist.ts` IS this table's migration backlog, and each migration turns
> the ratchet by a measured amount. Spec:
> `docs/superpowers/specs/2026-08-11-whole-record-door-design.md`.
```

- [ ] **Step 3: Full verification**

Run unpiped, and quote both in the report:
- `pnpm -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door exec tsc -b` — exit 0
- `pnpm -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door test` — expect the
  baseline's 246 files / 1886 tests **plus** this slice's additions, 0 failures. State the new
  totals; do not write "all tests pass" without the numbers.

- [ ] **Step 4: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door add scripts/whole-record-fence.test.ts docs/superpowers/audits/2026-08-03-keypress-fallback-audit.md
git -C /Users/juliankrispel/projects/zettel/.worktrees/whole-record-door commit -m "docs(fence): the banner says what a denylist cannot see, and the audit points at its gate

Counted, refused when new, and shrinking -- not impossible. The two holes
are named: a helper wrapping a door, and a new directory. Both close at
the C-flip, and the first future directory is named rather than left to
be remembered."
```

---

## Post-merge, owed to the record (NOT part of any task's green)

These are appends to a live record; do them when the slice lands, per the append-only covenant.
Quote a replica identity (txn count + digest) with any claim about record state.

- [ ] **The roadmap correction.** `docs/roadmap.zettel` says whole-record reads are *"routed through
  the FallbackSink by default"*. That was written before the decline/sanctioned-read distinction was
  sharp. Roadmap rows govern intent; mechanism details in roadmap prose are recollections.
  Append — do not edit — a correction: separate vocabulary, `FallbackSink` counts declines only,
  see the spec. Leaving it uncorrected leaves the record contradicting the code.

- [ ] **The margin.zettel grooming question is Julian's, not the operator's.** Two standing laws
  were lost when that body was groomed and are recovered in the spec's provenance section
  (`docs/margin.zettel/txns/agent/margin-brainstorm.1-9175.json`, counters 1405 and 1549). Do not
  re-append them to that record on your own initiative — flag and wait.

## Self-review notes

- **Spec coverage:** D1 → Tasks 1, 3 (banned names + receipts). D2 → Task 1 (`FENCED_DIRS`, exclusion
  comment). D3 → Task 3 (comments.ts rows inside the fence, by-design). D4 → Tasks 3, 4, 5 (typed
  classes, anchors, resolution, death proof). D5 → Task 4's migrate-only metric + Task 6's banner.
  D6 → Task 2's module banner (no sink, and why). D7 → Task 1's exclusion comment + Task 6's banner
  (named next arrival). Gates section → Task 5, both directions + anchor death. Provenance →
  carried in the spec, flagged post-merge. Naming → Task 2's banner.
- **Known soft spot:** Task 3's *classifications* are the plan's least-verified content —
  `annotations.ts` and `mentions.ts` were never audited for keypress reachability. The counts are
  measured; the classes are proposals. Verify from receipts and change them freely.
- **The arithmetic that must hold:** 31 migrate + 13 by-design = 44 sites, 13 rows, 8 files.
