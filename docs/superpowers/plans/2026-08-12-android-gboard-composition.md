# Android/Gboard Composition Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the model recover the *net effect* of an Android/Gboard composition by diffing the composing block's DOM text against the model at `compositionend`, replacing the blind `e.data` insertion that corrupts on any composition spanning existing text.

**Architecture:** A new tiny package `@zettel/text-diff` holds the LCS-with-trimmed-edges diff already shipped in `tools/collab-proto`; a new pure module `packages/view-dom/src/invert.ts` maps its hunks into model live offsets as splices; `mount.ts`'s `onCompositionEnd` reads the block's DOM text through the *same* `OffsetMapEntry.inlines` reader it uses for the caret, inverts, and commits one transaction. Three counters and a post-commit divergence oracle replace a single conflated `escapes` tally.

**Tech Stack:** TypeScript (ESM, Node native type-stripping for `tools/*`), pnpm workspaces, Vitest (`packages/*/src/**/*.test.ts`), Node's native test runner (`tools/zettel-cli`), Playwright (`*.e2e.ts`).

**Spec:** [`docs/superpowers/specs/2026-08-11-android-gboard-composition-design.md`](../specs/2026-08-11-android-gboard-composition-design.md). Read it before Task 1 — every "why" below is short because the spec carries it.

## Global Constraints

- **Branch/worktree:** all work on `gboard-composition` in `.worktrees/gboard-composition`. Never check out `main` here; leave the primary on `main`.
- **`@zettel/text-diff` holds `textDiffHunks` and `TextHunk` and nothing else.** Its banner must name the temptation it refuses: *not a home for string utilities in general.*
- **The move commit is ONLY the move**: no behavior change, test counts identical on both sides, wiring in the same commit.
- **DOM text and the caret offset are read by the SAME reader**, against the same `inlines` mapping. **Never the block ELEMENT's `textContent`** (it reaches into nested child blocks); the entry's own inline nodes are the only legitimate read. Never a second bespoke walker.
- **`hint` absence has stated semantics: absent means diff the whole block text.** No producer exists today; say so in the banner.
- **Never blanket-update an `escapes` assertion to make a suite green.** Each is individually dispositioned. If an assertion outside the composing set moves, that is a leak signal, not a number to edit.
- **A synthetic composition's green never discharges the activation criterion.** Any scripted-composition test carries that banner in its own file.
- **`tools/zettel-cli` is NOT in the root `tsconfig` references** — `pnpm typecheck` (`tsc -b`) will not check it. It needs `pnpm --filter zettel typecheck` explicitly. **The filter is `zettel`, not `@zettel/zettel-cli`** — that package's `name` field is literally `zettel`. A wrong filter matches no projects and pnpm still exits 0, so the command reads as a passing gate while running nothing. Any zettel-cli run must report a test COUNT (baseline: 482 passing).
- **Records are cheap; a deleted misbehaving one is not.** Preserve any `.zettel` directory that misbehaves rather than deleting it.

---

## Setup (do this once, before Task 0)

The worktree was created fresh and has **no `node_modules`** — neither at the root nor per-package. Nothing runs until this is done, and the failure mode is silent: a misconfigured tree resolves `@zettel/*` into the **primary** checkout and reports green for code that isn't the code under test.

- [ ] **Step 1: Install inside the worktree**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm install
```

- [ ] **Step 2: Prove the workspace resolves INSIDE the worktree**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
realpath packages/view-dom/node_modules/@zettel/model
```

Expected: a path under `.worktrees/gboard-composition/packages/model`.
**If it points into the primary checkout (`/Users/juliankrispel/projects/zettel/packages/model` with no `.worktrees` segment), STOP.** Green from the wrong tree is not green. Report the block rather than proceeding.

- [ ] **Step 3: Baseline the suite BEFORE changing anything**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test 2>&1 | tail -20
pnpm --filter zettel test 2>&1 | tail -10
```

Record both pass counts in the task notes. Every later "still green" claim is measured against these two numbers, not against a memory of them. A baseline taken after the first edit is not a baseline.

---

## File Structure

**Created:**
- `packages/text-diff/package.json` — the new package manifest.
- `packages/text-diff/tsconfig.json` — mirrors `packages/model/tsconfig.json`.
- `packages/text-diff/src/index.ts` — `TextHunk`, `textDiffHunks`, the exclusion banner. Nothing else, ever.
- `packages/text-diff/src/text-diff.test.ts` — the package's own direct unit tests (it has none today; the diff is currently only tested *through* `replaceBlockText`).
- `packages/view-dom/src/invert.ts` — the pure DOM-free inverter + the `hint` seam.
- `packages/view-dom/src/invert.test.ts` — inverter unit tests, no jsdom needed.
- `packages/view-dom/src/block-text.ts` — the ONE reader: block text and in-block caret offset, both from `OffsetMapEntry.inlines`.
- `packages/view-dom/src/block-text.test.ts` — reader tests, including the nested-child hazard.
- `packages/view-dom/src/mount.gboard.test.ts` — the ported scout battery incl. the §2b live negative control.
- `packages/view-dom/e2e/gboard-composition.e2e.ts` — scripted-composition regression harness, with the cannot-discharge banner.
- `docs/gboard-device-runsheet.md` — the owner's device-pass runsheet.

**Modified:**
- `tsconfig.json` — add `{ "path": "packages/text-diff" }` to `references`.
- `tools/collab-proto/src/client-core.ts:465-534` — delete the definition, import instead.
- `tools/zettel-cli/src/structured-writes.ts:7` — repoint (retires a relative cross-package import).
- `tools/collab-proto/package.json`, `tools/zettel-cli/package.json`, `packages/view-dom/package.json` — add the dependency.
- `packages/view-dom/src/mount.ts` — counter split, `onCompositionEnd` rewrite, oracle, `MountHandle` additions.
- `packages/view-dom/demo/m1-ime-fixture.ts` — expose the new counters and oracle on `window.__zettel`.
- `packages/view-dom/e2e/m1-ime.e2e.ts` — the one genuine re-disposition.
- `docs/task-board.md` — row 35 status.

---

## Task 0: Measure whether `m1-ime.e2e.ts`'s `escapes()===0` is a same-task artifact

The spec's §4 rationale rests on a **reading**, not a measurement: that the existing e2e reports zero escapes only because it drives the whole composition inside one `page.evaluate`, so no microtask checkpoint runs mid-sequence and the `compositionend` drain wipes the `textContent` mutation. Measure it before building on it.

**Files:**
- Create: `packages/view-dom/e2e/escape-accounting.e2e.ts`

**Interfaces:**
- Consumes: nothing (first task).
- Produces: a recorded measurement, written into the task notes and into Task 4's dispositioning input. No exported code.

- [ ] **Step 1: Write the measurement probe**

Create `packages/view-dom/e2e/escape-accounting.e2e.ts`:

```ts
import { test, expect } from "@playwright/test";

// TASK 0 MEASUREMENT, not a behavioral gate. It exists to answer one question with a
// number: does `escapes()` see a DOM mutation made during a composition when the
// mutation and the compositionend are in SEPARATE tasks (as they are for a real
// keyboard), rather than the same one (as they are in m1-ime.e2e.ts)?
//
// It asserts only the thing being measured, and it is expected to CHANGE meaning in
// Task 4 when the counter is split. Read its recorded number in the plan's Task 0
// notes before touching it.
declare global {
  interface Window {
    __zettel: { materialize(): string; escapes(): number };
  }
}

