# CLI Findings Sweep (Rows 62, 78–82) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close six verified-live findings that are one family — the CLI's own doors disagreeing
with the shared builders behind them — plus correct two board rows that shipping code has already
disproved.

**Architecture:** Structured-writes slice two migrated twelve verbs onto canonical builders and
filed what it could not reach as rows 78–82. Reading the shipping code on 2026-08-28 shows those
five plus row 62 are the same defect wearing six hats: **a CLI door constructs, refuses, or writes
something the shared builder already does, and the two copies have drifted.** `cmdImage`
hand-builds image markdown while `imageMarkdown` sanitizes; `append` guards `--blocks` but not its
own `--before`/`--after`; `remove` writes N transactions where every other multi-block verb writes
one; one refusal string is thrown from two layers and hardcodes a verb name the caller may not have
typed; one receipt sentence is rendered by two templates. Each fix removes a copy rather than
adding a check. **The one shape change is row 79** — `remove` becomes a single transaction, which
is why this ships minor.

**Spec:** Board rows 62, 78, 79, 80, 81, 82 (`docs/task-board.md`) · structured-writes slice two spec §6 (`docs/superpowers/specs/2026-08-19-structured-writes-slice-two-design.md`) · ADR 021 (silence at a boundary) for row 62's refusal posture.

## Global Constraints

- Branch `cc/cli-findings-sweep`, worktree `.worktrees/cli-findings-sweep` (created from `main` at `57fc0e99`; claim already landed on `main` in its own commit).
- **The worktree's links are already mirrored** (2026-08-28): root `node_modules` symlinks to the primary's install; 69 per-package `@zettel/*` relative symlinks recreated. Verified `realpath packages/collaboration/node_modules/@zettel/model` and `.../tools/zettel-cli/node_modules/@zettel/collaboration` both resolve **inside** this worktree. **Re-check before trusting any green.**
- **Never run `pnpm` in the worktree.** Test commands here are `node --test` / `./node_modules/.bin/vitest`.
- **`cd X && cmd` silently runs NOTHING in this repo's shell** — the nvm-wrapped `cd` exits 1 without a `.nvmrc`, so the `&&` chain never fires and you read a false green. Use `;` or a subshell with `;`.
- **`docs/**` is a shared write space.** Untracked `*.zettel` directories are other sessions' traffic — never stage them. Stage paths explicitly; never `git add -A`. Also: `git add -u <path>` **errors on a pathspec whose directory no longer exists**, and the surrounding `git commit` can still succeed with a partial index — check `git show --stat` after any commit that follows a deletion.
- **Version: `0.39.0` (MINOR), one changelog entry, in the same commit as the last behaviour change.** Current is `0.38.2`. Minor is earned by row 79 alone: `remove` over N handles goes from N transaction files to one, and that is "output whose shape a script would have to change for". Rows 62/78/80/81/82 are patches riding along (visible bug fixes, wording, and refusals the verbs already implied). Do not bump twice.
- **Characterization goldens follow the feature, deliberately.** `tools/zettel-cli/test/fixtures/characterization/remove.json` freezes `remove`'s receipts and txn bytes and **will** change under Task 3. Re-record it in that task, review the diff line by line, and name it in the receipt. `image.json` is expected UNCHANGED (its alt text carries no `]` or newline) — if it moves, stop: that means Task 2 changed more than escaping.
- Baselines, measured on `main` this session (2026-08-28; `main` has moved only by docs commits since, so these hold):
  - `./node_modules/.bin/vitest run` → **364 files passed / 1 skipped; 2869 tests passed / 6 skipped**
  - `tools/zettel-cli`, `npm test` → **1075 passed**
  - `tools/butler`, `node --test test/*.test.ts` → **160 passed**
  - `npx tsc -b` → clean; `node scripts/typecheck-all.mjs` → **0 errors**
