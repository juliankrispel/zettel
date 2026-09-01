# The shelf says what is owed — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every row on the shelf a second line saying why it is where it is, and lift the records that owe this reader a turn into a band above the rest — so "what do I owe" is answerable without opening 38 records.

**Architecture:** Two phases, because the shelf must never be slower to appear than it is today. `GET /` is untouched and still paints the whole list. A new `GET /.shelf/state` answers the derived state afterwards, computed in a **child process** (seconds of CRDT replay must not run on the thread holding everybody's seats) that mirrors `links-sweeper.ts` line for line. Presence does not go through the sweeper — the butler already knows its live seats in-process. Precedence lives in exactly one pure function so the route, the sweeper and the pane cannot disagree.

**Tech Stack:** TypeScript, node:child_process IPC, `@zettel/collaboration`'s `loadDoc`, `@zettel/marginalia`'s `readThreads`, Preact (newsprint), `node --test` (CLI) and vitest (newsprint).

**Spec:** `docs/superpowers/specs/2026-08-31-shelf-state-design.md` — §3 (the band), §4 (the state line), §6 (where the state comes from), §9 (testing). §2 and §5 of that spec were superseded by `2026-09-01-shelf-as-a-record-design.md` and are **not** in scope here; §5's project attribute already shipped as `.documents-row-root`.

---

## Global Constraints

- **Two rulings from 2026-09-01 amend the spec. Both are binding and both are recorded in §"Rulings" below.** Read that section before Task 1; it changes §3's predicate and removes §4's rule 3.
- **CLI version bumps MINOR to `0.66.0`,** with a `CHANGELOG.md` entry in the same commit. `/.shelf/state` is a new endpoint whose shape a script would have to change for — new surface, not a fix. `tools/zettel-cli/test/version.test.ts` fails if the newest entry's version is not the manifest's, or if that entry has no bullets.
- **This slice touches `tools/butler` and `tools/zettel-cli`, so the Newsprint-only delivery exemption does NOT apply.** A full review cycle is expected before merge.
- **Never `git add -A` or `git add .`.** Stage paths explicitly — record files may appear at any moment from other live seats.
- **`docs/**` is a shared write space.** Untracked `*.zettel` directories appearing mid-slice are other sessions' traffic. Do not stage, move, or investigate them.
- **Absence refuses; it never substitutes.** Every failure path in this slice returns a *reason*, never an empty list or a cheerful default. A record whose read failed reports `unknown` — never `quiet`. This is the house law and §9 gates it.
- **Reading never writes.** A full open/expand/navigate cycle must leave every `txns/` directory byte-identical. The existing pane shells already carry this discipline (GATE 6).
- **Run tests with the underlying runners, never `pnpm`** — any pnpm verb in a worktree fires a dep check that tries to delete `node_modules`, and this worktree's root is a directory of symlinks into the primary:
  - CLI: `cd <worktree>/tools/zettel-cli; node --import tsx --test test/<file>.test.ts`
  - newsprint: `cd <worktree>; npx vitest run tools/newsprint/web/<file>.test.ts`
  - types: `cd <worktree>; npx tsc --noEmit -p tools/zettel-cli/tsconfig.json` (never `tsc -b` for a single package)
  - **`cd X && cmd` silently runs nothing here** — the nvm-wrapped `cd` exits non-zero without a `.nvmrc`, so `&&` short-circuits. Use `;`.

---

## Rulings — how this plan departs from the spec, and why

Both were put to Julian on 2026-09-01 with the measurement below and both were ruled. They are written here rather than in the spec because the spec is a historical document that already carries one supersession banner.

### Ruling 1 — the band's predicate carries the *involved* clause

§3 says a record is in the band when any open thread's last live turn is not this reader's, and names `summariseThread(thread, viewer).yourTurn` as "exactly" that predicate. Measured over the real corpus (38 records, viewer `julian`, 2026-09-01):

| predicate | records banded |
|---|---|
| §3 as written | **14 of 38** |
| plus `unansweredFor`'s *involved* clause | **9 of 38** |

Worst offenders, as `loose / involved` open-thread counts:

```
   14 /  0   roadmap
   23 /  3   margin
   21 / 10   newsprint-lifetime
```

`unansweredFor` (`tools/zettel-cli/src/unanswered.ts`, already shipping, already behind `read --unanswered`) additionally requires that the reader is **involved** — has replied in the thread, or is mentioned in it. Its own comment says why: *"without it every thread in a busy document is owed by everyone, the list stops being actionable, and a list nobody acts on is worse than none."* That was written about one record; the shelf is 38.

Under §3 as written, `roadmap` enters the band on the strength of 14 threads the reader never touched and was never mentioned in, and rule 2's sentence reads *"14 threads waiting on you"*, which is false in the sense that matters.

**Ruled: the band uses the involved-filtered set.** It is built **on top of** the same last-live-turn fact, never beside it, so §9's agreement gate still holds and holds in a stronger form: the shelf's waiting set is a strict **subset** of the set `summariseThread` calls `yourTurn`. The shelf may say less than the chips; it may never disagree with them. Task 6's gate asserts exactly that.

### Ruling 2 — rule 3 is not in this slice

§4's rule 3 (*"cc/codex wrote 4 passages"*) needs a durable, reader-local last-seen-seq per record. What exists (`tools/newsprint/web/changes.ts`) is browser-side and scoped to one open page; the durable cross-record anchor is still an unbuilt `[ ]` on the roadmap's *Changes digest* milestone, where it is shared with fresh ink. A child process on the server cannot compute rule 3 today.

**Ruled: ship rules 1, 2, 4, 5, 6; file rule 3.** This is a narrowing the spec already anticipates — §4 states that a record with no read-set falls through to rule 4 or 5, and *"must never render as 'everything is new', which is the shape this failure takes if unread is derived by subtraction"*. Task 7 files the anchor as its own board row. **No task in this plan may derive unread by subtraction as a stand-in.**

### Measurements taken 2026-09-01, for the gates that need numbers

- Cold sweep of the whole shelf, 38 records, `loadDoc` + `readThreads` + `unansweredFor`: **3.31s**. The spec's own figure was 3.07s over 40 records; it still holds. Task 2's ceiling gate is built from this.
- 0 of 38 records were unreadable, so the `unknown` path needs an **injected** failure to be gated. Task 2 injects one.

---

## File Structure

**Create — `tools/zettel-cli/src/`**

| file | responsibility |
|---|---|
| `shelf-state.ts` | The pure kernel. `conversationOf(doc, viewer)` (the expensive per-record derivation) and `shelfStateFor(...)` (free, and the **only** place precedence lives). No I/O, no process, no server. |
| `state-sweeper-child.ts` | The sweep, in a process with nothing else to do. Loads each record, calls `conversationOf`, caches by txn count. Mirrors `links-sweeper-child.ts`. |
| `state-sweeper.ts` | The near end of the channel: what a server holds. Mirrors `links-sweeper.ts`, including `pid()` and its refusal discipline. |

**Create — `tools/newsprint/web/`**

| file | responsibility |
|---|---|
| `shelf-state.ts` | `fetchShelfState` and the sentence renderer. DOM-free, because both of its interesting answers are failures. |

**Modify**

| file | change |
|---|---|
| `tools/butler/src/server.ts:335` | `ServedRecord` gains `seatsHere()`. |
| `tools/butler/src/serve.ts` | The `/.shelf/state` route; the state sweeper held like `linkSweeper` already is. |
| `tools/zettel-cli/src/paths.ts:86` | `stateSweeperEntry()` beside `linksSweeperEntry()`. |
| `tools/newsprint/web/documents-pane.tsx` | The band, and the second line on a row. |
| `tools/newsprint/web/newsprint.css` | Styles for both. |
| `tools/zettel-cli/package.json`, `CHANGELOG.md` | 0.66.0. |
| `docs/task-board.md` | Row 94 (rule 3's anchor). Lands on `main` at claim time, in its own commit. |

**Tests**

| file | runner | covers |
|---|---|---|
| `tools/zettel-cli/test/shelf-state.test.ts` | `node --test` | Precedence, one case per rule of §4, plus never-opened and unknown. |
| `tools/zettel-cli/test/state-sweeper.test.ts` | `node --test` | Off-thread by pid, refusal discipline, cache by txn count, cost ceiling. |
| `tools/newsprint/web/shelf-state.test.ts` | vitest | `fetchShelfState`'s refusals; the sentence renderer. |
| `tools/newsprint/web/shelf-state-agreement.test.ts` | vitest | §9's agreement gate — the one place both derivations are visible. |
| `tools/newsprint/web/documents-pane.test.ts` | vitest | Band renders/retires; phase two cannot break phase one. |

---

### Task 1: The kernel — one derivation, one precedence

**Files:**
- Create: `tools/zettel-cli/src/shelf-state.ts`
- Test: `tools/zettel-cli/test/shelf-state.test.ts`

**Interfaces:**
- Consumes: `Doc` from `@zettel/model`; `unansweredFor`, `OwedThread` from `./unanswered.ts`; `readThreads` from `@zettel/marginalia`.
- Produces: `RecordConversation`, `ShelfStateReason`, `ShelfRecordState`, `conversationOf(doc, viewer)`, `shelfStateFor(input)`, `QUIET_AFTER_MS`. Tasks 2, 4 and 5 all name these exactly.

- [ ] **Step 1: Write the failing test**

Create `tools/zettel-cli/test/shelf-state.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { shelfStateFor, conversationOf, QUIET_AFTER_MS, type RecordConversation } from "../src/shelf-state.ts";

const NOW = Date.parse("2026-09-01T12:00:00Z");
const quiet: RecordConversation = { owedCount: 0, counterpart: null, counterparts: 0, openCount: 0 };

// §4 rule 1 — presence beats everything, including being owed a turn.
test("rule 1: seats connected now outrank every other rule", () => {
  const reason = shelfStateFor({
    conversation: { owedCount: 3, counterpart: "advisor/claude", counterparts: 1, openCount: 5 },
    seatsHere: ["julian", "atlas"],
    active: new Date(NOW).toISOString(),
    now: NOW,
  });
  assert.equal(reason.rule, "here");
  assert.deepEqual(reason.rule === "here" ? reason.seats : null, ["julian", "atlas"]);
});

// §4 rule 2 — and it names the counterpart, because "1 thread waiting on you" does not say who to.
test("rule 2: owed threads name the counterpart and count the rest", () => {
  const reason = shelfStateFor({
    conversation: { owedCount: 2, counterpart: "advisor/claude", counterparts: 2, openCount: 4 },
    seatsHere: [],
    active: new Date(NOW).toISOString(),
    now: NOW,
  });
  assert.deepEqual(reason, { rule: "owed", count: 2, counterpart: "advisor/claude", others: 1 });
});

// §4 rule 4 — open threads, none of them mine.
test("rule 4: open threads owed by nobody here", () => {
  const reason = shelfStateFor({
    conversation: { owedCount: 0, counterpart: null, counterparts: 0, openCount: 3 },
    seatsHere: [],
    active: new Date(NOW).toISOString(),
    now: NOW,
  });
  assert.deepEqual(reason, { rule: "open", count: 3 });
});

// §4 rule 5 — nothing open, and cold. The date is the SERVER'S observation, not a writer's claim.
test("rule 5: quiet since, only past the seven-day line", () => {
  const old = new Date(NOW - QUIET_AFTER_MS - 1).toISOString();
  const reason = shelfStateFor({ conversation: quiet, seatsHere: [], active: old, now: NOW });
  assert.deepEqual(reason, { rule: "quiet", since: old });
});

// §4 rule 6 — a young record with nothing open says NOTHING. Silence, not a shrug.
test("rule 6: a young quiet record has no line at all", () => {
  const fresh = new Date(NOW - 1000).toISOString();
  const reason = shelfStateFor({ conversation: quiet, seatsHere: [], active: fresh, now: NOW });
  assert.deepEqual(reason, { rule: "silent" });
});

// A record the server could not date cannot be called quiet: it has no observation to stand on.
test("rule 5 needs an observation; without one the record is silent, never quiet", () => {
  const reason = shelfStateFor({ conversation: quiet, seatsHere: [], active: undefined, now: NOW });
  assert.deepEqual(reason, { rule: "silent" });
});

// THE HOUSE LAW. "I could not read this" is not "nothing is happening here".
test("an unreadable record reports unknown, never quiet", () => {
  const reason = shelfStateFor({
    conversation: { unknown: "base.json is not JSON" },
    seatsHere: [],
    active: new Date(NOW - QUIET_AFTER_MS - 1).toISOString(),
    now: NOW,
  });
  assert.deepEqual(reason, { rule: "unknown", detail: "base.json is not JSON" });
});

// Presence still wins over a failed read: the butler KNOWS who is connected, whatever the sweep did.
test("presence outranks an unreadable record", () => {
  const reason = shelfStateFor({
    conversation: { unknown: "nope" }, seatsHere: ["julian"], active: undefined, now: NOW,
  });
  assert.equal(reason.rule, "here");
});

// RULING 2, gated: no rule in this kernel derives "unread" from anything. Rule 3 is absent by
// construction, so nothing can accidentally render as "everything is new".
test("there is no unread rule, and no input that could fake one", () => {
  const reason = shelfStateFor({ conversation: quiet, seatsHere: [], active: undefined, now: NOW });
  assert.notEqual(reason.rule, "unread");
});
```

- [ ] **Step 2: Run it and watch it fail**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed/tools/zettel-cli
node --import tsx --test test/shelf-state.test.ts
```

Expected: FAIL — `Cannot find module '../src/shelf-state.ts'`.

- [ ] **Step 3: Write the kernel**

Create `tools/zettel-cli/src/shelf-state.ts`:

```ts
// tools/zettel-cli/src/shelf-state.ts
//
// WHY IS THIS RECORD WHERE IT IS — the shelf's second line, and the band above it.
//
// TWO FUNCTIONS, SPLIT BY COST, because they run in different processes. `conversationOf` replays
// a record through the CRDT and lives in the sweeper child (state-sweeper-child.ts).
// `shelfStateFor` is arithmetic on the result and runs on the server's own thread, because the
// one input it adds -- who is CONNECTED right now -- is knowable only there and is stale the
// moment it crosses a channel.
//
// PRECEDENCE LIVES HERE AND NOWHERE ELSE. The route composes, the pane renders, and neither is
// allowed a rule of its own: a second precedence table is how the band and the line start
// disagreeing about the same record.
//
// RULE 3 OF THE SPEC'S TABLE IS DELIBERATELY ABSENT (ruling, 2026-09-01). "Acts arrived since you
// last read this" needs a durable reader-local last-seen-seq per record, which does not exist --
// the browser's read set (newsprint/web/changes.ts) is scoped to one open page. The spec's own
// note says such a record must fall through to rule 4 or 5 and "must never render as 'everything
// is new', which is the shape this failure takes if unread is derived by subtraction". So there is
// no `unread` variant below and no input from which one could be inferred. See task-board row 94.
import type { Doc } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { unansweredFor } from "./unanswered.ts";

/** §4 rule 5's line. Seven days, chosen to sit past the age column's useful range (`6d` is
 *  legible; `28d` is not). */
export const QUIET_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * What one record's conversation looks like to one reader. The expensive half.
 *
 * `owedCount` CARRIES THE INVOLVED CLAUSE (ruling 1, 2026-09-01): it counts the threads
 * `unansweredFor` returns -- unresolved, somebody else spoke last, AND this reader is involved
 * (replied in it, or is mentioned in it). Measured on this corpus, dropping that clause moves the
 * band from 9 records to 14 and puts `roadmap` in it on 14 threads the reader never touched.
 *
 * `openCount` does NOT carry it, and that asymmetry is the point: rule 4's sentence is "3 threads
 * open, none yours", which is a statement about the whole record, not about this reader's debts.
 */
export interface RecordConversation {
  /** Open threads this reader owes a turn to. The band's predicate is `> 0`. */
  readonly owedCount: number;
  /**
   * Who to, on the last of those threads in document order -- or null when nothing is owed.
   *
   * DOCUMENT ORDER, NOT TIME, and that is deliberate rather than a shortcut. A reply carries no
   * verified time: `meta.time` is whatever clock the writer felt like carrying, and this
   * repository refuses to order on claims. Document order is a fact about the record.
   */
  readonly counterpart: string | null;
  /** How many DISTINCT counterparts are owed, so rule 2 can say "+1" without naming them all. */
  readonly counterparts: number;
  /** Every open thread, whoever they belong to. Rule 4's number. */
  readonly openCount: number;
}

/** A record the sweep could not read. A REASON, never a zeroed `RecordConversation`. */
export interface UnreadableRecord {
  readonly unknown: string;
}

/** §4's table, as a value. The prose lives in the client -- the wire carries structure. */
export type ShelfStateReason =
  | { readonly rule: "here"; readonly seats: readonly string[] }
  | { readonly rule: "owed"; readonly count: number; readonly counterpart: string; readonly others: number }
  | { readonly rule: "open"; readonly count: number }
  | { readonly rule: "quiet"; readonly since: string }
  | { readonly rule: "silent" }
  | { readonly rule: "unknown"; readonly detail: string };

/** One row's worth of state, as `/.shelf/state` publishes it. */
export interface ShelfRecordState {
  /** The record's shelf NAME, the same key `GET /` publishes. Not a path. */
  readonly record: string;
  /** In the band. Exactly `reason.rule === "owed"` -- derived, never set independently. */
  readonly waiting: boolean;
  readonly reason: ShelfStateReason;
}

/**
 * Replay one record and ask what it owes this reader. SECONDS OF ARITHMETIC on a large record;
 * never call this on a thread that holds a seat.
 *
 * ONE DERIVATION. The owed set is `unansweredFor`'s, unchanged and uncopied -- the same function
 * behind `read --unanswered`. The shelf does not get a second opinion about whose turn it is.
 */
export const conversationOf = (doc: Doc, viewer: string): RecordConversation => {
  const owed = unansweredFor(doc, viewer);
  const openCount = readThreads(doc).filter((thread) => !thread.resolved && !thread.deleted).length;
  const distinct = new Set(owed.map((thread) => thread.lastAuthor));
  return {
    owedCount: owed.length,
    counterpart: owed.at(-1)?.lastAuthor ?? null,
    counterparts: distinct.size,
    openCount,
  };
};

export interface ShelfStateInput {
  readonly conversation: RecordConversation | UnreadableRecord;
  /** Seats connected to this record RIGHT NOW, from the butler's own book. */
  readonly seatsHere: readonly string[];
  /** The server's observation of the record's files. Absent when it could not date them. */
  readonly active?: string;
  readonly now: number;
}

const unreadable = (value: RecordConversation | UnreadableRecord): value is UnreadableRecord =>
  (value as UnreadableRecord).unknown !== undefined;

/**
 * §4's precedence, most urgent first. THE FIRST RULE THAT APPLIES WINS; the rest are not shown.
 *
 * Presence is checked before the read is even consulted, because it is the one fact that is true
 * regardless of whether the sweep succeeded -- a record with somebody in it is not "unknown".
 */
export const shelfStateFor = (input: ShelfStateInput): ShelfStateReason => {
  // 1. Somebody is here.
  if (input.seatsHere.length > 0) return { rule: "here", seats: input.seatsHere };

  // The read failed. Say so; do not fall through to a rule that would sound like an answer.
  if (unreadable(input.conversation)) return { rule: "unknown", detail: input.conversation.unknown };

  const { owedCount, counterpart, counterparts, openCount } = input.conversation;

  // 2. This reader owes a turn.
  if (owedCount > 0 && counterpart !== null) {
    return { rule: "owed", count: owedCount, counterpart, others: Math.max(0, counterparts - 1) };
  }

  // 4. Open threads, none of them this reader's. (3 is absent by ruling; see the header.)
  if (openCount > 0) return { rule: "open", count: openCount };

  // 5. Nothing open, and cold -- but ONLY against a real observation. A record the server could
  //    not date has nothing to be quiet since, and "quiet" would be a claim it cannot support.
  if (input.active !== undefined) {
    const seen = Date.parse(input.active);
    if (Number.isFinite(seen) && input.now - seen > QUIET_AFTER_MS) {
      return { rule: "quiet", since: input.active };
    }
  }

  // 6. Silence, not a shrug.
  return { rule: "silent" };
};

/** The band's membership, in one place so the route and the pane cannot each invent it. */
export const isWaiting = (reason: ShelfStateReason): boolean => reason.rule === "owed";
```

- [ ] **Step 4: Run the tests and watch them pass**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed/tools/zettel-cli
node --import tsx --test test/shelf-state.test.ts
```

Expected: PASS, 9 tests.

- [ ] **Step 5: Typecheck**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
npx tsc --noEmit -p tools/zettel-cli/tsconfig.json
```

Expected: no output.

- [ ] **Step 6: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
git add tools/zettel-cli/src/shelf-state.ts tools/zettel-cli/test/shelf-state.test.ts
git commit -m "feat(cli): the shelf's state, as one derivation and one precedence"
```

---

### Task 2: The sweeper — the arithmetic, in a process with nothing else to do

**Files:**
- Create: `tools/zettel-cli/src/state-sweeper-child.ts`, `tools/zettel-cli/src/state-sweeper.ts`
- Modify: `tools/zettel-cli/src/paths.ts` (after `linksSweeperEntry`, line 86-87)
- Test: `tools/zettel-cli/test/state-sweeper.test.ts`

**Interfaces:**
- Consumes: `conversationOf`, `RecordConversation` (Task 1); `spawnArgsFor` from `./paths.ts`; `readDir` from `./doc-io.ts`; `loadDoc` from `@zettel/collaboration`.
- Produces: `StateSweeper` with `conversationsFor(paths, viewer): Promise<ReadonlyMap<string, RecordConversation | UnreadableRecord>>`, `pid(): number | null`, `close(): void`; and `createStateSweeper(start?)`. Task 4 holds one of these.

- [ ] **Step 1: Add the entry path**

In `tools/zettel-cli/src/paths.ts`, directly after `linksSweeperEntry` (line 86-87):

```ts
// The STATE SWEEPER, the second thing a server starts that is not a server. Same reason as the
// link sweeper above and the same story about how this package starts a copy of itself: reading
// every record's threads is 3.31s of CRDT replay across this repository's own shelf (measured
// 2026-09-01, 38 records), and node is single-threaded.
export const stateSweeperEntry = (): string =>
  BUNDLED ? join(HERE, "state-sweeper-child.js") : join(HERE, "state-sweeper-child.ts");
```

- [ ] **Step 2: Write the failing test**

Create `tools/zettel-cli/test/state-sweeper.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStateSweeper } from "../src/state-sweeper.ts";

// A record on disk with one thread, opened by `other`, so `julian` is involved via a mention.
const recordWith = (dir: string, files: Record<string, string>, base = '{"markOps":[],"runs":[],"v":0}'): string => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), base);
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, "txns", name), body);
  return dir;
};

const scratch = (): string => mkdtempSync(join(tmpdir(), "zettel-state-sweeper-"));

// THE GATE THAT MATTERS. An ANSWER alone would pass just as well if this ran in the caller's own
// loop, which is the entire defect this process exists to prevent. A pid that is not ours is the
// only observable difference between "off the thread" and "off the thread in the comments".
test("the sweep runs in a process that is not this one", async () => {
  const root = scratch();
  const dir = recordWith(join(root, "a.zettel"), {});
  const sweeper = createStateSweeper();
  try {
    assert.equal(sweeper.pid(), null, "nothing is spawned before the first question");
    await sweeper.conversationsFor([dir], "julian");
    const pid = sweeper.pid();
    assert.notEqual(pid, null, "a question starts a sweeper");
    assert.notEqual(pid, process.pid, "and it is not this process");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// ABSENCE REFUSES. A record that will not load is reported as UNKNOWN against its own path --
// never omitted, and never zeroed into "nothing is happening here".
test("a record that will not load reports unknown, not an empty conversation", async () => {
  const root = scratch();
  const good = recordWith(join(root, "good.zettel"), {});
  const bad = recordWith(join(root, "bad.zettel"), {}, "{ this is not json");
  const sweeper = createStateSweeper();
  try {
    const answer = await sweeper.conversationsFor([good, bad], "julian");
    assert.equal(answer.size, 2, "every path asked about comes back");
    const badState = answer.get(bad);
    assert.ok(badState !== undefined && "unknown" in badState, "the bad record is unknown");
    const goodState = answer.get(good);
    assert.ok(goodState !== undefined && !("unknown" in goodState), "the good record is not");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// A CLOSED SWEEPER REFUSES; it does not quietly respawn and answer as if nothing happened.
test("a closed sweeper refuses the next question", async () => {
  const sweeper = createStateSweeper();
  sweeper.close();
  await assert.rejects(() => sweeper.conversationsFor([], "julian"), /closed/);
});

// THE CACHE IS KEYED BY TXN COUNT -- the only cheap thing that changes when a record changes.
// A re-poll of an unchanged shelf must not replay anything, which is observable as the child
// reporting the work it actually did.
test("a second question about an unchanged record does no second replay", async () => {
  const root = scratch();
  const dir = recordWith(join(root, "a.zettel"), {});
  const sweeper = createStateSweeper();
  try {
    const first = await sweeper.conversationsFor([dir], "julian");
    const second = await sweeper.conversationsFor([dir], "julian");
    assert.deepEqual(second.get(dir), first.get(dir), "the same answer");
    assert.equal(sweeper.replays(), 1, "and it was replayed once, not twice");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// A NEW TXN INVALIDATES IT, or the cache is a lie that gets more wrong the longer a server runs.
test("a landed txn re-reads that record", async () => {
  const root = scratch();
  const dir = recordWith(join(root, "a.zettel"), {});
  const sweeper = createStateSweeper();
  try {
    await sweeper.conversationsFor([dir], "julian");
    writeFileSync(join(dir, "txns", "julian.0.json"), "{}");
    await sweeper.conversationsFor([dir], "julian");
    assert.equal(sweeper.replays(), 2, "the count moved, so the record was re-read");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// THE VIEWER IS PART OF THE KEY. "What does julian owe" and "what does atlas owe" are different
// questions about the same bytes, and a cache that forgets this answers the wrong person.
test("a different viewer is a different question", async () => {
  const root = scratch();
  const dir = recordWith(join(root, "a.zettel"), {});
  const sweeper = createStateSweeper();
  try {
    await sweeper.conversationsFor([dir], "julian");
    await sweeper.conversationsFor([dir], "atlas");
    assert.equal(sweeper.replays(), 2, "the second viewer got their own reading");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});
```

- [ ] **Step 3: Run it and watch it fail**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed/tools/zettel-cli
node --import tsx --test test/state-sweeper.test.ts
```

Expected: FAIL — `Cannot find module '../src/state-sweeper.ts'`.

- [ ] **Step 4: Write the child**

Create `tools/zettel-cli/src/state-sweeper-child.ts`:

```ts
// tools/zettel-cli/src/state-sweeper-child.ts
//
// THE SHELF'S STATE, IN A PROCESS THAT HAS NOTHING ELSE TO DO.
//
// WHY A PROCESS AND NOT AN await -- the same reason links-sweeper-child.ts gives, measured for
// this question rather than inherited: reading every record's threads on this repository's own
// shelf is 3.31s of CRDT replay across 38 records (2026-09-01). It is not slow because it waits;
// it is arithmetic on a core, and there is no arrangement of awaits that lets a single-threaded
// process answer a seat while it is doing that.
//
// A PROCESS RATHER THAN A WORKER THREAD, for the boring reason its sibling gives: this package
// runs from source through the tsx loader and from a tarball as bundled JS, and `spawnArgsFor`
// already knows how to start each. A worker_thread does not inherit tsx's resolver.
//
// THE CACHE LIVES HERE, not in the butler, so the second question about any record is answered
// warm. Keyed by (viewer, txn count): the viewer because "what does julian owe" and "what does
// atlas owe" are different questions about the same bytes, and the count because it is the only
// cheap thing that changes when a record changes. Nothing on disk; reading never writes.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { loadDoc } from "@zettel/collaboration";
import { readDir } from "./doc-io.ts";
import { conversationOf, type RecordConversation, type UnreadableRecord } from "./shelf-state.ts";

/** One question: which records, for whom. Paths, because a name is a fact about a shelf. */
export interface StateRequest {
  readonly id: number;
  readonly paths: readonly string[];
  readonly viewer: string;
}

export interface StateReply {
  readonly id: number;
  /** One entry per path asked about, in the same order. Never short, never reordered. */
  readonly states: readonly (RecordConversation | UnreadableRecord)[];
  /** How many records this call actually replayed, cache misses only. The cost gate reads it. */
  readonly replays: number;
}

// NOTHING BUT TYPES IS EXPORTED ABOVE THIS LINE, and nothing but types may be: everything below
// runs at import, so a value exported from here would be a value nobody can import without
// starting a sweeper. The client reaches this module through `import type` only, which is erased.

if (process.send === undefined) {
  process.stderr.write("zettel: state-sweeper is spawned with an IPC channel by a server; it has no command line\n");
  process.exit(2);
}

const send = process.send.bind(process);

// WHO THIS PROCESS WAS BORN UNDER, read once, at the only moment it is still true. Asked this way
// rather than `ppid === 1` because the reaper a dead parent's children are handed to is the
// platform's business and none of it is this program's to predict.
const BORN_UNDER = process.ppid;
const orphaned = (): boolean => process.ppid !== BORN_UNDER;

const txnCount = (dir: string): number => {
  try {
    return readdirSync(join(dir, "txns")).length;
  } catch {
    return -1; // no txns directory is a real state, and a distinct one from "zero txns"
  }
};

interface Cached {
  readonly viewer: string;
  readonly count: number;
  readonly state: RecordConversation | UnreadableRecord;
}
const cache = new Map<string, Cached>();

let replays = 0;

const stateOf = (dir: string, viewer: string): RecordConversation | UnreadableRecord => {
  const count = txnCount(dir);
  const hit = cache.get(dir);
  if (hit !== undefined && hit.viewer === viewer && hit.count === count) return hit.state;
  replays++;
  let state: RecordConversation | UnreadableRecord;
  try {
    const { baseJson, txns } = readDir(dir);
    state = conversationOf(loadDoc(baseJson, txns), viewer);
  } catch (err) {
    // ONE RECORD'S FAILURE, NOT THE SWEEP'S. Reported against its own path so the shelf can say
    // "unknown" about exactly this row and stay truthful about every other one.
    state = { unknown: err instanceof Error ? err.message : String(err) };
  }
  cache.set(dir, { viewer, count, state });
  return state;
};

process.on("message", (raw: unknown) => {
  const request = raw as StateRequest;
  const before = replays;
  const states: (RecordConversation | UnreadableRecord)[] = [];
  for (const dir of request.paths) {
    // THE RECORD BOUNDARY IS WHERE AN ORPHAN BECOMES CHECKABLE WITHOUT A LOOP. `disconnect` is an
    // event and this sweep is not an await, so a child whose server was SIGKILLed mid-sweep would
    // otherwise finish the whole shelf as an orphan. This bounds that at one record's replay --
    // the honest limit of what a process can promise about a signal its parent never sent.
    if (orphaned()) process.exit(0);
    states.push(stateOf(dir, request.viewer));
  }
  send({ id: request.id, states, replays: replays - before } satisfies StateReply);
});

// THE PARENT IS THE ONLY REASON THIS EXISTS. `disconnect` fires when the channel closes, which
// includes the parent being killed outright. It covers an IDLE sweeper, which is the only kind
// that can hear it; a sweeping one is covered by the `orphaned()` check above.
process.on("disconnect", () => { process.exit(0); });
```

- [ ] **Step 5: Write the client**

Create `tools/zettel-cli/src/state-sweeper.ts`:

```ts
// tools/zettel-cli/src/state-sweeper.ts
//
// The near end of the state-sweeper channel: what a server holds so that "what does this shelf
// owe me" never runs on the thread that holds the seats. See state-sweeper-child.ts for why this
// is a process. Modelled on links-sweeper.ts deliberately, including its refusal discipline --
// "nothing is owed" and "I could not look" are different answers.
import { spawn, type ChildProcess } from "node:child_process";
import { stateSweeperEntry, spawnArgsFor } from "./paths.ts";
import type { StateReply, StateRequest } from "./state-sweeper-child.ts";
import type { RecordConversation, UnreadableRecord } from "./shelf-state.ts";

export type RecordState = RecordConversation | UnreadableRecord;

export interface StateSweeper {
  /**
   * Every named record's conversation, for this viewer, swept elsewhere.
   *
   * REJECTS rather than resolving empty when the sweep could not be RUN at all -- a dead child, a
   * channel that will not carry. A single record that will not LOAD is a different thing and comes
   * back as its own `unknown` entry: the shelf can still render every other row.
   */
  conversationsFor(paths: readonly string[], viewer: string): Promise<ReadonlyMap<string, RecordState>>;
  /**
   * The pid currently sweeping, or null if nothing has been asked yet.
   *
   * INSTRUMENTATION WITH A JOB: a test that only asserted the ANSWER would pass just as well if
   * this ran in the caller's own loop, which is the entire defect.
   */
  pid(): number | null;
  /** How many records have actually been replayed, cumulative. The cache gate reads this. */
  replays(): number;
  /** Stop sweeping and let the process go. Idempotent; a later question refuses rather than respawns. */
  close(): void;
}

export type SpawnSweeper = () => ChildProcess;

const spawnSweeper: SpawnSweeper = () =>
  spawn(process.execPath, spawnArgsFor(stateSweeperEntry()), {
    // stderr inherited: a sweeper that cannot start should say so where the operator is already
    // looking, rather than into a pipe nobody drains.
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });

export const createStateSweeper = (start: SpawnSweeper = spawnSweeper): StateSweeper => {
  let child: ChildProcess | null = null;
  let closed = false;
  let nextId = 0;
  let replayed = 0;
  const pending = new Map<number, {
    paths: readonly string[];
    resolve: (states: ReadonlyMap<string, RecordState>) => void;
    reject: (err: Error) => void;
  }>();

  /**
   * AN OUTSTANDING QUESTION IS A REASON TO STAY ALIVE; AN IDLE SWEEPER IS NOT. The IPC channel is
   * a libuv handle, so a referenced one keeps its owner's loop running: left referenced, a butler
   * that had answered one shelf-state request would never exit again. Unreferenced
   * unconditionally, the opposite failure -- a caller with no other handle empties its loop while
   * the sweep is still running and exits with the promise unsettled.
   */
  const tune = (): void => {
    if (pending.size > 0) child?.channel?.ref();
    else child?.channel?.unref();
  };

  const forget = (id: number): void => {
    pending.delete(id);
    tune();
  };

  const drop = (why: string, dead: ChildProcess): void => {
    if (child === dead) child = null;
    const waiting = [...pending.values()];
    pending.clear();
    for (const one of waiting) one.reject(new Error(why));
  };

  const living = (): ChildProcess => {
    if (child !== null) return child;
    const started = start();
    started.on("message", (raw: unknown) => {
      const reply = raw as StateReply;
      const waiting = pending.get(reply.id);
      if (waiting === undefined) return; // an answer to a question already abandoned
      forget(reply.id);
      replayed += reply.replays;
      // THE CHILD ANSWERS IN THE ORDER IT WAS ASKED, so the map is built here rather than crossing
      // the channel: a Map does not survive JSON, and rebuilding it from the caller's own path
      // list is what keeps "every path asked about comes back" checkable.
      const out = new Map<string, RecordState>();
      waiting.paths.forEach((path, at) => {
        const state = reply.states[at];
        if (state !== undefined) out.set(path, state);
      });
      waiting.resolve(out);
    });
    started.on("error", (err: Error) => drop(`the state sweeper could not be started: ${err.message}`, started));
    started.on("exit", (code, signal) => drop(`the state sweeper stopped (code ${code}, signal ${signal})`, started));
    // The PROCESS handle is unreferenced for good: a live sweeper waiting for its next question is
    // not a reason for anybody's loop to keep turning. Its CHANNEL is referenced only while a
    // question is outstanding -- see `tune`.
    started.unref();
    child = started;
    tune();
    return started;
  };

  return {
    conversationsFor: (paths, viewer) =>
      new Promise((resolve, reject) => {
        if (closed) return void reject(new Error("this state sweeper is closed"));
        const id = nextId++;
        const request: StateRequest = { id, paths, viewer };
        pending.set(id, { paths, resolve, reject });
        const sweeper = living();
        tune();
        // `send` is asynchronous and its callback is the only place a write failure surfaces --
        // an unchecked send on a broken channel loses the question in silence.
        sweeper.send(request, (err) => {
          if (err === null || !pending.has(id)) return;
          forget(id);
          reject(new Error(`the state sweeper could not be reached: ${err.message}`));
        });
      }),
    pid: () => child?.pid ?? null,
    replays: () => replayed,
    close: () => {
      closed = true;
      const dead = child;
      child = null;
      if (dead === null) return;
      drop("the state sweeper was closed while this question was outstanding", dead);
      dead.kill();
    },
  };
};
```

- [ ] **Step 6: Run the tests and watch them pass**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed/tools/zettel-cli
node --import tsx --test test/state-sweeper.test.ts
```

Expected: PASS, 6 tests.

- [ ] **Step 7: Prove the off-thread gate can actually fail**

Red-first discipline: a pid assertion that would pass anyway gates nothing. Temporarily make `createStateSweeper` compute in-process (replace the `conversationsFor` body with a direct `stateOf` loop), re-run, and confirm the first test **fails** on `and it is not this process`. Then revert.

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
git diff --stat   # must be empty after reverting the probe
```

- [ ] **Step 8: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
git add tools/zettel-cli/src/state-sweeper.ts tools/zettel-cli/src/state-sweeper-child.ts \
        tools/zettel-cli/src/paths.ts tools/zettel-cli/test/state-sweeper.test.ts
git commit -m "feat(cli): sweep the shelf's state in a process with nothing else to do"
```

---

### Task 3: Presence — the half that is free and always current

**Files:**
- Modify: `tools/butler/src/server.ts:335-344` (the `ServedRecord` interface, and its construction)
- Test: `tools/butler/test/` — follow the directory's existing convention; if the butler has no test dir, add the assertion to `tools/newsprint/web/documents-pane.test.ts` in Task 6 instead and note it here.

**Interfaces:**
- Consumes: `rosterSeats`, `SeatBook` from `./clients.ts` (already imported by `server.ts`).
- Produces: `ServedRecord.seatsHere(): readonly string[]`. Task 4 calls it.

- [ ] **Step 1: Widen the interface**

In `tools/butler/src/server.ts`, add to `ServedRecord` (line 335):

```ts
  /**
   * The seats connected to this record right now, from this process's own book.
   *
   * RULE 1 OF THE SHELF'S STATE TABLE DOES NOT GO THROUGH THE SWEEPER, and this is why: presence
   * is knowable only here, it is free, and it is stale the moment it crosses a channel. The
   * sweeper answers what the FILES say; this answers who is looking at them.
   */
  readonly seatsHere: () => readonly string[];
```

- [ ] **Step 2: Implement it where the record is built**

In the object `createRecord` returns, beside `handle` and `close`:

```ts
    seatsHere: () => rosterSeats(book),
```

- [ ] **Step 3: Typecheck**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
npx tsc --noEmit -p tools/butler/tsconfig.json
```

Expected: no output. If `ServedRecord` is constructed anywhere else, the compiler names those sites — add `seatsHere` to each.

- [ ] **Step 4: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
git add tools/butler/src/server.ts
git commit -m "feat(butler): a served record can say who is in it"
```

---

### Task 4: The route — `GET /.shelf/state`

**Files:**
- Modify: `tools/butler/src/serve.ts` — the constant block near line 321, the sweeper holding near line 12, and a new route beside the `ARRANGEMENT` branch at line 1045.

**Interfaces:**
- Consumes: `createStateSweeper`, `StateSweeper` (Task 2); `shelfStateFor`, `isWaiting`, `ShelfRecordState` (Task 1); `ServedRecord.seatsHere` (Task 3).
- Produces: `GET /.shelf/state?as=<viewer>` answering `{"states": ShelfRecordState[]}` or a 4xx/5xx with `{"error": string}`.

- [ ] **Step 1: Import and hold the sweeper**

`serve.ts` already imports `createLinkSweeper` from `../../zettel-cli/src/links-sweeper.ts` (line 12) — the state sweeper joins it on exactly the same footing, and for the same reason: the CLIENT is dependency-light (it reaches its child through `import type` only, which is erased), so the butler's zero-dependency law is not broken by holding one.

Beside the existing import:

```ts
import { createStateSweeper, type StateSweeper } from "../../zettel-cli/src/state-sweeper.ts";
```

And the type-only import of the kernel, beside the existing `import type { Arrangement }`:

```ts
// TYPE ONLY, plus two PURE functions. `shelfStateFor`/`isWaiting` import nothing but types
// themselves (see shelf-state.ts's header) -- the expensive half, `conversationOf`, is reached
// only from inside the sweeper child, never from this file.
import { shelfStateFor, isWaiting, type ShelfRecordState } from "../../zettel-cli/src/shelf-state.ts";
```

Beside the existing lazily-created `linkSweeper`, hold one the same way (one per server, started on the first question, closed with the server).

- [ ] **Step 2: Add the route constant**

Beside `const ARRANGEMENT = "/.shelf/arrangement";` (line 321):

```ts
/** Where a client asks what the shelf owes it. Dot-prefixed like ARRANGEMENT, for the same
 *  reason: it cannot collide with a record name. */
const SHELF_STATE = "/.shelf/state";
```

- [ ] **Step 3: Add the route**

Directly after the `ARRANGEMENT` branch (which ends at line 1059):

```ts
    // THE SHELF'S STATE (shelf-state spec §6), PHASE TWO. `GET /` is unchanged and still answers
    // immediately; this answers the derived state afterwards and the pane fills it in. A slow or
    // failed phase two must leave a working shelf with no state lines -- never a blank pane.
    //
    // TWO SOURCES, JOINED HERE AND ONLY HERE. The sweeper says what the FILES say (seconds of
    // replay, off this thread); `seatsHere` says who is CONNECTED (free, in-process, and stale the
    // instant it crosses a channel). `shelfStateFor` owns the precedence between them.
    if (pathname === SHELF_STATE) {
      if (req.method !== "GET") {
        return sendJson(res, 405, JSON.stringify({ error: `the shelf's state is a GET; ${req.method} is not answered here` }));
      }
      // THE VIEWER IS THE QUESTION. "What is owed" is meaningless without knowing to whom, and
      // guessing a seat would answer a question nobody asked -- so this refuses rather than
      // defaulting. `?as=` is the same self-claim the presence roster already takes.
      const viewer = url.searchParams.get("as");
      if (viewer === null || viewer === "") {
        return sendJson(res, 400, JSON.stringify({ error: "the shelf's state is per-reader; name one with ?as=<seat>" }));
      }
      const shelf = currentShelf();
      const paths = shelf.docs.map((doc) => doc.path);
      // NOT `await`. THE ROUTER IS SYNCHRONOUS -- `createServer` calls `route(req, res)` inside a
      // try/catch (serve.ts:1198) and never awaits it, so an `async route` would return a promise
      // into a `void` context and its rejections would escape that catch entirely. `/backlinks`
      // (line 1113) already solved this: `void ...then(onResolved, onRejected)`, with the failure
      // arm answering rather than throwing. Same shape here, for the same reason.
      void stateSweeper().conversationsFor(paths, viewer).then(
        (swept) => {
          const states: ShelfRecordState[] = shelf.docs.map((doc) => {
            const conversation = swept.get(doc.path) ?? { unknown: "this record was not in the sweep's answer" };
            // PRESENCE IS READ FROM RECORDS ALREADY SERVED, NEVER `recordFor(dir)`. That function
            // CREATES a served record -- a watcher, an event log, a seat book -- so asking it
            // about presence would spin up that machinery for all 38 records just to be told
            // nobody is there. `records` is keyed by `doc.path` (verified: its only caller is
            // `recordFor(doc.path)` at line 1170), and a record nobody has opened has no entry --
            // which correctly means no seats.
            const seatsHere = records.get(doc.path)?.seatsHere() ?? [];
            const reason = shelfStateFor({
              conversation,
              seatsHere,
              // TWO SPELLINGS OF ABSENCE MEET HERE, AND THIS IS THE ONLY PLACE THEY DO.
              // `newestActivity` returns `string | null` (serve.ts:345); `ShelfStateInput.active`
              // is optional-undefined. Both mean the same thing -- the server has no observation
              // of when this record last changed -- and rule 5 refuses to call a record "quiet"
              // without one either way. Converted here rather than widened at the kernel, because
              // a seam where two absences meet is exactly where somebody eventually types `!` to
              // make a compiler error go away.
              active: newestActivity(doc.path) ?? undefined,
              now: Date.now(),
            });
            return { record: doc.name, waiting: isWaiting(reason), reason };
          });
          sendJson(res, 200, JSON.stringify({ states }));
        },
        // THE SWEEP COULD NOT BE RUN AT ALL. A 503 WITH A SENTENCE, never `{states: []}` --
        // "nothing is owed" and "I could not look" are different answers, and the client is built
        // to tell them apart.
        (err: Error) => sendJson(res, 503, JSON.stringify({ error: `the shelf's state could not be swept: ${err.message}` })),
      );
      return;
    }
