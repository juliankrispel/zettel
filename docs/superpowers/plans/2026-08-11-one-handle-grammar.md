# One Handle Grammar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Any handle the CLI prints can be pasted into any verb that takes that grain and works; any verb that does not take that grain refuses by naming what it got, what it takes, and the verb that takes what you have — and `find` returns the handle for the thing it displays.

**Architecture:** One resolver replaces three paths. `src/handles.ts` reads a raw argument once and returns *what it is* (`block` | `thread` | `reply`), and `requireHandle` is the only route from user input to a position — so `parsePositionId`'s private vocabulary can no longer reach a user. Each verb declares which grains its slot accepts; where a verb can act on two grains, **the handle's grain governs** and never widens. `find` stops collapsing a thread's matches to one row.

**Tech Stack:** TypeScript run through `tsx`; Node's native test runner (`node --import tsx --test`); no new dependencies; no `packages/**` changes.

**Spec:** `docs/superpowers/specs/2026-08-11-one-handle-grammar-design.md` (status: accepted). **Finding:** `docs/cli-reply-handle-grammar-finding.md` (the verbatim reproduction is this plan's red baseline). Read both before Task 1 — this plan implements them and does not restate their reasoning.

**Board:** row 37, claimed `cc/one-handle-grammar` (`83f7fb4` on `main`).

## Global Constraints

- **Scope is `tools/zettel-cli` only.** No `packages/**` changes, no record-format change, no migration. If a task appears to need one, stop and report rather than widening.
- **The law: the handle's grain governs.** A reply handle in `retract`'s slot retracts *that reply* — never a silent widening to the thread. Where only one grain is meaningful, accepting the other is a **courtesy** that is **announced in the success line**, the way `reply` already does (`replied to <thread> via reply=<handle>`). A silent grain change is the defect this slice exists to forbid.
- **No refusal may contain `parsePositionId`.** This is a named failure, asserted on, not an aesthetic preference.
- **The two-positional `retract <dir> <thread> <reply>` keeps its behaviour byte for byte.** It is what `help.ts` documents and what any existing script uses. The one-positional reply form is *new capability* — today that invocation is an error — not a change to an existing answer.
- **Tests run with `node --import tsx --test`, never vitest.** `vitest run tools/zettel-cli` collects ZERO files and exits 0 — a green that means nothing. Every verification step below names an exact command; run that one and read the count it prints.
- **Red-first, then mutation, for every gate.** Run each new test before the fix and watch it fail; then, once green, delete the specific line the gate claims to guard and watch it fail again. A gate that passes both ways guards nothing.
- **Assert on record state, not exit codes.** A `retract` test that only asserts exit 0 passes on the silent widening the law forbids. Read the record back.
- **Commit code and record files separately.** Never `git add -A` / `git add .` — stage paths explicitly. `*.zettel/txns/*.json` files may appear at any moment from other live seats.
- **Never push to any remote.** Merging to local `main` is normal slice work; pushing is Julian's call alone.
- **Worktree:** `.worktrees/one-handle-grammar`, branch `claude/one-handle-grammar`, already created from `main` at `83f7fb4`. All paths below are relative to `tools/zettel-cli/` inside that worktree unless stated otherwise.

## Flagged for Julian — not silently decided

**`FindResult`'s `thread` arm loses its only producer.** Today `find` searches block text and reply text. After Task 5 every conversation match is emitted as a `reply` row, so nothing constructs `kind: "thread"` any more. The spec says to *add* the `reply` arm rather than repurpose the `thread` arm, which this plan follows — but the consequence is a union arm with no producer.

**Ruled by Julian, 2026-08-11 — keep it.** Add-don't-repurpose holds *even when the arm loses its last producer*: a consumer switching on `kind` today keeps working, and an arm that produces nothing is a far smaller sin than an arm that changed meaning. Deletion happens later, announced, as its own tiny act, and scheduling it is Julian's.

**The one obligation that lands in this slice:** wherever `find --json`'s shape is documented, the `thread` arm is marked **historical** — so a new consumer does not build against a value that never arrives. That is Task 5 Step 3 (the type's own comment) and Task 7 Step 3 (`find`'s help prose). An undocumented dead arm is a trap for the next reader; a documented one is a dated fact.

---

## File structure

| File | Responsibility |
|---|---|
| `src/handles.ts` (create) | The one resolver. `resolveHandle` says what a raw argument *is*; `requireHandle` is the only path from user input to a position, and owns the refusal wording. |
| `src/reading.ts` (modify) | `resolveThread` and `threadHandleExists` are absorbed by `handles.ts` and deleted. `unlabeledHandle`, `blockReading`, `blockHandleExists` stay — `handles.ts` is built from them. |
| `src/index.ts` (modify) | Every handle-taking verb routes through `requireHandle`. `requireThreadHandle` deleted; `blockAsThreadError` / `threadAsBlockError` generalize into the resolver's refusal. `react` gains a three-argument form. |
| `src/find.ts` (modify) | `.filter()` not `.find()`: one row per matching reply, carrying `reply=<handle>` and `kind: "reply"`. |
| `src/help.ts` (modify) | The promise at `:353` becomes a description of a rule the code now keeps. `find`'s prose names the reply grain. |
| `src/bootstrap.ts` (modify) | One line in the generated AGENTS.md block: handles are copy-paste, everywhere, always. |
| `test/handles.test.ts` (create) | Unit gates on the resolver: what each grain resolves to, what each refusal says, and that the two absorbed resolvers are gone. |
| `test/retract-grain.test.ts` (create) | The law, asserted on record state: a reply handle retracts that reply, the thread stays live, siblings untouched. |
| `test/resolve-react-grain.test.ts` (create) | `resolve`'s announced courtesy and `react`'s three- and four-argument forms. |
| `test/handle-grammar.test.ts` (create) | The slice's named gate: every handle form *as printed* × every handle-taking slot, enumerated from the same `VERBS` source the dispatcher uses. |
| `test/find-replies.test.ts` (create) | One row per matching beat, carrying that beat's handle. |
| `docs/superpowers/specs/2026-08-11-one-handle-grammar-design.md`, `docs/task-board.md` (modify, repo root) | Follow-ups and the board row's Landed cell. |

---

### Task 1: The worktree can run the suite, and the resolver exists

The resolver is pure and testable on its own, so it lands before any verb moves. Its first step is the dependency check, because **a green from the primary checkout's packages is not a green for this branch.**

**Files:**
- Create: `src/handles.ts`, `test/handles.test.ts`
- Read first: `src/reading.ts:131-141` (`unlabeledHandle`, `blockReading`, `blockHandleExists`), `src/reading.ts:210-228` (`resolveThread`, `threadHandleExists`), `src/index.ts:70-95` (the two error idioms and the two require-doors)

**Interfaces:**
- Consumes: `Doc` from `@zettel/model`, `Thread` from `@zettel/marginalia`, `BlockReading` from `./reading.ts`.
- Produces: `HandleKind`, `Resolved`, `resolveHandle`, `requireHandle` — every later task calls these exact names.

- [ ] **Step 1: Make the worktree's dependencies resolve, and prove where they resolve to**

The worktree has no `node_modules` at all. Mirror the primary's tree additively — do **not** run `pnpm install` from a worktree.

Run, from the worktree root (`.worktrees/one-handle-grammar`):

```bash
PRIMARY=/Users/juliankrispel/projects/zettel
cp -R "$PRIMARY/node_modules" ./node_modules
for p in tools/zettel-cli tools/collab-proto packages/*; do
  [ -d "$PRIMARY/$p/node_modules" ] && cp -R "$PRIMARY/$p/node_modules" "$p/node_modules"
done
```

Then **prove where things actually resolve** — that is the point of the step, not the copy:

```bash
node -e "console.log(require('fs').realpathSync('node_modules/tsx'))"
node -e "console.log(require('fs').realpathSync('node_modules/@zettel/marginalia'))"
node -e "console.log(require('fs').realpathSync('node_modules/@zettel/model'))"
```

Expected: all three paths begin with `/Users/juliankrispel/projects/zettel/.worktrees/one-handle-grammar/`.

**If any `@zettel/*` path realpaths into the primary checkout (`/Users/juliankrispel/projects/zettel/packages/...`), STOP and report it before writing a line of code.** `cp -R` follows the primary's symlinks, so this is a live possibility, not a formality: the tests would be exercising `main`'s sources while claiming to test this branch, and every green in this plan would be meaningless. The fix is to repoint those specific links at the worktree's own `packages/`, then re-run the three commands.

- [ ] **Step 2: Take the baseline — the suite is green before you touch it**

```bash
cd tools/zettel-cli && npm test 2>&1 | tail -5
```

Record the pass/fail counts in the commit message of Step 8. A suite that is already red somewhere must be known now, not discovered later and blamed on this slice. (`test/reply-mentions.test.ts` is a known wall-clock flake — `docs/cli-roster-flake-finding.md`. If it flakes, note it; it is not this slice's to fix.)

- [ ] **Step 3: Write the failing test**

Create `test/handles.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";
import { readDir } from "../src/doc-io.ts";
import { resolveHandle, requireHandle } from "../src/handles.ts";

// THE RESOLVER'S OWN GATE. What is on trial here is the ANSWER TO "what is this string",
// separately from any verb — because the defect this slice fixes was three verbs each
// answering that question differently, and a resolver that is only tested through verbs
// can drift back into three answers without any test noticing.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-handles-"));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };

const zettel = (args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

const DIR = join(ROOT, "r.zettel");
zettel(["init", DIR]);
zettel(["append", DIR, "The argument begins here."]);
const BLOCK = /^(\d+\.[A-Za-z0-9_-]+)/m.exec(zettel(["read", DIR, "--handles"]))![1]!;
zettel(["comment", DIR, BLOCK, "Is this the strongest form?"]);
const THREAD = /thread=(\S+)/.exec(zettel(["read", DIR, "--comments"]))![1]!;
zettel(["reply", DIR, THREAD, "Beat one: zebras.\n---\nBeat two: narwhals."]);
const REPLIES = [...zettel(["read", DIR, "--thread", THREAD]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!);
const REPLY = REPLIES.at(-1)!;

const doc = () => { const { baseJson, txns } = readDir(DIR); return loadDoc(baseJson, txns); };

test("resolveHandle names the grain of a block handle", () => {
  const found = resolveHandle(doc(), BLOCK);
  assert.equal(found?.kind, "block");
  assert.equal(found?.handle, BLOCK);
});

test("resolveHandle names the grain of a thread handle, labelled or bare", () => {
  assert.equal(resolveHandle(doc(), THREAD)?.kind, "thread");
  assert.equal(resolveHandle(doc(), `thread=${THREAD}`)?.kind, "thread");
  assert.equal(resolveHandle(doc(), `thread=${THREAD}`)?.handle, THREAD, "the label is stripped, never load-bearing");
});

test("resolveHandle names the grain of a reply handle, and carries its owning thread", () => {
  const found = resolveHandle(doc(), `reply=${REPLY}`);
  assert.equal(found?.kind, "reply");
  assert.equal(found?.handle, REPLY);
  assert.equal(found?.kind === "reply" ? found.thread.handle : null, THREAD);
});

test("resolveHandle returns null for a string that names nothing", () => {
  assert.equal(resolveHandle(doc(), "999.bm9ib2R5"), null);
});

test("requireHandle refuses a grain the door does not take, naming both grains and the door that works", () => {
  const err = assert.throws(() =>
    requireHandle(doc(), DIR, `reply=${REPLY}`, { accept: ["block"], door: "comment" })) as Error;
  assert.match(err.message, /reply/i, "says what it got");
  assert.match(err.message, /block/i, "says what the slot takes");
  assert.match(err.message, /read .*--handles/, "names where the grain it takes is printed");
  assert.doesNotMatch(err.message, /parsePositionId/, "the position parser's vocabulary must never reach a user");
});

test("requireHandle returns the resolution unchanged when the grain is accepted", () => {
  const found = requireHandle(doc(), DIR, `reply=${REPLY}`, { accept: ["thread", "reply"], door: "retract" });
  assert.equal(found.kind, "reply");
  assert.equal(found.handle, REPLY);
});
```

- [ ] **Step 4: Run it to make sure it fails**

Run: `cd tools/zettel-cli && node --import tsx --test test/handles.test.ts`
Expected: FAIL — `Cannot find module '../src/handles.ts'`. That is the right red: the module does not exist yet.

- [ ] **Step 5: Write the implementation**

Create `src/handles.ts`:

```ts
import type { Doc } from "@zettel/model";
import type { Thread } from "@zettel/marginalia";
import { readThreads } from "@zettel/marginalia";
import { blockReading, unlabeledHandle, type BlockReading } from "./reading.ts";

export type HandleKind = "block" | "thread" | "reply";

export type Resolved =
  | { readonly kind: "block"; readonly handle: string; readonly reading: BlockReading }
  | { readonly kind: "thread"; readonly handle: string; readonly thread: Thread }
  | { readonly kind: "reply"; readonly handle: string; readonly thread: Thread };

const GRAIN: Record<HandleKind, string> = { block: "BLOCK", thread: "THREAD", reply: "REPLY" };

// Where a reader can SEE a handle of each grain. A refusal that names a grain without naming
// where to get one leaves the reader exactly where the guest was: grepping txn JSON.
const PRINTED_BY: Record<HandleKind, (dir: string) => string> = {
  block: (dir) => `'zettel read ${dir} --handles' prints one for every block`,
  thread: (dir) => `'zettel read ${dir} --comments' prints them as thread=…`,
  reply: (dir) => `'zettel read ${dir} --comments' prints them as reply=…`,
};

// The verb that takes the grain the reader actually has. This is the half that turns a refusal
// into a next command instead of a dead end.
const VERB_FOR: Record<HandleKind, string> = {
  block: "'zettel comment'",
  thread: "'zettel reply' / 'zettel resolve'",
  reply: "'zettel reply' / 'zettel retract'",
};

/** What is this string? One answer, for every verb. The label is stripped and never required. */
export const resolveHandle = (doc: Doc, raw: string): Resolved | null => {
  const handle = unlabeledHandle(raw);
  const reading = blockReading(doc, handle);
  if (reading !== null) return { kind: "block", handle, reading };
  for (const thread of readThreads(doc)) {
    if (thread.handle === handle) return { kind: "thread", handle, thread };
    if (thread.replies.some((reply) => reply.handle === handle)) return { kind: "reply", handle, thread };
  }
  return null;
};

/**
 * The ONLY path from a user-supplied argument to a position. No verb calls parsePositionId on
 * user input, so the parser's private vocabulary cannot reach a user — that leak is the finding
 * this module exists to close, and is asserted against by name in test/handles.test.ts.
 */
export const requireHandle = (
  doc: Doc,
  dir: string,
  raw: string,
  opts: { readonly accept: readonly HandleKind[]; readonly door: string },
): Resolved => {
  const handle = unlabeledHandle(raw);
  const found = resolveHandle(doc, handle);
  const takes = opts.accept.map((kind) => GRAIN[kind]).join(" or ");

  if (found === null) {
    throw new Error(
      `${opts.door}: no ${takes} ${handle} in this record — ` +
      opts.accept.map((kind) => PRINTED_BY[kind](dir)).join("; "),
    );
  }
  if (opts.accept.includes(found.kind)) return found;

  throw new Error(
    `${opts.door}: ${handle} names a ${GRAIN[found.kind]}, and ${opts.door} takes a ${takes}. ` +
    `${VERB_FOR[found.kind]} takes a ${GRAIN[found.kind]}; ` +
    opts.accept.map((kind) => PRINTED_BY[kind](dir)).join("; "),
  );
};
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `cd tools/zettel-cli && node --import tsx --test test/handles.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 7: Mutation — prove the gate fails for the right reason**

Delete the `if (opts.accept.includes(found.kind)) return found;` line's guard by changing it to `return found;` unconditionally. Re-run the test.
Expected: the "refuses a grain the door does not take" test goes RED. Restore the line.

Then delete `const handle = unlabeledHandle(raw);`'s call (use `raw` directly) and re-run.
Expected: the "labelled or bare" test goes RED. Restore.

- [ ] **Step 8: Typecheck and commit**

```bash
cd tools/zettel-cli && npm run typecheck
git add tools/zettel-cli/src/handles.ts tools/zettel-cli/test/handles.test.ts
git commit -m "feat(zettel-cli): one resolver answers what a handle is"
```

---

### Task 2: `retract` gains the reply grain — and the law's trap is gated

This is the heart of the slice and the one place a plausible fix does damage. Do this before the cosmetic slots.

**Files:**
- Modify: `src/index.ts` — `cmdRetract` (`:549`), the `retract` dispatch (`:921`)
- Create: `test/retract-grain.test.ts`

**Interfaces:**
- Consumes: `requireHandle`, `Resolved` from Task 1.
- Produces: nothing new; `cmdRetract`'s signature is unchanged (`dir, first, second | undefined, message`).

- [ ] **Step 1: Write the failing test**

Create `test/retract-grain.test.ts`. Reuse the fixture preamble from `test/handles.test.ts` Step 3 verbatim (through `const REPLY = …`), changing the mkdtemp prefix to `zettel-retract-grain-`, then add:

```ts
// THE LAW'S GATE (spec § Law: the handle's grain governs). The obvious fix for the finding —
// falling requireThreadHandle back to resolveThread — makes `resolve` work AND hands a
// THREAD-WIDE retraction, with a success message as the receipt, to the person hunting a reply
// handle in order to retract that reply. So every assertion below reads the RECORD back.
// An exit-code assertion would pass on exactly the defect this test exists to catch.

const readThreadOut = (): string => zettel(["read", DIR, "--thread", THREAD]);

test("a reply handle in retract's only slot retracts THAT REPLY, and not the thread", () => {
  const before = readThreadOut();
  assert.match(before, new RegExp(`reply=${REPLY.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`));

  const out = zettel(["retract", DIR, `reply=${REPLY}`]);
  assert.match(out, /retracted reply/, "the success line names the grain it acted on");

  const after = zettel(["read", DIR, "--comments", "--show-deleted"]);
  assert.doesNotMatch(after, /\[retracted by [^\]]*\] “/, "the THREAD must still be live");
  assert.match(after, /\[retracted by julian\]/, "the reply is retracted");

  // The sibling beat is untouched — the widening this law forbids would take it too.
  const survivor = REPLIES.find((h) => h !== REPLY)!;
  assert.match(after, new RegExp(`reply=${survivor.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`));
  assert.doesNotMatch(
    after.split("\n").find((l) => l.includes(survivor)) ?? "",
    /\[retracted/,
    "a sibling beat must not be retracted by a retraction aimed at its neighbour",
  );
});

test("a bare reply handle works identically — the label is never load-bearing", () => {
  const fresh = join(ROOT, "bare.zettel");
  zettel(["init", fresh]);
  zettel(["append", fresh, "Anchor."]);
  const b = /^(\d+\.[A-Za-z0-9_-]+)/m.exec(zettel(["read", fresh, "--handles"]))![1]!;
  zettel(["comment", fresh, b, "Opening."]);
  const t = /thread=(\S+)/.exec(zettel(["read", fresh, "--comments"]))![1]!;
  zettel(["reply", fresh, t, "A beat."]);
  const r = [...zettel(["read", fresh, "--thread", t]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!).at(-1)!;

  const out = zettel(["retract", fresh, r]);
  assert.match(out, /retracted reply/);
});

test("a thread handle still retracts the thread", () => {
  const fresh = join(ROOT, "thread.zettel");
  zettel(["init", fresh]);
  zettel(["append", fresh, "Anchor."]);
  const b = /^(\d+\.[A-Za-z0-9_-]+)/m.exec(zettel(["read", fresh, "--handles"]))![1]!;
  zettel(["comment", fresh, b, "Opening."]);
  const t = /thread=(\S+)/.exec(zettel(["read", fresh, "--comments"]))![1]!;

  const out = zettel(["retract", fresh, `thread=${t}`]);
  assert.match(out, /retracted thread/);
});

test("the two-positional form is unchanged, and accepts labelled handles", () => {
  const fresh = join(ROOT, "two.zettel");
  zettel(["init", fresh]);
  zettel(["append", fresh, "Anchor."]);
  const b = /^(\d+\.[A-Za-z0-9_-]+)/m.exec(zettel(["read", fresh, "--handles"]))![1]!;
  zettel(["comment", fresh, b, "Opening."]);
  const t = /thread=(\S+)/.exec(zettel(["read", fresh, "--comments"]))![1]!;
  zettel(["reply", fresh, t, "A beat."]);
  const r = [...zettel(["read", fresh, "--thread", t]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!).at(-1)!;

  // The exact invocation from the finding's transcript, which today dies in parsePositionId.
  const out = zettel(["retract", fresh, `thread=${t}`, `reply=${r}`]);
  assert.match(out, /retracted reply/);
});

test("a block handle in retract's slot refuses, naming the verb that takes a block", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "retract", DIR, BLOCK],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /BLOCK/);
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});

test("a reply from another thread refuses in the two-positional form", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "retract", DIR, THREAD, "999.bm9ib2R5"],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});
```

Add `spawnSync` to the `node:child_process` import in the preamble.

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd tools/zettel-cli && node --import tsx --test test/retract-grain.test.ts`
Expected: FAIL on the first, second, fourth and fifth tests — `thread handle not found` for the reply forms and `parsePositionId: non-digit-start token is a reserved/unknown format` for the labelled two-positional form. **These are the finding's verbatim symptoms; if you do not see them, the fixture is wrong, not the finding.**

- [ ] **Step 3: Rewrite `cmdRetract`**

Replace `cmdRetract` at `src/index.ts:549`:

```ts
const cmdRetract = (dir: string, first: string, second: string | undefined, message: string | null): void => {
  const c = clientFor(dir, requireAgent(dir));

  // Two positionals: unchanged behaviour, byte for byte — thread then reply. What IS new is that
  // both are resolved rather than passed through, so a labelled handle no longer reaches
  // parsePositionId (the finding's fourth transcript line).
  if (second !== undefined) {
    const thread = requireHandle(c.doc, dir, first, { accept: ["thread"], door: "retract" });
    const reply = requireHandle(c.doc, dir, second, { accept: ["reply"], door: "retract" });
    if (reply.thread.handle !== thread.handle) {
      throw new Error(
        `retract: ${reply.handle} is a REPLY in thread ${reply.thread.handle}, not in ${thread.handle}. ` +
        `Pass 'zettel retract ${dir} ${reply.handle}' to retract it where it lives.`,
      );
    }
    writeTxn(dir, withTxnMessage(c.retractReply(thread.handle, reply.handle, Date.now()), message));
    console.log(`retracted reply ${reply.handle} in ${thread.handle}${actingSuffix()}`);
    return;
  }

  // One positional: THE GRAIN GOVERNS. A reply handle retracts that reply. Widening this to the
  // owning thread would hand a thread-wide retraction to the person hunting a reply handle in
  // order to retract that reply, and report success — see the spec's Law section.
  const target = requireHandle(c.doc, dir, first, { accept: ["thread", "reply"], door: "retract" });
  if (target.kind === "reply") {
    writeTxn(dir, withTxnMessage(c.retractReply(target.thread.handle, target.handle, Date.now()), message));
    console.log(`retracted reply ${target.handle} in ${target.thread.handle}${actingSuffix()}`);
    return;
  }
  writeTxn(dir, withTxnMessage(c.retractThread(target.handle, Date.now()), message));
  console.log(`retracted thread ${target.handle}${actingSuffix()}`);
};
```

Add `requireHandle` to the imports at `src/index.ts` (`import { requireHandle, type Resolved } from "./handles.ts";`).

- [ ] **Step 4: Run to verify it passes**

Run: `cd tools/zettel-cli && node --import tsx --test test/retract-grain.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Mutation — prove the trap gate can catch the trap**

Change the one-positional branch to the widening the law forbids:

```ts
  writeTxn(dir, withTxnMessage(c.retractThread(target.thread?.handle ?? target.handle, Date.now()), message));
```

(i.e. always retract the owning thread, and report success). Re-run.
Expected: the first test goes RED **on the record-state assertion**, not on an exit code — `the THREAD must still be live` fails. That is the proof the gate can see a silent widening. Restore the correct implementation.

- [ ] **Step 6: Run the whole suite — nothing else may move**

Run: `cd tools/zettel-cli && npm test 2>&1 | tail -5`
Expected: same counts as Task 1 Step 2's baseline, plus the new files.

- [ ] **Step 7: Commit**

```bash
cd tools/zettel-cli && npm run typecheck
git add tools/zettel-cli/src/index.ts tools/zettel-cli/test/retract-grain.test.ts
git commit -m "feat(zettel-cli): a reply handle retracts that reply, never its thread"
```

---

### Task 3: `resolve` announces its courtesy, and `react` takes a handle whose grain governs

**Files:**
- Modify: `src/index.ts` — `cmdResolve` (`:528`), `cmdReact` (`:542`), the `react` dispatch (`:920`)
- Create: `test/resolve-react-grain.test.ts`

**Interfaces:**
- Consumes: `requireHandle` from Task 1.
- Produces: `cmdReact(dir, handle, target: string | null, emoji, off, message)` — the third argument becomes nullable, which is how the three-argument form reaches it.

- [ ] **Step 1: Write the failing test**

Create `test/resolve-react-grain.test.ts` with the same fixture preamble (prefix `zettel-resolve-react-`), then:

```ts
test("resolve accepts a reply handle as an ANNOUNCED courtesy — silence is the defect", () => {
  const out = zettel(["resolve", DIR, `reply=${REPLY}`]);
  assert.match(out, /resolved/);
  assert.match(out, new RegExp(THREAD.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")), "names the thread it actually resolved");
  assert.match(out, /via/, "says the grain changed, per the spec's announcement rule");
  assert.match(zettel(["read", DIR, "--comments"]), /\[resolved\]/);
});

test("react's three-argument form reacts to the reply the handle names", () => {
  zettel(["react", DIR, `reply=${REPLY}`, "👍"]);
  const line = zettel(["read", DIR, "--thread", THREAD]).split("\n").find((l) => l.includes(REPLY))!;
  assert.match(line, /👍1/, "the chip lands on the beat the handle named");
});

test("react's three-argument form on a thread handle reacts to the opening comment", () => {
  zettel(["react", DIR, `thread=${THREAD}`, "🎯"]);
  const head = zettel(["read", DIR, "--thread", THREAD]).split("\n")[0]!;
  assert.match(head, /🎯1/);
});

test("react's four-argument form is unchanged, and no longer leaks the parser", () => {
  const out = zettel(["react", DIR, `thread=${THREAD}`, `reply=${REPLY}`, "🔥"]);
  assert.match(out, /reacted/);
  const line = zettel(["read", DIR, "--thread", THREAD]).split("\n").find((l) => l.includes(REPLY))!;
  assert.match(line, /🔥1/);
});

test("resolve refuses a block handle without the parser's vocabulary", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "resolve", DIR, BLOCK],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /BLOCK/);
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd tools/zettel-cli && node --import tsx --test test/resolve-react-grain.test.ts`
Expected: FAIL — `thread handle not found` for resolve-by-reply, `usage` or a parser leak for the react forms.

- [ ] **Step 3: Rewrite `cmdResolve` and `cmdReact`**

```ts
const cmdResolve = (dir: string, handle: string, message: string | null): void => {
  const c = clientFor(dir, requireAgent(dir));
  // A reply handle is a COURTESY here: only a thread can be resolved, so the grain cannot govern.
  // The courtesy is announced — an unannounced grain change is the defect the law forbids.
  const target = requireHandle(c.doc, dir, handle, { accept: ["thread", "reply"], door: "resolve" });
  const thread = target.kind === "reply" ? target.thread.handle : target.handle;
  writeTxn(dir, withTxnMessage(c.resolve(thread, Date.now()), message));
  console.log(`resolved ${thread}${target.kind === "reply" ? ` via reply=${target.handle}` : ""}${actingSuffix()}`);
};

const cmdReact = (
  dir: string,
  handle: string,
  target: string | null,
  emoji: string,
  off: boolean,
  message: string | null,
): void => {
  const c = clientFor(dir, requireAgent(dir));
  const first = requireHandle(c.doc, dir, handle, { accept: ["thread", "reply"], door: "react" });

  // Three-argument form: the handle's grain governs. A reply handle already names its thread, so
  // the fourth argument is redundant — this is additive, and the four-argument form is unchanged.
  if (target === null) {
    const thread = first.kind === "reply" ? first.thread.handle : first.handle;
    writeTxn(dir, withTxnMessage(c.react(thread, first.handle, emoji, !off, Date.now()), message));
    console.log(`${off ? "unreacted" : "reacted"} ${emoji} on ${first.handle}${actingSuffix()}`);
    return;
  }

  if (first.kind !== "thread") {
    throw new Error(
      `react: ${first.handle} names a REPLY, and the four-argument form takes a THREAD first. ` +
      `Use 'zettel react ${dir} ${first.handle} ${emoji}' — a reply handle already names its thread.`,
    );
  }
  const inner = requireHandle(c.doc, dir, target, { accept: ["thread", "reply"], door: "react" });
  writeTxn(dir, withTxnMessage(c.react(first.handle, inner.handle, emoji, !off, Date.now()), message));
  console.log(`${off ? "unreacted" : "reacted"} ${emoji} on ${inner.handle}${actingSuffix()}`);
};
```

- [ ] **Step 4: Widen the `react` dispatch to accept three arguments**

At `src/index.ts:920`, replace the `react` branch:

```ts
  else if (verb === "react") {
    warnIfUnbootstrapped(verb, dir);
    if (!rest[0] || !rest[1]) usage();
    else if (rest[2] === undefined) cmdReact(dir, rest[0], null, rest[1], flags.has("off"), message);
    else cmdReact(dir, rest[0], rest[1], rest[2], flags.has("off"), message);
  }
```

- [ ] **Step 5: Run to verify it passes**

Run: `cd tools/zettel-cli && node --import tsx --test test/resolve-react-grain.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 6: Mutation**

Delete the `${target.kind === "reply" ? ` via reply=…` : ""}` clause from `cmdResolve`'s success line and re-run.
Expected: the "announced courtesy" test goes RED on `/via/`. Restore.

- [ ] **Step 7: Commit**

```bash
cd tools/zettel-cli && npm run typecheck && npm test 2>&1 | tail -3
git add tools/zettel-cli/src/index.ts tools/zettel-cli/test/resolve-react-grain.test.ts
git commit -m "feat(zettel-cli): resolve announces its courtesy, react takes one handle"
```

---

### Task 4: Every remaining slot routes through the resolver, and the old paths are deleted

Until the two absorbed resolvers are *gone*, the slice has three spellings of one fact — which is the defect class, not the fix.

**Files:**
- Modify: `src/index.ts` — `requireThreadHandle` (`:82`, delete), `requireBodyBlock` (`:89`), `cmdRead`'s block and thread scopes (`:200-221`), `cmdReply` (`:482`), `cmdAnswer` (`:505`)
- Modify: `src/reading.ts` — delete `resolveThread`, `threadHandleExists`, `ResolvedThread`

**Interfaces:**
- Consumes: `requireHandle`, `resolveHandle` from Task 1.
- Produces: no exported changes; `src/reading.ts` loses three exports.

- [ ] **Step 1: Write the failing test**

Append to `test/handles.test.ts`:

```ts
test("no verb reaches parsePositionId with user input — the leak is closed by construction", () => {
  const src = readFileSync(join(CLI_DIR, "src", "index.ts"), "utf8");
  assert.doesNotMatch(src, /parsePositionId/, "index.ts must route every argument through requireHandle");
});

test("reading.ts no longer exports a second resolver", async () => {
  const reading = await import("../src/reading.ts");
  assert.equal("resolveThread" in reading, false, "absorbed by handles.ts");
  assert.equal("threadHandleExists" in reading, false, "absorbed by handles.ts");
});

test("comment refuses a thread handle by naming the block door", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "comment", DIR, `thread=${THREAD}`, "x"],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--handles/);
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});

test("read --thread accepts a reply handle and prints its owning thread", () => {
  const out = zettel(["read", DIR, "--thread", `reply=${REPLY}`]);
  assert.match(out, new RegExp(`thread=${THREAD.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`));
});

// ---- THE NAMED EXCEPTION, GATED (Julian, 2026-08-11) ----------------------------------------
// `answer` takes a thread handle, a reply handle, OR the wake file printed by
// `watch --next --json`. A wake file is NOT a handle — it is a txn FILENAME under <dir>/txns/ —
// so routing this slot through requireHandle would refuse it and break watch → answer.
//
// A sentence in a plan is a warning; this is the door. A named, tested exception is how a
// uniformity sweep avoids becoming a flattening. No butler is needed: the wake file is already
// on disk the moment the thread's txn is written.
test("answer still accepts a wake FILE, which is not a handle at all", () => {
  const fresh = join(ROOT, "wake.zettel");
  zettel(["init", fresh]);
  zettel(["append", fresh, "Anchor."]);
  const b = /^(\d+\.[A-Za-z0-9_-]+)/m.exec(zettel(["read", fresh, "--handles"]))![1]!;

  const before = new Set(readdirSync(join(fresh, "txns")));
  zettel(["comment", fresh, b, "Opening a thread."]);
  const wakeFile = readdirSync(join(fresh, "txns")).find((f) => !before.has(f) && f.endsWith(".json"))!;
  assert.ok(wakeFile, "the comment must have written a txn to answer against");

  const out = zettel(["answer", fresh, wakeFile, "answered via the wake file"]);
  assert.match(out, /answered/);

  const t = /thread=(\S+)/.exec(zettel(["read", fresh, "--comments"]))![1]!;
  assert.match(zettel(["read", fresh, "--thread", t]), /answered via the wake file/,
    "the answer must land in the thread the wake file names");
});

test("answer refuses a string that is neither a handle nor a wake file, legibly", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "answer", DIR, "not-a-thing.json", "x"],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /wake file|thread=|reply=/, "the refusal names all three things this slot takes");
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});
```

Add `readFileSync`, `readdirSync` and `spawnSync` to the preamble's imports.

- [ ] **Step 2: Run to verify it fails**

Run: `cd tools/zettel-cli && node --import tsx --test test/handles.test.ts`
Expected: FAIL — `reading.ts no longer exports a second resolver` (both still exported). The `parsePositionId` assertion should already pass if Tasks 2–3 landed; if it fails, a call site was missed, which is exactly what it is for.

- [ ] **Step 3: Route the remaining slots**

In `src/index.ts`:

- Delete `requireThreadHandle` (`:82-87`) — Tasks 2 and 3 removed its last callers.
- Replace `requireBodyBlock`'s body so its diagnosis comes from the resolver. `requireHandle` with `accept: ["block"]` cannot return another grain — it throws — so narrow with a type guard rather than an inline throw:

```ts
const requireBodyBlock = (doc: Doc, dir: string, handle: string, door: string): BlockReading => {
  const found = requireHandle(doc, dir, handle, { accept: ["block"], door });
  // `accept: ["block"]` means every other grain has already thrown; this narrows the union.
  if (found.kind !== "block") throw new Error(`${door}: ${found.handle} is not a block`);
  return found.reading;
};
```

- In `cmdRead`'s thread scope (`:214`), replace the `resolveThread` block with:

```ts
    // Both grains carry the owning thread, so the courtesy needs no branch: a reply handle
    // prints the thread it lives in, which is what the spec's table calls the courtesy cell.
    const target = requireHandle(c.doc, dir, scope.thread, { accept: ["thread", "reply"], door: "read --thread" });
    console.log(renderThread(target.thread));