- Every finding below was re-verified against shipping code on 2026-08-28 before this plan was written. Line numbers are from `57fc0e99`; **re-grep each anchor before editing it** rather than trusting the number.

---

### Task 1: Row 62 — `append`'s own placement flags refuse instead of becoming prose

`TEXT_AFTER.append = 2` (verb, dir), so anything after `<dir>` is free text. `append` guards
`--blocks` (`index.ts:1464`, `:1963`) but not `--before`/`--after`. `image` guards exactly that
pair at `:1986` via `isMisplacedImagePlacementOption` (`:1457`), and `revise` guards its own at
`:1910`. `append` is the one hole, and the cost is a literal `--before X some text` landing in an
append-only record at exit 0, where it cannot be edited out.

**Files:**
- Modify: `tools/zettel-cli/src/index.ts` — the `append` dispatch branch (`:1963`, the `else if` chain)
- Test: `tools/zettel-cli/test/misplaced-options.test.ts` if it exists, else the file already holding `isMisplacedAppendBlocksOption`'s gate (find it: `grep -rln "must come before <dir>" tools/zettel-cli/test/`)

**Interfaces:**
- Consumes: `isMisplacedImagePlacementOption` (`index.ts:1457`) — already exported-in-module and already covers `--before`/`--after` including the `=value` form.
- Produces: nothing new. The guard reuses the existing predicate; do NOT add a third copy of the flag list.

- [ ] **Step 1: Write the failing test**

Add to the gate file found above (match its existing `run()`/`assert.throws` idiom exactly):

```ts
test("append refuses a placement flag typed after <dir> instead of writing it as prose", () => {
  const dir = recordDir();
  const r = run(["append", dir, "--before", "BLOCK", "some text"]);
  assert.equal(r.code, 1, "must refuse, not write");
  assert.match(r.stderr, /--before must come before <dir>/);
  assert.match(r.stderr, /Nothing was written/);
  // The record must be untouched: the refusal is the whole point.
  assert.equal(run(["read", dir]).stdout.includes("--before"), false);
});
```

- [ ] **Step 2: Run it, expect RED for the right reason**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/cli-findings-sweep/tools/zettel-cli
node --import tsx --test test/<that-file>.test.ts 2>&1 | tail -20
```

Expected: FAIL with exit code 0 (the write succeeded) and `--before` present in the reading —
**not** a missing-function error. If it fails any other way the test is wrong, not the code.

- [ ] **Step 3: Add the guard**

In the `append` branch, extend the existing `else if` chain (keep `--blocks` first so its
more specific message still wins):

```ts
    else if (rest[0] !== undefined && isMisplacedAppendBlocksOption(rest[0])) {
      throw new Error(
        "zettel append: --blocks must come before <dir>; move it and its value before the record " +
        "path. Nothing was written.",
      );
    }
    else if (rest[0] !== undefined && isMisplacedImagePlacementOption(rest[0])) {
      // Same hole as `--blocks`, same shape as image's own guard at the `image` branch: TEXT_AFTER
      // stops option-scanning at <dir>, so `--before` typed after it is an ordinary positional and
      // would be written as prose into an append-only record at exit 0 (row 62).
      throw new Error(
        `zettel append: ${rest[0].split("=")[0]} must come before <dir>; move it and its value ` +
        "before the record path. Nothing was written.",
      );
    }
```

- [ ] **Step 4: Run — green**, and re-run the whole CLI suite for the branch's first regression check:

```bash
node --import tsx --test test/<that-file>.test.ts 2>&1 | tail -8
npm test 2>&1 | tail -8   # expect 1076 (baseline 1075 + this test)
```

- [ ] **Step 5: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/cli-findings-sweep
git add tools/zettel-cli/src/index.ts tools/zettel-cli/test/<that-file>.test.ts
git commit -m "fix(cli): append refuses a misplaced --before/--after instead of writing it as prose (row 62)"
```

---

### Task 2: Row 78 — `zettel image` routes through the one sanitizer