test.describe("Task 0: escape accounting across task boundaries", () => {
  test("a composition mutation in its OWN task is visible to escapes()", async ({ page }) => {
    await page.goto("/m1-ime-fixture.html");

    // Task 1: start the composition and place the caret.
    await page.evaluate(() => {
      const p = document.querySelectorAll("p")[0]!;
      const range = document.createRange();
      range.setStart(p.firstChild!, 3);
      range.collapse(true);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    });

    // Task 2: the DOM mutation, ALONE in its own task -- so the observer's microtask
    // checkpoint runs before anything drains it.
    await page.evaluate(() => {
      const p = document.querySelectorAll("p")[0]!;
      p.firstChild!.textContent = "oneあ";
    });

    const midComposition = await page.evaluate(() => window.__zettel.escapes());
    console.log(`MEASURED escapes() mid-composition, separate task: ${midComposition}`);
    expect(midComposition).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: Run it and record the number**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test:e2e --project=view-dom -g "escape accounting" 2>&1 | tail -30
```

Expected: **PASS**, with the logged number ≥ 1 — confirming the reading. Record the exact number.

**If it FAILS (the number is 0), the spec's §4 premise is refuted.** Do not adjust the test to pass. Stop, write the measured result into the task notes, and report it: the counter split's justification changes, and that is a design question, not an implementation one.

- [ ] **Step 3: Confirm the contrast — the existing same-task test still reads 0**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test:e2e --project=view-dom -g "G-A5" 2>&1 | tail -20
```

Expected: PASS (unchanged). The pair is the finding: same mutation, two task shapes, two different readings from one counter.

- [ ] **Step 4: Commit**

```bash
git add packages/view-dom/e2e/escape-accounting.e2e.ts
git commit -m "test(view-dom): measure that escapes() reads 0 only in the same-task shape

Task 0 of the gboard-composition slice. The spec's counter-split rationale
rested on a reading: m1-ime.e2e.ts sees zero escapes across a composition
because the whole sequence runs in one page.evaluate, so no microtask
checkpoint runs and the compositionend drain wipes the record.

Measured: the same mutation in its own task IS visible to escapes(). The
two tests together are the finding -- one counter, two task shapes, two
readings."
```

---

## Task 1: Extract `@zettel/text-diff`

Two commits: the move (pure), then the package's own tests. Splitting them is what lets commit 1 honor "test counts identical on both sides" while still leaving the package gated.

**Files:**
- Create: `packages/text-diff/{package.json,tsconfig.json,src/index.ts,src/text-diff.test.ts}`
- Modify: `tsconfig.json`, `tools/collab-proto/src/client-core.ts:465-534`, `tools/zettel-cli/src/structured-writes.ts:7`, three `package.json`s

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `import { textDiffHunks, type TextHunk } from "@zettel/text-diff"`, where
  `textDiffHunks(oldText: string, newText: string): TextHunk[]` and
  `TextHunk = { readonly oldStart: number; readonly deleteCount: number; readonly insertText: string }`.
  `oldStart` is an index into `oldText`. Hunks are ordered and non-overlapping. Identical inputs yield `[]`.

- [ ] **Step 1: Create the package manifest**

`packages/text-diff/package.json`:

```json
{
  "name": "@zettel/text-diff",
  "private": true,
  "version": "0.0.0",
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "dependencies": {},
  "devDependencies": {}
}
```

`packages/text-diff/tsconfig.json` (verbatim shape of `packages/model/tsconfig.json`):

```json
{ "extends": "../../tsconfig.base.json", "compilerOptions": { "outDir": "dist", "rootDir": "src", "types": ["node"] }, "include": ["src"] }
```

- [ ] **Step 2: Move the code verbatim, with the exclusion banner**

Create `packages/text-diff/src/index.ts`. The banner comes first; then `TextHunk` and `textDiffHunks` **copied exactly** from `tools/collab-proto/src/client-core.ts:465-534` — same algorithm, same variable names, no "improvements". A behavior change hidden inside a move is the one thing this commit must not contain.

```ts
// @zettel/text-diff -- ONE algorithm, shared by three layers.
//
// Character-level LCS diff after trimming common edges, emitting minimal hunks. It lives in
// its own package because three consumers across three layers need it: the collaboration
// client's `replaceBlockText` (tools/collab-proto), the CLI's `revise` verb
// (tools/zettel-cli/src/structured-writes.ts), and the editor's composition inverter
// (packages/view-dom/src/invert.ts).
//
// WHAT DOES NOT BELONG HERE: this is NOT a home for string utilities in general. It holds
// this diff and its result type. A second unrelated helper landing here is how a small
// package becomes the junk drawer that keeping it OUT of @zettel/model was meant to avoid --
// the model's export surface is a governed vocabulary, and a string algorithm is not part of
// it. If you need somewhere to put a string helper, that somewhere is not this file.
//
// Multi-hunk output is load-bearing, not incidental: emitting separate hunks leaves an
// unchanged middle span untouched, so its characters keep their original authorship. Pinned
// by tools/zettel-cli/test/revise.test.ts ("separate hunks so unchanged middle spans keep
// authorship") and relied on by the composition inverter for the same reason -- an autocorrect
// swap of "helo" -> "hello" must not re-ink the characters it did not change.

export interface TextHunk {
  readonly oldStart: number;
  readonly deleteCount: number;
  readonly insertText: string;
}

// ... textDiffHunks copied EXACTLY from client-core.ts:474-534 ...
```

Copy the function body with an editor, not by retyping. Verify byte-equality of the algorithm before moving on:

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
diff <(sed -n '474,534p' tools/collab-proto/src/client-core.ts) \
     <(sed -n '/^export const textDiffHunks/,/^};$/p' packages/text-diff/src/index.ts)
```

Expected: no output (identical).

- [ ] **Step 3: Wire it — all in this same commit**

Add to `references` in the root `tsconfig.json`, after `{ "path": "packages/model" }`:

```json
    { "path": "packages/text-diff" },
```

**This is not optional bookkeeping.** `tsc -b` silently skips any package the root tsconfig does not reference, and has shipped a genuinely red package as green in this repo before.

Add `"@zettel/text-diff": "workspace:*"` to `tools/collab-proto/package.json` and `packages/view-dom/package.json` under `dependencies`, and to `tools/zettel-cli/package.json` under **`devDependencies`** — that package has an EMPTY `dependencies` and carries all eight `@zettel/*` as dev deps on purpose: `build.mjs` sets `packages: "bundle"` ("no `@zettel/*` on npm"), so a runtime dependency would make npm resolve a package that does not exist on the registry.

Link it (the worktree's `pnpm install` from Setup does not know about a package created afterwards):

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm install
realpath packages/view-dom/node_modules/@zettel/text-diff
```

Expected: a path under `.worktrees/gboard-composition/packages/text-diff`. If it resolves into the primary checkout, stop and report.

- [ ] **Step 4: Repoint both consumers**

In `tools/collab-proto/src/client-core.ts`: delete lines 465-534 (the `TextHunk` interface, its comment, and `textDiffHunks`) and add to the imports:

```ts
import { textDiffHunks, type TextHunk } from "@zettel/text-diff";
```

`TextHunk` was exported from `client-core.ts`; re-export it so existing importers are unaffected by the move:

```ts
export type { TextHunk } from "@zettel/text-diff";
```

In `tools/zettel-cli/src/structured-writes.ts`, replace line 7:

```ts
import { textDiffHunks } from "../../collab-proto/src/client-core.ts";
```

with:

```ts
import { textDiffHunks } from "@zettel/text-diff";
```

- [ ] **Step 5: Run the move's regression gate FIRST, before anything else**

`revise`'s hunk-authorship tests are what prove the algorithm survived relocation:

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm --filter zettel test 2>&1 | tail -15
```

Expected: PASS, **with the same test count as the Setup baseline**. Specifically confirm `revise.test.ts`'s "replaceBlockText emits separate hunks so unchanged middle spans keep authorship" is among the passing tests — a suite that passes because it collected zero files is the failure mode this repo has already shipped once.

- [ ] **Step 6: Run the rest**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test 2>&1 | tail -15
pnpm typecheck 2>&1 | tail -15
pnpm --filter zettel typecheck 2>&1 | tail -10
```

Expected: all three clean, `pnpm test`'s count identical to the Setup baseline. The third command is separate because `tools/zettel-cli` is not in the root references and `tsc -b` will not reach it.

- [ ] **Step 7: Commit the move — and name the retirement**

```bash
git add packages/text-diff tsconfig.json tools/collab-proto/src/client-core.ts \
        tools/collab-proto/package.json tools/zettel-cli/src/structured-writes.ts \
        tools/zettel-cli/package.json packages/view-dom/package.json pnpm-lock.yaml
git commit -m "refactor: extract textDiffHunks into @zettel/text-diff

Move only -- no behavior change, test counts identical on both sides,
wiring (three package.jsons + the root tsconfig reference) in this commit
so the package cannot exist half-connected even briefly.

Its own package rather than @zettel/model: the model's export surface is a
governed vocabulary and a pure string algorithm is not part of it. Precedent:
M2.5 Task 1 moved the markdown parser out of tools/md-import into
@zettel/markdown for the same reason.

RETIRES A HYGIENE DEBT NOBODY HAD FILED: structured-writes.ts reached
sideways into another tool's src/ by relative path
(../../collab-proto/src/client-core.ts). packages/ never imports from tools/
anywhere in this repo; that import was the same boundary violation pointed
the other way. It is now a normal workspace dependency.

Gate: revise.test.ts's hunk-authorship test, run against the repointed
import before anything else was built."
```

- [ ] **Step 8: Give the package its own direct tests (second commit)**

The diff has **no direct tests today** — it is only exercised through `replaceBlockText`. Create `packages/text-diff/src/text-diff.test.ts`:

```ts
import { describe, test, expect } from "vitest";
import { textDiffHunks } from "./index.js";

describe("textDiffHunks", () => {
  test("identical strings produce no hunks", () => {
    expect(textDiffHunks("hello", "hello")).toEqual([]);
  });

  test("a pure insertion is one hunk that deletes nothing", () => {
    expect(textDiffHunks("Say ", "Say hi")).toEqual([
      { oldStart: 4, deleteCount: 0, insertText: "hi" },
    ]);
  });

  test("a pure deletion is one hunk that inserts nothing", () => {
    expect(textDiffHunks("hello", "helo")).toEqual([
      { oldStart: 3, deleteCount: 1, insertText: "" },
    ]);
  });

  // THE AUTHORSHIP PROPERTY -- the reason this is LCS and not a prefix/suffix trim.
  // An unchanged middle span must survive as its own untouched region, so a caller
  // splicing these hunks leaves that span's original authorship in place.
  test("an unchanged middle span is NOT swept into one big hunk", () => {
    const hunks = textDiffHunks("alpha beta gamma", "ALPHA beta GAMMA");
    expect(hunks.length).toBeGreaterThan(1);
    // No hunk may span the untouched " beta " region.
    for (const h of hunks) {
      const covers = h.oldStart <= 6 && h.oldStart + h.deleteCount >= 11;
      expect(covers).toBe(false);
    }
  });

  test("hunks are ordered and non-overlapping", () => {
    const hunks = textDiffHunks("aXbXc", "aYbYc");
    let end = -1;
    for (const h of hunks) {
      expect(h.oldStart).toBeGreaterThanOrEqual(end);
      end = h.oldStart + h.deleteCount;
    }
  });
});
```

- [ ] **Step 9: Run them, and prove the authorship test can fail**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test packages/text-diff 2>&1 | tail -15
```

Expected: 5 passed, and the file count must be **1, not 0** — confirm vitest actually collected `packages/text-diff/src/text-diff.test.ts` rather than matching nothing.

Then prove the authorship gate is not decorative. Temporarily replace the `textDiffHunks` body's final `return hunks;` with a single-hunk collapse:

```ts
  return hunks.length === 0 ? hunks : [{ oldStart: hunks[0]!.oldStart, deleteCount: oldText.length - hunks[0]!.oldStart, insertText: newText.slice(hunks[0]!.oldStart) }];
```

Re-run. Expected: the "unchanged middle span" test goes **RED**. Revert the mutation and re-run to green. A gate that has never been seen red is a gate nobody has tested.

- [ ] **Step 10: Commit**

```bash
git add packages/text-diff/src/text-diff.test.ts
git commit -m "test(text-diff): direct unit tests, incl. the authorship property

The diff had no direct tests -- it was only exercised through
replaceBlockText. The load-bearing one is 'an unchanged middle span is NOT
swept into one big hunk': that property is why this is LCS rather than a
prefix/suffix trim, and it is what the composition inverter needs so an
autocorrect swap does not re-ink characters it did not change.

Proven red by collapsing textDiffHunks to a single hunk before landing."
```

---

## Task 2: The pure inverter (`invert.ts`)

**Files:**
- Create: `packages/view-dom/src/invert.ts`, `packages/view-dom/src/invert.test.ts`

**Interfaces:**
- Consumes: `textDiffHunks`, `TextHunk` from `@zettel/text-diff` (Task 1).
- Produces:
  ```ts
  export interface InvertHint { readonly rangeStart: number; readonly rangeEnd: number }
  export const invertBlockText = (
    doc: Doc, alloc: Allocator, contentStart: number,
    modelText: string, domText: string, hint?: InvertHint,
  ): Op[] | null
  ```
  Returns `null` when there is nothing to do (texts equal). Returns one `spliceAt` per hunk otherwise. Callers wrap the ops in exactly one `tx`. Task 5 depends on these exact names.

- [ ] **Step 1: Write the failing tests**

Create `packages/view-dom/src/invert.test.ts`. No jsdom — the inverter takes strings, exactly as `composition.ts` takes no DOM.

```ts
import { describe, test, expect } from "vitest";
import { doc, marker, text, pid, materialize, tx, apply, type Doc, type Allocator } from "@zettel/model";
import { invertBlockText } from "./invert.js";

// A counting allocator under a distinct agent, so inserted ids are unique and
// tombstone-safe -- the same shape mount's own allocator provides.
const allocFor = (agent: string): Allocator => {
  let n = 100;
  return { agent, alloc: (count: number) => { const out = []; for (let i = 0; i < count; i++) out.push(pid(agent, n++)); return out; } } as Allocator;
};

// One paragraph holding `body`. The marker occupies offset 0, so contentStart is 1.
const oneBlock = (body: string): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), body));

const applyOps = (d: Doc, ops: ReturnType<typeof invertBlockText>): Doc =>
  ops === null ? d : apply(d, tx({ origin: "user", agent: "ime" }, ...ops));

describe("invertBlockText", () => {
  test("identical text is a no-op (null), not an empty transaction", () => {
    const d = oneBlock("Say help");
    expect(invertBlockText(d, allocFor("ime"), 1, "Say help", "Say help")).toBeNull();
  });

  test("the Gboard acid test's NET effect: 'Say ' -> 'Say help' in one inversion", () => {
    const d = oneBlock("Say ");
    const ops = invertBlockText(d, allocFor("ime"), 1, "Say ", "Say help");
    expect(ops).not.toBeNull();
    expect(materialize(applyOps(d, ops))).toBe(" Say help");
  });

  // The case the shipped e.data path corrupts: the composition SPANS text the
  // model already holds, so the net effect is a replacement, not an insertion.
  test("a composition that REPLACES existing text does not duplicate it", () => {
    const d = oneBlock("Say helo");
    const ops = invertBlockText(d, allocFor("ime"), 1, "Say helo", "Say hello");
    expect(materialize(applyOps(d, ops))).toBe(" Say hello");
  });

  test("a mid-composition backspace's net effect is a deletion", () => {
    const d = oneBlock("Say hello");
    const ops = invertBlockText(d, allocFor("ime"), 1, "Say hello", "Say hell");
    expect(materialize(applyOps(d, ops))).toBe(" Say hell");
  });

  test("offsets are relative to contentStart, not to the document", () => {
    // Two blocks; the second block's content starts at offset 5.
    const d = doc(
      marker(pid("a", 0), "paragraph"), text(pid("a", 1), "one"),
      marker(pid("a", 4), "paragraph"), text(pid("a", 5), "two"),
    );
    const ops = invertBlockText(d, allocFor("ime"), 5, "two", "twoX");
    expect(materialize(applyOps(d, ops))).toBe(" one twoX");
  });

  // THE HINT SEAM. No producer exists today; this proves the field is wired,
  // and documents that absence means "diff the whole block text".
  test("absent hint diffs the whole block text", () => {
    const d = oneBlock("abcabc");
    const ops = invertBlockText(d, allocFor("ime"), 1, "abcabc", "abcXabc");
    expect(materialize(applyOps(d, ops))).toBe(" abcXabc");
  });

  test("a present hint narrows the diff to its range", () => {
    const d = oneBlock("abcabc");
    // Same edit, but the hint says the change is in the SECOND half, so the
    // insertion is attributed there rather than at the leftmost match.
    const ops = invertBlockText(d, allocFor("ime"), 1, "abcabc", "abcXabc", { rangeStart: 3, rangeEnd: 6 });
    expect(ops).not.toBeNull();
    expect(ops![0]!).toBeDefined();
    expect(materialize(applyOps(d, ops))).toBe(" abcXabc");
    // The narrowing is observable in WHERE the splice lands, not in the text.
    const unhinted = invertBlockText(d, allocFor("ime"), 1, "abcabc", "abcXabc");
    expect(JSON.stringify(ops)).not.toBe(JSON.stringify(unhinted));
  });
});
```

- [ ] **Step 2: Run to verify they fail**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test packages/view-dom/src/invert.test.ts 2>&1 | tail -20
```

Expected: FAIL — `Cannot find module './invert.js'`. Confirm the failure is the missing module, not a collection miss reporting "no test files found".

- [ ] **Step 3: Implement**

Create `packages/view-dom/src/invert.ts`:

```ts
import { spliceAt, text, type Doc, type Allocator, type Op } from "@zettel/model";
import { textDiffHunks } from "@zettel/text-diff";

// THE INVERTER: DOM text -> model splices. Pure, DOM-free, event-free -- the same
// discipline composition.ts holds, so it is testable without a jsdom fixture.
//
// Outside composition we trust the declared intent (input.ts's intentOf table). INSIDE a
// composition we must not: Android/Gboard's beforeinput is often non-cancelable and its
// data/targetRanges unreliable, so the browser mutates the DOM out from under the model.
// This inverts the NET effect instead -- whatever the block's text became -- which is why
// one read-back point at compositionend covers replacement, autocorrect, and mid-composition
// backspace alike.
//
// Multi-hunk output is deliberate: one splice per hunk leaves unchanged middle spans
// untouched, so their characters keep their authorship. See @zettel/text-diff's banner.
export interface InvertHint {
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

// `hint` is an OPTIONAL seam for a consumer that does not exist yet: EditContext's
// `textupdate` (Driver-2) delivers an authoritative updated range, which would let this skip
// the leftmost-match guess for duplicate characters entirely.
//
// ABSENCE HAS STATED SEMANTICS, not implied ones: absent means DIFF THE WHOLE BLOCK TEXT.
// A present hint narrows the diff to [rangeStart, rangeEnd) within the block's text.
//
// NO PRODUCER EXISTS TODAY. Nothing in this repo passes `hint`; its first real exercise is
// Driver-2's. The gate in invert.test.ts proves the field is wired, not that it is used in
// anger -- do not read that test as coverage of an EditContext integration.
export const invertBlockText = (
  doc: Doc,
  alloc: Allocator,
  contentStart: number,
  modelText: string,
  domText: string,
  hint?: InvertHint,
): Op[] | null => {
  if (modelText === domText) return null;

  // With a hint, diff only the named window and shift the resulting offsets back into the
  // block's own space. Without one, the window IS the whole block.
  const from = hint ? hint.rangeStart : 0;
  const oldSlice = hint ? modelText.slice(hint.rangeStart, hint.rangeEnd) : modelText;
  const newSlice = hint
    ? domText.slice(hint.rangeStart, domText.length - (modelText.length - hint.rangeEnd))
    : domText;

  const hunks = textDiffHunks(oldSlice, newSlice);
  if (hunks.length === 0) return null;

  // Apply hunks RIGHT TO LEFT so each hunk's oldStart stays valid: an earlier splice would
  // shift every later offset. spliceAt resolves against `doc` as given, so the ops must be
  // ordered such that applying them in sequence does not invalidate the ones still to come.
  const ops: Op[] = [];
  for (let i = hunks.length - 1; i >= 0; i--) {
    const h = hunks[i]!;
    const at = contentStart + from + h.oldStart;
    const content = h.insertText.length
      ? [text(alloc.alloc(h.insertText.length)[0]!, h.insertText)]
      : undefined;
    // A delete needs a fresh livenessId (ops.ts throws without one); an insert must not
    // consume an allocation it will never use.
    const lid = h.deleteCount > 0 ? alloc.alloc(1)[0]! : undefined;
    ops.push(spliceAt(doc, at, h.deleteCount, content, undefined, undefined, lid));
  }
  return ops;
};
```

**Verify the right-to-left ordering claim against the real `spliceAt` before trusting it.** `planEdit`'s `container` split branch (`input.ts:135-147`) composes two `spliceAt` calls against the same `doc` and orders them deliberately; read that first. If `spliceAt` resolves offsets against the *original* doc rather than the accumulating one, the ordering requirement may be the opposite or may not exist. The `test("offsets are relative to contentStart")` and the multi-hunk authorship case are what will catch a wrong choice — if they fail, this is the line to revisit, not the test.

- [ ] **Step 4: Run to verify they pass**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test packages/view-dom/src/invert.test.ts 2>&1 | tail -20
```

Expected: 7 passed.

- [ ] **Step 5: Prove the hint gate is not decorative**

Delete the `hint ?` branches so `from` is always `0` and the slices are always the whole text. Re-run. Expected: "a present hint narrows the diff to its range" goes **RED**. Restore and re-run to green.

- [ ] **Step 6: Commit**

```bash
git add packages/view-dom/src/invert.ts packages/view-dom/src/invert.test.ts
git commit -m "feat(view-dom): invertBlockText -- DOM text to model splices

The IME-safe half of the two-track driver: inside a composition, do not
trust the declared intent; invert the NET effect of what the block's text
became. One read-back covers replacement, autocorrect, and mid-composition
backspace, which is why compositionend is a sufficient point.

Pure and DOM-free, same discipline as composition.ts.

The optional (rangeStart, rangeEnd) hint has no producer today -- absence
means diff the whole block text, stated in the banner rather than implied.
Its gate was proven red by deleting the narrowing branch."
```

---

## Task 3: The ONE block reader (`block-text.ts`)

Both the diff text and the caret offset come from here. A second bespoke DOM walk is the hazard this task exists to prevent: a caret inside an `<li>` whose nested `<ul>` sits earlier in `textContent` order gets a wrong offset, and then **the text lands correctly while the caret teleports** — harder to diagnose than either wholly-right or wholly-wrong.

**Files:**
- Create: `packages/view-dom/src/block-text.ts`, `packages/view-dom/src/block-text.test.ts`

**Interfaces:**
- Consumes: `OffsetMapEntry` from `./render.js` (`{ markerId: PositionId; inlines: { node: Node; len: number }[] }`, `render.ts:8`).
- Produces:
  ```ts
  export const blockTextOf = (entry: OffsetMapEntry): string
  export const blockCaretOffset = (entry: OffsetMapEntry, node: Node, nodeOffset: number): number | null
  ```
  ```ts
  export const blockModelTextOf = (doc: Doc, markerId: PositionId): string | null
  ```
  > **RETIRED FROM PRODUCTION BY TASK 5.** `blockCaretOffset` ships here, but Task 5 establishes `domPointToOffset` (`packages/view-dom/src/selection.ts`) as the caret reader — same `entry.inlines[].len` accounting, same offset space, but it additionally handles mark wrappers, block-element-addressed points, and container blocks, which a naive walker refuses. Task 5 moves this function into the differential gate's test file as a labeled, non-exported oracle.

  `blockCaretOffset` returns `null` when `node` is not one of the entry's own inlines — which is how a caret outside this block (e.g. inside a nested child block) is refused rather than mis-mapped. Tasks 5 and 6 depend on all three names.

  **All three reads are in MODEL OFFSET SPACE — one character per model position.** An island or inline-object occupies one offset and is spelled `￼` (U+FFFC) on BOTH sides, matching `materialize` (`packages/model/src/doc.ts:26`). **Do not use `Reading.blockSpan(markerId).text` as the model side**: `spanFrom` (`packages/model/src/reading.ts:534-543`) builds its text from text runs only — its own comment says "islands / inline-objects occupy an offset but contribute no text" — so it is in a *different* space. Measured on `[marker][text "ab"][island][text "c"]`: `materialize` gives `" ab￼c"` while `blockSpan.text` gives `"abc"`, so `contentStart + indexOf('c')` resolves to offset 3 when `'c'` actually lives at offset 4. Every hunk offset would be shifted by the number of preceding islands. `contentStart` from `blockSpan` is still correct and still used — it is a model offset.

- [ ] **Step 1: Write the failing tests**

Create `packages/view-dom/src/block-text.test.ts`:

```ts
import { describe, test, expect } from "vitest";
import { blockTextOf, blockCaretOffset } from "./block-text.js";
import { pid } from "@zettel/model";
import type { OffsetMapEntry } from "./render.js";

// Minimal stand-ins for the entry shape render.ts produces. Text nodes are real
// (vitest's jsdom env provides document); the entry is hand-built so these tests
// pin the READER, not the renderer.
const entryOf = (...texts: string[]): OffsetMapEntry => ({
  markerId: pid("a", 0),
  inlines: texts.map((t) => ({ node: document.createTextNode(t), len: t.length })),
});

describe("blockTextOf", () => {
  test("concatenates the entry's own inlines in order", () => {
    expect(blockTextOf(entryOf("Say ", "help"))).toBe("Say help");
  });

  test("an empty block is the empty string, not a throw", () => {
    expect(blockTextOf(entryOf())).toBe("");
  });

  // THE NESTED-CHILD HAZARD. An <li> with a nested <ul> under it has DOM
  // descendants whose text is NOT this block's content. The entry lists only the
  // block's own inlines, so the reader must never reach past them -- which is
  // exactly what el.textContent would do.
  test("does not read text belonging to a nested child block", () => {
    const li = document.createElement("li");
    const own = document.createTextNode("parent");
    const nestedUl = document.createElement("ul");
    nestedUl.appendChild(document.createElement("li")).appendChild(document.createTextNode("child"));
    li.appendChild(own);
    li.appendChild(nestedUl);

    const entry: OffsetMapEntry = { markerId: pid("a", 0), inlines: [{ node: own, len: 6 }] };
    expect(blockTextOf(entry)).toBe("parent");
    expect(li.textContent).toBe("parentchild"); // the trap, for contrast
  });
});

describe("blockCaretOffset", () => {
  test("maps a caret in the first inline to its own offset", () => {
    const e = entryOf("Say ", "help");
    expect(blockCaretOffset(e, e.inlines[0]!.node, 2)).toBe(2);
  });

  test("maps a caret in a later inline past the preceding inlines' lengths", () => {
    const e = entryOf("Say ", "help");
    expect(blockCaretOffset(e, e.inlines[1]!.node, 2)).toBe(6);
  });

  test("a caret at the very end maps to the block text's length", () => {
    const e = entryOf("Say ", "help");
    expect(blockCaretOffset(e, e.inlines[1]!.node, 4)).toBe(8);
  });

  // The refusal that keeps the two reads in agreement: a node this block does not
  // own has NO offset in this block, and saying so beats guessing one.
  test("refuses a node that is not one of this block's inlines", () => {
    const e = entryOf("parent");
    const foreign = document.createTextNode("child");
    expect(blockCaretOffset(e, foreign, 2)).toBeNull();
  });
});
```

- [ ] **Step 2: Run to verify they fail**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test packages/view-dom/src/block-text.test.ts 2>&1 | tail -20
```

Expected: FAIL — missing module.

- [ ] **Step 3: Implement**

Create `packages/view-dom/src/block-text.ts`:

```ts
import type { OffsetMapEntry } from "./render.js";

// THE ONE READER. Block text and in-block caret offset both come from here, against the
// SAME `inlines` mapping, so the two reads cannot disagree about what "offset in this block"
// means.
//
// This is not a stylistic preference. Reading text one way and the caret another is how you
// get the half-safe failure: the text lands correctly while the caret teleports, which is
// harder to diagnose than either wholly-right or wholly-wrong. If you need a third thing
// measured in block space, add it HERE rather than walking the DOM again.
//
// Never use el.textContent for either job: it reaches into nested child blocks (an <li>'s
// nested <ul> is a DIFFERENT block whose text is not this one's), while `inlines` lists only
// the inlines this block actually owns.

export const blockTextOf = (entry: OffsetMapEntry): string => {
  let out = "";
  for (const inline of entry.inlines) out += inline.node.textContent ?? "";
  return out;
};

// The caret's offset within this block's text, or `null` if `node` is not one of this
// block's own inlines. Returning null is a REFUSAL, not a default: a caret in a nested
// child block has no offset in this block, and inventing one is how the teleport happens.
export const blockCaretOffset = (
  entry: OffsetMapEntry,
  node: Node,
  nodeOffset: number,
): number | null => {
  let seen = 0;
  for (const inline of entry.inlines) {
    if (inline.node === node) return seen + nodeOffset;
    seen += inline.len;
  }
  return null;
};
```

- [ ] **Step 4: Run to verify they pass**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test packages/view-dom/src/block-text.test.ts 2>&1 | tail -20
```

Expected: 7 passed.

- [ ] **Step 5: Prove the refusal gate is real**

Change `return null;` to `return seen;` (a plausible-looking "clamp to the end" default). Re-run. Expected: "refuses a node that is not one of this block's inlines" goes **RED**. Restore and re-run.

- [ ] **Step 6: Commit**

```bash
git add packages/view-dom/src/block-text.ts packages/view-dom/src/block-text.test.ts
git commit -m "feat(view-dom): one reader for block text and in-block caret offset

Both reads go through the same OffsetMapEntry.inlines mapping so they cannot
disagree about what 'offset in this block' means. Reading text one way and
the caret another produces the half-safe failure -- text correct, caret
teleported -- which is harder to diagnose than either wholly-right or
wholly-wrong.

blockCaretOffset REFUSES (null) a node the block does not own rather than
clamping; proven red by replacing the refusal with a clamp."
```

---

## Task 4: Split the counters

**Files:**
- Modify: `packages/view-dom/src/mount.ts` (`escapes` declaration ~450, observer ~470, `MountHandle` ~94, `onCompositionEnd` ~3268), `packages/view-dom/demo/m1-ime-fixture.ts`, `packages/view-dom/e2e/m1-ime.e2e.ts`

**Interfaces:**
- Consumes: nothing from Tasks 1-3.
- Produces: on `MountHandle`, `composedMutations(): number` and `crossBlockDeclines(): number` alongside the existing `escapes(): number`. Task 5 increments `crossBlockDeclines`; Task 6 and the runsheet read all three.

- [ ] **Step 1: Write the failing test**

Add to `packages/view-dom/src/mount.composition.test.ts` (this file drives compositions and today has **zero** `escapes` references, so it is the right home):

```ts
test("composition-window mutations are counted separately from escapes", () => {
  const { host, handle } = mountTwoParas(); // use this file's existing fixture helper
  const p = host.querySelectorAll("p")[0]!;

  p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p.firstChild!.textContent = "oneあ";
  p.dispatchEvent(new CompositionEvent("compositionend", { data: "あ", bubbles: true }));

  // The window's mutation is counted, and NOT as an escape: the composing window is
  // deliberately un-intercepted, so a mutation there is expected, not an anomaly.
  expect(handle.composedMutations()).toBeGreaterThan(0);
  expect(handle.escapes()).toBe(0);
});
```

Adapt `mountTwoParas()` to whatever the file's existing fixture helper is actually called — read the top of `mount.composition.test.ts` first and reuse it verbatim rather than adding a second fixture.

- [ ] **Step 2: Run to verify it fails**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test packages/view-dom/src/mount.composition.test.ts 2>&1 | tail -20
```

Expected: FAIL — `handle.composedMutations is not a function`.

- [ ] **Step 3: Implement the split**

In `mount.ts`, beside `let escapes = 0;` (~line 450) add:

```ts
// Mutations observed INSIDE a composing window. The window is deliberately un-intercepted
// (onInput bails on isComposition), so a mutation here is expected traffic, not an anomaly:
// on Android this is nonzero by construction. INFORMATIONAL -- never a failure gate.
//
// Kept apart from `escapes` because a counter's meaning is relative to the question it
// answers, and these are two questions: "did the browser edit during a composition we let
// through" versus "did an edit slip past a preventDefault we intended to hold". One counter
// serving both answers neither.
let composedMutations = 0;

// Compositions this slice's inverter declined because they dirtied more than one block.
// Counted rather than logged, so a nonzero reading is a discovered fact with a name -- and
// the admission evidence for whenever cross-block composition earns its own slice.
let crossBlockDeclines = 0;
```

Update the observer callback (~470) so composition-window mutations route to the new counter:

```ts
const observer = new MutationObserver((muts) => {
  if (gate.composing()) { composedMutations += muts.length; return; }
  escapes += muts.length;
});
```

In `onCompositionEnd` (~3268), **before** the commit, drain synchronously:

```ts
const onCompositionEnd = (e: Event): void => {
  // SYNCHRONOUS DRAIN, BEFORE THE COMMIT. reconcileHost() calls observer.takeRecords()
  // unconditionally (it drains and DISCARDS everything queued, not only its own records),
  // so any composition mutation still pending when our commit reconciles would be wiped
  // rather than counted. Draining here first is what makes the split correct WITHOUT
  // surgery on the drain itself -- that seam is what every existing counter test is
  // written against.
  composedMutations += observer.takeRecords().length;
  // ... commit + gate.end() as before (Task 5 replaces the commit body)
};
```

Add all three to the `MountHandle` interface (~94) and to the returned object (~3624):

```ts
  composedMutations(): number;
  crossBlockDeclines(): number;
```
```ts
    composedMutations: () => composedMutations,
    crossBlockDeclines: () => crossBlockDeclines,
```

- [ ] **Step 4: Run to verify it passes**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test packages/view-dom/src/mount.composition.test.ts 2>&1 | tail -20
```

Expected: PASS.

- [ ] **Step 5: THE DISPOSITIONING PASS — the containment gate**

Run the whole suite and both e2e projects:

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test 2>&1 | tail -20
pnpm test:e2e 2>&1 | tail -30
```

**Expected: every `escapes` assertion outside the composing set is UNCHANGED and still green.** The count is an output of this pass, established per file by reading — do not compute it with a grep, which cannot see a read on one line followed by an assertion on the next (exactly the shape `m1-ime.e2e.ts:54-55` uses).

**If any assertion outside `m1-ime.e2e.ts` moves, STOP.** That is a signal the split leaked — the observer is routing a non-composition mutation into `composedMutations` — not a number to edit. Diagnose the leak.

The one genuine re-disposition is `packages/view-dom/e2e/m1-ime.e2e.ts:54-55`, and **Task 0's measurement is its input**: that test's `escapes()===0` held only because of the same-task shape. Now that composition mutations route elsewhere, it should read 0 for a *real* reason. Change it to assert both, with the reason written down:

```ts
    // Re-dispositioned by the counter split. This used to read 0 for an artifact reason
    // (same-task shape: no microtask checkpoint ran, and the compositionend drain wiped
    // the record -- measured in escape-accounting.e2e.ts). It now reads 0 because
    // composition-window mutations are counted as composedMutations, which is what a
    // composition is SUPPOSED to produce.
    const escapes = await page.evaluate(() => window.__zettel.escapes());
    expect(escapes).toBe(0);
    const composed = await page.evaluate(() => window.__zettel.composedMutations());
    expect(composed).toBeGreaterThan(0);
```

Expose the new counters in `packages/view-dom/demo/m1-ime-fixture.ts`:

```ts
(window as unknown as { __zettel: {
  materialize(): string; escapes(): number;
  composedMutations(): number; crossBlockDeclines(): number;
} }).__zettel = {
  materialize: () => materialize(handle.getDoc()),
  escapes: () => handle.escapes(),
  composedMutations: () => handle.composedMutations(),
  crossBlockDeclines: () => handle.crossBlockDeclines(),
};
```

Update the `declare global` blocks in `m1-ime.e2e.ts` and `escape-accounting.e2e.ts` to match.

- [ ] **Step 6: Re-run everything**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test 2>&1 | tail -15
pnpm test:e2e 2>&1 | tail -20
pnpm typecheck 2>&1 | tail -10
```

Expected: all green.

- [ ] **Step 7: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/view-dom/src/mount.composition.test.ts \
        packages/view-dom/demo/m1-ime-fixture.ts packages/view-dom/e2e/m1-ime.e2e.ts \
        packages/view-dom/e2e/escape-accounting.e2e.ts
git commit -m "feat(view-dom): split the escape counter into three instruments

A counter's meaning is relative to the question it answers, and `escapes`
was serving two. Now: escapes = slipped past a preventDefault we intended
to hold, OUTSIDE composition; composedMutations = the composing window's
own traffic (nonzero by construction on Android, informational, never a
gate); crossBlockDeclines = compositions the inverter declined.

The ordering is what makes it correct: compositionend drains the observer
SYNCHRONOUSLY BEFORE the commit, because reconcileHost's takeRecords()
discards everything queued, not only its own records. So the split repairs
the under-fire half with no surgery on the drain seam.

Exactly one existing assertion was re-dispositioned (m1-ime.e2e.ts): it
read 0 for an artifact reason and now reads 0 for a real one. Every other
escapes assertion was verified unchanged -- they are the containment gate."
```

---

## Task 5: Rewrite `onCompositionEnd` to invert

**Files:**
- Modify: `packages/view-dom/src/mount.ts:3268-3280`

**Interfaces:**
- Consumes: `invertBlockText`, `InvertHint` (Task 2); `blockTextOf`, `blockModelTextOf` (Task 3); `domPointToOffset` (`selection.ts`, pre-existing); `crossBlockDeclines` (Task 4). **`blockCaretOffset` is NOT consumed — this task retires it, see Step 4a.**
- Produces: the composition commit path the battery (Task 7) and the oracle (Task 6) assert against.

- [ ] **Step 1: Write the failing test**

Add to `packages/view-dom/src/mount.composition.test.ts` — the case the shipped path corrupts:

```ts
test("a composition that REPLACES existing text does not duplicate it", () => {
  // Model holds "helo"; Gboard recomposes the whole word and autocorrects to "hello",
  // so compositionend's data is the WHOLE word, not the delta. The shipped path inserts
  // it at caret-minus-data.length and duplicates.
  const { host, handle } = mountOneParaWith("Say helo");
  const p = host.querySelectorAll("p")[0]!;

  p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p.firstChild!.textContent = "Say hello";
  placeCaret(p.firstChild!, 9); // reuse this file's caret helper
  p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));

  expect(materialize(handle.getDoc())).toBe(" Say hello");
});

test("the composed edit is ONE transaction, ONE undo unit, authored by this mount", () => {
  const { host, handle } = mountOneParaWith("Say helo");
  const p = host.querySelectorAll("p")[0]!;
  p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p.firstChild!.textContent = "Say hello";
  placeCaret(p.firstChild!, 9);
  p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));

  // ONE undo returns to the pre-composition text -- not one undo per hunk.
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" Say helo");
});

// Pin 2 of the spec requires all THREE properties asserted, not just undo depth.
// Authorship is the one that silently rots: a composed edit stamped with the wrong
// agent still reads correctly and still undoes in one step.
test("the composed edit is stamped with this mount's agent, not a composition-specific one", () => {
  const { host, handle } = mountOneParaWith("Say helo"); // fixture mounts with agent "a"
  const p = host.querySelectorAll("p")[0]!;
  p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p.firstChild!.textContent = "Say hello";
  placeCaret(p.firstChild!, 9);
  p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));

  // Read the last transaction's meta off the doc's history. Use whatever accessor
  // mount.undo.test.ts already uses to reach committed transactions -- read that file
  // first and reuse it rather than adding a second route into history.
  const last = lastTransactionOf(handle.getDoc());
  expect(last.meta.agent).toBe("a");
  expect(last.meta.origin).toBe("user");
  // ONE transaction for the whole net effect, however many hunks it took.
  expect(countTransactionsSince(handle.getDoc(), "compositionstart")).toBe(1);
});
```

Reuse this file's existing fixture and caret helpers; read the top of the file and adapt these names to what is actually there rather than adding parallel helpers.

- [ ] **Step 2: Run to verify it fails**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test packages/view-dom/src/mount.composition.test.ts 2>&1 | tail -25
```

Expected: FAIL. The duplication test should show a corrupted string such as `" Say helohello"` — **read the actual failure text and record it**; it is the §2b corruption reproduced against the shipped code, and Task 7's negative control asserts this exact class.

- [ ] **Step 3: Implement**

Replace `onCompositionEnd`'s body (keeping the Task 4 drain first):

```ts
const onCompositionEnd = (e: Event): void => {
  composedMutations += observer.takeRecords().length;

  // e.data is NOT an input to the edit. Gboard's account of the composed string is the
  // payload the whole scout doctrine says not to trust: when the composition SPANS text
  // the model already holds (recomposed word, autocorrect swap, mid-word backspace), data
  // is the whole word while the model still holds the old part, and inserting it at
  // caret-minus-length duplicates. We invert the NET effect instead.
  const sel = readSelectionRange();
  const blockEl = sel === null ? null : blockElementFor(sel.startContainer);
  const entry = blockEl === null ? null : map.blocks.get(blockEl);

  if (entry !== null && entry !== undefined && sel !== null) {
    const domText = blockTextOf(entry);
    // THE CARET COMES FROM domPointToOffset (selection.ts), never a second walker. It sums
    // the SAME entry.inlines[].len accounting blockTextOf uses -- the same offset space --
    // but is the hardened form: it already handles points addressed to a mark wrapper
    // (<strong>), to the block element itself, and to a container block. A naive same-module
    // walker refuses all three, and a refusal at compositionend is NOT a safe decline: the
    // composed text never reaches the model while the DOM keeps it until the next reconcile
    // wipes it. That is visible lost typing, in exactly Gboard's habitat -- it ends
    // compositions at word boundaries, and word boundaries are where marks live.
    // It returns an ABSOLUTE model offset (it adds the block's own start).
    const caretOffset = domPointToOffset(ctx.getDoc(), map, sel.startContainer, sel.startOffset);
    const span = readingFor(ctx.getDoc()).blockSpan(entry.markerId);
    // MODEL SIDE IN MODEL OFFSET SPACE -- never span.text, which omits islands entirely and
    // would shift every hunk offset by the number of preceding islands. See Task 3.
    const modelText = span === null ? null : blockModelTextOf(ctx.getDoc(), entry.markerId);

    if (span === null || modelText === null) {
      // No resolvable block -- refuse rather than guess. A guessed offset is the
      // caret-teleport failure.
      bailed++;
    } else {
      const ops = invertBlockText(
        ctx.getDoc(), alloc, span.contentStart, modelText, domText,
      );
      if (ops !== null) {
        // ONE transaction for the whole net effect, however many hunks: one undo unit,
        // one authorship stamp. Once the model text equals the DOM text, the DOM caret's
        // offset within the block IS a model offset -- no hunk arithmetic needed.
        loop.runExclusive(() => {
          commitOps(ops, caretOffset); // already absolute -- do NOT add contentStart again
        });
      }
    }
  } else if (sel !== null) {
    crossBlockDeclines++;
  }

  gate.end();
};
```

Three names above must be checked against `mount.ts` as it actually stands, because this plan did not execute them:
- `blockElementFor(node)` — the DOM-node → block-element walk. `targetRangeToModel` (`range.ts`) already does this; **reuse its helper rather than writing a second walker.** If it is not exported, export it rather than duplicating it.
- `commitOps(ops, caretAfter)` — the "commit a prepared op list as one txn with a caret" primitive. `commitInsertAt` is the existing sibling; find the shared primitive underneath it and use that. If none exists, add one and route `commitInsertAt` through it — do not add a second commit path.
- `alloc` / `readingFor` / `map` — confirm each is in scope at this point in the file.

**Cross-block detection is deliberately conservative here:** the current condition declines only when no single block entry resolves. If the battery's cross-block case (Task 7) shows a composition that resolves one block while having dirtied two, tighten this to compare the observer's dirty set against the resolved block, and increment `crossBlockDeclines` there too.

- [ ] **Step 4: Run to verify it passes**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test packages/view-dom/src/mount.composition.test.ts 2>&1 | tail -25
```

Expected: all pass, including the pre-existing G-A1/G-A2/G-A3 tests. **G-A1 asserts the composed text lands as one transaction — if it now fails, the inverter path has broken the desktop-IME case, which is a regression, not an expected cost.**

- [ ] **Step 4a: Retire `blockCaretOffset` into a test-side oracle**

Production must end this slice with exactly ONE caret reader. Move `blockCaretOffset` out of `packages/view-dom/src/block-text.ts` into the test file carrying the differential gate below, as a **non-exported** local labeled for what it is:

```ts
// TEST-SIDE ORACLE, NOT PRODUCTION CODE. DO NOT EXPORT.
// The naive same-module walker block-text.ts used to export. Kept only to assert that the
// hardened reader (domPointToOffset) agrees with it on the simple cases, so drift in the
// entry.inlines[].len accounting is caught the day it happens rather than the day a caret
// lands in the wrong block. domPointToOffset is the production reader precisely BECAUSE this
// one refuses mark wrappers, block-element-addressed points, and container blocks.
```

Then the differential gate: across a fixture set including a plain text block, a block with a mark wrapper, a block-element-addressed point, a container block, and an island-bearing block, assert that **wherever the oracle answers non-null, `domPointToOffset` returns the same offset**. The oracle is block-relative and `domPointToOffset` is absolute — add the block's content start before comparing, and say in your report how you derived it.

Prove it: perturb the oracle's accumulation (sum `node.textContent.length` instead of `len`) and confirm the gate reds on the island-bearing case. Restore.

- [ ] **Step 4b: The crossed gate — islands × composition**

Islands and composition are two features flowing through one data shape, and no isolated fixture covers the cross-product. Add to `mount.composition.test.ts` a case that composes text **after** an inline island in the same block, and asserts (a) the splice lands at the right model positions, and (b) the island is untouched — still present, same id, not re-inked. Build the fixture with `island(pid(...), "table")` from `@zettel/model`'s fixtures; check `packages/view-dom/src/islands-integration.test.ts` for how an island-bearing mount is set up in this package.

Prove it: temporarily make `blockModelTextOf` skip islands (the `span.text` behaviour this task exists to avoid) and confirm this gate goes RED — that is the exact defect it guards. Restore.

- [ ] **Step 5: Full suite**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test 2>&1 | tail -15
pnpm test:e2e 2>&1 | tail -20
pnpm typecheck 2>&1 | tail -10
```

- [ ] **Step 6: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/view-dom/src/mount.composition.test.ts
git commit -m "fix(view-dom): invert the composition's net effect instead of trusting e.data

The shipped path assumed a composition was a pure insertion at the caret
(lo = caret - data.length). That holds for desktop IME and corrupts on
Gboard whenever the composition spans text the model already holds: data is
the whole word, the model still has the old part, and the insert duplicates.

Now: read the composing block's DOM text through the same inlines reader
the caret uses, diff against the model's block text, commit the hunks as
ONE transaction. e.data is no longer an input to the edit.

Caret falls out without hunk arithmetic: once model text equals DOM text,
the DOM caret's in-block offset IS a model offset.

A caret the block does not own, or an unresolvable block, is REFUSED rather
than guessed -- a guessed offset is the caret-teleport failure."
```

---

## Task 6: The divergence oracle

**Files:**
- Modify: `packages/view-dom/src/mount.ts`, `packages/view-dom/demo/m1-ime-fixture.ts`

**Interfaces:**
- Consumes: `blockTextOf` (Task 3), the commit path (Task 5).
- Produces: `MountHandle.divergence(): { blockId: string; domText: string; modelText: string }[]` — empty when the DOM and model agree. The battery (Task 7) and the runsheet (Task 9) both read it. It is deliberately a **queryable capability, not a private assertion**, because `docs/roadmap.zettel`'s "Foreign hands on the DOM" row inherits it by name and calls itself "classification, not construction" — which only holds if it can call this.

- [ ] **Step 1: Write the failing test**

Add to `packages/view-dom/src/mount.composition.test.ts`:

```ts
test("after a composition commit the model and DOM agree -- divergence is empty", () => {
  const { host, handle } = mountOneParaWith("Say helo");
  const p = host.querySelectorAll("p")[0]!;
  p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p.firstChild!.textContent = "Say hello";
  placeCaret(p.firstChild!, 9);
  p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));

  expect(handle.divergence()).toEqual([]);
});

test("divergence NAMES the block and both strings when they disagree", () => {
  const { host, handle } = mountOneParaWith("Say helo");
  const p = host.querySelectorAll("p")[0]!;
  // A mutation with no composition and no commit: the DOM now disagrees with the model.
  p.firstChild!.textContent = "Say hello";

  const d = handle.divergence();
  expect(d.length).toBe(1);
  expect(d[0]!.domText).toBe("Say hello");
  expect(d[0]!.modelText).toBe("Say helo");
  expect(d[0]!.blockId).toBeTruthy();
});
```

- [ ] **Step 2: Run to verify it fails**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test packages/view-dom/src/mount.composition.test.ts 2>&1 | tail -20
```

Expected: FAIL — `handle.divergence is not a function`.

- [ ] **Step 3: Implement**

In `mount.ts`:

```ts
// THE DIVERGENCE ORACLE: does the DOM still say what the model says?
//
// A direct correctness oracle rather than a proxy. The counters answer "did something
// happen"; this answers "did we end up right", which is the question the composition
// inverter actually has to get correct. Empty means agreement.
//
// A QUERYABLE CAPABILITY, not a private assertion: docs/roadmap.zettel's "Foreign hands on
// the DOM" row (extensions, translation, dictation) inherits this by name and describes
// itself as classification rather than construction -- which is only true if it can call
// this. Keep it callable and keep its shape stable.
//
// It names the block and BOTH strings rather than returning a count, because the reading
// that matters is taken on a phone by someone who will not be running a debugger.
const divergence = (): { blockId: string; domText: string; modelText: string }[] => {
  const out: { blockId: string; domText: string; modelText: string }[] = [];
  const reading = readingFor(ctx.getDoc());
  for (const [el, entry] of map.blocks) {
    // Same model-side reader the inverter uses -- span.text would report permanent false
    // divergence on every block containing an island (it omits them; blockTextOf does not).
    const modelText = blockModelTextOf(ctx.getDoc(), entry.markerId);
    if (modelText === null) continue;
    const domText = blockTextOf(entry);
    if (domText !== modelText) {
      out.push({ blockId: el.getAttribute("data-z") ?? zid(entry.markerId), domText, modelText });
    }
  }
  return out;
};
```

Add `divergence(): { blockId: string; domText: string; modelText: string }[];` to `MountHandle` and `divergence,` to the returned object. Expose it on `window.__zettel` in `m1-ime-fixture.ts` and in both e2e files' `declare global` blocks.

Confirm `zid` is imported in `mount.ts` (it is exported from `render.ts`); if not, import it rather than re-deriving the key format.

- [ ] **Step 4: Run to verify it passes**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test packages/view-dom/src/mount.composition.test.ts 2>&1 | tail -20
```

- [ ] **Step 5: Prove the oracle can see a real divergence**

The second test above is itself that proof — it constructs a divergence and requires the oracle to report both strings. Additionally, temporarily change `if (domText !== span.text)` to `if (false)`. Re-run. Expected: the "NAMES the block and both strings" test goes **RED**. Restore.

- [ ] **Step 6: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/view-dom/src/mount.composition.test.ts \
        packages/view-dom/demo/m1-ime-fixture.ts packages/view-dom/e2e/m1-ime.e2e.ts \
        packages/view-dom/e2e/escape-accounting.e2e.ts
git commit -m "feat(view-dom): post-commit divergence oracle

The counters answer 'did something happen'; this answers 'did we end up
right'. Empty means the DOM and the model agree, per block.

It names the block and both strings rather than returning a count, because
the reading that matters is taken on a phone by someone who will not be
running a debugger.

Queryable capability, not a private assertion: the roadmap's 'Foreign hands
on the DOM' row inherits it by name and can only be classification-not-
construction if it can call this."
```

---

## Task 7: Port the scout battery, with §2b as a live negative control

**Files:**
- Create: `packages/view-dom/src/mount.gboard.test.ts`
- Read: `prototypes/m3-scout/run.ts` (the ~20 assertions), `prototypes/m3-scout/README.md`

**Interfaces:**
- Consumes: everything from Tasks 2-6.
- Produces: the slice's acceptance evidence.

- [ ] **Step 1: Read the archived battery and enumerate its cases**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
cat prototypes/m3-scout/run.ts
```

Write out the list of distinct cases before porting any. The scout's own table in `docs/m3-scout-findings.md` § "Which cases invert how" is the checklist: multi-keystroke IME insert, mid-word backspace during composition, autocorrect whole-word replacement, composition insert between existing words, duplicate-character delete.

**Port them as NET-EFFECT cases.** The scout's 7-step per-mutation splice trace was diagnosis, not requirement — this slice inverts at `compositionend`, so each battery entry becomes "given this before-text and this after-text, the model ends up correct".

- [ ] **Step 2: Write the battery, including §2b**

Create `packages/view-dom/src/mount.gboard.test.ts`. The §2b negative control is the load-bearing part — it keeps the defect reproducible beside its fix:

```ts
// THE §2b NEGATIVE CONTROL. prototypes/m3-scout/run.ts §2b modelled the naive
// intent-trusting path double-applying a composing word and asserted the model ends
// CORRUPTED -- aimed squarely at the approach this editor shipped.
//
// It is kept LIVE, not deleted, because a defect's memory is strongest when the defect is
// still reproducible beside its fix. `naiveCompositionCommit` below is the OLD
// onCompositionEnd body, preserved here and nowhere else. If someone reverts the inverter,
// this test's partner ("the inverter does not corrupt") goes red while this one stays green,
// and the pair says exactly what happened.
//
// DO NOT "fix" this test to make the corruption stop. Its assertion IS that the naive path
// corrupts.
const naiveCompositionCommit = (doc: Doc, caret: number, data: string) => {
  // lo = caret - data.length, insert data. The shipped pre-slice behavior.
  const lo = caret - data.length;
  return { lo, hi: lo, text: data };
};

test("§2b negative control: the naive intent-trusting path CORRUPTS a recomposed word", () => {
  // Model holds "Say helo" (contentStart 1, so caret after "hello" is 10).
  // Gboard's compositionend data is the whole word "hello", not the delta.
  const intent = naiveCompositionCommit(oneBlockDoc("Say helo"), 10, "hello");
  // It inserts the WHOLE word next to text the model already holds.
  expect(intent.lo).toBe(5);
  const corrupted = applyIntent(oneBlockDoc("Say helo"), intent);
  expect(materialize(corrupted)).not.toBe(" Say hello");
  expect(materialize(corrupted)).toContain("hello"); // the duplication
});

test("the inverter, same input, does NOT corrupt", () => {
  const { host, handle } = mountOneParaWith("Say helo");
  const p = host.querySelectorAll("p")[0]!;
  p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p.firstChild!.textContent = "Say hello";
  placeCaret(p.firstChild!, 9);
  p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));

  expect(materialize(handle.getDoc())).toBe(" Say hello");
  expect(handle.divergence()).toEqual([]);
});
```

Then port the remaining cases, each asserting **both** the materialized text **and** `handle.divergence()` being empty — the oracle is the battery's acceptance assertion, so every case uses it.

Adjust the exact offsets above once you have the real fixture: `naiveCompositionCommit`'s numbers must reproduce the actual pre-slice arithmetic. **Verify by checking out the pre-slice `onCompositionEnd` from git and reading it**, rather than reconstructing it from memory:

```bash
git show main:packages/view-dom/src/mount.ts | sed -n '3268,3282p'
```

- [ ] **Step 3: Run the battery**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test packages/view-dom/src/mount.gboard.test.ts 2>&1 | tail -25
```

Expected: all pass, **and the reported test count matches the number of cases you enumerated in Step 1.** A battery that silently ports 6 of 20 cases and passes is the failure this step exists to prevent — state both numbers in the commit.

- [ ] **Step 4: Prove the battery bites**

Revert `onCompositionEnd` to the naive body (stash the inverter call, restore `commitInsertAt({lo, hi: lo}, composed)`). Re-run. Expected: the duplication cases go **RED**, and the §2b control stays **GREEN**. That pair is the proof the battery is aimed at the right thing. Restore.

- [ ] **Step 5: Commit**

```bash
git add packages/view-dom/src/mount.gboard.test.ts
git commit -m "test(view-dom): port the m3-scout Gboard battery as net-effect cases

The archived battery (prototypes/m3-scout/run.ts) was this slice's
requirements doc. Ported as NET-EFFECT cases -- the scout's per-mutation
splice trace was diagnosis, not requirement, since this slice inverts at
compositionend.

§2b is kept LIVE as a negative control: the naive intent-trusting path
still corrupts, right beside the inverter that does not. Do not fix it --
its assertion IS that the naive path corrupts.

Every case asserts handle.divergence() is empty, so the oracle is the
battery's acceptance assertion rather than a separate claim.

Proven to bite: reverting onCompositionEnd to the naive body turns the
duplication cases red while the negative control stays green."
```

---

## Task 8: Scripted-composition e2e regression harness

**Files:**
- Create: `packages/view-dom/e2e/gboard-composition.e2e.ts`

**Interfaces:**
- Consumes: the `window.__zettel` surface (Tasks 4 and 6).
- Produces: a CI-runnable regression signal. **Not** evidence about Gboard.

- [ ] **Step 1: Write the harness with its banner**

```ts
import { test, expect } from "@playwright/test";

// WHAT THIS PROVES, AND WHAT IT DOES NOT.
//
// It proves the composition inverter did not BREAK -- a scripted composition still lands
// correctly in the model, with an empty divergence reading.
//
// IT DOES NOT PROVE THAT GBOARD BEHAVES. Every composition here is synthesized by
// dispatchEvent, which is not an IME: the real thing produces non-cancelable beforeinput,
// unreliable data, and mutation timing no script reproduces. A GREEN RUN HERE CANNOT
// DISCHARGE THE ACTIVATION CRITERION in the slice spec -- only a real device pass can
// (docs/gboard-device-runsheet.md).
//
// If you are reading this green eighteen months from now and wondering whether the device
// pass happened: it did not happen here.
```

Then the tests. Each drives its mutations in **separate `page.evaluate` calls** — separate tasks, so the observer's microtask checkpoints run as they would for a real keyboard, which is the shape Task 0 measured and the shape `m1-ime.e2e.ts` does *not* use:

```ts
declare global {
  interface Window {
    __zettel: {
      materialize(): string;
      escapes(): number;
      composedMutations(): number;
      crossBlockDeclines(): number;
      divergence(): { blockId: string; domText: string; modelText: string }[];
    };
  }
}

// Drives one composition as a sequence of separate tasks: start, then each DOM state
// in its own evaluate, then end. `states` are the successive DOM texts of the block.
const compose = async (page: import("@playwright/test").Page, states: string[], data: string) => {
  await page.evaluate(() => {
    const p = document.querySelectorAll("p")[0]!;
    const r = document.createRange();
    r.setStart(p.firstChild!, p.firstChild!.textContent!.length);
    r.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  });
  for (const state of states) {
    await page.evaluate((text) => {
      const p = document.querySelectorAll("p")[0]!;
      p.firstChild!.textContent = text;
    }, state);
  }
  await page.evaluate((d) => {
    const p = document.querySelectorAll("p")[0]!;
    const r = document.createRange();
    r.setStart(p.firstChild!, p.firstChild!.textContent!.length);
    r.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: d, bubbles: true }));
  }, data);
};

test("multi-keystroke insert lands as the net effect", async ({ page }) => {
  await page.goto("/m1-ime-fixture.html");
  await compose(page, ["oneh", "onehe", "onehel", "onehell", "onehello"], "hello");
  expect(await page.evaluate(() => window.__zettel.materialize())).toBe(" onehello two");
  expect(await page.evaluate(() => window.__zettel.divergence())).toEqual([]);
});

test("autocorrect whole-word swap does not duplicate the word", async ({ page }) => {
  await page.goto("/m1-ime-fixture.html");
  // "one" -> compose "helo" -> autocorrect swaps the whole word to "hello".
  await compose(page, ["oneh", "onehe", "onehel", "onehelo", "onehello"], "hello");
  expect(await page.evaluate(() => window.__zettel.materialize())).toBe(" onehello two");
  expect(await page.evaluate(() => window.__zettel.divergence())).toEqual([]);
});

test("mid-word backspace during composition lands as the net effect", async ({ page }) => {
  await page.goto("/m1-ime-fixture.html");
  // The documented corruptor: compose "hello", backspace to "hell", recompose to "help".
  await compose(page, ["oneh", "onehe", "onehel", "onehell", "onehello", "onehell", "onehelp"], "help");
  expect(await page.evaluate(() => window.__zettel.materialize())).toBe(" onehelp two");
  expect(await page.evaluate(() => window.__zettel.divergence())).toEqual([]);
});
```

The expected strings assume the `m1-ime-fixture.ts` doc (`" one two"`, two paragraphs). **Confirm each against an actual run rather than trusting the arithmetic here** — if one differs, check the fixture's block boundaries before changing the assertion.

- [ ] **Step 2: Run it**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test:e2e --project=view-dom 2>&1 | tail -25
```

Expected: all green, including the pre-existing view-dom e2e files.

- [ ] **Step 3: Confirm the reachability gate sees it**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test scripts 2>&1 | tail -10
```

`scripts/test-files-are-reachable.test.ts` fails if any `*.test.ts` / `*.e2e.ts` is reached by no runner. Expected: green — the new e2e files are matched by `playwright.config.ts`'s `testMatch`.

- [ ] **Step 4: Commit**

```bash
git add packages/view-dom/e2e/gboard-composition.e2e.ts
git commit -m "test(view-dom): scripted-composition e2e regression harness

Drives each composition's mutations in SEPARATE tasks, so the observer's
microtask checkpoints run as they would for a real keyboard (the shape
Task 0 measured), rather than the same-task shape m1-ime.e2e.ts uses.

Carries its own banner: a green run here proves the inverter did not break,
NOT that Gboard behaves. It cannot discharge the activation criterion."
```

---

## Task 9: The device-pass runsheet, and closing the row

**Files:**
- Create: `docs/gboard-device-runsheet.md`
- Modify: `docs/task-board.md` (row 35)

**Interfaces:**
- Consumes: the three counters and the oracle.
- Produces: the handover artifact. **This task does not declare the device pass held** — a real-device pass requires Julian's hands on Julian's phone; a task may rehearse it and hand over a runsheet, never declare it held.

- [ ] **Step 1: Rehearse the pass locally first**

Serve the demo and walk the runsheet's own steps against desktop Chrome, so every instruction is one you have actually executed:

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm demo:build:m1-ime && npx esbuild --servedir=packages/view-dom/demo --serve=127.0.0.1:5599
```

Record the machine's LAN address (`ipconfig getifaddr en0`) — the phone needs a reachable host, not `127.0.0.1`.

- [ ] **Step 2: Write the runsheet**

`docs/gboard-device-runsheet.md` must contain, with no diagnosis required at the phone:

1. **Setup** — the exact serve command, the LAN URL, and the `chrome://inspect` steps for pairing a device over USB.
2. **The three compositions to type**, verbatim: (a) a plain word — type `hello` into the first paragraph; (b) an autocorrect whole-word swap — type `helo` and accept Gboard's suggestion; (c) a mid-word backspace — type `hello`, backspace to `hell`, finish as `help`.
3. **The four readings**, as a copy-pasteable console line:

```js
JSON.stringify({
  text: __zettel.materialize(),
  divergence: __zettel.divergence(),
  escapes: __zettel.escapes(),
  composed: __zettel.composedMutations(),
  crossBlock: __zettel.crossBlockDeclines(),
})
```

4. **What each reading means, written next to it:**
   - `divergence: []` — the inverter recovered the edit. **Non-empty is the failure**, and it names the block and both strings, so paste it verbatim; no further diagnosis needed at the phone.
   - `escapes` — **THE ACTIVATION CRITERION.** Nonzero means a DOM mutation slipped past a `preventDefault` outside composition, which activates the escape-repair follow-up per the standing ruling. Zero leaves it unactivated with its trigger still armed.
   - `composed` — expected nonzero on Android; the composing window is deliberately un-intercepted. **Informational. A large number here is not a defect.**
   - `crossBlock` — nonzero means a composition spanned block boundaries and the inverter declined it (out of scope this slice, by design). This is the admission evidence for the cross-block slice.
5. **A closing line stating what a clean run does and does not establish**, so a future reader cannot mistake it for more than it is.

- [ ] **Step 3: Update the board**

Rewrite row 35's status column. It must state: the slice shipped (inverter, three counters, oracle, ported battery, scripted e2e); the activation criterion is **recorded as unevaluated** with its trigger named (first real Gboard pass with a nonzero *purified* escapes reading); and the runsheet's path. Correct the row's own headline claim about `cancelable` — the spec's §0 explains why it was true-but-misleading, and leaving the row uncorrected re-teaches the wrong thing to the next reader.

- [ ] **Step 4: Final full verification**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm test 2>&1 | tail -20
pnpm --filter zettel test 2>&1 | tail -10
pnpm test:e2e 2>&1 | tail -25
pnpm typecheck 2>&1 | tail -10
pnpm --filter zettel typecheck 2>&1 | tail -10
```

All five green, with `pnpm test` and the zettel-cli suite showing counts **at or above** the Setup baseline. Record the five results verbatim; "all green" without the numbers is the claim this repo has already been burned by.

- [ ] **Step 5: Commit**

```bash
git add docs/gboard-device-runsheet.md docs/task-board.md
git commit -m "docs: gboard device-pass runsheet, and row 35's status

The slice's floor is shipped and gated. The activation criterion for the
escape-repair follow-up is recorded as UNEVALUATED, with its trigger named:
the first real Gboard pass yielding a nonzero purified escapes reading.

A real-device pass is not this task's to declare held -- it needs Julian's
hands on Julian's phone. So it is rehearsed and handed over: serve command,
LAN URL, chrome://inspect steps, the three compositions to type, and the
four readings with what each one MEANS written next to it. Ten minutes of
owner time, zero diagnosis at the phone.

Row 35's headline claim is corrected in passing: input.ts not checking
cancelable is true and misleading -- the call site has checked it since
e350e1a. See the spec's section 0."
```

---

## Notes for the executing engineer

**Three things this plan asserts that it did not execute.** Verify each before trusting it; if one is wrong, the test named beside it is what will catch it.

1. **`invert.ts`'s right-to-left hunk ordering** (Task 2, Step 3) — depends on whether `spliceAt` resolves against the doc as given or the accumulating one. Caught by the multi-hunk and `contentStart` tests.
2. **`blockElementFor` / `commitOps` / `alloc` / `readingFor` availability in `onCompositionEnd`'s scope** (Task 5, Step 3) — these are named from reading, not from compiling. Reuse the existing helpers; do not add a second walker or a second commit path.
3. **The pre-slice arithmetic in the §2b control** (Task 7, Step 2) — reconstruct it from `git show main:...`, never from this plan's version of it.

**On the plan's own code snippets.** In a previous slice in this repo, the plan's snippets were themselves the source of several defects, and they were caught by mutation testing and by implementers probing unprompted — not by reading. Treat every snippet here as a draft that must earn its green, and when a snippet and a test disagree, suspect the snippet first.

**Red-first is not optional in this plan.** Five steps explicitly require seeing a gate red before landing it (Tasks 1, 2, 3, 6, 7). A gate nobody has watched fail is a gate nobody has tested — and this repo has shipped decorative gates before, including a test command that collected zero files and exited 0.