```

  This requires the `thread` arm of `Resolved` to carry `thread: Thread` — it does (Task 1), so `target.thread` is available on both accepted arms without narrowing.

- In `cmdReply` (`:482`) and `cmdAnswer` (`:505`), replace `resolveThread(c.doc, …)` with `requireHandle(c.doc, dir, …, { accept: ["thread", "reply"], door: "reply" })` and read the thread as `target.thread.handle`. Two details that must not be lost:
  - `cmdReply`'s success line already announces the courtesy (`replied to <thread> via <handle>`); keep that, driven off `target.kind === "reply"` instead of the old `source === "reply"`.
  - `cmdAnswer`'s **wake-file fallback stays exactly as it is, and is now gated** (Step 1's two wake tests). `answer` accepts a wake file — a txn *filename*, not a handle — so its argument cannot go straight into `requireHandle`: resolve with `resolveHandle` (nullable) first, fall back to `wakeContextFromFile`, and only refuse when both come back empty. Routing this one through `requireHandle` would break `watch --next` → `answer`. Write the exception into the code as a comment naming *why* it is exempt, not merely *that* it is: the next uniformity sweep will meet this line too, and a rule without its reason gets flattened by the person enforcing the rule.

In `src/reading.ts`: delete `resolveThread`, `threadHandleExists`, and the `ResolvedThread` interface. Fix the resulting import errors in `src/index.ts`.

- [ ] **Step 4: Run to verify it passes**

Run: `cd tools/zettel-cli && node --import tsx --test test/handles.test.ts`
Expected: PASS, 12 tests (6 from Task 1, 4 uniformity, 2 wake-file exception).

- [ ] **Step 5: Run the whole suite — this is the task most likely to move something else**

Run: `cd tools/zettel-cli && npm test 2>&1 | tail -5`
Expected: baseline counts. **`test/watch-verb.test.ts` and `test/help-examples.test.ts` are the likely casualties** — the first because `answer` shares `cmdAnswer`'s resolution path, the second because every `Example:` line in `help.ts` is executed against a real record. If either reds, fix the code, not the test.

- [ ] **Step 6: Mutation**

Re-add `resolveThread` to `src/reading.ts` as a re-export of `resolveHandle` and re-run.
Expected: the "no longer exports a second resolver" test goes RED. Remove it again.

- [ ] **Step 7: Commit**

```bash
cd tools/zettel-cli && npm run typecheck
git add tools/zettel-cli/src/index.ts tools/zettel-cli/src/reading.ts tools/zettel-cli/test/handles.test.ts
git commit -m "refactor(zettel-cli): one resolver, and the other two are gone"
```

---

### Task 5: `find` returns the handle for the thing it displays

**Files:**
- Modify: `src/find.ts` (`:5-16` the union, `:47-56` the thread loop)
- Create: `test/find-replies.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `FindResult` gains `{ handle, kind: "reply", snippet }`. The `thread` arm stays in the type — see **Flagged for Julian** above.