`imageMarkdown` (`packages/collaboration/src/client-core.ts:497`) does two things: it validates the
asset path against `/^assets\/[a-f0-9]{64}\.(png|jpg|gif|webp)$/` and it replaces `]`, CR and LF in
the alt text with a space, then trims. `cmdImage` (`tools/zettel-cli/src/image.ts:26`) hand-builds
`` `![${alt || basename(source)}](${relative})` `` and calls `cmdAppend`, so it gets neither. Alt
text containing `]` or a newline reaches an append-only record unescaped.

`Client.appendImage` (`client-core.ts:811`) is the door that does it right, but the CLI cannot use
it directly: `cmdAppend` also carries the placement flags, the `message`, the receipts, and the
`prepareWrite` hook that copies the asset into place. **The fix is to export the sanitizer, not to
restructure `cmdImage`** — that removes the second construction site without moving the write path.

**Files:**
- Modify: `packages/collaboration/src/client-core.ts:497` (export `imageMarkdown`)
- Modify: `packages/collaboration/src/index.ts` (re-export it from the barrel)
- Modify: `tools/zettel-cli/src/image.ts:26`
- Test: `tools/zettel-cli/test/image.test.ts` (find it: `grep -rln "cmdImage\|\"image\"" tools/zettel-cli/test/`)

**Interfaces:**
- Produces: `imageMarkdown(src: string, alt: string): string`, exported from `@zettel/collaboration`. Signature unchanged from its module-private form — do not add parameters.
- Consumes: `cmdAppend`'s existing `AppendOptions`; unchanged.

- [ ] **Step 1: Write the failing test**

```ts
test("image alt text carrying ] or a newline cannot break out of the markdown (row 78)", () => {
  const dir = recordDir();
  const png = writeTempPng();  // reuse this file's existing fixture helper
  const r = run(["image", dir, png, "--alt", "cat] injected](evil.com)"]);
  assert.equal(r.code, 0, r.stderr);
  const reading = run(["read", dir]).stdout;
  assert.equal(reading.includes("evil.com"), false, "the injected target must not survive");
  assert.equal(reading.includes("]"), false, "the bracket is replaced, not escaped through");
});

test("image alt text with a newline stays one block (row 78)", () => {
  const dir = recordDir();
  const png = writeTempPng();
  assert.equal(run(["image", dir, png, "--alt", "line one\nline two"]).code, 0);
  assert.match(run(["read", dir]).stdout, /line one line two/);
});
```

- [ ] **Step 2: Run — expect RED**, with `evil.com` present in the reading. A failure that says
"writeTempPng is not defined" means the helper name is wrong; find the real one before proceeding.

- [ ] **Step 3: Export the sanitizer and use it**

`client-core.ts:497` — change `const imageMarkdown` to `export const imageMarkdown`, and extend its
comment by one line:

```ts
// THE one place image markdown is constructed. Exported (row 78) because the CLI's `zettel image`
// door was hand-building the same string and getting neither the asset-path check nor the alt
// escaping -- a second construction site is how the two drifted.
export const imageMarkdown = (src: string, alt: string): string => {
```

Add to `packages/collaboration/src/index.ts` beside the other client-core re-exports.

`tools/zettel-cli/src/image.ts` — import it and replace the hand-built literal:

```ts
import { imageMarkdown } from "@zettel/collaboration";
...
  cmdAppend(dir, imageMarkdown(relative, alt || basename(source)), seat, {
```

Note the argument ORDER: `imageMarkdown(src, alt)`, and `relative` is the src. Getting this
backwards produces `![assets/…](cat.png)` and the asset-path check will throw — which is the
failure you want if you slip.