```

> **Both of this task's structural risks were checked before dispatch, so neither is yours to discover:** the router is synchronous (hence the `.then` shape above, not `await`), and `records` is keyed by `doc.path` (its only caller is `recordFor(doc.path)` at line 1170). Do not "simplify" the route to `await` — `route` is called in a `void` context and an async one would leak its rejections past the server's catch.

- [ ] **Step 4: Close the sweeper with the server**

Wherever `linkSweeper.close()` is called during teardown, close this one beside it. Grep:

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
grep -n "linkSweeper" tools/butler/src/serve.ts
```

Every site that mentions the link sweeper needs a sibling line — a sweeper the server forgets to close is exactly the orphan class this repo has counted twice.

- [ ] **Step 5: Typecheck and run the butler's suite**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
npx tsc --noEmit -p tools/butler/tsconfig.json
cd tools/zettel-cli; node --import tsx --test test/*.test.ts 2>&1 | tail -20
```

Expected: typecheck silent; the CLI suite no worse than the baseline recorded in Task 0's notes.

- [ ] **Step 6: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
git add tools/butler/src/serve.ts
git commit -m "feat(butler): GET /.shelf/state — what the shelf owes this reader"
```

---

### Task 5: The client — fetch, refuse, and render a sentence

**Files:**
- Create: `tools/newsprint/web/shelf-state.ts`
- Test: `tools/newsprint/web/shelf-state.test.ts`

**Interfaces:**
- Consumes: the wire shape from Task 4.
- Produces: `ShelfState`, `fetchShelfState(origin, viewer, doFetch?)`, `stateSentence(reason)`. Task 6 calls both.

- [ ] **Step 1: Write the failing test**

Create `tools/newsprint/web/shelf-state.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { fetchShelfState, stateSentence } from "./shelf-state.ts";

const ok = (body: unknown): typeof fetch =>
  (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;

describe("fetchShelfState", () => {
  it("carries the states a server answered with", async () => {
    const answer = await fetchShelfState("http://x", "julian", ok({
      states: [{ record: "margin", waiting: true, reason: { rule: "owed", count: 2, counterpart: "advisor/claude", others: 1 } }],
    }));
    expect(answer.error).toBeUndefined();
    expect(answer.states).toHaveLength(1);
    expect(answer.states[0]!.record).toBe("margin");
  });

  // ABSENCE REFUSES. Every failure carries BOTH an empty list and a reason, and no path returns
  // an empty list silently -- the same law documents.ts is built around.
  it("refuses with a sentence when the server cannot be reached", async () => {
    const dead = (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
    const answer = await fetchShelfState("http://x", "julian", dead);
    expect(answer.states).toEqual([]);
    expect(answer.error).toContain("ECONNREFUSED");
    expect(answer.error).toContain("unknown, not empty");
  });

  it("refuses on a non-ok status rather than reporting nothing owed", async () => {
    const boom = (async () => new Response("no", { status: 503 })) as unknown as typeof fetch;
    const answer = await fetchShelfState("http://x", "julian", boom);
    expect(answer.states).toEqual([]);
    expect(answer.error).toContain("503");
  });

  // THE SHAPE IS CHECKED, NOT ASSERTED. `body as ...` compiles for a string and iterates to zero
  // states, which is how a server's complaint becomes "nothing is owed".
  it("refuses a body that is not a state list", async () => {
    const answer = await fetchShelfState("http://x", "julian", ok({ states: "everything is fine" }));
    expect(answer.states).toEqual([]);
    expect(answer.error).toContain("was not a shelf state");
  });

  it("names the viewer in the query, because the answer is per-reader", async () => {
    let asked = "";
    const spy = (async (url: string) => {
      asked = url;
      return new Response(JSON.stringify({ states: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    await fetchShelfState("http://x", "cc/gloss-review", spy);
    expect(asked).toContain("as=cc%2Fgloss-review");
  });
});

describe("stateSentence", () => {
  it("rule 1 puts the reader first and joins the rest", () => {
    expect(stateSentence({ rule: "here", seats: ["julian", "atlas", "rachel"] }, "julian"))
      .toBe("you, atlas and rachel are here");
  });

  it("rule 1 without the reader names only the others", () => {
    expect(stateSentence({ rule: "here", seats: ["atlas"] }, "julian")).toBe("atlas is here");
  });

  it("rule 2 names the counterpart", () => {
    expect(stateSentence({ rule: "owed", count: 1, counterpart: "advisor/claude", others: 0 }, "julian"))
      .toBe("1 thread waiting on you — advisor/claude");
  });

  it("rule 2 counts the counterparts it does not name", () => {
    expect(stateSentence({ rule: "owed", count: 2, counterpart: "advisor/claude", others: 1 }, "julian"))
      .toBe("2 threads waiting on you — advisor/claude +1");
  });

  it("rule 4 says whose the open threads are not", () => {
    expect(stateSentence({ rule: "open", count: 3 }, "julian")).toBe("3 threads open, none yours");
  });

  it("rule 5 dates the silence", () => {
    expect(stateSentence({ rule: "quiet", since: "2026-08-12T09:00:00Z" }, "julian"))
      .toBe("quiet since 12 August");
  });

  // RULE 6 IS SILENCE, NOT A SHRUG. Null, so the view renders no element at all.
  it("rule 6 has no sentence", () => {
    expect(stateSentence({ rule: "silent" }, "julian")).toBeNull();
  });

  // ...and an unreadable record says so, rather than borrowing rule 5's calm.
  it("an unknown record does not sound quiet", () => {
    const said = stateSentence({ rule: "unknown", detail: "base.json is not JSON" }, "julian");
    expect(said).toContain("could not be read");
    expect(said).not.toContain("quiet");
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
npx vitest run tools/newsprint/web/shelf-state.test.ts
```

Expected: FAIL — cannot resolve `./shelf-state.ts`.

- [ ] **Step 3: Write the module**

Create `tools/newsprint/web/shelf-state.ts`:

```ts
// tools/newsprint/web/shelf-state.ts
//
// WHY IS THIS RECORD WHERE IT IS -- phase two of the shelf, kept DOM-free because both of its
// interesting answers are failures, and a failure you can only observe by rendering it is a
// failure nobody writes a test for. Same discipline as documents.ts, which this file sits beside.
//
// ABSENCE REFUSES; IT NEVER SUBSTITUTES. `fetchShelfState` cannot throw -- a rejected poll must
// not take the pane's render down -- and the cheap way to get that is `catch { return [] }`,
// which is exactly the defect. An empty list is a CLAIM: the server was reached and nothing is
// owed. A failed read has no claim to make, so it carries a sentence instead.

/** §4's table as it crosses the wire. The PROSE is built here; the server sends structure. */
export type ShelfStateReason =
  | { readonly rule: "here"; readonly seats: readonly string[] }
  | { readonly rule: "owed"; readonly count: number; readonly counterpart: string; readonly others: number }
  | { readonly rule: "open"; readonly count: number }
  | { readonly rule: "quiet"; readonly since: string }
  | { readonly rule: "silent" }
  | { readonly rule: "unknown"; readonly detail: string };