- [ ] **Step 1: Write the failing test**

Create `test/find-replies.test.ts` with the fixture preamble (prefix `zettel-find-replies-`), but build the reply as the finding's own three beats — **two of which contain the needle**:

```ts
zettel(["reply", DIR, THREAD, "Beat one: zebras.\n---\nBeat two: narwhals.\n---\nBeat three: narwhals again."]);
const BEATS = [...zettel(["read", DIR, "--thread", THREAD]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!);

test("every matching beat is its own row, carrying its own handle", () => {
  const rows = zettel(["find", DIR, "narwhals"]).split("\n").filter((l) => l.length > 0);
  assert.equal(rows.length, 2, "one row per matching beat — .find() collapsed these to one");
  for (const row of rows) assert.match(row, /^reply=/, "the handle names the beat displayed, not its thread");
  const handles = rows.map((r) => r.split("\t")[0]!.replace("reply=", ""));
  assert.deepEqual([...handles].sort(), BEATS.slice(-2).sort(), "the two beats that contain the needle");
});

test("the handle find prints is accepted by retract, and retracts that beat", () => {
  const handle = zettel(["find", DIR, "narwhals again"]).split("\t")[0]!;
  const out = zettel(["retract", DIR, handle]);
  assert.match(out, /retracted reply/);
});

test("--json carries kind: reply", () => {
  const rows = zettel(["find", DIR, "zebras", "--json"]).split("\n").filter((l) => l.length > 0).map((l) => JSON.parse(l));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "reply");
  assert.match(rows[0].handle, /^reply=/);
});

test("block rows are unchanged", () => {
  const rows = zettel(["find", DIR, "argument begins", "--json"]).split("\n").filter((l) => l.length > 0).map((l) => JSON.parse(l));
  assert.equal(rows[0].kind, "block");
  assert.equal(rows[0].handle, BLOCK, "a block row's handle is still bare, as read --handles prints it");
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd tools/zettel-cli && node --import tsx --test test/find-replies.test.ts`
Expected: FAIL — one row where two are expected, and `thread=` where `reply=` is expected. This is the finding's first claim, reproduced.