- [ ] **Step 4: Run — green.** Then confirm the characterization golden did NOT move:

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/cli-findings-sweep/tools/zettel-cli
node --import tsx --test test/image.test.ts 2>&1 | tail -8
node --import tsx --test test/characterization-harness.test.ts 2>&1 | tail -8
git -C .. diff --stat tools/zettel-cli/test/fixtures/characterization/image.json   # expect EMPTY
```

If `image.json` moved, STOP: the golden's alt text carries no `]` or newline, so escaping alone
cannot change it. Something else did.

- [ ] **Step 5: Commit**

```bash
git add packages/collaboration/src/client-core.ts packages/collaboration/src/index.ts tools/zettel-cli/src/image.ts tools/zettel-cli/test/image.test.ts
git commit -m "fix(cli): zettel image routes through imageMarkdown — the CLI door had its own unsanitized copy (row 78)"
```

---

### Task 3: Row 79 — `remove` is whole-write across handles

`index.ts:860-885` already does the hard half right: every handle is resolved before any write, a
repeated handle refuses by name, and the offsets are taken once against one materialization. The
gap is the **writes**: `for (const { block } of removals) { c.deleteRange(...); writeTxn(...) }`
mints one transaction per block. `commit`'s liveness stale-guard (`client-core.ts:684`) fires
per-transaction, so a block whose delete is blocked by a higher-sorting seat refuses **after** the
earlier blocks are already on disk — in an append-only record, unrepairable by the seat that did it.

The fix is a sibling of the blessed choke point, not a replacement: `deleteRanges` commits every
splice in ONE transaction through the same `commit` path, so the same guard sees all of them
together and refuses all or none.

**Files:**
- Modify: `packages/collaboration/src/client-core.ts` — add `deleteRanges` beside `deleteRange` (`:1144`)
- Modify: `tools/zettel-cli/src/index.ts:879-885` — the removal loop
- Test: `tools/zettel-cli/test/remove.test.ts` (find it: `grep -rln '"remove"' tools/zettel-cli/test/ | head`)
- Re-record: `tools/zettel-cli/test/fixtures/characterization/remove.json`

**Interfaces:**
- Produces: `deleteRanges(ranges: readonly { offset: number; count: number }[], door: string, time?: number): TxnFile` on `Client`. Returns ONE `TxnFile`. Ranges are resolved against a single `doc`, so callers pass offsets from one materialization and do **not** pre-sort for shifting.
- Consumes: `spliceAt(doc, offset, count, undefined, undefined, undefined, alloc.alloc(1)[0]!)` — the same call `deleteRange` makes, once per range.

- [ ] **Step 1: Write the failing test**

```ts
test("remove over many handles writes ONE transaction, not one per block (row 79)", () => {
  const dir = recordDir();
  run(["append", dir, "alpha\n\nbravo\n\ncharlie\n"]);
  const before = txnFiles(dir).length;          // reuse this file's existing helper
  const handles = blockHandles(dir).slice(0, 3);
  assert.equal(run(["remove", dir, ...handles]).code, 0);
  assert.equal(txnFiles(dir).length - before, 1, "three blocks, one transaction");
});