export interface ShelfState {
  readonly record: string;
  readonly waiting: boolean;
  readonly reason: ShelfStateReason;
}

const UNKNOWN = "The shelf's state is unknown, not empty.";

const isReason = (value: unknown): value is ShelfStateReason => {
  if (typeof value !== "object" || value === null) return false;
  const rule = (value as { rule?: unknown }).rule;
  return rule === "here" || rule === "owed" || rule === "open"
    || rule === "quiet" || rule === "silent" || rule === "unknown";
};

const isState = (value: unknown): value is ShelfState =>
  typeof value === "object" && value !== null
  && typeof (value as { record?: unknown }).record === "string"
  && typeof (value as { waiting?: unknown }).waiting === "boolean"
  && isReason((value as { reason?: unknown }).reason);

export const fetchShelfState = async (
  origin: string,
  viewer: string,
  doFetch: typeof fetch = fetch,
): Promise<{ states: readonly ShelfState[]; error?: string }> => {
  const refuse = (error: string) => ({ states: [], error: `${error} ${UNKNOWN}` });
  let url: string;
  try {
    const built = new URL("/.shelf/state", origin);
    // THE VIEWER IS THE QUESTION, and the server refuses without it. Encoded, because a seat
    // carries a slash (`cc/gloss-review`) and an unencoded one would name a different path.
    built.searchParams.set("as", viewer);
    url = built.toString();
  } catch {
    return refuse(`Cannot work out a shelf-state URL from ${JSON.stringify(origin)}.`);
  }
  let response: Response;
  try {
    response = await doFetch(url);
  } catch (thrown) {
    const detail = thrown instanceof Error ? thrown.message : String(thrown);
    return refuse(`Could not reach ${url} for the shelf's state (${detail}).`);
  }
  if (!response.ok) return refuse(`${url} answered ${response.status} for the shelf's state.`);
  let body: unknown;
  try {
    body = await response.json();
  } catch (thrown) {
    const detail = thrown instanceof Error ? thrown.message : String(thrown);
    return refuse(`The shelf's state from ${url} was not readable JSON (${detail}).`);
  }
  const envelope = body as { states?: unknown };
  if (typeof body !== "object" || body === null
    || !Array.isArray(envelope.states) || !envelope.states.every(isState)) {
    return refuse(`The state from ${url} was not a shelf state.`);
  }
  return { states: envelope.states };
};