- [ ] **Step 3: Change `find.ts`**

Add the arm to the union, and mark the `thread` arm historical **in the type itself** — this is where a consumer reads the shape, so this is where the fact belongs:

```ts
  | {
      readonly handle: string;
      readonly kind: "reply";
      readonly snippet: string;
    }
```

Immediately above the existing `thread` arm, add:

```ts
  // HISTORICAL as of 2026-08-11 (board row 37): nothing produces this arm any more. Conversation
  // matches are emitted as `reply` rows, which carry the handle of the beat that actually
  // matched. The arm is KEPT so a consumer switching on `kind` still typechecks — an arm that
  // produces nothing is a smaller sin than an arm that changed meaning — but do not build
  // against it: no `find` invocation will ever hand you one. Its removal is a separate,
  // announced change.
```

Replace the thread loop (`:47-56`):

```ts
  for (const thread of readThreads(doc)) {
    // .filter, not .find: ONE ROW PER MATCHING BEAT. The old .find() collapsed every match in a
    // thread to one row showing the OLDEST, under a thread= handle that named neither — and
    // multi-beat replies (51a4b57) turned that from a corner case into the routine one.
    for (const reply of thread.replies) {
      if (!foldWhitespace(reply.text).toLocaleLowerCase().includes(needle)) continue;
      results.push({
        handle: `reply=${reply.handle}`,
        kind: "reply",
        snippet: snippetAround(`${reply.author}: ${reply.text}`, query),
      });
    }
  }
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd tools/zettel-cli && node --import tsx --test test/find-replies.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Mutation**

Change `for (const reply of thread.replies)` back to a `.find()` that pushes one row and re-run.
Expected: the first test goes RED on `rows.length === 2`. Restore.

- [ ] **Step 6: Commit**

```bash
cd tools/zettel-cli && npm run typecheck && npm test 2>&1 | tail -3
git add tools/zettel-cli/src/find.ts tools/zettel-cli/test/find-replies.test.ts
git commit -m "fix(zettel-cli): find returns the handle for the thing it shows"
```

---

### Task 6: The named gate — whatever any door prints, every door accepts

The per-verb tests above each prove one cell. This is the spec's promise stated as a property, and it is the test that makes the *next* verb inherit the grammar instead of choosing one.

**Files:**
- Create: `test/handle-grammar.test.ts`
- Read first: `test/read-handles.test.ts:1-60` (the harvest-and-execute idiom this follows), `src/help.ts:87` (`VERBS`, the enumeration source)

**Interfaces:**
- Consumes: everything above.
- Produces: nothing.

- [ ] **Step 1: Decide the `watch` question before writing, and record the answer in the file's header**

The spec names `watch --next --json`'s `thread`/`reply` fields among the doors whose output must be accepted. Read `test/watch-verb.test.ts:1-60` and determine whether it stands up a butler.

- If it drives `watch` **without a live server**, harvest from it too.
- If it needs a butler, **do not** — `docs/cli-roster-flake-finding.md` records that this cluster asserts on a wall clock and flakes differently every run, and importing that flake into the slice's own gate would make the gate untrustworthy. Substitute an equality assertion instead: the strings `watch` would emit are *the same strings* `read --comments` prints.

**Constraint on the substitution (Julian, 2026-08-11) — non-negotiable.** If you substitute, the expected form **must still come from the real printed form**: harvested from the serializer function directly (import the function that builds the `thread` / `reply` fields and call it), or from a fixture run. **Never hand-typed.** A hand-typed expected form is exactly the drift this gate exists to kill, wearing the gate's own uniform — it would pass forever while the product's output moved out from under it.

**The file's header comment states which source the form came from** — live `watch` run, serializer call, or fixture run — and why. A silent narrowing of coverage is the thing this repo's board calls a decorative gate; a narrowing that names itself is a measurement.

- [ ] **Step 2: Write the gate**

Create `test/handle-grammar.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { VERBS } from "../src/help.ts";