test("a blocked delete mid-list removes NOTHING (row 79)", () => {
  // The founding failure: the guard fires per-transaction, so block 3 refusing used to leave
  // blocks 1 and 2 already written to an append-only record.
  const dir = recordDir();
  run(["append", dir, "alpha\n\nbravo\n\ncharlie\n"]);
  const handles = blockHandles(dir).slice(0, 3);
  stampLivenessFor(dir, handles[1]!, "zzz-outranking-seat");  // see Step 2 on building this
  const before = run(["read", dir]).stdout;
  const r = run(["remove", dir, ...handles]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Nothing was written/);
  assert.equal(run(["read", dir]).stdout, before, "the record must be byte-identical");
});
```

- [ ] **Step 2: Build `stampLivenessFor` from the existing liveness gates, don't invent it**

`grep -rn "outranks this seat\|blockedDelete" tools/zettel-cli/test/ packages/collaboration/src/*.test.ts`
finds the tests that already construct a losing delete. Copy that construction; do not hand-write
liveness JSON. If no CLI-level helper exists, drive it the way those tests do — a second seat that
sorts above the remover writing the block first.

- [ ] **Step 3: Run — expect BOTH RED.** Test one fails with `3 !== 1`; test two fails because the
reading changed (blocks 1 and 2 gone). **Test two failing this exact way IS the founding defect
reproduced** — record its output in the commit message.

- [ ] **Step 4: Add `deleteRanges`**

In `client-core.ts`, directly below `deleteRange` (keep `deleteRange` — the browser and the
blessing comment both depend on it):

```ts
  // The many-block sibling of `deleteRange`, and the reason it exists is whole-write (row 79):
  // `remove` over N handles used to mint N transactions, so `commit`'s liveness stale-guard --
  // which is the refusal `remove` actually depends on -- fired per transaction and left the
  // earlier blocks written when a later one lost. One transaction means the guard sees every
  // delete together and refuses all or none. Every range is resolved against the SAME `doc`, so
  // callers pass offsets from one materialization and must NOT pre-sort for shifting.
  deleteRanges(ranges: readonly { offset: number; count: number }[], door: string, time?: number): TxnFile {
    if (ranges.length === 0) throw new Error("deleteRanges: no ranges");
    return this.commit((doc, alloc) => ({
      txn: tx(
        { origin: "delete", agent: this.agent },
        ...ranges.flatMap(({ offset, count }) =>
          spliceAt(doc, offset, count, undefined, undefined, undefined, alloc.alloc(1)[0]!)),
      ),
      extra: null,
    }), door, time).file;
  }
```

- [ ] **Step 5: Rewrite the removal loop as one write**

`index.ts`, replacing the `for (const { block } of removals)` loop:

```ts
  // ONE transaction for every handle (row 79). The descending sort is kept because the receipt
  // and `warnSurvivors` still read per block, but it no longer carries correctness: all ranges
  // resolve against the single `doc` inside `deleteRanges`, not against a document that shifts
  // under each delete.
  const file = c.deleteRanges(
    removals.map(({ block }) => ({ offset: block.markerOffset, count: block.to - block.markerOffset })),
    "remove",
    Date.now(),
  );
  writeTxn(dir, withTxnMessage(file, message));
  warnSurvivors(c.doc, file, "remove");
```

- [ ] **Step 6: Run — both green**, then the whole CLI suite:

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/cli-findings-sweep/tools/zettel-cli
node --import tsx --test test/remove.test.ts 2>&1 | tail -8
npm test 2>&1 | tail -12
```

The characterization harness WILL fail here. That is expected and is the next step, not a bug.

- [ ] **Step 7: Re-record `remove.json`, deliberately, and read the diff**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/cli-findings-sweep/tools/zettel-cli
node --import tsx test/record-characterization.ts remove   # confirm the real invocation first: head -30 test/record-characterization.ts
cd /Users/juliankrispel/projects/zettel/.worktrees/cli-findings-sweep
git diff tools/zettel-cli/test/fixtures/characterization/remove.json
```

**Read every changed line.** The only differences you may accept: fewer transaction files for the
many-handle scenario, and the receipt lines that follow from that. If block CONTENT, ids, or the
single-handle scenario's bytes moved, STOP — the single-handle form is supposed to be preserved
byte for byte, and the code comment at `index.ts` says so.

- [ ] **Step 8: Commit**

```bash
git add packages/collaboration/src/client-core.ts tools/zettel-cli/src/index.ts tools/zettel-cli/test/remove.test.ts tools/zettel-cli/test/fixtures/characterization/remove.json
git commit -m "fix(cli): remove is whole-write across handles — one transaction, so a blocked delete removes nothing (row 79)"
```

---

### Task 4: Rows 80 + 82 — one refusal, one throw site, the caller's verb

These are one defect. `"zettel append: empty markdown"` is thrown verbatim from `append.ts:90` AND
`client-core.ts:751`, with `"zettel revise: empty markdown"` at `:986` beside it. The string
hardcodes a verb, and `commit` already shows the right shape one screen away:
`blockedDeleteRefusal(blocked, door.split("/")[0]!)` (`client-core.ts:684`) derives the
caller-facing name from `door` rather than hardcoding it.

**Files:**
- Modify: `packages/collaboration/src/client-core.ts:751`, `:986`
- Modify: `tools/zettel-cli/src/append.ts:90`
- Test: wherever `empty markdown` is currently asserted (`grep -rn "empty markdown" tools/zettel-cli/test/ packages/collaboration/src/*.test.ts`)

**Interfaces:**
- Produces: `emptyMarkdownRefusal(verb: string): string` in `client-core.ts`, beside `blockedDeleteRefusal`'s import. One template, one string, taking the caller-facing verb.

- [ ] **Step 1: Inventory the doors first — do not guess which verbs can reach these throws**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/cli-findings-sweep
grep -rn "zettel [a-z]*:" packages/collaboration/src/client-core.ts | grep -i "throw\|Error" 
grep -rn "\.append(\|appendAt(\|\.revise(" tools/zettel-cli/src/*.ts | grep -v "^.*test"
```

Write the resulting door→verb table into the commit message. Row 82's claim is that
`zettel append:` can fire when the user typed `image`, and `reply:` when they typed
`answer`/`comment`. **Confirm each before claiming it in the receipt** — an unconfirmed one is a
false receipt, and `cmdImage` always passes non-empty markdown, so the `empty markdown` string
specifically may NOT be reachable via `image`. Report what is actually true.

- [ ] **Step 2: Write the failing test** — for each door the inventory proved reachable with a
wrong name, assert the refusal names the verb the user typed:

```ts
test("a shared-builder refusal names the verb the caller used, not the door's own (rows 80/82)", () => {
  const dir = recordDir();
  // Substitute the door the Step 1 inventory actually proved reachable.
  const r = run([<verb>, dir, ""]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /^zettel <verb>:/m);
});
```

- [ ] **Step 3: Run — expect RED**, with the wrong verb in the message.

- [ ] **Step 4: One template, taking the verb**

```ts
// ONE refusal for "you asked me to write nothing" (rows 80/82). It takes the caller-facing verb
// rather than hardcoding one, the same way blockedDeleteRefusal does with `door.split("/")[0]` --
// this string used to exist in two layers, and the copy in the CLI named `append` even when the
// caller had typed something else.
export const emptyMarkdownRefusal = (verb: string): string => `zettel ${verb}: empty markdown`;
```

Use it at `client-core.ts:751` and `:986` with `door.split("/")[0]!`, and at `append.ts:90` with
that function's own known verb. Delete the literals.

- [ ] **Step 5: Run — green.** `grep -rn '"zettel append: empty markdown"' packages tools` must
return NOTHING (the literal is gone, not merely wrapped). Then `npm test` in `tools/zettel-cli`.

- [ ] **Step 6: Commit**

```bash
git add packages/collaboration/src/client-core.ts tools/zettel-cli/src/append.ts tools/zettel-cli/test/
git commit -m "fix(cli): one empty-markdown refusal, naming the caller's verb (rows 80, 82)"
```

---

### Task 5: Row 81 — one "interaction not settled" template

`printInteractionReceipt` (`index.ts:496`, printing at `:504`) and `cmdSettle` (`:993`, printing at
`:1008`) each render the same sentence from different data (`owed.length` vs
`status.unansweredCount`). Two templates for one line is how the two wordings drift.

**Files:**
- Modify: `tools/zettel-cli/src/index.ts:496-510`, `:993-1015`
- Test: `grep -rln "interaction not settled" tools/zettel-cli/test/`

**Interfaces:**
- Produces: `interactionReceiptLine(unanswered: number, seat: string): string` — module-local in `index.ts`, used by both call sites.

- [ ] **Step 1: Pin the CURRENT output of both paths before touching either**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/cli-findings-sweep/tools/zettel-cli
grep -n "interaction not settled" src/index.ts
```

Both lines must be byte-identical already, or unifying them is a behaviour change that needs its
own decision. **If they differ, stop and report the difference** — do not silently pick one.

- [ ] **Step 2: Write the characterization test** asserting both paths emit the same line for the
same unanswered count, in whichever test file the grep above found.

- [ ] **Step 3: Run — expect GREEN** (this one characterizes before refactoring; it is a safety
net, not a red-first gate — the defect is duplication, which no assertion can observe). Note that
distinction in the commit message rather than pretending it was red-first.

- [ ] **Step 4: Extract the template**, use it at both call sites, delete both literals.

- [ ] **Step 5: Run — still green**, and `grep -c "interaction not settled" src/index.ts` must
return **1**.

- [ ] **Step 6: Commit**

```bash
git commit -m "refactor(cli): one interaction-receipt template, two callers (row 81)"
```

---

### Task 6: Version, changelog, and the two stale board rows

**Files:**
- Modify: `tools/zettel-cli/package.json` (`0.38.2` → `0.39.0`)
- Modify: `tools/zettel-cli/CHANGELOG.md` (new top entry)
- Modify: `docs/task-board.md` (rows 58 and 63)

- [ ] **Step 1: Bump and write the entry**

```markdown
## 0.39.0

- `remove` over several handles now writes ONE transaction instead of one per handle. A delete
  blocked by a higher-sorting seat therefore removes NOTHING, where it used to leave the earlier
  handles already written to an append-only record. Scripts counting transaction files per
  `remove` will see a different number; the single-handle form is byte-identical.
- `append` refuses a `--before`/`--after` typed after `<dir>` instead of writing the flag into the
  record as prose. `revise` and `image` already refused; `append` was the last hole.
- `zettel image` routes alt text through the same sanitizer the browser door uses, so a `]` or a
  newline in `--alt` can no longer break out of the image markdown.
- Refusals minted inside the shared builders now name the verb you typed rather than the door
  behind it.
```

- [ ] **Step 2: `node --import tsx --test test/version.test.ts`** — the gate fails if the newest
entry's version is not the manifest's, or if the entry has no bullets.

- [ ] **Step 3: Correct board row 58** — its Landed cell becomes:

> **STALE — the harness was migrated; disproved 2026-08-28 by row 62-82's sweep.** `tools/newsprint/e2e/harness.ts:17` now reads "ONE SERVER, NOT TWO. This used to spawn a butler AND a `newsprint/web/serve.mjs` surface on two…" and seats the page at `<origin>/r/?as=<seat>` (`:137`) — the two-server model and the `${butlerUrl}/doc` wait this row was opened against are both gone. The row's diagnosis was correct and was acted on; nobody closed the row. Not re-measured end-to-end here (see board row 70 for the current newsprint e2e reds).

- [ ] **Step 4: Correct board row 63** — its Landed cell becomes:

> **DONE — closed by row 76's graduation; measured 2026-08-28.** `node scripts/typecheck-all.mjs` reports **0 errors** across both projects (root incl. collaboration + newsprint, and zettel-cli), and `npx tsc -b` is clean. The 15-17 collab-proto errors this row counted died with `tools/collab-proto` (row 76, `d800277b`); the 10 homepage errors died with the homepage tool. `typecheck:all` can now be a merge gate — filing that as its own row is the remaining work, not this one.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md docs/task-board.md
git commit -m "release(cli): 0.39.0 — remove is whole-write; three doors stop disagreeing with their builders

Also corrects board rows 58 and 63, both disproved against shipping code."
```

---

### Task 7: Whole-branch verification and the landing receipt

- [ ] **Step 1: Read the branch as one diff**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/cli-findings-sweep
git diff main...HEAD --stat
git diff main...HEAD
```

Check: exactly one version bump; no `pnpm-lock.yaml` edit; nothing under `site/`; no `*.zettel`
staged; `remove.json` is the ONLY characterization golden that moved.

- [ ] **Step 2: All four runners**

```bash
realpath packages/collaboration/node_modules/@zettel/model    # must be INSIDE this worktree
./node_modules/.bin/vitest run 2>&1 | tail -6
(cd tools/zettel-cli; npm test 2>&1 | tail -8)
(cd tools/butler; node --test test/*.test.ts 2>&1 | tail -8)
npx tsc -b 2>&1 | tail -5
node scripts/typecheck-all.mjs 2>&1 | tail -6
```

Expected: vitest ≥ **2869** (Task 2 may add collaboration tests), zettel-cli **≥ 1080** (baseline
1075 plus this branch's new gates — state the exact number in the receipt rather than a range),
butler **160**, `tsc -b` clean, `typecheck:all` **0 errors**.

- [ ] **Step 3: Liveness sweep at GATE granularity, not suite granularity**

For each of Tasks 1, 2, 3, re-apply the task's own mutation (remove the guard / restore the
hand-built literal / restore the per-block loop) and confirm **that task's named test** goes red —
not merely that the suite does. A neighbouring test absorbing the failure is the documented way a
gate reads live while being decorative. Restore after each.

- [ ] **Step 4: Write the receipt into rows 62 and 78-82**

Each row's Landed cell names: what changed, the file, the gate that proves it, and the mutation
that reddened that gate. Row 79's cell additionally names the `remove.json` diff and what was
accepted in it. Rows that turned out NOT to be reachable as filed (see Task 4 Step 1) say so
plainly instead of claiming a fix.

- [ ] **Step 5: Merge to local `main`, board receipt in its own commit afterward**

```bash
cd /Users/juliankrispel/projects/zettel
git merge --no-ff cc/cli-findings-sweep -m "Merge cc/cli-findings-sweep: remove goes whole-write; three CLI doors stop disagreeing with their builders (rows 62, 78-82)"
```

Then re-verify in the PRIMARY, write the board receipt commit with the real merge sha, and leave
the primary on `main`. **Do not push** — pushing is Julian-gated.

---

## Self-review (performed at plan time)

**Coverage.** Six claimed rows, six tasks (80 and 82 share Task 4 because the inventory proved
them one defect — stated rather than assumed, and Task 4 Step 1 re-tests the assumption before the
receipt repeats it). Rows 58 and 63 are corrections, not fixes, and Task 6 says so in their cells.

**Placeholders.** Three deliberate lookups an executor must resolve rather than guess: the test
file names (`grep` commands given inline), `stampLivenessFor`'s construction (Task 3 Step 2 names
where to copy it from), and the exact `record-characterization.ts` invocation (Task 3 Step 7 says
to read its head first). Each is a "find the real name" instruction with the command to find it,
not a "TBD".

**Type consistency.** `imageMarkdown(src, alt)` keeps its exact signature across Task 2's export
and its two existing call sites (`:812`, `:818`). `deleteRanges` returns a single `TxnFile`, the
same type `deleteRange` returns, so `writeTxn`/`withTxnMessage`/`warnSurvivors` at the call site
need no change. `emptyMarkdownRefusal(verb)` and `interactionReceiptLine(unanswered, seat)` are
each used at exactly the sites their task names.

**Known risk, stated.** Task 3 assumes multiple `spliceAt` results compose inside one transaction
because the ranges are disjoint blocks and every offset resolves against the same `doc`. That is
the design, but it is the one place this branch could be subtly wrong in a way the CLI suite might
not show. Task 3's first test (one transaction) and the characterization diff (Step 7) are what
would catch it; if the diff shows content moving rather than only file counts, that assumption
broke.
