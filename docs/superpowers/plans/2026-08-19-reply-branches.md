# Reply Branches Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A reply may carry one `in-reply-to` mark naming another reply; branch grouping,
membership, and wake routing are derived from that reference at read time — per
`docs/superpowers/specs/2026-08-19-reply-branches-design.md` (APPROVED 2026-08-19, incl. §12's
Pin A/Pin B, folded into §7.2 and B-G6).

**Architecture:** One new mark type (`in-reply-to`, value = target reply's first-block handle)
minted inside the existing reply transaction; per-reply `inReplyTo` derived by NAME from the
thread body slot's mark ops; a `foldBranches` reading in `@zettel/marginalia` shared by CLI,
pane, and every gate; butler routing derives branch membership from txn envelopes (`deleteIds`
liveness, txn-local mark binding) and is held equal to the marginalia derivation by a
differential gate (Pin A). No new op kind. No storage change to reply blocks.

**Tech Stack:** TypeScript strict; vitest for `packages/*` and `tools/newsprint`; node's native
test runner for `tools/zettel-cli` (`node --import tsx --test`) and `tools/butler`
(`node --test`); no new dependencies.

**Plan ruling (advisor, 2026-08-19): APPROVED with one amendment and one rider.**
- *Amendment (folded into Task 6, step 6):* the plan ships the verb but must also ship the
  instruction — the bootstrap `block()` in `tools/zettel-cli/src/bootstrap.ts` AND this repo's
  `AGENTS.md` block (byte-for-byte, the row-53 one-source rule) gain one item teaching the
  branch grammar, in the SAME commit as the CLI change, 0.33.0 bump, and changelog — the
  question-cards item-8 precedent exactly. The bootstrap staleness check (0.10.0) propagates it
  to consumer repos on its own; the every-repo-nags-once cost was accepted when that shipped.
  Owner's intent, for the record: agents should respond in branches wherever they're answering
  someone — the wake path does it by default, the instruction makes it true at every door.
- *Rider (folded into Task 11, step 4):* the Task 7 `--json` deviation is accepted, with the
  `↩ unresolved: reply=…` text line recognized as the ONLY agent-readable surface for the
  dangling distinction until the comments-JSON follow-up exists — load-bearing for machines,
  gated by Task 7's rendering gate. The comments-JSON follow-up is filed as a task-board row
  BEFORE this branch merges, not left in this plan's margin.
- Execution: subagent-driven — fresh subagent per task, review between.
- **Ordering ruling (Julian, with the advisor, 2026-08-19): PARKED pending structured-writes
  slice two.** Before executing, rebase-check Tasks 2 and 6 against the canonical builder
  (`buildReplyRich` and the edit-reply retire path will have migrated) and re-verify every
  file:line reference in this plan. The spec's decisions are shape-level and survive untouched;
  only this plan's mechanics need the pass.
- **REBASE-CHECK DONE 2026-08-20** (slice two landed as `449c5bdd`, CLI 0.36.3; main merged
  into this branch). Verified against the post-merge tree: every marginalia anchor is
  UNCHANGED (`BLOCK_MARK_TYPES`:46, `buildReply`:327, `buildReplyRich`:479 — signature stable
  as slice two promised — `opensNewReply`:594, the `replyBlockRange` refusal:629);
  `index.ts` anchors hold (`wakeContextFromFile`:158, `buildBeats`:451, `cmdReply`:899,
  `cmdAnswer`:921); `bootstrap.ts` `block()`:42 and AGENTS.md markers 7–33 hold. Only drift:
  `client-core.ts` `replyMarkdown`/`replyBlocks` → 1170/1177 (corrected inline in Task 6).
  **One NEW obligation slice two created, binding on Tasks 6 and 7:** the characterization
  goldens (`tools/zettel-cli/test/fixtures/characterization/reply.json`, `answer.json`, and
  `comment.json`'s opening-reply arm) now freeze these verbs' receipts and txn bytes.
  Branches deliberately changes both (the in-reply-to mark op; the `(in reply to reply=…)`
  receipt suffix) — that is the slice's FEATURE, minor-bumped. So Tasks 6 and 7 each end with
  a step: re-record the affected goldens via `test/record-characterization.ts` as their own
  reviewed `fixtures:` commit whose diff shows exactly the intended new mark op and receipt
  text and nothing else — the gates follow the feature deliberately, never silently, and
  `builder-is-the-only-refuser`'s reply/answer/comment rows must stay green untouched
  (refusal behaviour is not changing).

## Global Constraints

- **Read the spec before Task 1.** Spec sections cited as §N; gates as B-G1…B-G12 (spec §9);
  pins as Pin A/Pin B (spec §12).
- **No new op kind.** If any step appears to need one, STOP and report (spec §2.1). The whole
  write surface is: one optional parameter on `buildReplyRich` and one `addMark`.
- **`in-reply-to` never joins `BLOCK_MARK_TYPES`** (`packages/marginalia/src/comments.ts:46`).
  That list is what `buildEditReply` retires; the reference must survive edits (spec §2.2, B-G3).
- **ADR 024:** every reference written or derived is a name (position id / serialized handle),
  never an offset. ADR 019: corrections retire by name. ADR 022: every derivation added here is
  bounded by the THREAD, never the record; the whole-record fence
  (`scripts/whole-record-fence.test.ts`) ratchets `store.runs()` sites in `comments.ts`
  downward — new walks go inside existing walk sites or over slot docs, never over the record.
- **Fixtures only — no live record is written by anything in this plan.** Vendored frozen
  fixtures commit in their own `fixtures:` commit. Never `git add -A`; stage explicit paths.
- **Worktree discipline:** all work in the feature worktree
  (`.worktrees/reply-branches-spec`, branch `cc/reply-branches-spec`, which already carries the
  approved spec and this plan). Never run any `pnpm` verb inside the worktree (it
  deletes/rebuilds `node_modules`); mirror the primary's `node_modules` symlinks **additively**
  (`ln -s` per missing entry, pattern:
  `ln -s ../../../../packages/<dep> <pkg>/node_modules/@zettel/<dep>`) and verify with
  `realpath` that every `@zettel/*` under test resolves **inside the worktree**. Test commands
  below are pnpm-free.
- **Run commands with `;` or `git -C`, never `cd X && cmd`** (the nvm-wrapped `cd` exits 1
  without a `.nvmrc`).
- **Prove every gate red first, at gate granularity** — remove the mechanism that gate protects,
  see THAT gate (not a neighbour) fail, restore from a pristine copy
  (`git checkout -- <file>`), never by re-editing. Before any scripted substitution, assert the
  anchor text exists (`grep -c` the exact string first); no bulk substitution on fresh test
  files, ever.
- **Plan snippets are starting points; the test is the oracle.** Where a snippet names a
  neighbouring helper or an anchor-id convention (flagged inline), verify against the code
  before pasting — plan text is this repo's leading defect source.
- **Baselines are measured, not inherited:** Task 1 records suite counts at the merge base
  (`main`) for marginalia, zettel-cli, butler, newsprint. Every later "green" is a count
  compared against that baseline, from the same tree. A run that collects zero files and exits
  0 is decorative.
- **No gate may assert "the agent responded"** — butler gates assert frames minted, audiences
  named, handles carried (spec §7.6). Delivery is not attention.
- **Version/changelog:** `tools/zettel-cli` bumps MINOR (new surface: recorded `reply=`
  semantics, wake fields, rendering) with its CHANGELOG entry **in the same commit** as the last
  CLI-visible change (Task 6). `test/version.test.ts` gates entry-vs-manifest, not the tier.
- After every task: commit with explicit paths.

---

### Task 1: Baselines, environment, and the vendored compat fixture

**Files:**
- Create: `packages/marginalia/src/fixtures/pre-branches-record.json` (vendored frozen doc)
- Create: `packages/marginalia/src/reply-branches-compat.test.ts` (B-G1)

**Interfaces:**
- Consumes: `serialize`/`deserialize`, `readThreads`, `renderThreads` (via
  `tools/zettel-cli/src/reading.ts` — imported relatively, the way
  `tools/newsprint/web/agent-work.test.ts` imports across trees).
- Produces: the frozen fixture path above and a recorded baseline block appended to this plan
  file under "## Baselines (measured)".

- [ ] **Step 1: Mirror node_modules and verify resolution**

```bash
# from the PRIMARY checkout — enumerate what the worktree lacks, then link additively
ls /Users/juliankrispel/projects/zettel/.worktrees/reply-branches-spec/node_modules 2>/dev/null || \
  ln -s /Users/juliankrispel/projects/zettel/node_modules \
        /Users/juliankrispel/projects/zettel/.worktrees/reply-branches-spec/node_modules
# per-package node_modules: mirror each dir that exists in the primary but not the worktree,
# EXCEPT @zettel/* entries, which must be re-pointed at the WORKTREE's own packages:
#   ln -s ../../../../packages/<dep> <worktree>/<pkg>/node_modules/@zettel/<dep>
realpath /Users/juliankrispel/projects/zettel/.worktrees/reply-branches-spec/packages/marginalia/node_modules/@zettel/model 2>/dev/null
```
Expected: every `@zettel/*` realpath under a package you will test resolves under
`.worktrees/reply-branches-spec/`. If it resolves into the primary, STOP and fix the link —
green from the wrong tree is not green.

- [ ] **Step 2: Record merge-base baselines (counts, not colors)**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/reply-branches-spec
node_modules/.bin/vitest run packages/marginalia 2>&1 | tail -3
cd tools/zettel-cli; node --import tsx --test test/*.test.ts 2>&1 | tail -5; cd ../..
cd tools/butler; node --test test/*.test.ts 2>&1 | tail -5; cd ../..
cd tools/newsprint; ZETTEL_NO_BROWSER=1 node_modules/.bin/vitest run 2>&1 | tail -3; cd ../..
node scripts/typecheck-all.mjs 2>&1 | tail -8
```
Append the numbers to this plan under `## Baselines (measured)`. Known context: newsprint has
pre-existing reds at high worker counts (board row 70); typecheck-all prints per-package debt
that predates this slice — record it, do not fix or hide it.

- [ ] **Step 3: Build and vendor the frozen pre-branches fixture**

Write a one-off script (scratch, not committed) that builds a record with the collab-proto
`Client` — one comment thread, three replies from two seats (one multi-block), one reaction,
one resolved second thread — and serializes the final doc:

```ts
// scratch/build-fixture.ts (run once with `node --import tsx scratch/build-fixture.ts`, then delete)
import { writeFileSync } from "node:fs";
import { serialize } from "@zettel/model";
import { Client } from "../tools/collab-proto/src/client-core.ts";
import { doc, marker, pid, text } from "@zettel/model";
const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "Shared prose for the branches compat fixture")));
const human = new Client("julian", base);
const { handle } = human.comment(1, 7, "fixture", 100);
human.replyMarkdown(handle, "first turn", "fixture", 101);
human.replyMarkdown(handle, "second turn\n\nwith a continuation block", "fixture", 102);
const agent = new Client("advisor/claude", serialize(human.doc));
agent.replyMarkdown(handle, "third turn, other seat", "fixture", 103);
writeFileSync("packages/marginalia/src/fixtures/pre-branches-record.json", serialize(agent.doc));
```

- [ ] **Step 4: Write B-G1 (byte-identity) against the frozen fixture**

```ts
// packages/marginalia/src/reply-branches-compat.test.ts
// B-G1 (spec §9): a record with no in-reply-to marks reads back byte-identical, text and rows.
// The fixture is VENDORED FROZEN (the don't-pin-to-live-data rule) — exact assertions are safe.
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deserialize } from "@zettel/model";
import { readThreads } from "./comments.js";
import { renderThreads } from "../../../tools/zettel-cli/src/reading.ts";

const fixture = () => deserialize(readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "fixtures/pre-branches-record.json"), "utf8"));

test("B-G1: pre-branches record — rendered reading is byte-identical to the vendored snapshot", () => {
  const rendered = renderThreads(readThreads(fixture()));
  // Paste the EXACT rendered string observed at merge base as the expectation (run once, copy
  // verbatim — this is the frozen half of the vendor-it-frozen rule). Then assert equality.
  expect(rendered).toBe(EXPECTED_RENDERING_FROM_MERGE_BASE);
});

test("B-G1: no reply row of a referenceless record carries inReplyTo", () => {
  for (const t of readThreads(fixture()))
    for (const r of t.replies) expect((r as { inReplyTo?: unknown }).inReplyTo).toBeUndefined();
});
```
Run at merge base to capture `EXPECTED_RENDERING_FROM_MERGE_BASE`, inline the literal, re-run:
`node_modules/.bin/vitest run packages/marginalia/src/reply-branches-compat.test.ts` → 2 passed.
(The second test passes vacuously today; it becomes load-bearing from Task 3 on.)

- [ ] **Step 5: Commit (fixture in its own commit, then the test)**

```bash
git add packages/marginalia/src/fixtures/pre-branches-record.json
git commit -m "fixtures: vendored frozen pre-branches record for B-G1"
git add packages/marginalia/src/reply-branches-compat.test.ts
git commit -m "test(marginalia): B-G1 byte-identity over the frozen pre-branches fixture"
```

---

### Task 2: The carrier — `IN_REPLY_TO_MARK`, `buildReplyRich(replyTo)`, edit preservation

**Files:**
- Modify: `packages/marginalia/src/comments.ts` (constant near line 46; `buildReplyRich` at
  line 479; a new `isReplyBoundaryEver` helper beside `opensNewReply` at line 594)
- Modify: `packages/marginalia/src/index.ts` (export `IN_REPLY_TO_MARK`)
- Test: `packages/marginalia/src/reply-branches-write.test.ts`

**Interfaces:**
- Produces: `export const IN_REPLY_TO_MARK = "in-reply-to"`;
  `buildReplyRich(doc, agent, alloc, handle, paras, replyTo?: string): Transaction` (existing
  params unchanged; `replyTo` is a serialized reply first-block handle);
  `buildReply(doc, agent, alloc, handle, body, replyTo?: string)` forwards it.
- Consumes: `opensNewReply`, `replyBlockRange`, `addMark`, `offsetOf`, `parsePositionId`,
  `pidEquals` — all already imported in `comments.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
// packages/marginalia/src/reply-branches-write.test.ts
import { test, expect, beforeAll } from "vitest";
import {
  createAllocator, apply, serializePositionId, pid, doc as mkDoc, marker, text,
  type Doc,
} from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import {
  buildComment, buildReply, buildReplyRich, buildEditReply, readThreads,
  BLOCK_MARK_TYPES, IN_REPLY_TO_MARK,
} from "./comments.js";

beforeAll(() => registerCommentIsland());

const prose = (): Doc => mkDoc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello world"));

const withThread = () => {
  const alloc = createAllocator("julian", 0);
  const base = prose();
  const { txn, handle } = buildComment(base, "julian", alloc, 1, 6);
  return { doc: apply(base, txn), handle, alloc };
};

const lastReplyHandle = (d: Doc, thread: string): string => {
  const t = readThreads(d, { showDeleted: true }).find((x) => x.handle === thread)!;
  return t.replies[t.replies.length - 1]!.handle;
};

test("B-G12: a replyTo naming no reply boundary in this thread refuses whole-write", () => {
  const { doc, handle, alloc } = withThread();
  const foreign = serializePositionId(pid("nobody", 99));
  expect(() => buildReplyRich(doc, "julian", alloc, handle, [{ text: "hi", spans: [] }], foreign))
    .toThrow(/in-reply-to target names no reply/);
});

test("carrier: replyTo mints one in-reply-to mark on the new reply's first marker, value = target handle", () => {
  const { doc, handle, alloc } = withThread();
  const d1 = apply(doc, buildReply(doc, "julian", alloc, handle, "root turn"));
  const root = lastReplyHandle(d1, handle);
  const agentAlloc = createAllocator("advisor/claude", 0);
  const txn = buildReplyRich(d1, "advisor/claude", agentAlloc, handle, [{ text: "answer", spans: [] }], root);
  const marks = txn.ops.filter((op) => op.op === "mark" && op.markOp.type === IN_REPLY_TO_MARK);
  expect(marks.length).toBe(1);
  expect((marks[0] as { markOp: { value: unknown } }).markOp.value).toBe(root);
});

test("B-G3: buildEditReply preserves the in-reply-to claim, and the type is not retirable via BLOCK_MARK_TYPES", () => {
  expect((BLOCK_MARK_TYPES as readonly string[]).includes(IN_REPLY_TO_MARK)).toBe(false);
  const { doc, handle, alloc } = withThread();
  const d1 = apply(doc, buildReply(doc, "julian", alloc, handle, "root turn"));
  const root = lastReplyHandle(d1, handle);
  const agentAlloc = createAllocator("advisor/claude", 0);
  const d2 = apply(d1, buildReplyRich(d1, "advisor/claude", agentAlloc, handle, [{ text: "answer", spans: [] }], root));
  const answer = lastReplyHandle(d2, handle);
  const d3 = apply(d2, buildEditReply(d2, "advisor/claude", agentAlloc, handle, answer, [{ text: "answer, reworded", spans: [] }]));
  // Task 3's Reply.inReplyTo does not exist yet; assert at the mark-op level via the test
  // helper below, and swap this for the reading in Task 3.
  expect(countLiveInReplyTo(d3, handle, answer)).toBe(1);
});
```
Note for the implementer: `countLiveInReplyTo` is a ~10-line test helper — resolve the thread's
body slot with `requireIsland` + `docAtPath` (or copy `bodyDocOf`'s two lines), then count
`op.action === "add" && op.type === IN_REPLY_TO_MARK && isLiveClaim(op, retiredSet(...))` whose
`start.ref` names `answer`'s marker id. Write it in the test file; it becomes obsolete when
Task 3's `Reply.inReplyTo` lands and should then be swapped for the reading. **Verify the
anchor convention** (`start.ref` equals the marker id for a `[off, off+1)` `addMark`) against
one freshly built reply before trusting it — the test is the oracle, not this sentence.

- [ ] **Step 2: Run to verify failure**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/reply-branches-spec
node_modules/.bin/vitest run packages/marginalia/src/reply-branches-write.test.ts
```
Expected: FAIL — `IN_REPLY_TO_MARK` not exported / `buildReplyRich` arity.

- [ ] **Step 3: Implement**

In `comments.ts`, beside `BLOCK_MARK_TYPES` (line 46) — with the seam comment updated to say
why this type is deliberately NOT in the list (spec §2.2, verbatim reason: the list is what
`buildEditReply` retires; a reference must survive an edit):

```ts
// THE ONE REFERENCE A REPLY MAY CARRY (spec 2026-08-19-reply-branches-design.md §2). Value is
// the TARGET reply's first-block handle. Deliberately NOT a BlockMarkType: that list is what
// buildEditReply retires from the surviving marker, and editing a reply's wording must never
// detach it from its branch. B-G3 gates this in both directions.
export const IN_REPLY_TO_MARK = "in-reply-to";
```

Beside `opensNewReply` (line 594):

```ts
// Has this slot EVER held a reply boundary with this marker id? Tombstoned boundaries count —
// answering a turn that was (or is being concurrently) retracted is a legitimate state (§4),
// a continuation block or a foreign id is not. Mirrors readReplies' boundary walk including
// dead markers (showDeleted semantics).
const isReplyBoundaryEver = (body: Doc, target: PositionId): boolean => {
  let openAuthor: AgentId | null = null;
  for (const r of body.store.runs()) {
    if (r.kind !== "marker") continue;
    if (opensNewReply(r, openAuthor)) {
      openAuthor = r.id.agent;
      if (pidEquals(r.id, target)) return true;
    }
  }
  return false;
};
```

In `buildReplyRich` (line 479): add trailing param `replyTo?: string`; validate FIRST (before
any op is built):

```ts
if (replyTo !== undefined && !isReplyBoundaryEver(slot, parsePositionId(replyTo))) {
  throw new Error(`reply: in-reply-to target names no reply in this thread: ${replyTo}. Nothing was written.`);
}
```
and after `markOps.push(...blockKindMarks(...))`:

```ts
if (replyTo !== undefined) {
  const off = offsetOf(postSlot, markerIds[0]!)!; // markerIds[0] was minted into postSlot two lines up
  markOps.push(addMark(postSlot, off, off + 1, IN_REPLY_TO_MARK, alloc.alloc(1)[0]!, replyTo, path));
}
```
`buildReply` (line 327) forwards a new optional sixth arg. Export the constant from
`packages/marginalia/src/index.ts`.

- [ ] **Step 4: Run to verify pass, then prove B-G3 red for the right reason**

```bash
node_modules/.bin/vitest run packages/marginalia/src/reply-branches-write.test.ts
```
Expected: 3 passed. Then the mutation (spec §2.2's named hazard): add `"in-reply-to"` to
`BLOCK_MARK_TYPES` (assert the anchor first: `grep -c 'as const' packages/marginalia/src/comments.ts`),
re-run — the B-G3 test MUST fail (the membership assertion, and/or the edit-preservation count
going to 0 because the edit retired it). Restore with `git checkout -- packages/marginalia/src/comments.ts`
and re-apply Step 3's diff from the reflog/stash — never re-type it.

- [ ] **Step 5: Full marginalia suite + commit**

```bash
node_modules/.bin/vitest run packages/marginalia   # count vs Task 1 baseline (+3)
git add packages/marginalia/src/comments.ts packages/marginalia/src/index.ts packages/marginalia/src/reply-branches-write.test.ts
git commit -m "feat(marginalia): in-reply-to carrier -- one mark, minted with the reply, surviving edits"
```

---

### Task 3: The reading — `Reply.inReplyTo` with the three states

**Files:**
- Modify: `packages/marginalia/src/comments.ts` (`Reply` interface at line 839; `readReplies`
  at line 1116 — plumb a per-marker reference lookup; `readThreads` unchanged in signature)
- Test: `packages/marginalia/src/reply-branches-reading.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface InReplyTo {
    readonly value: string;                                   // the raw handle, verbatim
    readonly state: "resolved" | "retracted" | "missing";     // spec §4's three states
  }
  // Reply gains:
  readonly inReplyTo?: InReplyTo | undefined;
  ```
- Consumes: Task 2's `IN_REPLY_TO_MARK`; `retiredSet`, `isLiveClaim`, `pidCompare`,
  `parsePositionId` (already imported).

- [ ] **Step 1: Write the failing tests**

```ts
// packages/marginalia/src/reply-branches-reading.test.ts
import { test, expect, beforeAll } from "vitest";
import { createAllocator, apply, serializePositionId, pid, doc as mkDoc, marker, text, type Doc } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildComment, buildReply, buildRetractReply, readThreads } from "./comments.js";

beforeAll(() => registerCommentIsland());

// Shared scene: thread with root turn r0 (julian), answer r1 (advisor/claude, replyTo=r0),
// follow-up r2 (julian, replyTo=r1) — a chain of three.
const scene = () => {
  const j = createAllocator("julian", 0);
  const a = createAllocator("advisor/claude", 0);
  let d: Doc = mkDoc(marker(pid("x", 0), "paragraph"), text(pid("x", 1), "hello world"));
  const { txn, handle } = buildComment(d, "julian", j, 1, 6);
  d = apply(d, txn);
  const turn = (agent: string, alloc: ReturnType<typeof createAllocator>, body: string, replyTo?: string) => {
    d = apply(d, buildReply(d, agent, alloc, handle, body, replyTo));
    const t = readThreads(d, { showDeleted: true }).find((x) => x.handle === handle)!;
    return t.replies[t.replies.length - 1]!.handle;
  };
  const r0 = turn("julian", j, "root turn");
  const r1 = turn("advisor/claude", a, "answer", r0);
  const r2 = turn("julian", j, "follow-up", r1);
  return { d: () => d, set: (nd: Doc) => { d = nd; }, handle, j, a, r0, r1, r2, turn };
};

const repliesOf = (d: Doc, handle: string, showDeleted = false) =>
  readThreads(d, { showDeleted }).find((t) => t.handle === handle)!.replies;

test("inReplyTo derives per reply: value verbatim, state resolved", () => {
  const s = scene();
  const [p0, p1, p2] = repliesOf(s.d(), s.handle);
  expect(p0!.inReplyTo).toBeUndefined();
  expect(p1!.inReplyTo).toEqual({ value: s.r0, state: "resolved" });
  expect(p2!.inReplyTo).toEqual({ value: s.r1, state: "resolved" });
});

test("B-G11 (states): a retracted target reads 'retracted' — reference never dropped, in default AND --show-deleted", () => {
  const s = scene();
  s.set(apply(s.d(), buildRetractReply(s.d(), "julian", s.j, s.handle, s.r1)));
  for (const showDeleted of [false, true]) {
    const rows = repliesOf(s.d(), s.handle, showDeleted);
    const follow = rows.find((r) => r.handle === s.r2)!;
    expect(follow.inReplyTo).toEqual({ value: s.r1, state: "retracted" });
  }
});

test("B-G11 (states): a value naming no boundary this slot ever held reads 'missing', value verbatim", () => {
  const s = scene();
  const forged = serializePositionId(pid("nobody", 7));
  // No builder mints this; write the mark op directly the way a hostile/foreign writer could.
  // Implementer: construct via addMark on the body slot with a path, same shape Task 2 emits,
  // value = forged — see Task 2's countLiveInReplyTo helper for the resolution two-liner.
  const d2 = mintRawInReplyTo(s.d(), s.handle, s.r2, forged, "mallory");
  const row = repliesOf(d2, s.handle).find((r) => r.handle === s.r2)!;
  expect(row.inReplyTo).toEqual({ value: forged, state: "missing" });
});

test("LWW: two live in-reply-to claims on one reply — pidCompare-max wins, never arrival order", () => {
  const s = scene();
  // second claim on r2 from a higher-sorting seat name; expect it to win regardless of order
  const d2 = mintRawInReplyTo(s.d(), s.handle, s.r2, s.r0, "zzz/late");
  const row = repliesOf(d2, s.handle).find((r) => r.handle === s.r2)!;
  expect(row.inReplyTo!.value).toBe(s.r0);
});
```
(`mintRawInReplyTo` is a test helper in this file: resolve the body slot, `addMark` over the
target reply's marker offset with the given agent's allocator, `apply` the txn. ~12 lines,
concrete equivalents already exist in `unplaced-writers.test.ts`.)

- [ ] **Step 2: Run to verify failure** — same vitest invocation; expected: `inReplyTo` undefined
  everywhere.

- [ ] **Step 3: Implement in `readReplies`**

Inside `readReplies` (which already receives the body `Doc` and walks every run including
tombstones): before the run loop, build two structures —

```ts
// (1) Every boundary this slot has EVER held, with liveness — the state classifier's ground
// truth. Same walk the loop below performs; captured here because classification must see
// dead boundaries even when showDeleted hides their rows.
const boundaries = new Map<string, { deleted: boolean }>();
{
  let openAuthor: AgentId | null = null;
  for (const r of body.store.runs()) {
    if (r.kind !== "marker") continue;
    if (opensNewReply(r, openAuthor)) {
      openAuthor = r.id.agent;
      boundaries.set(serializePositionId(r.id), { deleted: r.deleted === true });
    }
  }
}
// (2) Per-marker winning in-reply-to claim, BY NAME (ADR 024; offset reads go blind on
// tombstoned markers — the markerOffset:null lesson above).
const retired = retiredSet(body.markOps);
const referenceOf = (markerId: PositionId): string | null => {
  let win: MarkOp | null = null;
  for (const op of body.markOps) {
    if (op.action !== "add" || op.type !== IN_REPLY_TO_MARK || !isLiveClaim(op, retired)) continue;
    if (op.start.ref === "doc-start" || op.start.ref === "doc-end" || !pidEquals(op.start.ref, markerId)) continue;
    if (win === null || pidCompare(op.id, win.id) > 0) win = op;
  }
  return win !== null && typeof win.value === "string" ? win.value : null;
};
const classify = (value: string): InReplyTo => {
  const hit = boundaries.get(value);
  return hit === undefined
    ? { value, state: "missing" }
    : { value, state: hit.deleted ? "retracted" : "resolved" };
};
```
In `flush()`, add to the pushed row:
```ts
...(ref !== null ? { inReplyTo: classify(ref) } : {}),
```
where `const ref = referenceOf(current.markerId);` — spread-when-present, so a referenceless
reply's row object is **shape-identical to today's** (B-G1's second test now earns its keep).
`Reply` gains the optional field; `InReplyTo` is exported.

- [ ] **Step 4: Run new tests + B-G1 + full marginalia**

```bash
node_modules/.bin/vitest run packages/marginalia/src/reply-branches-reading.test.ts packages/marginalia/src/reply-branches-compat.test.ts
node_modules/.bin/vitest run packages/marginalia
```
Expected: all pass; count = baseline + Task 2 + 4. Also swap Task 2's `countLiveInReplyTo`
assertion for `Reply.inReplyTo` now that it exists.

- [ ] **Step 5: Commit**

```bash
git add packages/marginalia/src/comments.ts packages/marginalia/src/index.ts packages/marginalia/src/reply-branches-reading.test.ts packages/marginalia/src/reply-branches-write.test.ts
git commit -m "feat(marginalia): Reply.inReplyTo -- derived by name, three states, LWW by pidCompare"
```

---

### Task 4: `foldBranches` — the fold, membership, and the dangling arm

**Files:**
- Create: `packages/marginalia/src/branches.ts`
- Modify: `packages/marginalia/src/index.ts` (export the module's surface)
- Test: `packages/marginalia/src/branches.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface BranchTurn {
    readonly reply: Reply;
    readonly pointsAt: string | null;   // immediate target handle when it is NOT the root, else null
  }
  export interface Branch {
    readonly rootHandle: string;
    readonly root: Reply | null;        // null when the root's row is hidden (retracted, default view)
    readonly rootRetractedBy?: AgentId | undefined; // for the placeholder row when root === null
    readonly turns: readonly BranchTurn[];          // record order, root excluded
  }
  export const foldBranches = (thread: Thread): readonly Branch[];
  export const branchMembers = (thread: Thread, branch: Branch): readonly string[];
  ```
- Consumes: `Thread`, `Reply`, `InReplyTo` from `./comments.js`. **Nothing else** — this module
  never imports the store, placement, or `@zettel/model` beyond types (B-G5's fence).

- [ ] **Step 1: Write the failing tests** — reuse Task 3's `scene()` (extract it into
  `packages/marginalia/src/branches-fixture.ts`, exported for Task 5/7 reuse):

```ts
// packages/marginalia/src/branches.test.ts
import { test, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "./comments.js";
import { foldBranches, branchMembers } from "./branches.js";
import { scene, mintRawInReplyTo } from "./branches-fixture.js";
// scene(): { d, set, handle, j, a, r0, r1, r2, turn } — r0 root, r1→r0, r2→r1 (chain of three)

beforeAll(() => registerCommentIsland());
const thread = (d: Doc, handle: string, showDeleted = false) =>
  readThreads(d, { showDeleted }).find((t) => t.handle === handle)!;

test("B-G2: a chain of three folds to ONE branch — one level, pointer on the deep turn", () => {
  const s = scene();
  const [b] = foldBranches(thread(s.d(), s.handle));
  expect(foldBranches(thread(s.d(), s.handle)).length).toBe(1);
  expect(b!.rootHandle).toBe(s.r0);
  expect(b!.turns.map((t) => t.reply.handle)).toEqual([s.r1, s.r2]);   // record order
  expect(b!.turns[0]!.pointsAt).toBeNull();                            // immediate target IS the root
  expect(b!.turns[1]!.pointsAt).toBe(s.r1);                            // deep turn carries the pointer
});

test("B-G2: sibling branches stay separate; top-level referenceless turns each root their own", () => {
  const s = scene();
  const r3 = s.turn("julian", s.j, "second approach");                 // top-level, no reference
  const r4 = s.turn("advisor/claude", s.a, "answer to the second", r3);
  const branches = foldBranches(thread(s.d(), s.handle));
  expect(branches.map((b) => b.rootHandle)).toEqual([s.r0, r3]);
  expect(branches[1]!.turns.map((t) => t.reply.handle)).toEqual([r4]);
});

test("B-G2/B-G11: cycle, self-reference, and missing target each read TOP-LEVEL, never dropped, never re-parented", () => {
  const s = scene();
  const forged = mintRawInReplyTo(s.d(), s.handle, s.r0, s.r2, "mallory"); // r0→r2 closes a cycle
  const branches = foldBranches(thread(forged, s.handle));
  // every turn still appears exactly once across all branches (cardinality, not just presence)
  const all = branches.flatMap((b) => [b.rootHandle, ...b.turns.map((t) => t.reply.handle)]);
  expect(all.sort()).toEqual([s.r0, s.r1, s.r2].sort());
});

test("B-G11: retracted root — turns stay in the branch; default view gets the placeholder fields", () => {
  const s = scene();
  s.set(apply(s.d(), buildRetractReply(s.d(), "julian", s.j, s.handle, s.r0)));
  const branches = foldBranches(thread(s.d(), s.handle));           // default view: r0's row hidden
  const b = branches.find((x) => x.rootHandle === s.r0)!;
  expect(b.root).toBeNull();
  expect(b.rootRetractedBy).toBe("julian");
  expect(b.turns.map((t) => t.reply.handle)).toEqual([s.r1, s.r2]); // never re-parented
  const shown = foldBranches(thread(s.d(), s.handle, true));        // --show-deleted: real row back
  expect(shown.find((x) => x.rootHandle === s.r0)!.root).not.toBeNull();
});

test("membership: live turns only, root included; resolve empties it; reopen restores it", () => {
  const s = scene();
  let t = thread(s.d(), s.handle);
  let [b] = foldBranches(t);
  expect(branchMembers(t, b!).sort()).toEqual(["advisor/claude", "julian"]);
  s.set(apply(s.d(), buildRetractReply(s.d(), "advisor/claude", s.a, s.handle, s.r1)));
  t = thread(s.d(), s.handle);
  [b] = foldBranches(t);
  expect(branchMembers(t, b!)).toEqual(["julian"]);                 // Q3 ruling: retract withdraws
  s.set(apply(s.d(), buildResolve(s.d(), "julian", s.j, s.handle)));
  t = thread(s.d(), s.handle);
  expect(branchMembers(t, foldBranches(t)[0]!)).toEqual([]);        // B-G7 derivation half
});

test("B-G5 (fence): branches.ts imports only comments.js types — never the store or placement", () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "branches.ts"), "utf8");
  const imports = [...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  expect(imports.every((i) => i === "./comments.js" || i === "@zettel/model")).toBe(true);
  expect(src.includes("store.runs")).toBe(false);
  expect(src.includes("unplaced")).toBe(false);
});
```
(Imports of `apply`, `buildRetractReply`, `buildResolve`, `Doc` as in Task 3. The retracted-root
test needs `rootRetractedBy` — Task 3's `boundaries` map must also capture the dead marker's
retractor: extend it to `{ deleted, deletedBy }` from `r.livenessId?.agent`, and thread it to
`foldBranches` via a non-breaking optional `Thread` field
`readonly replyBoundaries?: ReadonlyMap<string, { deleted: boolean; deletedBy?: AgentId }>`,
spread-when-non-empty so B-G1 row shapes hold for referenceless records… **it is always
non-empty for any thread with replies** — so instead: always present, and B-G1's second test
changes to assert `inReplyTo` absence only. Decision recorded here so the implementer does not
re-derive it: `Thread.replyBoundaries` is ALWAYS present (a Map, possibly empty), it is a new
field on a TypeScript interface — the byte-identity gate B-G1 is about RENDERED READINGS, which
never print it.)

- [ ] **Step 2: Run to verify failure** — module doesn't exist.

- [ ] **Step 3: Implement `branches.ts`**

```ts
// packages/marginalia/src/branches.ts
// The branch fold (spec §3): a reading over Reply.inReplyTo, bounded by the thread, storage-
// blind by construction (B-G5: this module sees Thread rows and nothing else — the both-forms
// identity is inherited from readThreads, not re-earned here).
import type { AgentId } from "@zettel/model";
import type { Reply, Thread } from "./comments.js";

export interface BranchTurn { readonly reply: Reply; readonly pointsAt: string | null }
export interface Branch {
  readonly rootHandle: string;
  readonly root: Reply | null;
  readonly rootRetractedBy?: AgentId | undefined;
  readonly turns: readonly BranchTurn[];
}

// Root resolution with defensive termination (spec §3.3): a hop to a handle that is not a
// boundary this slot ever held, a revisit (cycle), or a self-reference stops the walk and the
// turn roots ITSELF — quarantine, never drop, never guess.
const rootOf = (start: Reply, byHandle: ReadonlyMap<string, Reply>, boundaries: Thread["replyBoundaries"]): string => {
  const seen = new Set<string>([start.handle]);
  let cur: Reply = start;
  while (cur.inReplyTo !== undefined) {
    const target = cur.inReplyTo.value;
    if (cur.inReplyTo.state === "missing" || seen.has(target)) return start.handle;
    seen.add(target);
    const next = byHandle.get(target);
    if (next === undefined) {
      // A boundary the slot held but whose row is hidden (retracted, default view): the chain
      // continues THROUGH it only if its own reference were readable — it is not on this Thread
      // view, so the retracted boundary is the branch's root (spec §4: grouped through the
      // retracted target; the placeholder row carries it).
      return boundaries?.has(target) ? target : start.handle;
    }
    cur = next;
  }
  return cur.handle;
};

export const foldBranches = (thread: Thread): readonly Branch[] => {
  const byHandle = new Map(thread.replies.map((r) => [r.handle, r]));
  const groups = new Map<string, Reply[]>();          // rootHandle -> member turns, record order
  const rootRows = new Map<string, Reply>();
  for (const r of thread.replies) {
    const root = rootOf(r, byHandle, thread.replyBoundaries);
    if (root === r.handle) { rootRows.set(root, r); groups.set(root, groups.get(root) ?? []); continue; }
    const g = groups.get(root) ?? [];
    g.push(r);
    groups.set(root, g);
  }
  const out: Branch[] = [];
  const emitted = new Set<string>();
  for (const r of thread.replies) {                    // record order over roots…
    const root = rootOf(r, byHandle, thread.replyBoundaries);
    if (emitted.has(root)) continue;
    emitted.add(root);
    const rootRow = rootRows.get(root) ?? null;
    const dead = thread.replyBoundaries?.get(root);
    out.push({
      rootHandle: root,
      root: rootRow,
      ...(rootRow === null && dead?.deletedBy !== undefined ? { rootRetractedBy: dead.deletedBy } : {}),
      turns: (groups.get(root) ?? []).map((reply) => ({
        reply,
        pointsAt: reply.inReplyTo !== undefined && reply.inReplyTo.value !== root ? reply.inReplyTo.value : null,
      })),
    });
  }
  return out;
};

// Membership (spec §3.4, Q3 ruling): seats that authored a LIVE turn in the branch, root
// included; EMPTY once the thread is resolved (§3.5 — a resolved branch has no standing
// addresses). Derived, stored nowhere.
export const branchMembers = (thread: Thread, branch: Branch): readonly string[] => {
  if (thread.resolved) return [];
  const seats = new Set<string>();
  if (branch.root !== null && !branch.root.deleted) seats.add(branch.root.author);
  for (const t of branch.turns) if (!t.reply.deleted) seats.add(t.reply.author);
  return [...seats].sort();
};
```
Plus Task 3's `boundaries` map extension (`deletedBy` from `r.livenessId?.agent`) surfaced as
`Thread.replyBoundaries`.

- [ ] **Step 4: Run new tests, B-G1, full marginalia; prove B-G2's cycle guard red** — comment
  out the `seen.has(target)` arm, the cycle test MUST hang-or-fail (it must FAIL, not hang: the
  `seen` set is also the loop bound — if removing it hangs, add a hop cap of
  `thread.replies.length` so the failure mode is a red assert, never a hung battery; the
  battery-that-hangs is a named house hazard). Restore.

- [ ] **Step 5: Commit**

```bash
git add packages/marginalia/src/branches.ts packages/marginalia/src/branches-fixture.ts packages/marginalia/src/branches.test.ts packages/marginalia/src/comments.ts packages/marginalia/src/index.ts
git commit -m "feat(marginalia): foldBranches -- one-level fold, dangling arm, derived membership"
```

---

### Task 5: Both-forms parity (B-G4)

**Files:**
- Test: `packages/marginalia/src/reply-branches-parity.test.ts`

**Interfaces:**
- Consumes: `foldBranches`, `branchMembers`, `readThreads`; the fixture idiom of
  `unplaced-threads.test.ts` (placed fixture minted with a `MARGINALIA` region marker +
  in-sequence island; unplaced fixture minted via an `island-file` op — copy that file's
  `placedFixture`/`unplacedFixture` builders verbatim, they are the storage-only-variable
  pattern this gate exists to reuse).

- [ ] **Step 1: Write the failing-or-green test (this gate may be born green — prove it CAN
  red in Step 3)**

```ts
// packages/marginalia/src/reply-branches-parity.test.ts
// B-G4 (spec §6): the identical conversation written into a PLACED and an UNPLACED thread reads
// back deep-equal branch rows. Storage is the ONLY variable — the probe's founding pattern.
// The conversation includes: root, two-turn branch (second turn carrying an INLINE MARK — the
// one-plain-reply gate is green against both known builder defects and does not count),
// a second branch, a retracted target, and a forged missing reference.
import { test, expect, beforeAll } from "vitest";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "./comments.js";
import { foldBranches, branchMembers } from "./branches.js";
// placedFixture()/unplacedFixture() copied from unplaced-threads.test.ts (same THREAD id, same
// prose); writeConversation(d: Doc): Doc appends the scripted turns via buildReply/buildReplyRich
// with identical agents, counters, text, spans, and replyTo values into BOTH.

beforeAll(() => registerCommentIsland());

const branchView = (d: Doc) => {
  const t = readThreads(d, { showDeleted: true })[0]!;
  return foldBranches(t).map((b) => ({
    root: b.rootHandle,
    retractedBy: b.rootRetractedBy ?? null,
    turns: b.turns.map((x) => ({ h: x.reply.handle, at: x.pointsAt, ref: x.reply.inReplyTo ?? null })),
    members: branchMembers(t, b),
  }));
};

test("B-G4: branch rows are deep-equal across storage forms", () => {
  expect(branchView(writeConversation(placedFixture())))
    .toEqual(branchView(writeConversation(unplacedFixture())));
});
```

- [ ] **Step 2: Run** — expected green (identity is inherited through `readThreads`).

- [ ] **Step 3: Prove the gate can red** — in a scratch copy, make `branchView` include a
  placement-sensitive field (e.g. thread `removedWithText`)… that stays equal too; the honest
  red-proof is upstream: temporarily make `readReplies`' boundary map skip the placed arm
  (guard the Task 3 pre-pass behind `doc.unplaced.has(...)`) — B-G4 MUST red. Restore from
  pristine. Record in the task report WHICH mutation redded it.

- [ ] **Step 4: Commit**

```bash
git add packages/marginalia/src/reply-branches-parity.test.ts
git commit -m "test(marginalia): B-G4 both-forms branch parity, storage the only variable"
```

---

### Task 6: CLI — `reply=` records the reference; `answer` defaults it; version + changelog

**Files:**
- Modify: `tools/collab-proto/src/client-core.ts` (`replyMarkdown` line 1170, `replyBlocks`
  line 1177 — trailing `replyTo?: string` param, threaded to `buildReplyRich`; lines re-derived
  2026-08-20 post-slice-two, shifted by `Client.birth` + the blessing comments)
- Modify: `tools/zettel-cli/src/index.ts` (`buildBeats` line 451 — new `replyTo: string | null`
  param; `cmdReply` line ~899; `cmdAnswer` line ~922)
- Modify: `tools/zettel-cli/src/help.ts` (reply + answer prose: one sentence each)
- Modify: `tools/zettel-cli/src/bootstrap.ts` (`block()` at line 42 — item 9, the branch
  grammar) and `AGENTS.md` (the block between the `zettel:agent-instructions` markers, lines
  7–33 — byte-identical, per the one-source rule in `bootstrap.ts:31`)
- Modify: `tools/zettel-cli/package.json` (version minor bump) + `tools/zettel-cli/CHANGELOG.md`
  (same commit)
- Test: `tools/zettel-cli/test/reply-branches.test.ts`

**Interfaces:**
- Consumes: Task 2's `buildReplyRich(..., replyTo?)`; `wakeContextFromFile` (index.ts:158,
  already derives `{ thread, reply }` from a wake's txn file); `requireHandle`'s
  `target.kind === "reply"` discrimination in `cmdReply`.
- Produces: CLI behaviour — `zettel reply <dir> reply=X <md>` records `in-reply-to=X` on
  EVERY beat; `zettel reply <dir> thread=T <md>` records nothing; `zettel answer <dir>
  <wake-file> <md>` defaults every beat's reference to the summoning turn
  (`wakeContextFromFile(...).reply`); `answer <dir> reply=X` uses X. Receipt suffix
  ` (in reply to reply=X)` when a reference was recorded.

- [ ] **Step 1: Write the failing tests** — follow the existing CLI test idiom (the suite runs
  the built CLI against temp record dirs; crib the harness from `find-replies.test.ts`, which
  exercises reply flows end-to-end):

```ts
// tools/zettel-cli/test/reply-branches.test.ts  (node --import tsx --test)
// Behavioural contract, asserted from the RECORD (txn JSON) and the reading — never from prose:
// 1. reply to reply=X mints an in-reply-to mark op, value X, one per beat, all beats same X.
// 2. reply to thread=T mints NO in-reply-to op (compat: a reply without reply= stays top-level).
// 3. answer <wake-file> defaults the reference to the summoning turn's handle (the wake txn's
//    first REPLY_FIRST marker id), every beat.
// 4. read --comments on the resulting record groups the branch (Task 7's rendering) — deferred
//    to Task 7's test; here assert the READING: readThreads row inReplyTo === X.
// 5. reply to reply=X where X is a forged handle refuses whole-write with the builder's message
//    and writes no txn file (count files before/after).
```
Write the five tests concretely in the harness idiom (each ~10 lines: init record, comment,
reply, then `JSON.parse` the newest txn file and/or `readThreads` the loaded doc). Test 3 uses
`watch --next --json`'s wake-file shape or constructs the wake path directly from the mention
txn's filename — `cmdAnswer` accepts the FILENAME under `<dir>/txns/`.

- [ ] **Step 2: Run to verify failure**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/reply-branches-spec/tools/zettel-cli
node --import tsx --test test/reply-branches.test.ts
```

- [ ] **Step 3: Implement**

`client-core.ts`:
```ts
replyMarkdown(handle, markdown, door, time?, seats: readonly string[] = [], replyTo?: string): TxnFile {
  const paras = parseMentions(parseMarkdownToParas(markdown), seats);
  return this.replyBlocks(handle, paras, door, time, replyTo);
}
replyBlocks(handle, blocks, door, time?, replyTo?: string): TxnFile {
  return this.commit((doc, alloc) => ({ txn: buildReplyRich(doc, this.agent, alloc, handle, blocks, replyTo), extra: null }), door, time).file;
}
```
`index.ts` `buildBeats`: add `replyTo: string | null` before `door`; pass to
`c.replyMarkdown(thread, beat, door, Date.now(), seats, replyTo ?? undefined)` — **every beat,
the same reference** (spec §7.4: beats are one answer in several turns, not a chain of
self-replies). `cmdReply`: `const replyTo = target.kind === "reply" ? unlabeledHandle(thread) : null;`
(**verify** `unlabeledHandle` strips the `reply=` label — it is imported at index.ts:42; if its
contract differs, derive the bare handle from `target` instead; the test is the oracle).
`cmdAnswer`: `const replyTo = byHandle?.kind === "reply" ? <bare handle> : wakeContext.reply;`.
Receipt: append `` (in reply to reply=${replyTo})`` when non-null. Help prose: reply gains
*"A reply= target now also records the reference: your turn joins that reply's branch."*;
answer gains *"Answering a wake attaches your turns to the summoning turn."*

- [ ] **Step 4: Run to verify pass, then the whole CLI suite**

```bash
node --import tsx --test test/reply-branches.test.ts
node --import tsx --test test/*.test.ts 2>&1 | tail -5   # count vs Task 1 baseline
```

- [ ] **Step 5: The instruction ships with the verb (plan-ruling amendment)** — add item 9 to
  BOTH sources of the agent-instructions block, byte-identical. **Edit `AGENTS.md` first, then
  copy its block into `block()` verbatim** (the order `bootstrap.ts:40`'s own comment
  prescribes; mind the backtick escaping in the template literal). The item, exactly:

```markdown
9. When your turn answers a specific reply, name it: pass that reply's `reply=` handle as the target — `answer` does this for you, every beat. A turn that raises a new point stays top-level; top-level is a deliberate act, not a default you fell into.
```

  In `block()` the same line reads with escaped backticks (`\`reply=\``, `\`answer\``). No new
  gate shapes: the existing template-equality gate (`test/bootstrap.test.ts`, "bootstrap does
  not rewrite the canonical instructions this repository carries") reds while the two copies
  disagree — run it once with ONLY AGENTS.md edited to see it red for the right reason, then
  add the `block()` half and see it green. The bootstrap staleness machinery (0.10.0)
  propagates the item to consumer repos; nothing to build here.

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/reply-branches-spec/tools/zettel-cli
node --import tsx --test test/bootstrap.test.ts    # red with AGENTS.md alone, green with both
```

- [ ] **Step 6: Version + changelog + commit (ONE commit — the ruling requires the CLI change,
  the instruction item, the bump, and the entry to land together; the novelty test says MINOR)**

Bump `tools/zettel-cli/package.json` minor (from whatever Task 1 recorded, e.g. 0.32.x → 0.33.0);
CHANGELOG entry:
```markdown
## 0.33.0
- `reply` (and `answer`) to a `reply=` handle now RECORDS the reference: the new turn carries an
  `in-reply-to` mark naming its target, and every beat of one invocation carries the same one.
  A `thread=` target records nothing, exactly as before; every existing reply remains top-level.
- `answer <wake-file>` defaults the reference to the summoning turn.
- Receipts say `(in reply to reply=…)` when a reference was recorded.
- The installed agent instructions gain item 9: name the reply your turn answers; top-level is
  a deliberate act. Consumer repos pick it up through the bootstrap staleness check.
```
```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/reply-branches-spec
git add tools/collab-proto/src/client-core.ts tools/zettel-cli/src/index.ts tools/zettel-cli/src/help.ts tools/zettel-cli/src/bootstrap.ts AGENTS.md tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md tools/zettel-cli/test/reply-branches.test.ts
git commit -m "feat(zettel-cli): reply= upgrades from courtesy to semantics; answer defaults in-reply-to; instructions teach the branch grammar (0.33.0)"
```

---

### Task 7: CLI reading — branch grouping in `read --comments`

**Files:**
- Modify: `tools/zettel-cli/src/reading.ts` (`renderThread` line 352)
- Test: `tools/zettel-cli/test/reply-branches-render.test.ts`

**Interfaces:**
- Consumes: `foldBranches`, `branchMembers` (imported from `@zettel/marginalia` beside the
  existing `Thread` import); Task 6's write path for fixtures.
- Produces: rendering — branch turns indent one extra level (4 spaces) under their root; a
  deep turn's line gains ` ↳ reply=<immediate-target>`; a `missing` reference renders
  ` ↩ unresolved: reply=<raw>` on the turn's own line at top level; a hidden retracted root
  renders the placeholder `[retracted by X]  reply=<root>` line with its turns under it.
  **Referenceless records render byte-identically (B-G1)** — the grouping path only engages
  when `foldBranches` returns a branch with turns or a reply carries `inReplyTo`.

**Spec deviation, named (do not silently widen):** spec §4's table says `--json` carries the
raw value + state. `read --comments` has NO `--json` today (index.ts:219 refuses the mix), and
this plan does not mint a new JSON reading surface inside a rendering task — the raw value
rides the text rendering verbatim (` ↳ reply=…` / ` ↩ unresolved: reply=…`), and the
machine-readable carrier remains `readThreads`/`Reply.inReplyTo` (Task 3) plus the wake JSON
(Task 8). Flagged for the review pass; if a comments JSON reading is wanted, it is its own
follow-up beside the "marks get a reading" roadmap row.

- [ ] **Step 1: Write the failing tests** — build a record via Task 6's CLI flows (or
  `Client`), assert on `renderThread(...)` output lines:

```ts
// tools/zettel-cli/test/reply-branches-render.test.ts — the assertions, concretely:
// 1. branch turn lines start with 8 spaces (top-level replies keep today's 4) — assert the
//    EXACT rendered block for the 3-turn chain fixture as one template literal.
// 2. the deep turn's line contains ` ↳ reply=${r1}`.
// 3. a referenceless record's renderThread output === the Task 1 frozen expectation (B-G1's
//    rendering arm re-asserted HERE, from the CLI side).
// 4. missing reference: line contains ` ↩ unresolved: reply=${forged}` and the turn is NOT
//    indented under any branch (cardinality: count indented lines).
// 5. retracted root (default view): output contains `[retracted by julian]` placeholder line
//    with the branch turns indented beneath it.
```

- [ ] **Step 2: Run to verify failure.**

- [ ] **Step 3: Implement** — in `renderThread`, replace the flat `thread.replies.map(...)`
  with a fold over `foldBranches(thread)`: roots (and top-level turns) render exactly as today;
  each branch's `turns` render with `    ` prepended to every line of the existing reply
  rendering (reuse the existing per-reply lambda verbatim — extract it to a local
  `renderReply(reply): string` first so there is ONE reply renderer, not two). Placeholder row
  for `root === null`:
  `    [retracted by ${branch.rootRetractedBy ?? "?"}]  reply=${branch.rootHandle}`.

- [ ] **Step 4: Run new tests + full CLI suite + marginalia B-G1** (three commands, counts).

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/reading.ts tools/zettel-cli/test/reply-branches-render.test.ts
git commit -m "feat(zettel-cli): read --comments groups branches -- one level, pointers, dangling arm"
```
(Amend the 0.33.0 CHANGELOG entry in this commit with one rendering bullet — same version, the
entry grows until the version ships.)

---

### Task 8: Butler — branch routing, the differential gate, and the wake's turn handle

**Files:**
- Modify: `tools/butler/src/server.ts` (`createRecord` — the routing state beside
  `threadSubscribers` at line 583; `offerTxn` at line 635; `pointerFor` at line 607)
- Test: `tools/butler/test/branch-routing.test.ts`

**Interfaces:**
- Consumes: txn envelope shapes — `Splice.deleteIds`/`reviveIds`/`insert.content`
  (`packages/model/src/ops.ts:13`), `MarkChange.markOp` (`type`, `value`), `IslandChange.change`
  (`{ kind: "setResolved", id, value }` — `packages/island-comment/src/index.ts:149`);
  `mentionedSeats` (already imported); for the TEST only: `Client`, `readThreads`,
  `foldBranches`, `branchMembers` from the workspace (the butler's OWN code imports none of
  them — it stays envelope-only).
- Produces: per-record routing state and the audience rule (spec §7.2):
  ```ts
  interface TurnInfo { readonly author: string; readonly parent: string | null; live: boolean }
  // per thread: turns: Map<replyKey, TurnInfo>; resolved: { value: boolean; opId: PositionId } | null
  ```
  `mention` frames gain `via: "mention" | "branch" | "thread"`; `pointer` gains
  `turn: string | null` (the summoning turn's serialized first-block marker id) and
  `threadHandle: string | null`.

**How the butler sees each fact from the envelope alone (no doc is ever materialized —
the watcher's founding rule):**
- **A new turn:** an op with `path[0].islandId === thread`, `insert.content` containing a
  marker run — the FIRST marker in that content is the turn's boundary (`markerType "reply"`
  from `buildReplyRich`; every builder mints one reply per txn).
- **Its parent:** a `mark` op in the SAME txn with `markOp.type === "in-reply-to"` under the
  same path — bound by **txn locality** (one reply per txn is every builder's shape; hostile
  multi-reply txns route best-effort, and the differential gate holds the folds equal on
  builder-shaped traffic, which is all traffic our tools mint).
- **Liveness (Q3 — live turns only):** a `splice` under the thread path whose `deleteIds`
  contain a known turn's marker id marks it dead; `reviveIds` naming it marks it live again.
- **Resolved:** an `island` op whose `change.kind === "setResolved"` — LWW by `pidCompare` on
  `change.id`, the same rule the reading uses (spec §7.2).
- **Startup:** the existing txn replay loop (server.ts:653) already parses every file — fold
  the same per-txn update there, so membership is record-derived and survives restart
  (row 49's lesson: the record, not the stream, answers standing questions).

The audience rule in `offerTxn`, replacing the current `recipients` block — spec §7.2 verbatim:

```ts
const directMentions = mentionedSeats(txn);
const recipients = new Map<string, "mention" | "branch" | "thread">();
for (const to of directMentions) recipients.set(to, "mention");
const turn = turnOf(txn);                 // { thread, reply, parent } | null — the envelope fold
if (turn !== null && !isResolved(turn.thread)) {
  if (turn.parent !== null) {
    for (const seat of membersOf(turn.thread, rootOf(turn.thread, turn.reply)))
      if (!recipients.has(seat)) recipients.set(seat, "branch");
  } else {
    // Pin B, ruled: a REFERENCELESS turn keeps today's thread-wide routing (B-G10);
    // a REFERENCED turn does NOT reach mention-granted subscribers who never spoke —
    // the chosen silencing, stated in spec §7.2 and gated by B-G6's fixture arm.
    for (const seat of threadSubscribers.get(turn.thread) ?? [])
      if (!recipients.has(seat)) recipients.set(seat, "thread");
  }
}
recipients.delete(mintingSeat ?? "");     // the self-skip — the one rule against a runaway
```
`pointerFor` gains `turn`/`threadHandle` from `turnOf(txn)`; the published frame carries
`via: recipients.get(to)`.

- [ ] **Step 1: Write the failing tests** — `tools/butler/test/branch-routing.test.ts`
  (node `--test`; crib the record-dir + `createRecord` harness from `butler.test.ts`). The
  scenes, each asserted on the frames a subscribed test client receives (frames minted — never
  "responded"):

```ts
// B-G6 (DIFFERENTIAL, Pin A): build the fixture record with Client (julian roots the thread and
// mentions cc/codex; cc/codex answers with replyTo=root; nik replies into the branch; a second
// referenceless turn; a retracted branch turn). EXPECTED audience for each txn = computed by
// running readThreads + foldBranches + branchMembers over the record AS OF that txn (replay the
// txn files into a doc, fold, take members of the turn's branch minus minter, plus mentions,
// plus thread-subscribers for referenceless turns). ACTUAL = the `mention` frames the butler
// published for that file. Assert equal — the expected side is the marginalia derivation run
// in-test, NEVER a hand-written list (a hand-written list is the third implementation Pin A bans).
//
// B-G6 fixture arm (Pin B): seat "watcher/never-spoke" is mention-granted early and never
// writes. Assert: NOT in the frames for any referenced turn; IS in the frames for the later
// referenceless turn.  (B-G10 rides the same fixture's referenceless arm.)
//
// B-G7: after julian resolves the thread, a branch turn's frames name mentionedSeats only;
// after reopen, membership frames return.
//
// B-G8: an agent-minted branch turn's membership frames carry mintingSeat=<agent> and
// via="branch" — the shape the existing client policy suppresses (watch/index.ts:382,
// clients.ts noteWakeDelivered isMintableSeat arm; both code paths untouched by this slice,
// their own gates standing). Assert frame shape here, not client behaviour.
//
// B-G9 (butler half): every frame's pointer carries turn=<summoning reply marker id> and
// threadHandle=<thread>; for the branch scene they name the actual turn that woke.
```
Write these concretely; the differential helper (`expectedAudience(dirSoFar, newFile)`) is
~25 lines and lives in the test file.

- [ ] **Step 2: Run to verify failure**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/reply-branches-spec/tools/butler
node --test test/branch-routing.test.ts
```

- [ ] **Step 3: Implement** per the envelope-fold table above (state maps beside
  `threadSubscribers`; `turnOf`/`rootOf`/`membersOf`/`isResolved` as module-local helpers in
  `server.ts` with the same defensive-parse posture as `threadKeysOf` — anything unreadable
  contributes nothing and never throws).

- [ ] **Step 4: Verify green; prove B-G6 red at gate granularity** — two mutations, each
  restored from pristine: (a) make `membersOf` include retracted-turn authors (delete the
  `deleteIds` handling) — the differential MUST red on the retracted-turn scene; (b) make
  referenced turns ALSO route to thread subscribers — the Pin B arm MUST red. Then full butler
  suite: `node --test test/*.test.ts` (count vs baseline).

- [ ] **Step 5: Commit**

```bash
git add tools/butler/src/server.ts tools/butler/test/branch-routing.test.ts
git commit -m "feat(butler): branch-derived wake routing -- differential-gated audience, turn handle on the pointer"
```

---

### Task 9: Pane — one grouping level, speaking into a branch, dangling glyph

**Files:**
- Modify: `tools/newsprint/web/pane-view.tsx` (the reply list — grouping + per-turn Reply
  affordance + dangling glyph)
- Modify: `tools/newsprint/web/main.ts` (`writer.replyBlocks(handle, blocks)` call site at
  line 1254 — thread the composer's target through; composer target state beside
  `activeHandle`)
- Test: `tools/newsprint/web/reply-branches-pane.test.ts`

**Interfaces:**
- Consumes: `foldBranches` from `@zettel/marginalia`; Task 6's
  `replyBlocks(handle, blocks, door, time?, replyTo?)`.
- Produces: DOM contract (assert THESE, they are the gate):
  - a branch's turns render inside `div.branch[data-branch-root="<rootHandle>"]`, exactly one
    nesting level ever (`.branch .branch` matches nothing — assert with `querySelectorAll`
    COUNT, the cardinality lesson: `querySelector` prefers the fresh node and lies);
  - a deep turn carries `data-points-at="<handle>"` and a pointer control whose click scrolls
    to that turn (`scrollIntoView` on the row with `data-reply=<handle>` — the attribute
    pane-view already stamps, line 170);
  - each turn row gains a "Reply" control; clicking it sets the composer's target and the send
    path passes `replyTo=<that turn's handle>`; the thread-bottom composer sends with
    `replyTo=undefined` (top-level, unchanged);
  - a `missing` reference renders `span.dangling[title="<raw handle>"]`, and the turn sits at
    top level;
  - a hidden retracted root renders `div.branch > .retracted-root` naming the retractor.
- **Fixture rule:** every DOM test builds TWO sibling threads in one host (the multi-sibling
  lesson — single-container fixtures mask fast-path bugs) and asserts node COUNTS.

- [ ] **Step 1: Write the failing tests** in the pane test idiom (vitest + jsdom; crib the
  mount/render harness from `attention-panel.test.ts` and the `Client`-built records from
  `agent-work.test.ts`). One test per DOM contract bullet above, plus: "referenceless thread
  renders zero `.branch` containers and zero new controls beyond the Reply affordance" —
  the pane's own compat arm.

- [ ] **Step 2: Run to verify failure**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/reply-branches-spec/tools/newsprint
ZETTEL_NO_BROWSER=1 node_modules/.bin/vitest run web/reply-branches-pane.test.ts
```

- [ ] **Step 3: Implement** — grouping in the component that maps `view.thread.replies`
  (pane-view.tsx line ~145): fold once per render via `foldBranches(view.thread)`, emit root
  rows as today and turns inside the `.branch` container reusing the SAME reply-row component
  (one renderer, never a branch-flavoured copy). Composer target: a
  `replyTarget: string | null` beside main.ts's `activeHandle`, set by the per-turn control,
  cleared on send/close; send path becomes
  `writer.replyBlocks(handle, blocks, replyTarget ?? undefined)` — **verify the writer wrapper's
  actual arity at main.ts:1254 before editing; if `writer` is a facade over `Client`, thread the
  param through the facade, absence-unconstructible (no `?? ""`), per house law.**

- [ ] **Step 4: Run pane tests + full newsprint suite** (counts vs baseline; row 70's known
  reds are not yours).

- [ ] **Step 5: Commit**

```bash
git add tools/newsprint/web/pane-view.tsx tools/newsprint/web/main.ts tools/newsprint/web/reply-branches-pane.test.ts
git commit -m "feat(newsprint): branch grouping in the pane -- one level, per-turn reply, dangling glyph"
```

---

### Task 10: The per-branch working indicator replaces the WORKING NOW card

**Files:**
- Modify: `tools/butler/src/server.ts` (`handlePostWorking` line 779 — accept optional
  `branch`)
- Modify: `tools/zettel-cli/src/interaction-state.ts` (`markWorking` body gains
  `branch?: string`) and its call sites (grep `markWorking(` — pass the branch root when the
  turn being answered carries one: `answer`'s `replyTo` from Task 6 IS the branch address;
  resolve it to the root via the reading the CLI already loads)
- Modify: `tools/newsprint/web/main.ts` (`WorkingClaim` line 1076 gains
  `branch: string | null`), `tools/newsprint/web/agent-work.ts` (`AgentWorkClaim` +
  `deriveAgentWork` — branch-aware), `tools/newsprint/web/pane-view.tsx` (spinner on the root
  row; the header card retires)
- Test: extend `tools/butler/test/branch-routing.test.ts` (claim roundtrip),
  `tools/newsprint/web/agent-work.test.ts` (derivation), `reply-branches-pane.test.ts` (DOM)

**Interfaces:**
- Produces: `POST /working` body `{ seat, thread, file, branch? }` (ephemeral, zero record
  bytes); `WorkingClaim.branch: string | null`; pane renders `span.working-spinner` on the row
  whose `data-reply === claim.branch`, or on the thread header line when `branch` is null
  (older CLI — compat); `PaneThreadActions` stops rendering the working card (the
  `deriveAgentWork` "working" state loses its card rendering, keeps its data for the spinner).

- [ ] **Step 1: Failing tests** — butler: POST with `branch`, assert `/working` broadcast
  carries it verbatim and a claim WITHOUT branch still roundtrips (compat). agent-work: a claim
  with `branch` yields a view naming that root (*"a seat has the next move in a branch, not in
  a thread"* — the ruling's wording is the title's). pane: spinner node count is 1, on the
  right row, and `PaneThreadActions`'s card markup is GONE for working state (assert absence —
  the card retiring is the feature; an assertion of absence is what keeps it retired).

- [ ] **Step 2: Run to verify failure** (three suites, three commands as above).

- [ ] **Step 3: Implement** — butler: read `body.branch` string-or-absent, store on the claim,
  include in `broadcastWorking()`'s payload. CLI: optional field, spread-when-present. Pane:
  spinner placement by `data-reply` lookup; header card removal in the same commit as its
  replacement (never a frame where both or neither render).

- [ ] **Step 4: Run all three suites green (counts).**

- [ ] **Step 5: Commit**

```bash
git add tools/butler/src/server.ts tools/butler/test/branch-routing.test.ts tools/zettel-cli/src/interaction-state.ts tools/newsprint/web/main.ts tools/newsprint/web/agent-work.ts tools/newsprint/web/pane-view.tsx tools/newsprint/web/agent-work.test.ts tools/newsprint/web/reply-branches-pane.test.ts
git commit -m "feat: per-branch working indicator -- spinner on the branch root, WORKING NOW card retired"
```

---

### Task 11: Whole-branch verification pass

**Files:** none created — this task is measurement.

- [ ] **Step 1: Every suite, counted against Task 1's baselines**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/reply-branches-spec
node_modules/.bin/vitest run packages 2>&1 | tail -3
cd tools/zettel-cli; node --import tsx --test test/*.test.ts 2>&1 | tail -5; cd ../..
cd tools/butler; node --test test/*.test.ts 2>&1 | tail -5; cd ../..
cd tools/newsprint; ZETTEL_NO_BROWSER=1 node_modules/.bin/vitest run 2>&1 | tail -3; cd ../..
node scripts/typecheck-all.mjs 2>&1 | tail -8
```
Every count ≥ baseline + this plan's additions; typecheck debt unchanged from the Task 1
recording (new errors are yours; old ones are not, and neither may hide the other).

- [ ] **Step 2: Gate-liveness sweep at gate granularity** (the fix-rounds lesson: neighbours
  absorb failures) — re-run the four named mutations from Tasks 2/4/5/8 (BLOCK_MARK_TYPES,
  cycle guard, placed-arm skip, membersOf-liveness) and confirm each reds ITS gate, from a
  pristine tree each time (`git stash` the mutation away, never hand-revert).

- [ ] **Step 3: Whole-branch review pass** — read the branch as ONE diff
  (`git diff main...cc/reply-branches-spec`), checking compositions the per-task reviews could
  not see: the reply renderer extracted in Task 7 vs the pane's in Task 9 (two surfaces, one
  `foldBranches`); the `replyTo` threading end-to-end (builder → client → beats → cmd →
  receipt); B-G1 still byte-green LAST (run it again after everything).

- [ ] **Step 4: File the comments-JSON board row (plan-ruling rider — BEFORE any merge)** —
  append a row to `docs/task-board.md` (next free number; committed as its own docs commit):

  > **A comments reading for machines — `read --comments --json`.** Filed from the
  > reply-branches plan ruling (2026-08-19): spec §4 promised the dangling raw value + state
  > word in `--json`; no comments JSON surface exists (`index.ts:219` refuses the mix), so the
  > `↩ unresolved: reply=…` TEXT line is currently the only agent-readable surface for the
  > dangling distinction — load-bearing for machines, gated by the reply-branches rendering
  > gate. This row is that surface's honest home: one JSON shape for threads/replies
  > (`Thread`/`Reply`/`InReplyTo` as `readThreads` already returns them), designed beside the
  > "marks get a reading, then a verb" roadmap row, MINOR bump when it lands.

- [ ] **Step 5: Report** — completion report on the roadmap record's branches row thread via
  `zettel` under this session's seat (append-only; record files in their own `records:`
  commit), naming: gates with counts, the two pins' gates by name, the instruction item
  (Task 6 step 5) and its template-equality gate, the filed board row (step 4), and the
  sequencing fact that merge order vs structured-writes slice two is Julian's open call.
  **Nothing merges to main and nothing is pushed without Julian's word.**

---

## Baselines (measured)

Measured 2026-08-20 in `.worktrees/reply-branches-spec` (branch `cc/reply-branches-spec`,
HEAD `62738e91`), after additively mirroring the primary's `node_modules` (top-level symlink
plus per-package `node_modules` trees rsync'd with relative symlinks intact; every `@zettel/*`
entry under a tested package verified with `realpath` to resolve inside the worktree, not the
primary — third-party deps like `preact`/`fast-check` correctly resolve through the shared
top-level symlink into the primary's pnpm store, which is expected and outside the `@zettel/*`
constraint).

- `node_modules/.bin/vitest run packages/marginalia` (repo root):
  **21 test files, 165 tests, all passed.**
- `tools/zettel-cli`: `node --import tsx --test test/*.test.ts` (121 test files):
  **1065 tests, 1065 pass, 0 fail.** Duration ~225.5s.
- `tools/butler`: `node --test test/*.test.ts`:
  **171 tests, 171 pass, 0 fail.** Duration ~18.7s.
- `tools/newsprint`: the brief's `cd tools/newsprint; node_modules/.bin/vitest run` does not
  work as written — `tools/newsprint` has no local `node_modules/.bin/vitest` (true in the
  primary too, not a mirroring gap) and no local vitest config; the repo's *single* root
  `vitest.config.ts` already covers `tools/newsprint/web/**/*.test.ts` alongside
  `packages/*/src/**/*.test.ts` and `scripts/**/*.test.ts`. Ran instead from repo root:
  `ZETTEL_NO_BROWSER=1 node_modules/.bin/vitest run tools/newsprint` →
  **100 test files, 982 tests, all passed** (matches `find tools/newsprint/web -name
  "*.test.ts" | wc -l` = 100 exactly, confirming the path filter actually scoped the run).
  No reds observed at this (default, unparallelized-by-us) worker count; known pre-existing
  reds at high worker counts (board row 70) were not provoked and were not chased — recording
  presence, not fixing.
- `node scripts/typecheck-all.mjs` (repo root):
  **16 pre-existing errors, all in `tools/collab-proto` (src+test)** — `root (packages/* +
  tools/newsprint)`: 0 errors; `zettel-cli`: 0 errors; `collab-proto (src+test)`: 16 errors
  (implicit-`any` params in `append-vocabulary.test.ts`, an optional/required string mismatch
  in `id-allocation-reload.test.ts`, an `unknown` alloc-parameter mismatch in
  `reply-blocktype-roundtrip.test.ts`, and five missing-`kind` `ReplyBlock` literals in
  `reply-render.test.ts`); `collab-proto (web)`: 0 errors. TOTAL: 16 errors. Pre-existing debt,
  per the brief — not fixed or hidden here.

## Self-review notes (writing-time)

- Spec coverage: §2→T2, §3→T3+T4, §4→T3/T4/T7/T9, §5→law in T2 (no other writers touched),
  §6→T5, §7.2/Pin B→T8, §7.3/§7.4→T6+T8, §7.5→T8 (frame shape; client policy untouched by
  design), §7.6→T8's assertion vocabulary, §8→T9+T10, §9→each B-G named at its task, §10 out
  of scope: nothing here touches storage, depth>1, cross-thread, mention semantics, branch
  resolve, re-pointing, or --unanswered.
- Known deviation, named: spec §4's `--json` column → Task 7's deviation note (no
  `read --comments --json` exists to extend; flagged rather than smuggled).
- Type consistency: `IN_REPLY_TO_MARK`/`InReplyTo`/`foldBranches`/`branchMembers`/
  `Branch`/`BranchTurn`/`replyTo` names are used identically in Tasks 2–10.