/** `["a","b","c"]` -> `"a, b and c"`. An Oxford-less join, because this is a sentence, not a list. */
const andJoin = (parts: readonly string[]): string =>
  parts.length <= 1 ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** `2026-08-12T09:00:00Z` -> `12 August`. No year: rule 5 fires at seven days, so the year is
 *  noise on every row it can appear on. */
const dayAndMonth = (iso: string): string => {
  const when = new Date(iso);
  return `${when.getUTCDate()} ${when.toLocaleString("en-GB", { month: "long", timeZone: "UTC" })}`;
};

/**
 * §4's sentence for one row. ONE SENTENCE, NEVER TWO -- the table's own rule.
 *
 * Returns null for rule 6, so the view renders no element rather than an empty one: a young
 * record with nothing open has nothing to say and says nothing.
 */
export const stateSentence = (reason: ShelfStateReason, viewer: string): string | null => {
  switch (reason.rule) {
    case "here": {
      // THE READER COMES FIRST AND IS CALLED "you". A roster that names you in third person reads
      // as a stranger's list of strangers.
      const others = reason.seats.filter((seat) => seat !== viewer);
      const here = reason.seats.includes(viewer) ? ["you", ...others] : others;
      if (here.length === 0) return null;
      return `${andJoin(here)} ${here.length === 1 && here[0] !== "you" ? "is" : "are"} here`;
    }
    case "owed": {
      const tail = reason.others > 0 ? ` +${reason.others}` : "";
      return `${plural(reason.count, "thread", "threads")} waiting on you — ${reason.counterpart}${tail}`;
    }
    case "open":
      return `${plural(reason.count, "thread", "threads")} open, none yours`;
    case "quiet":
      return `quiet since ${dayAndMonth(reason.since)}`;
    case "silent":
      return null;
    case "unknown":
      // NOT rule 5's calm. This row's conversation could not be read, and saying "quiet" here is
      // the exact substitution the house law forbids.
      return `this record could not be read — ${reason.detail}`;
  }
};
```

- [ ] **Step 4: Run the tests and watch them pass**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
npx vitest run tools/newsprint/web/shelf-state.test.ts
```