// THE SLICE'S GATE. help.ts promises: "Copy the labeled value verbatim — it is the whole
// argument." That promise was false in five measured places (docs/cli-reply-handle-grammar-
// finding.md). Here it is stated as a PROPERTY: whatever any door prints, every door accepts.
//
// The handle forms are NOT hand-written. They are read back out of what the tool prints, so a
// change to the printed format cannot silently pass this gate — it either still yields handles
// every verb accepts, or it goes red.
//
// Each cell asserts exactly one of two outcomes:
//   1. ACTS, at the grain the table names — asserted on RECORD STATE, never on an exit code. A
//      test that accepted exit 0 would pass on the silent widening the spec's law forbids.
//   2. REFUSES, naming what it got and what the slot takes, and NEVER containing
//      "parsePositionId" — the parser's private vocabulary reaching a user is a named failure.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-handle-grammar-"));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };

const run = (args: string[]) =>
  spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd: ROOT, env: ENV, encoding: "utf8" });
const zettel = (args: string[]): string => {
  const r = run(args);
  if (r.status !== 0) throw new Error(`zettel ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
};

// ---- a fresh record per cell, so no cell can be poisoned by its neighbour -------------------
interface Fixture { readonly dir: string; readonly block: string; readonly thread: string; readonly reply: string }
let n = 0;
const fixture = (): Fixture => {
  const dir = join(ROOT, `r${n++}.zettel`);
  zettel(["init", dir]);
  zettel(["append", dir, "The argument begins here."]);
  const block = /^(\d+\.[A-Za-z0-9_-]+)/m.exec(zettel(["read", dir, "--handles"]))![1]!;
  zettel(["comment", dir, block, "Is this the strongest form?"]);
  const thread = /thread=(\S+)/.exec(zettel(["read", dir, "--comments"]))![1]!;
  zettel(["reply", dir, thread, "Beat one: zebras.\n---\nBeat two: narwhals."]);
  const reply = [...zettel(["read", dir, "--thread", thread]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!).at(-1)!;
  return { dir, block, thread, reply };
};

// ---- the handle forms, HARVESTED from every printing door -----------------------------------
// Each grain appears in every spelling the product prints it in — labelled and bare — because the
// promise under test is about copy-paste, and a reader copies whichever one is on their screen.
// Note `find`'s entry: it is read out of find's OWN output, so Task 5's change is load-bearing
// here. If find regressed to printing thread= for a reply match, these cells would go red.
const formsOf = (f: Fixture): Record<Grain, readonly string[]> => ({
  block: [f.block, `block=${f.block}`],
  thread: [f.thread, `thread=${f.thread}`],
  reply: [f.reply, `reply=${f.reply}`, zettel(["find", f.dir, "narwhals"]).split("\t")[0]!],
});

// ---- the grammar table, one row per handle-taking slot ---------------------------------------
type Grain = "block" | "thread" | "reply";
type Outcome = "act" | "refuse";
interface Slot {
  readonly verb: string;                                    // must exist in VERBS
  readonly label: string;
  readonly argv: (f: Fixture, handle: string) => string[];
  readonly accepts: Readonly<Record<Grain, Outcome>>;
  /** For an accepting cell: what must be true of the RECORD afterwards. */
  readonly acted: (f: Fixture, grain: Grain) => boolean;
}

// Every row of the spec's refusal/courtesy table, in the same order. Twelve slots — the nine
// verb rows plus the two second-positional slots and read's two scopes. A row missing here is
// caught by the coverage test below, not by a reviewer noticing.
const THREAD_LIVE = /\[retracted by [^\]]*\] “/;   // the retraction tag on the thread's ANCHOR line

const SLOTS: readonly Slot[] = [
  {
    verb: "read", label: "read --block",
    argv: (f, h) => ["read", f.dir, "--block", h],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    acted: (f) => zettel(["read", f.dir, "--block", f.block]).includes("argument begins"),
  },
  {
    verb: "read", label: "read --thread",
    argv: (f, h) => ["read", f.dir, "--thread", h],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    acted: (f) => zettel(["read", f.dir, "--thread", f.thread]).includes(`thread=${f.thread}`),
  },
  {
    verb: "comment", label: "comment",
    argv: (f, h) => ["comment", f.dir, h, "a new thread"],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    acted: (f) => (zettel(["read", f.dir, "--comments"]).match(/thread=/g) ?? []).length >= 2,
  },
  {
    verb: "revise", label: "revise",
    argv: (f, h) => ["revise", f.dir, h, "The argument is revised."],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    acted: (f) => zettel(["read", f.dir]).includes("argument is revised"),
  },
  {
    verb: "remove", label: "remove",
    argv: (f, h) => ["remove", f.dir, h],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    acted: (f) => !zettel(["read", f.dir, "--handles"]).includes(f.block),
  },
  {
    verb: "reply", label: "reply",
    argv: (f, h) => ["reply", f.dir, h, "a beat"],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    acted: (f) => zettel(["read", f.dir, "--thread", f.thread]).includes("a beat"),
  },
  {
    verb: "answer", label: "answer",
    argv: (f, h) => ["answer", f.dir, h, "an answer"],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    acted: (f) => zettel(["read", f.dir, "--thread", f.thread]).includes("an answer"),
  },
  {
    verb: "resolve", label: "resolve",
    argv: (f, h) => ["resolve", f.dir, h],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    acted: (f) => zettel(["read", f.dir, "--comments"]).includes("[resolved]"),
  },
  {
    verb: "react", label: "react (3-arg)",
    argv: (f, h) => ["react", f.dir, h, "👍"],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    acted: (f) => zettel(["read", f.dir, "--thread", f.thread]).includes("👍1"),
  },
  {
    verb: "react", label: "react (4-arg target slot)",
    argv: (f, h) => ["react", f.dir, f.thread, h, "🎯"],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    acted: (f) => zettel(["read", f.dir, "--thread", f.thread]).includes("🎯1"),
  },
  {
    verb: "retract", label: "retract (1-arg)",
    argv: (f, h) => ["retract", f.dir, h],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    // THE LAW, asserted on state: a reply handle leaves the THREAD live and its SIBLING beat
    // untouched. An exit-code assertion here would pass on the silent widening.
    acted: (f, grain) => {
      const out = zettel(["read", f.dir, "--comments", "--show-deleted"]);
      return grain === "reply"
        ? !THREAD_LIVE.test(out) && /\[retracted by julian\]/.test(out)
        : THREAD_LIVE.test(out);
    },
  },
  {
    verb: "retract", label: "retract (2nd slot)",
    argv: (f, h) => ["retract", f.dir, f.thread, h],
    accepts: { block: "refuse", thread: "refuse", reply: "act" },
    acted: (f) => {
      const out = zettel(["read", f.dir, "--comments", "--show-deleted"]);
      return !THREAD_LIVE.test(out) && /\[retracted by julian\]/.test(out);
    },
  },
];

test("every slot in the table names a verb the dispatcher knows", () => {
  for (const slot of SLOTS) assert.ok(slot.verb in VERBS, `${slot.verb} is not a verb`);
});

// COVERAGE BY CONSTRUCTION: a handle-taking verb added without a grammar row fails HERE, rather
// than being skipped in a silence nobody reads. The population is derived from each verb's own
// `usage` string — the same text the dispatcher's help is generated from — so a new verb that
// declares a handle argument is in scope the moment it is documented.
//
// `usage` only, never `prose`: prose mentions handles in passing ("handles are printed by …"),
// which would sweep in verbs that print handles rather than take them — `find` above all, whose
// job in this gate is to be a SOURCE of handles, not a slot.
const TAKES_A_HANDLE = /<[^>]*handle[^>]*>|\[[^\]]*handle[^\]]*\]|<thread>|<target>|\[reply\]|--block <|--thread </i;

test("every handle-taking verb has a row in the grammar table", () => {
  const handleTaking = Object.entries(VERBS)
    .filter(([, help]) => TAKES_A_HANDLE.test(help.usage))
    .map(([verb]) => verb);
  assert.ok(handleTaking.length >= 8, `the population collapsed to ${handleTaking.length} — the regex stopped matching`);
  const covered = new Set(SLOTS.map((s) => s.verb));
  const missing = handleTaking.filter((verb) => !covered.has(verb));
  assert.deepEqual(missing, [], `these verbs take a handle but have no grammar row: ${missing.join(", ")}`);
});

const GRAINS = ["block", "thread", "reply"] as const;

for (const slot of SLOTS) {
  for (const grain of GRAINS) {
    test(`${slot.label} × ${grain} handle`, () => {
      // How many spellings this grain is printed in, measured once — then every spelling runs
      // against its OWN fresh record, because `retract` and `remove` mutate and a shared fixture
      // would let one cell decide the next one's answer.
      const spellings = formsOf(fixture())[grain].length;
      assert.ok(spellings > 0, `no printed form was harvested for the ${grain} grain`);

      for (let i = 0; i < spellings; i++) {
        const f = fixture();
        const handle = formsOf(f)[grain][i]!;
        const r = run(slot.argv(f, handle));

        if (slot.accepts[grain] === "act") {
          assert.equal(r.status, 0, `${slot.label} refused the printed form ${handle}: ${r.stderr}`);
          assert.ok(slot.acted(f, grain), `${slot.label} reported success without acting at the ${grain} grain`);
        } else {
          assert.notEqual(r.status, 0, `${slot.label} accepted a ${grain} handle it must refuse: ${handle}`);
          assert.match(r.stderr, new RegExp(grain, "i"), "the refusal names the grain it got");
          assert.doesNotMatch(r.stderr, /parsePositionId/, "the parser's vocabulary must never reach a user");
        }
      }
    });
  }
}
```

- [ ] **Step 3: Run it**

Run: `cd tools/zettel-cli && node --import tsx --test test/handle-grammar.test.ts`
Expected: PASS. **Read the printed test count** — a matrix that silently enumerates zero cells is the decorative-gate failure this repo has already paid for. It must report **38 tests**: 2 structural + 12 slots × 3 grains. If the number is lower, a slot or a grain dropped out of the loop; fix that before reading the greens as meaning anything.

- [ ] **Step 4: Prove the matrix can fail, cell by cell**

Three separate mutations, restoring between each:

1. In `cmdRetract`, widen the reply branch to `c.retractThread(target.thread.handle, …)`.
   Expected: `retract (1-arg) × reply handle` RED on `acted`, **not** on the exit code.
2. In `handles.ts`, make `requireHandle` accept any grain.
   Expected: every `refuse` cell RED.
3. In `handles.ts`, remove `unlabeledHandle` from `requireHandle`.
   Expected: the labelled forms RED across many cells.

If any mutation leaves the matrix green, that cell is decorative — fix the assertion before moving on.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/test/handle-grammar.test.ts
git commit -m "test(zettel-cli): the copy-paste promise, stated as a property"
```

---

### Task 7: The prose stops promising and starts describing

**Files:**
- Modify: `src/help.ts` (`:346-359` the Handles paragraph; `find`'s and `retract`'s and `react`'s `VERBS` entries)
- Modify: `src/bootstrap.ts` (the generated AGENTS.md block)

**Interfaces:** none.

- [ ] **Step 1: Check what the help gate already enforces**

Run: `cd tools/zettel-cli && node --import tsx --test test/help-examples.test.ts 2>&1 | tail -3`

Every `Example:` line in `VERBS` is executed against a real record by this test. If Task 3's three-argument `react` is to be documented with an Example, that Example will be run — write it as one that works.

- [ ] **Step 2: Rewrite the Handles paragraph**

Replace the promise at `src/help.ts:353` (`Copy the labeled value verbatim — it is the whole argument.`) with a description of the rule the code now keeps:

```
          'zettel read <dir> --comments' prints THREAD-HANDLEs as thread=... and
          reply handles as reply=...; 'zettel find' prints the handle of the thing
          it shows. Copy any of them verbatim into any verb: the label is stripped,
          and the handle's GRAIN decides what the verb acts on — a reply handle
          retracts that reply, never its thread. Where only one grain is possible
          ('resolve' resolves threads), a reply handle is accepted and the success
          line says which thread it resolved. A verb that cannot take the grain you
          have refuses by naming the verb that can.
```

- [ ] **Step 3: Update the three verb entries**

- `find`: its prose names the reply grain — a match inside a conversation returns one row per matching beat, carrying that beat's `reply=` handle. Where the prose describes `--json`, say that `kind` is `block` or `reply`, **and that `thread` is historical and no longer emitted** (Julian's ruling: a new consumer must not build against a value that never arrives).
- `retract`: document the one-positional reply form alongside the existing two-positional one.
- `react`: document the three-argument form; keep the four-argument form documented as-is.

- [ ] **Step 4: Add the one line to `bootstrap.ts`'s AGENTS.md block**

One sentence, in the generated guidance: handles are copy-paste, everywhere, always — the grain governs, and a refusal names the verb that takes what you have.

- [ ] **Step 5: Run the prose gates**

```bash
cd tools/zettel-cli && node --import tsx --test test/help.test.ts test/help-examples.test.ts test/bootstrap.test.ts 2>&1 | tail -5
```
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/help.ts tools/zettel-cli/src/bootstrap.ts
git commit -m "docs(zettel-cli): the handle paragraph describes a rule instead of promising one"
```

---

### Task 8: The acceptance walk, the follow-ups, and the board

**Files:**
- Modify (repo root): `docs/superpowers/specs/2026-08-11-one-handle-grammar-design.md`, `docs/task-board.md`

- [ ] **Step 1: Full verification, with counts read aloud**

```bash
cd tools/zettel-cli && npm run typecheck && npm test 2>&1 | tail -8
```

Record the exact pass/fail counts and compare them against Task 1 Step 2's baseline. A lower total than baseline means files stopped being collected — investigate before continuing.

- [ ] **Step 2: Walk the spec's acceptance list by hand, against a record you build yourself**

Run all six items from the spec's **Acceptance walk** section verbatim, in a scratch record, and paste the real terminal output into the commit message of Step 5. Item 4 is the law and item 6 is the byte-for-byte promise; neither may be taken on trust from a green suite.

- [ ] **Step 3: Re-run the finding's reproduction verbatim**

`docs/cli-reply-handle-grammar-finding.md` § Reproduction is a transcript of eight commands. Run all eight against a fresh record. Every one that failed must now succeed or refuse *legibly*, and **no output may contain `parsePositionId`**.

- [ ] **Step 4: Record the follow-ups in the spec**

Add to the spec a short **Follow-ups** section covering: (a) `FindResult`'s `thread` arm now has no producer — kept for `--json` consumers, deletion is Julian's call; (b) whether `watch --json` was harvested by the gate or substituted for, per Task 6 Step 1; (c) `retract --replace-with` remains the separate conversation the spec named, unprejudged by this slice.

- [ ] **Step 5: Fill in board row 37's Landed cell**

Name the branch, the commit range, the gates run with their counts, the mutations performed, and the acceptance walk result. Follow row 36's Landed cell for tone: what was proven, and what was not.

```bash
git add docs/superpowers/specs/2026-08-11-one-handle-grammar-design.md docs/task-board.md
git commit -m "docs: record the one-handle-grammar follow-ups and the board row"
```

- [ ] **Step 6: Offer the branch — do not merge or push**

Report to Julian: the commit range, the suite counts before and after, each mutation and what went red, and the acceptance walk transcript. Merging to local `main` is his call to approve; **pushing to any remote is his alone and must not be done.**
