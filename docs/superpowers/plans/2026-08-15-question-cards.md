# Question Cards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `kind=question` block with option children renders in newsprint as a card whose one tap writes the ruling, decides the question, and rings the asker's doorbell — in a single transaction.

**Architecture:** No new op kind and no new island. A question is marks over ordinary body blocks. One new composed builder in `@zettel/marginalia` produces the whole tap as one `Transaction`; the CLI and the browser both go through it. The card is rendered by `packages/view-dom/src/render.ts`, reading its marks from `attributesAt` at render time (following `start`, not `checked`).

**Tech Stack:** TypeScript, pnpm workspace. `packages/*` and `tools/newsprint` test under **vitest**; `tools/zettel-cli` tests under **node's native runner**; browser gates under **Playwright**.

**Spec:** `docs/superpowers/specs/2026-08-15-question-cards-design.md`. Read it before Task 1 — every task below implements a numbered section of it.

## Global Constraints

- **No new op kind, and no new island.** If a task's design grows either, stop and report rather than proceeding.
- **Marks:** `kind`, `recommended`, `chosen`, `status`. Exact spellings, no others.
- **Absent `status` means open.** Every reader treats absent-or-anything-but-`decided` as open.
- **The shape (ruled 2026-08-17):** a question is a **list-item** carrying `kind=question`; its
  options are a **nested list** under it, one list-item each. A paragraph can contain nothing
  (`CONTAINMENT`, `packages/projection/src/corrections.ts:31-37`), so the original
  "paragraph with option children" is unbuildable. An option's effective parent is the nested
  `list`, whose parent is the question list-item — **two hops**, resolved through the effective
  parent (a `parent` mark overrides the run's own field), never the run's birth-time `parent`.
- **`zettel append` has NO `--parent` flag.** Everything after `<dir>` is text, verbatim — a
  `--parent` would be written into the document as prose. Pose questions with the structured door,
  `zettel append --blocks -`, which takes an explicit `parent` (an earlier label or a live block
  handle) and enforces containment. Any fixture in this plan that seeds a question uses that door.
- **Liveness is `isDeleted(doc, id)`, never `offsetOf(doc, id) === null`.** The latter means "never seen"; a tombstoned id resolves to a collapse point (`packages/model/src/anchor.ts:21`).
- **Mark writes are retire-then-add** via the `replaceMarkerMark` shape (`tools/collab-proto/src/client-core.ts:1002-1018`). Zero incumbents is a bare add and needs no branch. Never a bare `addMark`.
- **Mentions are minted structurally** from `objects: [{offset, seat}]` on a `ReplyInputBlock`, never by writing `@seat` into text.
- **Version:** bump `tools/zettel-cli/package.json` to **0.21.0** with a `CHANGELOG.md` entry, in the same commit (Task 9).
- **Never run any `pnpm` verb from the worktree.** It fires a dep-status check that tries to delete `node_modules` — resolved through the root link, that is the *primary's*. Use the direct commands given in each task.
- **Every gate that renders into `#editor` carries a reconcile pass over an unchanged tree.** A
  rendering gate that never reconciles tests the birth, not the life — a decoration built correctly
  and then swept away by the next keystroke passes every construction-only test ever written. One
  line per gate, non-negotiable, applied to Tasks 5, 6, 7 and 8.
- **Every user-visible string must name a mechanism that exists.** Receipts, refusals, help text,
  changelog entries and installed instructions are claims, and no test can red a false sentence.
  When you write one, grep for the mechanism it names; if you cannot find the code that makes it
  true, the sentence is wrong.
- **`chosen` is unique per question by READ-TIME resolution, not by write-time enforcement.** A
  ruling retires every live `chosen` it can see across the sibling options (politeness, closes the
  sequential case). It cannot close the concurrent case: two seats ruling different options against
  the same base each see no incumbent, both claims merge in live, and neither writer erred.
  Uniqueness across a SET of spans is not a register property. **Every reader — the card and
  `read --marks` alike — resolves more than one live `chosen` by taking the `pidCompare`-max across
  the sibling claims.** The two must resolve identically or gate 6's parity is broken. Never resolve
  by DOM order (`querySelector` picking the first match is arrival order wearing a truth costume).
- **An assertion must match evidence only the BEHAVIOUR can mint, never evidence the SETUP can
  produce.** This branch shipped three assertions that could not distinguish success from absence,
  and the sharpest — gate 5's `/cc\/asker/` — matched the watcher's own startup banner and passed
  with the tap handler deleted. The tell is greppable: if the string you assert on is a value the
  test itself chose (a seat name, a fixture's text, a path), the setup can satisfy it alone. Prefer
  evidence allocated at behaviour time — a minted txn filename embeds a counter the setup cannot
  know, because it has not been spent yet.
- **Red-first is unavailable in a test-only task, and the null-world probe replaces it there.**
  Red-first catches setup-evidence assertions only while the mechanism is still unbuilt. A task
  that adds gates over mechanism an earlier task already shipped has nothing to fail against, which
  is precisely when a vacuous assertion is invisible. In that case, **stub the behaviour's entry
  point** (delete the handler, skip the verb) and require the gate to red.
- **Assert the positive fact, never the negation.** *Absence satisfies almost every negation* — a
  destroyed world passes "not in the wrong place" by containing nothing at all. `contains(null)` is
  `false`, so a caret arm asserting "not inside the option" passed total caret loss. Any assertion
  of the form **"X is not Y" gets rewritten as "X is Z"** unless someone can say why not. Say where
  the caret *is* — alive, connected, and equal to the position captured before the act — and a
  `removeAllRanges()` regression reds it trivially. Negations are where absence hides.
- **Every assertion must name the distinct wrong world it excludes.** "What state would make this
  fail?" catches assertions that exclude nothing. The constructive form also catches the subtler
  waste: two assertions excluding the *same* wrong world, one of them decoration wearing rigour.
- **Rigour placement.** A gate gets stronger only when a new check narrows what can pass the
  **assertion** — not when it lengthens the path to it. Adding a reconcile pass in front of a
  `contains(null)` hole made a gate read more thorough while covering the same gap.
- **Never `git add -A`.** Stage explicit paths. Other seats' `*.zettel` txn files may appear at any moment.

---

### Task 0: Worktree environment

The worktree has **no `node_modules` at all**. Nothing below runs until this is done, and it is not `pnpm install`.

**Files:**
- Create: `node_modules/` trees inside the worktree (not tracked by git)

**Interfaces:**
- Consumes: nothing
- Produces: a worktree where `npx vitest` and `node --import tsx` resolve `@zettel/*` to the *worktree's* packages

- [ ] **Step 1: Mirror the primary's node_modules**

The root must be a **real directory of symlinks**, one link per entry — never a single symlink to the primary's whole `node_modules`. A single link gives pnpm one directory to resolve-and-purge, and the directory it resolves is the primary's.

```bash
PRIMARY=/Users/juliankrispel/projects/zettel
WT=$PRIMARY/.worktrees/question-cards-spec
mkdir -p "$WT/node_modules"
for entry in "$PRIMARY"/node_modules/*; do
  ln -sfn "$entry" "$WT/node_modules/$(basename "$entry")"
done
for entry in "$PRIMARY"/node_modules/.pnpm "$PRIMARY"/node_modules/.bin; do
  ln -sfn "$entry" "$WT/node_modules/$(basename "$entry")"
done
for nm in $(find "$PRIMARY/packages" "$PRIMARY/tools" -maxdepth 2 -name node_modules -type d); do
  rel="${nm#$PRIMARY/}"
  mkdir -p "$WT/$rel"
  cp -RP "$nm/." "$WT/$rel/"
done
```

`-n` on every `ln -sf` is load-bearing: without it, when the destination is already a symlink to a directory, `ln` dereferences it and writes the new link *inside the primary's tree*.

`cp -RP` preserves the per-package links as relative (`../../../../packages/x`), so they resolve inside the worktree.

- [ ] **Step 2: Prove the workspace links land inside the worktree**

```bash
realpath /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec/tools/zettel-cli/node_modules/@zettel/marginalia
```

Expected: a path under `.worktrees/question-cards-spec/packages/marginalia`. If it lands in the primary, stop — every test result after this would be measuring the wrong tree.

- [ ] **Step 3: Take the pre-change baseline**

A baseline you did not measure is not a baseline, and it must match the blast radius: this slice touches `packages/`, `tools/zettel-cli`, and `tools/newsprint`, so all three are baselined.

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx vitest run packages/marginalia packages/view-dom packages/projection tools/newsprint 2>&1 | tail -20
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec/tools/zettel-cli && node --import tsx --test test/*.test.ts 2>&1 | tail -20
```

Record both pass/fail counts in the commit message of Task 1. Any test already red here is red *before* this slice and must be named as such, not attributed to your changes.

- [ ] **Step 4: Commit nothing**

`node_modules` is not tracked. Proceed to Task 1.

---

### Task 1: The ruling builder — marks only

The composed builder, built in three tasks. This one does the two mark changes and nothing else, so the retire-then-add and absent-status behaviour is gated before a thread ever enters the picture.

**Files:**
- Modify: `packages/marginalia/src/comments.ts`
- Create: `packages/marginalia/src/question-ruling.test.ts`

**Interfaces:**
- Consumes: `apply`, `addMark`, `retireMark`, `isLiveClaim`, `retiredSet`, `resolveAnchor`, `isDeleted`, `tx` from `@zettel/model` (all but `isDeleted` are already imported at `comments.ts:1-7`)
- Produces:
  ```ts
  export interface RulingTarget { readonly markerOffset: number; readonly markerId: PositionId }
  export const questionMarkOps = (
    doc: Doc, alloc: Allocator, target: RulingTarget, type: string, value: unknown,
  ): Op[]
  ```
  Later tasks call `questionMarkOps` twice — once for `chosen` on the option, once for `status` on the question.

- [ ] **Step 1: Write the failing tests**

Create `packages/marginalia/src/question-ruling.test.ts`:

```ts
import { apply, arrayStore, attributesAt, createAllocator, marker, text, tx, type Doc, type PositionId } from "@zettel/model";
import { questionMarkOps } from "./comments.js";
import { expect, test } from "vitest";

// One paragraph at offset 0 (its marker), text "opt" at 1..4.
const seed = (agent: string): { doc: Doc; markerId: PositionId } => {
  const alloc = createAllocator(agent);
  const markerId = alloc.alloc(1)[0]!;
  const doc: Doc = { store: arrayStore([marker(markerId, "list-item"), text(alloc.alloc(3)[0]!, "opt")]), markOps: [] };
  return { doc, markerId };
};

test("with no incumbent claim, it is a bare add — one op, no retirement", () => {
  const { doc, markerId } = seed("aaa");
  const alloc = createAllocator("aaa");
  const ops = questionMarkOps(doc, alloc, { markerOffset: 0, markerId }, "status", "decided");
  expect(ops).toHaveLength(1);
  const after = apply(doc, tx({ origin: "mark", agent: "aaa" }, ...ops));
  expect(attributesAt(after, 0)["status"]).toBe("decided");
});

// THE ROW 47 GATE, at builder granularity. `aaa` sorts BELOW `zzz`, so a bare add could never win.
test("a lower-sorting seat that rules LAST is the seat the reading shows", () => {
  const { doc, markerId } = seed("aaa");
  const high = createAllocator("zzz");
  const first = apply(doc, tx({ origin: "mark", agent: "zzz" },
    ...questionMarkOps(doc, high, { markerOffset: 0, markerId }, "chosen", true)));
  expect(attributesAt(first, 0)["chosen"]).toBe(true);

  const low = createAllocator("aaa");
  const ops = questionMarkOps(first, low, { markerOffset: 0, markerId }, "chosen", false);
  expect(ops.length).toBeGreaterThan(1); // a retirement, then the add
  const second = apply(first, tx({ origin: "mark", agent: "aaa" }, ...ops));
  expect(attributesAt(second, 0)["chosen"]).toBe(false);
});

test("marks keep changing hands in both directions", () => {
  const { doc, markerId } = seed("aaa");
  const low = createAllocator("aaa");
  const a = apply(doc, tx({ origin: "mark", agent: "aaa" },
    ...questionMarkOps(doc, low, { markerOffset: 0, markerId }, "chosen", false)));
  const high = createAllocator("zzz");
  const b = apply(a, tx({ origin: "mark", agent: "zzz" },
    ...questionMarkOps(a, high, { markerOffset: 0, markerId }, "chosen", true)));
  expect(attributesAt(b, 0)["chosen"]).toBe(true);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx vitest run packages/marginalia/src/question-ruling.test.ts
```

Expected: FAIL — `questionMarkOps` is not exported from `./comments.js`.

- [ ] **Step 3: Implement `questionMarkOps`**

Add `isDeleted` to the `@zettel/model` import at the top of `packages/marginalia/src/comments.ts`, then add near `buildComment`:

```ts
/** The block a ruling act addresses: its live offset and its permanent marker id. */
export interface RulingTarget { readonly markerOffset: number; readonly markerId: PositionId }

/**
 * ONE MARK CHANGE, RETIRE-THEN-ADD (row 47's ruling, ADR 019). The (type, span) register takes
 * the `pidCompare`-max and `pidCompare` compares agent NAME first, so a bare `add` from a
 * lower-sorting seat can never displace an incumbent — not "until they act again", ever. A
 * `remove` that NAMES an op id retires it unconditionally, so it never has to outrank anything.
 *
 * Zero incumbents falls out as a bare add with no branch, which is the ordinary case for
 * `status` on a question posed without one. Same shape as `Client.replaceMarkerMark`
 * (tools/collab-proto/src/client-core.ts:1002-1018); this is the builder-side twin, so the
 * ops can be composed into a transaction that carries other acts too.
 */
export const questionMarkOps = (
  doc: Doc, alloc: Allocator, target: RulingTarget, type: string, value: unknown,
): Op[] => {
  const already = retiredSet(doc.markOps);
  const incumbents = doc.markOps.filter((op) =>
    isLiveClaim(op, already) && op.type === type &&
    resolveAnchor(doc, op.start) <= target.markerOffset &&
    target.markerOffset < resolveAnchor(doc, op.end));
  const ids = alloc.alloc(incumbents.length + 1);
  const ops: Op[] = incumbents.map((op, at) => retireMark(op, ids[at]!));
  ops.push(addMark(doc, target.markerOffset, target.markerOffset + 1, type, ids[incumbents.length]!, value));
  return ops;
};
```

Add `type Op` to the `@zettel/model` type imports if it is not already there.

- [ ] **Step 4: Run the tests to verify they pass**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx vitest run packages/marginalia/src/question-ruling.test.ts
```

Expected: PASS, 3 tests.

- [ ] **Step 5: Prove the gate reds for the RIGHT reason**

Temporarily replace the `ops` construction with a bare add:

```ts
  const ops: Op[] = [];  // MUTATION: drop the retirements
```

Run the tests again. Expected: the two row-47 tests FAIL, the bare-add test still PASSES. If all three still pass, the fixture's seat names are not straddling the sort order and the gate is decorative — fix the fixture, not the code. **Revert the mutation.**

- [ ] **Step 6: Typecheck and commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx tsc --noEmit -p packages/marginalia/tsconfig.json
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec add packages/marginalia/src/comments.ts packages/marginalia/src/question-ruling.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec commit -m "feat(marginalia): questionMarkOps — retire-then-add for question marks

Baseline before this slice: <fill in the two counts from Task 0 Step 3>."
```

---

### Task 2: The ruling builder — the whole transaction

Compose the two mark changes, a thread island, and a mention-carrying reply into ONE `Transaction`. This is the task the spec's first finding is about: no existing verb does thread-plus-reply in one transaction.

**Files:**
- Modify: `packages/marginalia/src/comments.ts`
- Modify: `packages/marginalia/src/question-ruling.test.ts`

**Interfaces:**
- Consumes: `questionMarkOps` (Task 1), `buildComment` (`comments.ts:78`), `buildReplyRich` (`comments.ts:245`)
- Produces:
  ```ts
  export interface RulingInput {
    readonly question: RulingTarget;
    readonly option: RulingTarget;
    readonly asker: string;      // the seat to mention
    readonly optionText: string; // the chosen option's text, for the reply body
  }
  export const buildQuestionRuling = (
    doc: Doc, agent: AgentId, alloc: Allocator, input: RulingInput,
  ): { txn: Transaction; thread: string }
  ```

- [ ] **Step 1: Write the failing tests**

Append to `packages/marginalia/src/question-ruling.test.ts`:

```ts
import { buildQuestionRuling } from "./comments.js";
import { mentionedSeats, readThreads } from "./index.js";
import { positionCount } from "@zettel/model";

// A question block and one option block, both with text.
const seedQuestion = (agent: string) => {
  const alloc = createAllocator(agent);
  const qId = alloc.alloc(1)[0]!;
  const qText = alloc.alloc(3)[0]!;
  const oId = alloc.alloc(1)[0]!;
  const oText = alloc.alloc(3)[0]!;
  const doc: Doc = {
    store: arrayStore([marker(qId, "paragraph"), text(qText, "ask"), marker(oId, "list-item"), text(oText, "yes")]),
    markOps: [],
  };
  return { doc, question: { markerOffset: 0, markerId: qId }, option: { markerOffset: 4, markerId: oId } };
};

test("one transaction carries the ruling, the decision, the thread and the reply", () => {
  const s = seedQuestion("julian");
  const alloc = createAllocator("julian");
  const { txn, thread } = buildQuestionRuling(s.doc, "julian", alloc, {
    question: s.question, option: s.option, asker: "cc/asker", optionText: "yes",
  });
  const after = apply(s.doc, txn);

  expect(attributesAt(after, s.option.markerOffset)["chosen"]).toBe(true);
  expect(attributesAt(after, s.question.markerOffset)["status"]).toBe("decided");
  const threads = readThreads(after);
  expect(threads.map((t) => t.handle)).toContain(thread);
});

// THE DOORBELL, from the envelope alone — this is what `decideWake` will see.
test("the transaction mentions the asker's seat", () => {
  const s = seedQuestion("julian");
  const alloc = createAllocator("julian");
  const { txn } = buildQuestionRuling(s.doc, "julian", alloc, {
    question: s.question, option: s.option, asker: "cc/asker", optionText: "yes",
  });
  expect(mentionedSeats({ ops: txn.ops })).toContain("cc/asker");
});

// A question posed WITHOUT status=open still decides. The bare-add path, end to end.
test("a question with no status mark at all rules to decided", () => {
  const s = seedQuestion("julian");
  const alloc = createAllocator("julian");
  const { txn } = buildQuestionRuling(s.doc, "julian", alloc, {
    question: s.question, option: s.option, asker: "cc/asker", optionText: "yes",
  });
  expect(attributesAt(apply(s.doc, txn), s.question.markerOffset)["status"]).toBe("decided");
});

// ABSENCE REFUSES; IT NEVER SUBSTITUTES.
test("a tap on a removed option refuses and mints nothing", () => {
  const s = seedQuestion("julian");
  const alloc = createAllocator("julian");
  // Remove the option block's marker, so its id is TOMBSTONED (not "never seen").
  const removed = apply(s.doc, tx({ origin: "delete", agent: "julian" },
    spliceAt(s.doc, s.option.markerOffset, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!)));
  // Prove the fixture before the property: the guard under test is isDeleted, so the id must be
  // deleted AND still resolvable — which is exactly what makes offsetOf===null the wrong guard.
  expect(isDeleted(removed, s.option.markerId)).toBe(true);
  expect(offsetOf(removed, s.option.markerId)).not.toBeNull();
  const before = positionCount(removed);
  expect(() => buildQuestionRuling(removed, "julian", createAllocator("julian"), {
    question: s.question, option: s.option, asker: "cc/asker", optionText: "yes",
  })).toThrow(/removed|not live/i);
  expect(positionCount(removed)).toBe(before);
});
```

Add `spliceAt`, `isDeleted` and `offsetOf` to this file's `@zettel/model` import.

- [ ] **Step 2: Run the tests to verify they fail**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx vitest run packages/marginalia/src/question-ruling.test.ts
```

Expected: the four new tests FAIL — `buildQuestionRuling` is not exported.

- [ ] **Step 3: Implement `buildQuestionRuling`**

Add to `packages/marginalia/src/comments.ts`:

```ts
export interface RulingInput {
  readonly question: RulingTarget;
  readonly option: RulingTarget;
  /** The seat to summon — the question block's author. */
  readonly asker: string;
  readonly optionText: string;
}

/**
 * THE TAP: three acts, one transaction.
 *
 * No existing verb does thread-plus-reply in one transaction — `zettel comment --text` mints both
 * and then writes TWO files (tools/zettel-cli/src/index.ts:473-481), which buys whole-write
 * refusal but not atomicity. Gate 2 asks for atomicity, so the acts are composed here.
 *
 * The two-step is the one `buildAppendOps` and `buildReplyRich` already use: build the splice,
 * apply it locally to derive the doc the next ops must anchor against, then ship every op in one
 * `tx()`. `buildReplyRich` resolves its thread through `bodyDocOf(doc, ...)`, and the island this
 * transaction creates is not in the pre-transaction doc — hence `postComment`.
 *
 * The mention is MINTED, not parsed: `objects` carries the seat structurally, so an asker absent
 * from any roster is still summoned. `parseMentions` would silently emit plain text for them.
 *
 * A removed option REFUSES. Liveness is `isDeleted` — `offsetOf(...) === null` means "never seen",
 * and a tombstoned id still resolves to a collapse point, so that guard would mark a corpse.
 */
export const buildQuestionRuling = (
  doc: Doc, agent: AgentId, alloc: Allocator, input: RulingInput,
): { txn: Transaction; thread: string } => {
  for (const [name, t] of [["question", input.question], ["option", input.option]] as const) {
    if (isDeleted(doc, t.markerId)) {
      throw new Error(
        `zettel: the ${name} block was removed from this record — nothing was written. ` +
        "Re-read the record for a live handle.",
      );
    }
  }

  const chosenOps = questionMarkOps(doc, alloc, input.option, "chosen", true);
  const statusOps = questionMarkOps(doc, alloc, input.question, "status", "decided");

  const comment = buildComment(doc, agent, alloc, input.question.markerOffset, input.question.markerOffset + 1);
  const postComment = apply(doc, comment.txn);

  const body: ReplyInputBlock = {
    text: `${input.optionText} `,
    spans: [],
    objects: [{ offset: input.optionText.length + 1, seat: input.asker }],
  };
  const reply = buildReplyRich(postComment, agent, alloc, comment.handle, [body]);

  return {
    txn: tx(meta("ruling", agent), ...chosenOps, ...statusOps, ...comment.txn.ops, ...reply.ops),
    thread: comment.handle,
  };
};
```

- [ ] **Step 4: Run the tests to verify they pass**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx vitest run packages/marginalia/src/question-ruling.test.ts
```

Expected: PASS, 7 tests.

- [ ] **Step 5: Prove the dead-option gate reds for the RIGHT reason**

Replace the liveness guard with the checkbox's wrong one:

```ts
    if (offsetOf(doc, t.markerId) === null) {   // MUTATION
```

Run the tests. Expected: "a tap on a removed option refuses and mints nothing" FAILS — the builder lets the tap through and returns a transaction. If it still passes, the fixture is not actually tombstoning the marker and the gate is testing nothing. **Revert the mutation.**

- [ ] **Step 6: Run the whole marginalia suite, typecheck, commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx vitest run packages/marginalia && npx tsc --noEmit -p packages/marginalia/tsconfig.json
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec add packages/marginalia/src/comments.ts packages/marginalia/src/question-ruling.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec commit -m "feat(marginalia): buildQuestionRuling — three acts in one transaction"
```

---

### Task 3: The CLI ruling verb

Both surfaces need to be able to produce the state, because gate 6 (Task 8) is a differential between them.

**Files:**
- Modify: `tools/collab-proto/src/client-core.ts`
- Modify: `tools/zettel-cli/src/index.ts`
- Modify: `tools/zettel-cli/src/help.ts`
- Create: `tools/zettel-cli/test/question-rule.test.ts`

**Interfaces:**
- Consumes: `buildQuestionRuling`, `RulingInput` (Task 2)
- Produces:
  - `Client.rule(input: RulingInput, door: string, time?: number): { file: TxnFile; thread: string }`
  - CLI: `zettel rule <dir> <option-handle> [-m <message>]` — the question is the option's effective parent

- [ ] **Step 1: Write the failing test**

Create `tools/zettel-cli/test/question-rule.test.ts`. Model the harness on `tools/zettel-cli/test/mark-set-retires.test.ts:23-33`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const zettel = (seat: string, args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
    { env: { ...process.env, ZETTEL_AGENT: seat }, encoding: "utf8" });

const txns = (dir: string): string[] =>
  (readdirSync(join(dir, "txns"), { recursive: true }) as string[]).filter((f) => f.endsWith(".json")).sort();

// A question posed by cc/asker: a paragraph, then one list-item child, marked kind=question.
// `zettelIn` is `zettel` with stdin — the structured door reads its blocks from `-`.
const zettelIn = (seat: string, args: string[], input: string): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
    { env: { ...process.env, ZETTEL_AGENT: seat }, encoding: "utf8", input });

const seeded = (): { dir: string; question: string; option: string; other: string } => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-rule-")), "record.zettel");
  zettel("cc/asker", ["init", dir, "--agent", "cc/asker"]);
  // THE STRUCTURED DOOR, not markdown: `append` has no --parent, and the markdown door flattens
  // nesting. Labels let one transaction declare the whole tree — outer list, the question
  // list-item, the nested list, and the options parented to it.
  const blocks = JSON.stringify([
    // The label field is `id` (block-input.ts:11 — "local label, this write only, never stored"),
    // NOT `label`. A `label` key is silently ignored and the write refuses with
    // "names parent 'L', which is not defined above it". Verified on a real record.
    { kind: "list", id: "L" },
    { kind: "list-item", id: "Q", parent: "L", text: "Ship it now, or wait?" },
    { kind: "list", id: "OPTS", parent: "Q" },
    { kind: "list-item", parent: "OPTS", text: "Ship now" },
    { kind: "list-item", parent: "OPTS", text: "Wait a week" },
  ]);
  zettelIn("cc/asker", ["append", "--blocks", "-", dir], blocks);
  const rows = zettel("cc/asker", ["read", dir, "--handles", "--json"])
    .trim().split("\n").map((l) => JSON.parse(l));
  const handleOf = (needle: string): string => {
    const row = rows.find((r) => (r.text ?? "").includes(needle));
    if (!row) throw new Error(`no block whose text contains ${JSON.stringify(needle)}`);
    return row.handle;
  };
  const question = handleOf("Ship it now");
  zettel("cc/asker", ["mark", dir, question, "--set", "kind=question"]);
  return { dir, question, option: handleOf("Ship now"), other: handleOf("Wait a week") };
};

test("rule writes ONE transaction carrying chosen, decided, and a mention of the asker", () => {
  const s = seeded();
  try {
    const before = txns(s.dir).length;
    zettel("julian", ["rule", s.dir, s.option]);
    assert.equal(txns(s.dir).length, before + 1, "the tap must be exactly one transaction");

    const marks = zettel("julian", ["read", s.dir, "--block", s.option, "--marks"]);
    assert.match(marks, /chosen/);
    const qMarks = zettel("julian", ["read", s.dir, "--block", s.question, "--marks"]);
    assert.match(qMarks, /decided/);
  } finally { rmSync(dirname(s.dir), { recursive: true, force: true }); }
});

test("a refused rule leaves the txns directory byte-for-byte as it was", () => {
  const s = seeded();
  try {
    zettel("julian", ["remove", s.dir, s.option]);
    const before = txns(s.dir);
    assert.throws(() => zettel("julian", ["rule", s.dir, s.option]));
    assert.deepEqual(txns(s.dir), before);
  } finally { rmSync(dirname(s.dir), { recursive: true, force: true }); }
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec/tools/zettel-cli && node --import tsx --test test/question-rule.test.ts
```

Expected: FAIL — `rule` is not a verb. **Do not use `npx vitest` here**: this package uses node's native runner, and vitest would collect zero files and exit 0, which reads as green.

- [ ] **Step 3: Add `Client.rule`**

In `tools/collab-proto/src/client-core.ts`, beside `comment` (line 1041), import `buildQuestionRuling` and `type RulingInput` from `@zettel/marginalia` and add:

```ts
  // THE TAP. One transaction, three acts — see buildQuestionRuling's own doc comment for why the
  // acts cannot simply be three verb calls.
  rule(input: RulingInput, door: string, time?: number): { file: TxnFile; thread: string } {
    const { file, extra } = this.commit((doc, alloc) => {
      const { txn, thread } = buildQuestionRuling(doc, this.agent, alloc, input);
      return { txn, extra: thread };
    }, door, time);
    return { file, thread: extra };
  }
```

- [ ] **Step 4: Add the CLI verb**

In `tools/zettel-cli/src/index.ts`, add `cmdRule` beside `cmdMark`, and register `"rule"` in `main`'s dispatch and in the `messageVerbs` set:

```ts
const cmdRule = (dir: string, optionHandle: string, message: string | null): void => {
  const c = clientFor(dir, requireAgent(dir));
  const option = requireBodyBlock(c.doc, dir, unlabeledHandle(optionHandle), "rule");
  // The question is the option's EFFECTIVE parent — a `parent` mark overrides the run's own
  // field, so this must not read `option.parent` off the run (see attributesAt / segment.ts).
  const question = requireQuestionParent(c.doc, dir, option);
  const asker = askerSeatOf(c, question);
  const { file, thread } = c.rule({
    question: { markerOffset: question.markerOffset, markerId: question.markerId },
    option: { markerOffset: option.markerOffset, markerId: option.markerId },
    asker,
    optionText: materialize(c.doc).slice(option.from, option.to),
  }, "rule", Date.now());
  writeTxn(dir, withTxnMessage(file, message));
  console.log(`ruled ${optionHandle} → ${question.handle} decided, summoned ${asker} in thread ${thread}${actingSuffix()}`);
};
```

`requireQuestionParent` resolves the option's effective parent and refuses when that block does not carry `kind=question`, naming `read --block <handle> --marks` in the refusal. `askerSeatOf` reads the question marker's own id — `question.markerId.agent` — which is the seat that minted it.

- [ ] **Step 5: Add the help entry**

In `tools/zettel-cli/src/help.ts`, add a `rule` section with exactly one `Example` line. `test/help-examples.test.ts` executes every Example against a real record, so it must be pasteable with `BLOCK-HANDLE` substituted:

```
  zettel rule thesis.zettel BLOCK-HANDLE
```

- [ ] **Step 6: Run the test to verify it passes**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec/tools/zettel-cli && node --import tsx --test test/question-rule.test.ts
```

Expected: PASS, 2 tests.

- [ ] **Step 7: Run the whole CLI suite and typecheck**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec/tools/zettel-cli && node --import tsx --test test/*.test.ts 2>&1 | tail -20
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx tsc --noEmit -p tools/zettel-cli/tsconfig.json
```

Compare the counts against the Task 0 baseline. `help.test.ts` and `help-examples.test.ts` are the ones most likely to move — if either reds, the Example is not pasteable.

- [ ] **Step 8: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec add tools/collab-proto/src/client-core.ts tools/zettel-cli/src/index.ts tools/zettel-cli/src/help.ts tools/zettel-cli/test/question-rule.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec commit -m "feat(cli): zettel rule — the tap, from the terminal"
```

---

### Task 4: The FOLDED_BY entries

Four names become names a reader folds. Small, and it has its own gate because the receipt is the thing an agent trusts.

**Files:**
- Modify: `tools/zettel-cli/src/index.ts:1523-1527`
- Create: `tools/zettel-cli/test/question-marks-folded.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces: nothing later tasks call

- [ ] **Step 1: Write the failing test**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
// ...same zettel()/seeded() helpers as test/question-rule.test.ts — repeat them here rather
// than importing across test files, matching how mark-set-retires.test.ts stands alone.

// A mark receipt that says "no known reader folds this mark" for a mark this repo DOES fold is
// a lie of omission, and an agent reading it will conclude its question went nowhere.
test("every question mark's receipt names a reader", () => {
  const s = seeded();
  try {
    for (const set of ["kind=question", "status=open", "recommended", "chosen"]) {
      const out = zettel("julian", ["mark", s.dir, s.option, "--set", set]);
      assert.doesNotMatch(out, /no known reader folds this mark/, `${set} has no FOLDED_BY entry`);
    }
  } finally { rmSync(dirname(s.dir), { recursive: true, force: true }); }
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec/tools/zettel-cli && node --import tsx --test test/question-marks-folded.test.ts
```

Expected: FAIL on the first name — "kind has no FOLDED_BY entry".

- [ ] **Step 3: Add the entries**

```ts
const FOLDED_BY: Readonly<Record<string, string>> = {
  checked: "renders as a task state",
  bold: "renders as bold", italic: "renders as italic", link: "renders as a link", code: "renders as code",
  kind: "renders the block and its children as a question card",
  recommended: "marks an option as the asker's recommendation on the card",
  chosen: "marks the ruling on the card, with the hand that made it",
  status: "decided hides the card's buttons; absent or anything else reads as open",
};
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec/tools/zettel-cli && node --import tsx --test test/question-marks-folded.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec add tools/zettel-cli/src/index.ts tools/zettel-cli/test/question-marks-folded.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec commit -m "feat(cli): FOLDED_BY names a reader for the four question marks"
```

---

### Task 5: Card rendering

**Files:**
- Modify: `packages/view-dom/src/render.ts`
- Create: `packages/view-dom/src/question-card.test.ts`

**Interfaces:**
- Consumes: `attributesAt` from `@zettel/model` (already imported at `render.ts:1`)
- Produces: DOM contract for Tasks 6 and 8 —
  - the question block element carries `data-z-question="open" | "decided"`
  - each option element carries `data-z-option="true"`, and `data-z-chosen="true"` / `data-z-recommended="true"` when marked
  - each option holds one `<button data-z-option-tap="true" contenteditable="false">`
  - the recommended option is FIRST among the options and carries a visible label
  - the card carries `<span data-z-question-asked>` (the asker's hand and time) and, once decided,
    `<span data-z-question-ruled>` (the choosing hand and time)

- [ ] **Step 1: Write the failing tests**

Create `packages/view-dom/src/question-card.test.ts`. Build a doc in the ruled shape — an outer
`list`, a `list-item` question inside it, a nested `list` under that question, and two `list-item`
options inside the nested list — then project it and render it.

**The negative arm's fixture is not a synthetic near-miss.** Under the ruled shape, "identical
structure without the mark" is *any nested list*, so this arm is what stands between every bulleted
list in every record and becoming a card. Build it from an **ordinary nested list** — a plain
two-level bullet list about anything at all, ideally lifted from a real record in `docs/` — not
from a question fixture with the mark deleted. A fixture built to be a non-question tests the
fixture; a list that was never about questions tests the rule.

**Both arms are the gate.** Write them together:

```ts
test("a block marked kind=question renders as a card", () => {
  const { root } = render(docWithMark("kind", "question"), tree);
  expect(root.querySelector("[data-z-question]")).not.toBeNull();
  expect(root.querySelectorAll("[data-z-option-tap]")).toHaveLength(2);
});

// THE NEGATIVE ARM IS THE WHOLE GATE. Without it this file proves only that lists render.
test("the IDENTICAL structure without the mark renders as ordinary blocks", () => {
  const { root } = render(ordinaryNestedListFromARealRecord(), tree);   // never was a question
  expect(root.querySelector("[data-z-question]")).toBeNull();
  expect(root.querySelectorAll("[data-z-option-tap]")).toHaveLength(0);
});

test("a question with no status mark renders as open", () => {
  const { root } = render(docWithMark("kind", "question"), tree);   // no status mark at all
  expect(root.querySelector("[data-z-question]")?.getAttribute("data-z-question")).toBe("open");
});

test("status=decided renders as decided", () => {
  const { root } = render(docWithMarks([["kind", "question"], ["status", "decided"]]), tree);
  expect(root.querySelector("[data-z-question]")?.getAttribute("data-z-question")).toBe("decided");
});

// "the recommended one first and labeled" — the spec's card, literally.
test("the recommended option renders first, and says so", () => {
  // Mark `recommended` on the SECOND option in document order, so passing by luck is impossible.
  const { root } = render(docWithSecondOptionRecommended(), tree);
  const options = [...root.querySelectorAll('[data-z-option="true"]')];
  expect(options[0]!.getAttribute("data-z-recommended")).toBe("true");
  expect(options[0]!.textContent).toMatch(/recommended/i);
});

// THE HANDS. Both are read from ids in the record, never from anything ambient.
test("the card shows the asker's hand, and once decided the choosing hand", () => {
  const { root } = render(docRuledBy("cc/asker", "julian"), tree);
  expect(root.querySelector("[data-z-question-asked]")?.textContent).toContain("cc/asker");
  expect(root.querySelector("[data-z-question-ruled]")?.textContent).toContain("julian");
});

// An open question has no ruling to show, and must not invent one.
test("an open card shows no ruled hand at all", () => {
  const { root } = render(docWithMark("kind", "question"), tree);
  expect(root.querySelector("[data-z-question-ruled]")).toBeNull();
});
```

`docRuledBy(asker, ruler)` builds the question with the asker's allocator and applies a `chosen`
mark minted by the ruler's — the two seats must differ, or the hands gate proves nothing.

The POSITIVE fixtures must be built from **one** helper that takes the marks, so "identical structure" is a fact rather than a claim about the question shape. The negative arm deliberately does NOT share that helper — it uses a real ordinary nested list, per the rider above. Say both things in a comment, so a later reader does not "tidy" the negative arm onto the shared helper and silently turn a rule-test back into a fixture-test.

- [ ] **Step 2: Run the tests to verify they fail**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx vitest run packages/view-dom/src/question-card.test.ts
```

Expected: the three positive tests FAIL, the negative arm PASSES (nothing renders a card yet). A negative arm that is green before the feature exists is expected and is not evidence of anything — it earns its keep in Step 5.

- [ ] **Step 3: Implement card decoration in `renderBlock`**

Follow `syncOrderedListStart` (`render.ts:29-32`), which reads `attributesAt(doc, off)["start"]` at render time. Do **not** add fields to `BlockNode`: `checked` is threaded through the projector at ~15 sites, and nothing downstream of the projection needs to know a question is a question.

```ts
const QUESTION_TAP_ATTR = "data-z-option-tap";

// A mark reaching the rendered element, read at render time — the `start` precedent above, not
// the `checked` one. Four projected BlockNode fields would be four more ~15-site threadings,
// and would make gate 6 an agreement between two derivations instead of one shared fold.
const decorateQuestion = (el: HTMLElement, b: BlockNode, doc: Doc): void => {
  const off = offsetOf(doc, b.id);
  if (off === null) return;
  const attrs = attributesAt(doc, off);
  if (attrs["kind"] === "question") {
    // ABSENT, OR ANYTHING BUT `decided`, IS OPEN. There is no third state.
    el.setAttribute("data-z-question", attrs["status"] === "decided" ? "decided" : "open");
  }
};
```

and, for an option (a block whose effective parent carries `kind=question`), append a tap control built exactly like `appendTaskCheckbox` (`render.ts:94-103`):

```ts
const appendOptionTap = (el: HTMLElement, label: string): void => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "z-option-tap";
  btn.setAttribute(QUESTION_TAP_ATTR, "true");
  btn.setAttribute("contenteditable", "false");   // the words stay editable; the control does not
  btn.setAttribute("aria-label", label);
  el.appendChild(btn);
};
```

Call `decorateQuestion` from `renderBlock` (`render.ts:325`), which already receives `doc`.

**The hands.** Both come from ids in the record. The asker is the question marker's own id
(`b.id.agent` — the seat that minted the marker); the choosing hand is the `chosen` mark's own id
(`op.id.agent`), never the page's seat. Claimed times ride the envelopes, which is what
`blockCaptions` (`tools/newsprint/web/attribution.ts:115`) already reads for this surface — the
card consumes that, rather than opening a second attribution path.

**The ordering.** The recommended option renders first. Reorder in the RENDERING only: the record's
child order is untouched, because a card is a reading and re-ordering the record to suit a view
would be exactly the second truth gate 6 exists to prevent.

- [ ] **Step 4: Run the tests to verify they pass**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx vitest run packages/view-dom/src/question-card.test.ts
```

Expected: PASS, 8 tests.

- [ ] **Step 5: Prove the negative arm is load-bearing**

Make `decorateQuestion` unconditional — drop the `attrs["kind"] === "question"` check so every block gets the treatment. Run the tests. Expected: the **negative arm FAILS**. If it still passes, the two fixtures are not actually identical and the arm is decorative. **Revert the mutation.**

- [ ] **Step 6: Run the whole view-dom suite, typecheck, commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx vitest run packages/view-dom packages/projection && npx tsc --noEmit -p packages/view-dom/tsconfig.json
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec add packages/view-dom/src/render.ts packages/view-dom/src/question-card.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec commit -m "feat(view-dom): render kind=question blocks as cards"
```

---

### Task 6: The tap, wired through the write door

**Files:**
- Modify: `packages/view-dom/src/mount.ts`
- Modify: `tools/newsprint/web/writes.ts`
- Modify: `tools/newsprint/web/main.ts`
- Create: `tools/newsprint/web/question-tap.test.ts`

**Also in this task — the card's TIME, decorated by newsprint (ruled 2026-08-17).**
`packages/view-dom` renders the *hand* (from ids in the `Doc`) and cannot render the *time*: `Doc`
is `{ store, markOps }` with no timestamps, and `MarkOp` has none either. Claimed times live in txn
envelope `meta.time`, and CLAUDE.md forbids wall-clock time inside Doc content — so threading a
time map into `render()` is the wrong fix, not merely an expensive one; it would smuggle envelope
data into a pure projection and create the second attribution path the spec forbids.

Newsprint already builds an `AttributionIndex` from the envelopes and calls
`blockCaptions(doc, index)` (`tools/newsprint/web/attribution.ts:115`) to caption every block on
this surface. Decorate the card's `[data-z-question-asked]` (and `[data-z-question-ruled]` when
present) with the claimed time from **that existing index** — one more consumer, no new path.

Gate it: assert the card shows a time, and that the time it shows equals what `blockCaptions`
reports for the same block. And include a reconcile pass, per the global constraint.

**Interfaces:**
- Consumes: `Client.rule` (Task 3), the DOM contract (Task 5)
- Produces: `Writer.rule(question: RulingTarget, option: RulingTarget, asker: string, optionText: string): string`
  — returns the thread handle. The two `RulingTarget`s are `{ markerOffset, markerId }`, the same shape
  `Client.rule` consumes (Task 1). The click handler derives them from the clicked element via the
  offset map, exactly as `toggleTaskCheckbox` derives `entry.markerId` and `offsetOf` (`mount.ts:1770-1776`).

- [ ] **Step 1: Write the failing test**

Create `tools/newsprint/web/question-tap.test.ts`, modelled on the existing `writes.test.ts` in the same directory (read it first for the fake `Client`/`Editor`/`boundary` construction — note `editorReady` is REQUIRED and every fixture must pass `() => true`).

```ts
test("rule goes through the write door: flush, mint, post, observeIds, boundary", () => {
  const seen: string[] = [];
  const w = createWriter(depsRecording(seen));
  w.rule(question, option, "cc/asker", "Ship now");
  expect(seen).toEqual(["flush", "rule", "post", "observeIds", "writeArrived"]);
});

// The tap is not exempt from the refusal every other verb honours.
test("rule refuses to mint when the editor is not mounted", () => {
  const w = createWriter({ ...deps, editorReady: () => false });
  expect(() => w.rule(question, option, "cc/asker", "Ship now")).toThrow(MintRefusedError);
});

test("one tap posts exactly one transaction", () => {
  const posted: unknown[] = [];
  const w = createWriter({ ...deps, post: (f) => posted.push(f) });
  w.rule(question, option, "cc/asker", "Ship now");
  expect(posted).toHaveLength(1);
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx vitest run tools/newsprint/web/question-tap.test.ts
```

Expected: FAIL — `rule` is not on `Writer`.

- [ ] **Step 3: Add `Writer.rule`**

In `tools/newsprint/web/writes.ts`, add to the `Writer` interface and the returned object, following the file's six-step shape exactly:

```ts
    rule(question, option, asker, optionText) {
      ensureFlushed();
      const { file, thread } = client.rule({ question, option, asker, optionText }, "editor/rule");
      postAndApply(file);
      return thread;
    },
```

`postAndApply` is what feeds the transaction's ids to `editor.observeIds` — skipping it does not fail loudly, it fails as a duplicate-id generator with a latency fuse.

- [ ] **Step 4: Wire the click in `mount.ts`**

Extend `onClick` (`mount.ts:3398-3404`), which already claims the checkbox's clicks. Copy its **event wiring**, not its liveness guard:

```ts
      if (target instanceof HTMLElement && target.getAttribute("data-z-option-tap") === "true") {
        e.preventDefault();                       // before the browser can put a caret in the control
        if (isForeign(target)) return;
        const before = resolveRange() ?? caretFallback(ctx.getDoc());
        loop.runExclusive(() => onOptionTap(target, before));   // host-supplied, dispatched below
        return;
      }
```

The tap is a host concern (it needs the `Client` and the seat), so `mount.ts` exposes it as a callback on the mount options rather than minting anything itself, and `tools/newsprint/web/main.ts` supplies a handler that calls `writer.rule(...)` inside the existing `catch (err) { if (!(err instanceof MintRefusedError)) throw err; reportRefusal(); }` block every other write verb uses at its call site.

Pass `before` back to the caret restoration so the caret goes back where the reader had it, by name — the preserve-or-clamp fallback is "only right by luck" once an op changes how many positions precede the caret (`mount.ts:1751-1758`).

- [ ] **Step 5: Run the tests to verify they pass**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx vitest run tools/newsprint/web/question-tap.test.ts
```

Expected: PASS, 3 tests.

- [ ] **Step 6: Prove the write-door gate reds**

Delete the `ensureFlushed()` line from `rule`. Expected: "rule refuses to mint when the editor is not mounted" FAILS. Then restore it and delete `postAndApply`'s `editor.observeIds` line — expected: the ordering test FAILS. **Revert both.** Measure each at gate granularity: if the whole file stays green under either mutation, a neighbour is absorbing the failure.

- [ ] **Step 6b: Add the scaling pin**

Task 5's review measured a 60x full-render regression (7ms -> 432ms at 300 blocks / 200 marks)
caused by consulting the doc for every block before checking whether it was a question. The fix was
a `blockType` pre-filter. Pin it with a number so the next per-block doc consultation reds a
measurement rather than a feeling:

**The fixture MUST use `arrayStore`, and this is the whole point of the pin.** Task 5's re-review
measured the same corpus under both backends and the class differs by ~17x:

| fixture (300 blocks / 200 marks, jsdom) | guards in | guards removed | ratio |
|---|---|---|---|
| **arrayStore** | 4.69 ms | **805.32 ms** | **172x** |
| sumTree | 2.99 ms | 47.38 ms | 16x |

`attributesAt` is `O(markOps) x cost(offsetOf)`, and `arrayStore.offsetOf` is a **linear scan over
all runs** while `sumTree.offsetOf` is `O(1)+O(leaf)`. `doc()` — the fixture builder every test in
this package already uses — is `arrayStore`, which is also the expensive case. A `sumTree` fixture
would under-measure the class by ~17x and pin almost nothing.

```ts
// A SCALING PIN, not a benchmark. Absolute milliseconds are machine-dependent, so assert a RATIO
// against an undecorated render of the same corpus. The fixture is arrayStore-backed (`doc()`),
// deliberately: that is the backend whose offsetOf is a linear scan, and therefore the one where
// a per-block doc consultation is quadratic rather than merely wasteful.
test("rendering N blocks does not consult the doc per block", () => {
  const big = docWithBlocks(300, { marks: 200 });          // doc() => arrayStore
  const withCards = time(() => render(big.doc, big.tree));
  const plain = time(() => render(big.plainDoc, big.plainTree));   // same size, no question marks
  expect(withCards).toBeLessThan(plain * 3);
});
```

**Prove it reds, and remove BOTH guards to do it.** Task 5 ships two: a `blockType` filter and a
`b.children.length === 0` leaf guard. On a paragraph corpus the leaf guard absorbs the cost on its
own — removing only the `blockType` filter leaves the probe at 3.82 ms — so a mutation that pulls
one guard proves nothing. Pull both; expect the ~800 ms row.

**What is already pinned, so you do not duplicate it:** `incremental-gate.test.ts` "Gate 1b"
asserts `attributesAt` is called **zero** times across a 40-checked-task reconcile, and it reds when
*either* guard is removed individually. That is a call-count locality gate on a small fixture. This
new pin is for MAGNITUDE on a large one — the two are complements, not substitutes.

- [ ] **Step 7: Run the newsprint and view-dom suites, typecheck, commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx vitest run tools/newsprint packages/view-dom && npx tsc --noEmit -p tools/newsprint/tsconfig.json
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec add packages/view-dom/src/mount.ts tools/newsprint/web/writes.ts tools/newsprint/web/main.ts tools/newsprint/web/question-tap.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec commit -m "feat(newsprint): the tap, through the one write door"
```

---

### Task 7: Browser gates — the wake, and the control

Gates 5 and 8. Both need a real browser; neither can be claimed from a unit test.

**Files:**
- Create: `tools/newsprint/e2e/question-card.e2e.ts`

**Interfaces:**
- Consumes: `startSession`, `zettel`, `txnNames`, `waitUntilReady`, `typeInto` from `tools/newsprint/e2e/harness.ts`; the DOM contract from Task 5
- Produces: nothing

**Before you start:** the `newsprint` Playwright project starts its own server per test and takes no part in the shared `webServer` — but Playwright still runs the global `webServer` command, which is a `pnpm` chain that **cannot run from a worktree**. Either run these gates from the primary checkout, or start an esbuild server on `127.0.0.1:5599` by hand first so `reuseExistingServer: true` adopts it. If you see `webServer was not able to start. Exit code: 1`, this is the cause — run the `webServer` command by hand in the directory it runs in and read *that* output, never Playwright's.

- [ ] **Step 1: Write the failing gates**

```ts
// GATE 5 — THE WAKE FIRES, END TO END. Not a unit test of decideWake: that would prove the
// envelope is well-formed, which is this gate's premise rather than its claim.
test("a tap in the browser wakes a real watch on the asker's seat", async () => {
  const s = await seedQuestionSession();
  try {
    // A REAL watch on cc/asker, started before the tap.
    const watcher = spawn("node", ["--import", TSX_LOADER, CLI_ENTRY,
      "--agent", "cc/asker", "watch", s.rec, "--next"], { cwd: s.home });
    const said = collect(watcher);

    const page = await browser.newPage();
    await page.goto(s.url);
    await waitUntilReady(page);
    await page.click('[data-z-option-tap]');

    await expect.poll(() => said(), { timeout: 30_000 }).toMatch(/cc\/asker/);
  } finally { await s.stop(); }
});

// ONE helper, used by every gate in this file and by Task 8's. Poses a question as `cc/asker`
// through the CLI — a paragraph marked kind=question, with two list-item children — and returns
// the session plus the handles. Defined here so no gate re-seeds by hand and drifts.
const zettelIn = (args: string[], cwd: string, input: string) =>
  spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd, input, encoding: "utf8" });

const seedQuestionSession = async (): Promise<Session & {
  question: string; options: string[];
}> => {
  const s = await startSession({ prefix: "newsprint-qcard-e2e-", seat: "agent" });
  // THE STRUCTURED DOOR. `append` has no --parent (everything after <dir> is verbatim text), and
  // the markdown door flattens nesting. The label field is `id`, not `label`.
  zettelIn(["append", "--blocks", "-", s.rec, "--agent", "cc/asker"], s.home, JSON.stringify([
    { kind: "list", id: "L" },
    { kind: "list-item", id: "Q", parent: "L", text: "Ship it now, or wait?" },
    { kind: "list", id: "OPTS", parent: "Q" },
    { kind: "list-item", parent: "OPTS", text: "Ship now" },
    { kind: "list-item", parent: "OPTS", text: "Wait a week" },
  ]));
  const question = blockHandleFor(s.rec, s.home, "Ship it now");
  zettel(["mark", s.rec, question, "--set", "kind=question", "--agent", "cc/asker"], s.home);
  const options = [blockHandleFor(s.rec, s.home, "Ship now"), blockHandleFor(s.rec, s.home, "Wait a week")];
  zettel(["mark", s.rec, options[0]!, "--set", "recommended", "--agent", "cc/asker"], s.home);
  return Object.assign(s, { question, options });
};

// GATE 8 — THE TAP IS A CONTROL, NOT TEXT. Two arms.
test("tapping an option neither moves the caret into it nor changes its text", async () => {
  const s = await seedQuestionSession();
  const page = await browser.newPage();
  await page.goto(s.url);
  await waitUntilReady(page);
  const textBefore = await page.textContent('[data-z-option="true"]');
  await page.click('[data-z-option-tap]');
  expect(await page.textContent('[data-z-option="true"]')).toBe(textBefore);
  expect(await page.evaluate(() =>
    document.querySelector('[data-z-option="true"]')!.contains(getSelection()!.anchorNode))).toBe(false);
});

// The arm that proves the first is a constraint and not just read-only options. Without it, the
// gate above passes just as well against options rendered contenteditable="false".
test("an option's words are still editable", async () => {
  const s = await seedQuestionSession();
  const page = await browser.newPage();
  await page.goto(s.url);
  await waitUntilReady(page);
  const option = page.locator('[data-z-option="true"]').first();
  await option.click();                  // the WORDS, not the button
  await typeInto(page, "X");
  await expect(option).toContainText("X");
});
```

- [ ] **Step 2: Run the gates to verify they fail**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx playwright test --project=newsprint tools/newsprint/e2e/question-card.e2e.ts
```

Expected: FAIL. If they fail with `webServer was not able to start`, that is the environment, not the gate — see the note above.

- [ ] **Step 3: Fix whatever the browser reveals**

No new production code is planned here — Tasks 5 and 6 built the mechanism, and these gates exist because jsdom cannot refute claims about focus, carets, and `preventDefault`. Expect the caret and editability arms to find something; that is what they are for.

- [ ] **Step 4: Run the gates to verify they pass**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx playwright test --project=newsprint tools/newsprint/e2e/question-card.e2e.ts
```

Expected: PASS, 3 gates.

- [ ] **Step 5: Prove gate 8 reds for the RIGHT reason**

Remove `e.preventDefault()` from the tap branch in `mount.ts`. Expected: the caret arm FAILS. Then render the option elements `contenteditable="false"` — expected: the **editability arm** FAILS while the caret arm still passes, which is exactly the pair of failures this gate exists to separate. **Revert both.**

- [ ] **Step 6: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec add tools/newsprint/e2e/question-card.e2e.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec commit -m "test(newsprint): browser gates for the wake and the tap control"
```

---

### Task 8: The CLI/browser differential

Gate 6, and gates 3 and 7 alongside it — all three are claims about the card being a reading rather than a second truth.

**Files:**
- Modify: `tools/newsprint/e2e/question-card.e2e.ts`

**Interfaces:**
- Consumes: everything above
- Produces: nothing

- [ ] **Step 1: Write the failing gates**

```ts
// What the CLI says about a question, as one comparable value. Parsed from `read --marks`, which
// prints every mark with its own handle, the effective flag, and its value.
const cliState = (s: Session, question: string, options: string[]) => ({
  status: markValue(zettel(["read", s.rec, "--block", question, "--marks"], s.home).stdout, "status") ?? "open",
  chosen: options.find((o) =>
    markValue(zettel(["read", s.rec, "--block", o, "--marks"], s.home).stdout, "chosen") === "true"),
  ruledBy: markSeat(zettel(["read", s.rec, "--block",
    options.find((o) => markValue(zettel(["read", s.rec, "--block", o, "--marks"], s.home).stdout, "chosen") === "true")!,
    "--marks"], s.home).stdout, "chosen"),
});

// The same three facts as the CARD states them.
const cardState = async (page: Page) => ({
  status: await page.locator("[data-z-question]").getAttribute("data-z-question"),
  chosen: await page.locator('[data-z-chosen="true"]').getAttribute("data-z"),
  ruledBy: (await page.locator("[data-z-question-ruled]").textContent())?.trim(),
});

// GATE 6 — CLI PARITY, DIFFERENTIAL. Both directions: a state the CLI produced, and a state the
// tap produced. This is what stops the browser and the CLI developing two opinions about what
// was decided.
test("the card shows exactly what read --marks reports — CLI-produced state", async () => {
  const s = await seedQuestionSession();
  try {
    zettel(["rule", s.rec, s.options[1]!, "--agent", "cc/other"], s.home);
    const page = await browser.newPage();
    await page.goto(s.url);
    await waitUntilReady(page);
    await expect(page.locator("[data-z-question]")).toHaveAttribute("data-z-question", "decided");
    const card = await cardState(page);
    const cli = cliState(s, s.question, s.options);
    expect(card.status).toBe(cli.status === "decided" ? "decided" : "open");
    expect(card.chosen).toBe(cli.chosen);
    expect(card.ruledBy).toContain(cli.ruledBy);
  } finally { await s.stop(); }
});

test("the card shows exactly what read --marks reports — tap-produced state", async () => {
  const s = await seedQuestionSession();
  try {
    const page = await browser.newPage();
    await page.goto(s.url);
    await waitUntilReady(page);
    await page.locator('[data-z-option-tap]').nth(1).click();
    await expect(page.locator("[data-z-question]")).toHaveAttribute("data-z-question", "decided");
    const card = await cardState(page);
    const cli = cliState(s, s.question, s.options);
    expect(card.chosen).toBe(cli.chosen);
    expect(card.ruledBy).toContain(cli.ruledBy);
    expect(cli.status).toBe("decided");
  } finally { await s.stop(); }
});

// GATE 3 — ATTRIBUTION COMES FROM THE RECORD, not from session state. The ruling seat and the
// seat at the keyboard MUST DIFFER here, or this gate cannot tell them apart and proves nothing.
test("the card names the choosing hand from the mark, not the seat at the keyboard", async () => {
  const s = await seedQuestionSession();
  try {
    expect(s.seat).not.toBe("cc/other");           // the fixture's own premise, asserted
    zettel(["rule", s.rec, s.options[0]!, "--agent", "cc/other"], s.home);
    const page = await browser.newPage();
    await page.goto(s.url);                         // opened AS s.seat
    await waitUntilReady(page);
    const ruled = await page.locator("[data-z-question-ruled]").textContent();
    expect(ruled).toContain("cc/other");
    expect(ruled).not.toContain(s.seat);
  } finally { await s.stop(); }
});

// GATE 7 — READING NEVER WRITES.
test("rendering cards over a record leaves txns byte-identical", async () => {
  const before = txnNames(s.rec);
  const page = await browser.newPage();
  await page.goto(s.url);
  await waitUntilReady(page);
  await expect(page.locator("[data-z-question]")).toBeVisible();
  expect(txnNames(s.rec)).toEqual(before);
});
```

- [ ] **Step 2: Run them to verify they fail**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx playwright test --project=newsprint tools/newsprint/e2e/question-card.e2e.ts
```

- [ ] **Step 3: Fix what the differential exposes**

If the card and `read --marks` disagree, the card is deriving something the CLI is not — which means Task 5 grew a second fold somewhere instead of reading `attributesAt`. Fix the card, not the assertion.

- [ ] **Step 4: Run them to verify they pass**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx playwright test --project=newsprint tools/newsprint/e2e/question-card.e2e.ts
```

Expected: PASS, 7 gates in the file.

- [ ] **Step 5: Prove gate 3 reds**

Change the card to read the choosing hand from the page's own seat rather than the mark's id. Expected: gate 3 FAILS. If it passes, the fixture's session seat and ruling seat are the same and the gate proves nothing. **Revert.**

- [ ] **Step 6: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec add tools/newsprint/e2e/question-card.e2e.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec commit -m "test(newsprint): CLI/browser differential, attribution, reading-never-writes"
```

---

### Task 9: The AGENTS.md convention, the version, the changelog

Both-or-neither: the bootstrap template and this repo's own `AGENTS.md` must come out byte-identical, and `test/bootstrap.test.ts` reds while they disagree.

**Files:**
- Modify: `tools/zettel-cli/src/bootstrap.ts:42-70` (inside `block()`)
- Modify: `AGENTS.md:7-32` (inside the markers)
- Modify: `tools/zettel-cli/package.json`
- Modify: `tools/zettel-cli/CHANGELOG.md`

**Interfaces:**
- Consumes: nothing
- Produces: nothing

- [ ] **Step 1: Run the bootstrap gate to see it green first**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec/tools/zettel-cli && node --import tsx --test test/bootstrap.test.ts
```

Expected: PASS. This is the pre-change baseline for the one gate this task can break.

- [ ] **Step 2: Edit `AGENTS.md` first**

Add inside the markers, after item 7:

```
8. When you need a human decision, pose it as a question: one list-item saying the question in a single sentence, with a nested list of two to four options under it, and your recommendation marked. Pose it with `zettel append --blocks` — the markdown door flattens nesting. Do not bury a question in a paragraph. One question per list-item. The asker is the block's author — the ruling will mention you.
```

- [ ] **Step 3: Copy the block into the template verbatim**

`bootstrap.ts`'s own comment (lines 31-41) gives the order: **edit `AGENTS.md`, then copy its block here verbatim.** Backticks inside the template literal must be escaped as `` \` ``.

- [ ] **Step 4: Run the bootstrap gate to verify the two agree**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec/tools/zettel-cli && node --import tsx --test test/bootstrap.test.ts
```

Expected: PASS — specifically "bootstrap does not rewrite the canonical instructions this repository carries". If it fails, the two texts differ by a character; diff them, do not retype.

- [ ] **Step 5: Prove the gate reds**

Change one word in `AGENTS.md`'s new item only. Expected: FAIL. **Revert the word.** This proves the both-or-neither property is enforced rather than merely intended.

- [ ] **Step 6: Bump the version and write the changelog**

`tools/zettel-cli/package.json`: `0.20.0` → `0.21.0`.

`CHANGELOG.md`, new top section — **minor**, argued under the novelty test:

```markdown
## 0.21.0

- **New verb: `zettel rule <dir> <option-handle>`** — rules a question by tapping one of its
  options. One transaction carries three acts: `chosen` on the option, `status=decided` on the
  question, and a reply in a fresh thread mentioning the asker's seat. The mention is the
  doorbell: the ruling reaches the asking agent through the wake machinery that already exists.
- **`mark --set` now names a reader for `kind`, `recommended`, `chosen` and `status`.** These
  previously earned "no known reader folds this mark", which became a lie of omission the moment
  newsprint started rendering them.
- **The installed agent instructions teach how to pose a question.** `zettel bootstrap` writes a
  new item 8 inside the managed markers. Every already-bootstrapped repository will report its
  instructions as stale on its next command until it re-runs `zettel bootstrap --repo` — that is
  the content check working as designed, not a defect.
```

The bump is **minor**, not patch: a reader of the help text has something new to learn in all three bullets, and none of them is a case of a verb finally doing what its help already claimed.

- [ ] **Step 7: Run the version gate and the whole CLI suite**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec/tools/zettel-cli && node --import tsx --test test/version.test.ts && node --import tsx --test test/*.test.ts 2>&1 | tail -20
```

`version.test.ts` fails when the newest entry's version is not the manifest's, or when that entry has no bullets.

- [ ] **Step 8: Commit — one commit, per the AGENTS.md rule**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec add AGENTS.md tools/zettel-cli/src/bootstrap.ts tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec commit -m "feat(cli): 0.21.0 — question cards, and the convention that poses them"
```

---

### Task 10: Whole-branch pass

Standing practice: read the branch as one diff. Per-commit review inspects intentions; whole-branch review inspects compositions.

**Files:**
- Modify: whatever the pass finds

- [ ] **Step 1: Read the branch as one diff**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec diff main...HEAD
```

Look for what per-task review structurally cannot see: a guard added in Task 2 and undermined in Task 6; two names for one concept across the CLI and browser verbs; a fix that reopens its own window after declaring success.

- [ ] **Step 2: Run every suite, in the right runner**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && npx vitest run 2>&1 | tail -20
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec/tools/zettel-cli && node --import tsx --test test/*.test.ts 2>&1 | tail -20
cd /Users/juliankrispel/projects/zettel/.worktrees/question-cards-spec && node scripts/typecheck-all.mjs
```

`typecheck-all.mjs`, not `tsc -b`: `tsc -b` skips any package the root tsconfig does not reference, and has shipped a genuinely red `tools/zettel-cli` as green.

Compare every count against the Task 0 baseline. A test red in the baseline is red before this slice — name it as pre-existing rather than fixing it here.

- [ ] **Step 3: Re-run the mutation checks that spawn/teardown changes could have neutered**

Tasks 1, 2, 5, 6, 7 and 9 each proved a mutation reds. Task 7 added spawned processes and Playwright teardown. Re-run the Task 2 dead-option mutation and the Task 5 negative-arm mutation now, at the end: changing a fixture's cleanup can make assertions above it pass regardless of the production code.

- [ ] **Step 3a: The null-world sweep — mechanical, not by instinct**

Three assertions on this branch could not distinguish success from absence, and each was found one
at a time by one reviewer noticing. Make it exhaustive instead, so the claim at merge is "there are
no more" rather than "we found three". This is the liveness sweep's end-to-end sibling.

**For every end-to-end gate on the branch, stub the behaviour's entry point and re-run the gate.**
Not a mutation of the logic — a deletion of the thing that does the work:

- the browser gates (`tools/newsprint/e2e/question-card.e2e.ts`): stub
  `loop.runExclusive(() => handleOptionTap(target))` in `packages/view-dom/src/mount.ts`
- the CLI ruling gates (`tools/zettel-cli/test/question-rule*.test.ts`): make `cmdRule` return
  before it writes
- the parity gate (`tools/newsprint/web/question-card-parity.test.ts`): stub the card's
  `decorateQuestion`
- the wake gate specifically: also confirm it reds when the tap writes but mints no mention

**Also run the PRE-STATE probe — the null-world's twin, and it catches a face the stub cannot.**
For every gate, run its **assertion block against the untouched fixture**, skipping the behaviour
entirely. If the assertions pass *before* the behaviour runs, the fixture already satisfied the
postcondition and the behaviour was never exercised. That is the recommended-already-first case,
detected mechanically instead of by reading.

- null-world: **stub** the behaviour, expect red.
- pre-state: **skip** the behaviour, expect red.

**Any gate that stays green under either probe joins the fix round.** Record the full list and each
result — a sweep whose findings are not enumerated is the same shape of claim it exists to catch.
Revert every stub and confirm with `git diff` before moving on.

**State the sweep's coverage honestly, by face, in the report.** This branch produced four distinct
mechanisms by which an assertion can fail to distinguish success from absence:

| Face | Mechanism | Caught by |
|---|---|---|
| 1 | the SETUP produces the evidence (a regex matching the watcher's own banner) | null-world probe |
| 2 | the FIXTURE makes it a no-op (the option marked was already first) | **pre-state probe** |
| 3 | ABSENCE satisfies it (`contains(null) === false`) | null-world probe |
| 4 | the assertion describes ITSELF, not the system (`toBeTruthy()` on `\S+`) | reading only — the wrong-world question |
| 5 | the FIXTURE CONFOUNDS two mechanisms — both produce the same observable | **mechanism-discrimination** (below) |

**Face 5 is the one none of the probes catch, and it hid in the headline parity gate.** The
behaviour runs, the state is real, the assertion reads genuine record data — and the fixture makes
two distinct code paths observationally identical. On this branch the seed marked `options[1]`
recommended, and the recommended option renders *first*, so `chosen == recommended == first-in-DOM`:
the gate could not tell "the card read the winning `chosen` mark" from "the card decorated the
recommended option". Replacing the winner lookup with the recommended element left both arms green.

Null-world does not catch it (the behaviour did run). Pre-state does not catch it (the fixture does
not satisfy the postcondition until the behaviour runs). **The cure is mechanism-discrimination:
mutate the mechanism the gate claims to test, and check the gate notices.** Where a gate names a
specific mechanism — "reads the chosen mark", "resolves by pidCompare-max" — swap that mechanism
for a plausible wrong one that produces a similar-looking result, and require red. Different from
the null-world probe, which only proves the gate notices when *nothing* happens.

Name which gates each probe was actually run against. A sweep whose claim exceeds its reach is this
branch's own signature defect wearing a process costume.

- [ ] **Step 3b: Execute the prose**

Gates protect behaviour, not claims. No mutation discipline can red a false sentence, and this
branch has already shipped one into the very task built to close that class. So the strings get
their own pass, with the technique that actually caught it: **read each user-visible string against
the implemented behaviour, and grep for the mechanism it names.** If the code that makes the
sentence true cannot be found, the sentence is wrong.

Every string on this branch, one by one:

- the four `FOLDED_BY` descriptions (`tools/zettel-cli/src/index.ts`)
- both `requireQuestionParent` refusals, and the removed-option refusal
- `zettel rule`'s help text and its one `Example` line
- the `## 0.21.0` CHANGELOG entry, in full
- the AGENTS.md convention paragraph — in **both** copies, which must be byte-identical

For each: name the mechanism the sentence claims, and the file:line that implements it. A sentence
whose mechanism you cannot locate is the finding.

**Then sweep the negations.** Grep the branch's tests for assertions shaped `not.toBe`, `=== false`,
`not.toContain`, `toBeNull`, `not.toThrow` and the like. For each, ask whether absence satisfies it.
Rewrite as a positive claim where it does — say what the value IS — or record why the negation is
the honest form. The caret arm is the worked example: it now asserts liveness and location rather
than only "not inside the option", and the strongest available version also pins the anchor to the
pre-act position it captured.

- [ ] **Step 4: Report, do not merge**

Report the branch state, the counts against baseline, and anything the whole-branch pass found. **Merging to local `main` and any push are Julian's calls** — the push especially: it is a publishing act, and never happens without his explicit ask in his own words.