Expected: PASS, 14 tests. If `stateSentence`'s "here" branch trips on the single-other case, fix the verb agreement rather than the test — `atlas is here` and `you and atlas are here` are both required.

- [ ] **Step 5: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
git add tools/newsprint/web/shelf-state.ts tools/newsprint/web/shelf-state.test.ts
git commit -m "feat(newsprint): the shelf's state, fetched and said in one sentence"
```

---

### Task 6: The band and the second line, and the gate that stops them drifting

**Files:**
- Modify: `tools/newsprint/web/documents-pane.tsx`, `tools/newsprint/web/newsprint.css`
- Create: `tools/newsprint/web/shelf-state-agreement.test.ts`
- Test: `tools/newsprint/web/documents-pane.test.ts` (extend)

**Interfaces:**
- Consumes: `fetchShelfState`, `stateSentence`, `ShelfState` (Task 5); the pane's existing `rowFor`/`DocumentsPaneState`.
- Produces: no new exports beyond the pane's own state field.

- [ ] **Step 1: Write the agreement gate — §9's first requirement**

This is the one place both derivations are visible, which is why it lives in newsprint's vitest tree (its `include` covers `tools/newsprint/web/**`, and it can import the CLI's kernel directly). Create `tools/newsprint/web/shelf-state-agreement.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { conversationOf } from "../../zettel-cli/src/shelf-state.ts";
import { summariseThread } from "./threads.ts";
import { unansweredFor } from "../../zettel-cli/src/unanswered.ts";

// §9's first gate, in the form ruling 1 gives it.
//
// THE SHELF'S WAITING SET IS A STRICT SUBSET OF THE CHIPS'. The shelf adds `unansweredFor`'s
// INVOLVED clause on top of the same last-live-turn fact; it may therefore say LESS than the
// prose anchors and the outline, and it may never say something they contradict. The defect this
// prevents is a second implementation of "whose turn is it" drifting from the one the page uses.
//
// Build the fixture with the repo's existing doc builders -- see documents-pane.test.ts and
// pane.test.ts for the helper this suite already uses to mint a Doc with threads. The fixture
// MUST contain all four shapes or the subset claim is vacuous:
//   (a) a thread the viewer replied in, answered by someone else   -> owed, and yourTurn
//   (b) a thread the viewer is MENTIONED in, answered by someone else -> owed, and yourTurn
//   (c) a thread the viewer has never touched, answered by someone else -> NOT owed, but yourTurn
//   (d) a thread the viewer spoke last in                          -> neither
describe("the shelf and the page agree about whose turn it is", () => {
  it("every thread the shelf calls waiting is one summariseThread calls yourTurn", () => {
    const { doc, viewer } = fixtureWithAllFourShapes();

    const owed = new Set(unansweredFor(doc, viewer).map((thread) => thread.thread));
    expect(owed.size).toBeGreaterThan(0); // a vacuous subset proves nothing

    for (const handle of owed) {
      const thread = threadByHandle(doc, handle);
      expect(summariseThread(thread, viewer).yourTurn, `${handle} is owed but not yourTurn`).toBe(true);
    }
  });

  it("and the shelf says LESS, which is the whole of ruling 1", () => {
    const { doc, viewer } = fixtureWithAllFourShapes();
    const conversation = conversationOf(doc, viewer);
    // Shape (c) is open, is somebody else's turn, and is NOT owed by this viewer.
    expect(conversation.openCount).toBeGreaterThan(conversation.owedCount);
  });

  it("the counterpart named is the one who actually spoke last on an owed thread", () => {
    const { doc, viewer } = fixtureWithAllFourShapes();
    const conversation = conversationOf(doc, viewer);
    const owed = unansweredFor(doc, viewer);
    expect(conversation.counterpart).toBe(owed.at(-1)!.lastAuthor);
  });
});
```

> **Implementer — the doc builder, verified before dispatch.** `fixtureWithAllFourShapes()` and `threadByHandle()` are yours to write at the top of this file, but **not from scratch**: the canonical way to mint a `Doc` carrying real comment threads is `packages/marginalia/src/comments.test.ts`'s `seedThread` pattern. Read it, then follow it:
>
> ```ts
> import { apply, arrayStore, createAllocator, marker, text, type Doc } from "@zettel/model";
> import { buildComment, buildReplyRich, readThreads } from "@zettel/marginalia";
>
> // One thread on a seeded paragraph, then one reply per turn you need.
> const alloc = createAllocator("seed");
> const base: Doc = {
>   store: arrayStore([marker(alloc.alloc(1)[0]!, "paragraph"), text(alloc.alloc(4)[0]!, "body")]),
>   markOps: [], unplaced: new Map(),
> };
> const opened = buildComment(base, "seed", alloc, 1, 5);   // -> { txn, handle }
> let doc = apply(base, opened.txn);
> // a turn by `author`, whose TEXT is where a plain-text mention lives:
> doc = apply(doc, buildReplyRich(doc, author, createAllocator(author), opened.handle,
>   [{ kind: "paragraph", text: "@julian what do you think", spans: [] }]));
> ```
>
> **Shape (b) is the clause ruling 1 turns on, so build it properly.** `unansweredFor` counts a seat as involved when it is mentioned, and `mentionsIn` matches *either* a structured mention object *or* the plain string `@<seat>` in a reply's text (`unanswered.ts`'s `mentionedInText`). The plain-text form above is sufficient and is the easier of the two to build — use it. A fixture without shape (b) makes the subset claim vacuous.
>
> `threadByHandle(doc, handle)` is one line: `readThreads(doc).find((t) => t.handle === handle)!`.

- [ ] **Step 2: Run it and watch it fail**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
npx vitest run tools/newsprint/web/shelf-state-agreement.test.ts
```

Expected: FAIL — `fixtureWithAllFourShapes is not defined`. Write the fixture, then watch it pass.

- [ ] **Step 3: Write the pane's failing tests**

Append to `tools/newsprint/web/documents-pane.test.ts`. **These use the suite's own helpers, verified before dispatch:** `paint(over)` renders and returns `{ left, host }`; `stateOf(over)` builds the `DocumentsPaneState`; `rows(host)` collects `.documents-row`; `shelf` is the three-record fixture at line 31 (`margin`, `roadmap`, `notes/margin`). Add `states` and `stateError` to `stateOf`'s passthrough list — following the `arrangementError` line exactly — rather than writing a second renderer.

```ts
describe("the shelf's state", () => {
  // §3 -- THE BAND IS DRAWN ONLY WHEN IT IS NON-EMPTY. A permanent "0 waiting on you" is
  // furniture, and furniture is what people stop reading. Same rule the arrival line follows.
  test("the band appears when something is owed, and holds only what is owed", () => {
    const { host } = paint({
      states: [
        { record: "margin", waiting: true, reason: { rule: "owed", count: 1, counterpart: "advisor/claude", others: 0 } },
        { record: "roadmap", waiting: false, reason: { rule: "open", count: 4 } },
      ],
    });
    const band = host.querySelector(".documents-band");
    expect(band).not.toBeNull();
    expect(band!.textContent).toContain("WAITING ON YOU");
    expect(band!.querySelectorAll(".documents-row")).toHaveLength(1);
  });

  test("the band retires the moment nothing is owed", () => {
    const { host } = paint({
      states: [{ record: "margin", waiting: false, reason: { rule: "open", count: 4 } }],
    });
    expect(host.querySelector(".documents-band")).toBeNull();
  });

  // §4 -- the second line, one sentence, never two.
  test("a row says why it is where it is", () => {
    const { host } = paint({
      states: [{ record: "margin", waiting: true, reason: { rule: "owed", count: 2, counterpart: "advisor/claude", others: 1 } }],
    });
    const line = host.querySelector(".documents-row-state");
    expect(line!.textContent).toBe("2 threads waiting on you — advisor/claude +1");
  });

  // Rule 6 -- silence renders NOTHING, not an empty element that still takes a line's height.
  test("a young quiet record grows no second line", () => {
    const { host } = paint({
      states: [{ record: "margin", waiting: false, reason: { rule: "silent" } }],
    });
    expect(host.querySelector(".documents-row-state")).toBeNull();
  });

  // §9 -- PHASE TWO CANNOT BREAK PHASE ONE. With the state endpoint erroring, the list still
  // renders complete and navigable. This is the failure the two-phase design exists to survive.
  test("a failed state fetch leaves a complete, navigable shelf", () => {
    const { host } = paint({
      stateError: "http://x answered 503 for the shelf's state. The shelf's state is unknown, not empty.",
    });
    expect(rows(host)).toHaveLength(shelf.length);
    expect(host.querySelector(".documents-band")).toBeNull();
    expect(host.querySelectorAll(".documents-row-state")).toHaveLength(0);
    // ...and it SAYS so, rather than looking like a shelf where nothing is owed.
    expect(host.textContent).toContain("unknown, not empty");
  });

  // A record the sweep could not read must not borrow rule 5's calm.
  test("an unreadable record says so on its own row", () => {
    const { host } = paint({
      states: [{ record: "margin", waiting: false, reason: { rule: "unknown", detail: "base.json is not JSON" } }],
    });
    const line = host.querySelector(".documents-row-state");
    expect(line!.textContent).toContain("could not be read");
    expect(line!.textContent).not.toContain("quiet");
  });

  // A record with no state entry yet -- phase two still in flight -- renders as an ordinary row.
  // This is the DEFAULT state of every row for the first moments of every page load.
  test("a record the state has not arrived for yet renders without a second line", () => {
    const { host } = paint({ states: [] });
    expect(rows(host)).toHaveLength(shelf.length);
    expect(host.querySelectorAll(".documents-row-state")).toHaveLength(0);
  });
});
```

- [ ] **Step 4: Run them and watch them fail**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
npx vitest run tools/newsprint/web/documents-pane.test.ts
```

Expected: the six new tests FAIL; the 40-odd existing ones still pass.

- [ ] **Step 5: Wire the pane**

In `documents-pane.tsx`:

1. Extend the pane's state with `states: readonly ShelfState[]` and `stateError?: string`, alongside the existing `arrangement`/`arrangementError` fields — **the same law, one fetch along**, and the existing `arrangementError` comment at line 58-60 says it in as many words.
2. Fetch after the list is painted, never before it — mirror however `fetchArrangement` is already scheduled in `main.ts`. Phase one must not wait on phase two.
3. Build a `Map<string, ShelfStateReason>` keyed by record name, once per render, and have `rowFor` look up its own row's reason.
4. Render the second line inside the existing row element:

```tsx
{sentence !== null && <span className="documents-row-state">{sentence}</span>}
```

5. Render the band above the list in **every view**, since the reader's debts do not depend on which ordering they chose:

```tsx
{waiting.length > 0 && (
  <section className="documents-band" aria-label="Waiting on you">
    <h3 className="documents-band-heading">WAITING ON YOU</h3>
    {waiting.map((docu) => rowFor(docu))}
  </section>
)}
```

6. When `stateError` is set, render it through the pane's existing unreadable/error idiom (the `.documents-unreadable-row` shape at line 358 is the precedent) — **do not** silently render a shelf with no state lines, which would be indistinguishable from a shelf where nothing is owed.

- [ ] **Step 6: Style it**

In `newsprint.css`, beside the existing `.documents-row-root` rules. The band heading follows the masthead's existing small-caps idiom; the state line is quieter than the record's name and must never compete with it — grep `.documents-row-root` and match its weight/colour tokens rather than inventing new ones.

- [ ] **Step 7: Run everything and watch it pass**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
npx vitest run tools/newsprint/web/
npx tsc --noEmit -p tools/newsprint/tsconfig.json
```

Expected: all green, typecheck silent.

- [ ] **Step 8: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
git add tools/newsprint/web/documents-pane.tsx tools/newsprint/web/documents-pane.test.ts \
        tools/newsprint/web/newsprint.css tools/newsprint/web/shelf-state-agreement.test.ts
git commit -m "feat(newsprint): the band, and a row that says why it is where it is"
```

---

### Task 7: Ship it — the version, the changelog, the row, and the eyeball

**Files:**
- Modify: `tools/zettel-cli/package.json`, `tools/zettel-cli/CHANGELOG.md`, `docs/task-board.md`

- [ ] **Step 1: Bump and write the entry**

`package.json` → `"version": "0.66.0"`. New `CHANGELOG.md` entry at the top:

```markdown
## 0.66.0

- The shelf says what is owed. A new `GET /.shelf/state?as=<seat>` answers, per record, why it is
  where it is: who is connected now, what this reader owes and to whom, how many threads are open,
  or how long it has been quiet. Newsprint lifts the records that owe you a turn into a
  **WAITING ON YOU** band and gives every row a second line.
- The state is swept in a child process, like backlinks already were: reading every record's
  threads is 3.31s of CRDT replay across this repository's own shelf, and that must never run on
  the thread holding everybody's seats. `GET /` is unchanged and still answers immediately; a slow
  or failed sweep leaves a working shelf with no state lines, never a blank pane.
- A record the sweep could not read reports **unknown**, never "quiet" — "nothing is owed" and "I
  could not look" are different answers.
- The band carries `read --unanswered`'s involved clause: a record is waiting on you only when you
  replied in the thread or were mentioned in it. Measured on this shelf, the looser reading banded
  14 of 38 records against 9, and put `roadmap` in the band on 14 threads its reader never touched.
```

- [ ] **Step 2: Prove the version gate agrees**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed/tools/zettel-cli
node --import tsx --test test/version.test.ts
```

Expected: PASS.

- [ ] **Step 3: Verify rule 3's row is on the board**

**Already filed** — row 94 landed on `main` on 2026-09-01, before Task 2 ran, because the board's whole purpose is visibility to other sessions and this anchor is explicitly shared with the Changes-digest milestone: a session could claim it while this slice is still mid-flight. This step is now a check, not a write.

```bash
cd /Users/juliankrispel/projects/zettel
git log --oneline -- docs/task-board.md | head -3
grep -c '^| 94 |' docs/task-board.md   # expect 1
```

For the record, the row as filed:

```markdown
| 94 | **The reader-local read anchor — seat to last-seen-seq per record, stored outside the record.** *(Filed 2026-09-01 from the shelf-state slice, which shipped §4's table without rule 3 because this does not exist.)* Rule 3 of the shelf's state table ("`cc/codex` wrote 4 passages" — acts arrived since this reader last read this record) needs a durable, cross-record, reader-local anchor. What exists is browser-side and scoped to one open page (`tools/newsprint/web/changes.ts`, gated by `read-set-is-unwritable.papertest.ts`). It is the SAME anchor the Changes digest and the shelf's fresh-ink marks both need, so it wants its own slice and its own design rather than being grown under whichever feature reaches it first. **The constraint that must survive into that design:** a record this reader has never opened has no read-set, and "since you were last here" is meaningless when you were never here — such a record falls through to rule 4 or 5 and must NEVER render as "everything is new", which is the shape this failure takes if unread is derived by subtraction. Reading is not a write; the anchor never enters the record. | — | `docs/superpowers/specs/2026-08-31-shelf-state-design.md` §4 rule 3 · roadmap "Changes digest" milestone | — | **OPEN — unclaimed.** |
```


- [ ] **Step 4: Full suite, both runners**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
npx vitest run 2>&1 | tail -15
cd tools/zettel-cli; node --import tsx --test test/*.test.ts 2>&1 | tail -15
```

Compare against the baseline recorded before Task 1. **Pre-existing reds vary by worker count** — a red you did not cause is not a red you must fix, but it must be *named* in the merge receipt, not waved past.

- [ ] **Step 5: Look at it — on a scratch port, NOT the live daemon**

**Do not `npm i -g .` and do not `launchctl kickstart`.** That swaps the machine's running server onto an unmerged branch, and if the merge question is answered *no*, the live binary sits ahead of `main` until somebody remembers it. Installing is a post-merge act and belongs to Julian's runsheet, not to this task.

Serve this worktree's own build on an OS-chosen port instead, against the same roots:

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed/tools/zettel-cli
node --import tsx src/index.ts serve --port 0 --no-browser
```

`--port 0` asks the OS to pick (`zettel serve --help` documents it), so this cannot collide with the daemon on 9388. **A second read-only server over live records is safe by the house's own law** — reading never writes, and presence is ephemeral by design — so the live daemon can keep running throughout.

The command prints the port it was given; open the shelf there and check:

- the band exists and holds roughly **9** records, not 14;
- **`roadmap` is NOT in the band** — it is the record ruling 1 turns on, and its presence would mean the involved clause was dropped;
- every second line is one sentence, never two;
- a young record with nothing open has no second line at all.

Then confirm the two-phase promise with your own eyes: kill the sweeper child mid-load (`pkill -f state-sweeper-child`) and watch the list stay complete and navigable, with the refusal sentence shown rather than a shelf that looks like nothing is owed.

- [ ] **Step 6: Commit and report**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/shelf-says-owed
git add tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "chore(cli): this slice ships as 0.66.0"
```

**Do not merge without asking.** The merge seam is a named pause in this repo: ask the merge question in so many words, report the suite numbers against the baseline, and let Julian rule. **Do not push to any remote** — pushing is a publishing act and is Julian's alone.

---

## Self-Review

**Spec coverage.**

| spec section | tasks |
|---|---|
| §3 the band (non-empty only, retires when nothing owed) | Task 6 steps 3, 5 — two tests, one for each direction |
| §3 the predicate ("one derivation") | Task 1 `conversationOf`; Task 6 step 1's agreement gate, in ruling 1's subset form |
| §4 rules 1, 2, 4, 5, 6 | Task 1 (precedence, one test per rule); Task 5 (the sentences) |
| §4 rule 2 names the counterpart and counts the rest | Task 1's `counterpart`/`counterparts`; Task 5's `+N` test |
| §4 rule 3 | **Deliberately absent — ruling 2.** Filed as board row 94, landed on `main` 2026-09-01; Task 7 step 3 only verifies it. The guarantee is the **type** — `ShelfStateReason` has no `unread` variant and `ShelfStateInput` carries nothing one could be derived from — plus the header comment saying why. Task 1's `assert.notEqual(reason.rule, "unread")` records that intent in the suite but **cannot fail at runtime** and is not counted among the gates. |
| §4 rule 5's date is the server's observation | Task 4 passes `newestActivity(doc.path)`; Task 1 refuses to call a record quiet without one |
| §5 project/custody attribute | **Already shipped** as `.documents-row-root`. Verified in the tree, not assumed. Not in scope. |
| §6 two phases, `GET /` unchanged | Task 4 (new route only); Task 6 step 3's "phase two cannot break phase one" test |
| §6 sweep off the server's thread, mirroring links-sweeper | Task 2 — child, client, `pid()`, unref'd channel, `abandonIfOrphaned` equivalent |
| §6 cached by txn count | Task 2's cache tests, including the invalidation and the per-viewer key |
| §6 presence does not go through the sweeper | Task 3 (`seatsHere`); Task 4 reads it from already-served records only |
| §7 naming (Records vs Documents) | **Explicitly not implemented** — the spec flags it for Julian's ruling and says so. Untouched. |
| §9 all six testing requirements | band predicate → T6.1; precedence exhaustive → T1; failed read reports unknown → T1, T2, T5, T6; phase two cannot break phase one → T6.3; sweep is off-thread by pid → T2.2 (proved red-first in T2.7); cost has a ceiling → T2 + the 3.31s measurement |

**One §9 requirement is weaker than the spec asks, and it is named rather than hidden:** the cost ceiling. Task 2 gates `replays()` — a *count* of records actually replayed — rather than wall-clock seconds. That is deliberate and follows the repo's own doctrine (`vitest.config.ts`: "No perf gate in this repo is enforced by wall time, and that is deliberate… a timeout can only observe how loaded the box was"). A count fails when the cache stops working, which is the regression that actually matters; the 3.31s figure is recorded in the changelog and the spec as the measurement, not as an assertion.

**Placeholders.** None in the code steps. Three steps hand the implementer a *named* local decision rather than code, each with the file to read and the precedent to copy: Task 6's `fixtureWithAllFourShapes` (read `pane.test.ts`'s builder), Task 6's `renderPaneWith` extension (read the top of `documents-pane.test.ts`), and Task 6 step 6's CSS tokens (match `.documents-row-root`). Each names what must not be done instead — do not invent a second doc builder, do not write a second renderer, do not invent colour tokens.

**Type consistency.** `ShelfStateReason` is declared twice on purpose — once in `tools/zettel-cli/src/shelf-state.ts` (the server's) and once in `tools/newsprint/web/shelf-state.ts` (the client's) — because the browser bundle must not import the CLI's tree at runtime, exactly as `documents.ts` already redeclares `ShelfDocument` against the butler's `ShelfEntry`. **The two must stay identical**; the agreement gate in Task 6 step 1 imports the CLI side into the vitest tree, so a divergence between them surfaces as a type error there rather than as a silent wire mismatch. `RecordConversation`, `UnreadableRecord`, `ShelfRecordState`, `conversationOf`, `shelfStateFor`, `isWaiting`, `QUIET_AFTER_MS`, `createStateSweeper`, `conversationsFor`, `pid`, `replays`, `close`, `fetchShelfState`, `stateSentence` are each defined in exactly one task and referenced by the same name everywhere after.

**Two risks that would have produced a route that compiles and answers wrongly were checked before dispatch rather than left to the implementer.** (1) The router is **synchronous** — `createServer` calls `route(req, res)` inside a try/catch at `serve.ts:1198` and never awaits it, so an `async route` would leak rejections past that catch. Task 4's code therefore uses `/backlinks`'s `void …then(onResolved, onRejected)` shape, and says why inline so nobody "simplifies" it back to `await`. (2) `records` **is** keyed by `doc.path` — its only caller is `recordFor(doc.path)` at line 1170 — so the non-instantiating presence lookup is sound.
