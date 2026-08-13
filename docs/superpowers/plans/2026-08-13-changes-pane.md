# The Changes Pane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Newsprint one docked Changes pane — a time-ordered ledger of transactions read as human acts — and retire the four surfaces that were answering "what changed?" badly.

**Architecture:** A new DOM-free module (`changes.ts`) turns transaction files into `ChangeAct`s by composing machinery that already exists (`classifyTxnActivity`, `footprintOf`, `Store.docAt`/`logTxnAt`/`logKeys`, `claimsFromFiles`). A new Preact view (`changes-pane.tsx`) paints them. The existing Margin dock (`#pane`) gains an *occupant* concept in `pane-shell.ts` so one piece of geometry serves two contents. The reader-local anchor is the **existing** `AttentionReadLedger` — unchanged, one set, two consumers.

**Tech Stack:** TypeScript, Preact (`/** @jsxImportSource preact */`), vitest (`// @vitest-environment jsdom` where DOM is needed), `@zettel/model` (including its **Reading API** — `readingOf`/`blockSpan`), `@zettel/marginalia`, Playwright for e2e.

## Global Constraints

Copied from the spec; every task's requirements implicitly include these.

- **Scope is `tools/newsprint/` only.** No model changes, no record bytes, no CLI surface. If a task seems to need a change under `packages/`, stop and report it.
- **Reading stays a read: nothing in this slice writes to the record, ever.**
- **Unread means "file not in `readFiles`".** Never a sequence number, never arithmetic on counts. A `lastSeenSeq` watermark is explicitly rejected by the spec.
- **One ledger, two consumers.** The bell and the pane read the same `AttentionReadLedger`. Two watermarks would drift. This is the rule the slice must not break.
- **Order is arrival; time is a claim.** Never sort by `meta.time`. Unclaimed times render as unclaimed (`formatClaimedTime` already returns `"time unclaimed"`), never faked.
- **No redline ink on the document.** Before/after ink lives *inside* the pane only.
- **The pane's excerpt is not the block.** Rendering an act must not acknowledge it; only `attention-read.ts`'s visibility dwell on the real block does.
- **Red-first on every gate**, and mutation checks are measured **at gate granularity** — run the *named test*, not the suite, and confirm *that* test goes red. A neighbouring test absorbing the failure is how a decorative gate hides.
- Version/changelog rules apply to `tools/zettel-cli` only. This slice touches neither.
- Newsprint-Only Delivery (AGENTS.md): proportionate focused verification, merge to local `main` directly, no push.

## Working Environment

- Worktree: `/Users/juliankrispel/projects/zettel/.worktrees/changes-pane`, branch `claude/changes-pane`.
- **Run every command as `cd "$W"; <command>` — never `cd X && <command>`.** The nvm-wrapped `cd` exits non-zero without a `.nvmrc` and silently skips the right-hand side.
- Test runner: `./node_modules/.bin/vitest run <path>` from the worktree root. **Do not use `pnpm`** in a worktree — it attempts an install against the shared tree.
- Baseline on this branch: **74 files / 555 tests, 0 failures** for `tools/newsprint`. Any deviation is this branch's doing.
- Typecheck: `./node_modules/.bin/tsc -b`.

## File Structure

| File | Responsibility |
|---|---|
| `web/changes.ts` *(new)* | DOM-free. Transaction files → `ChangeAct[]`: who, what, where, why, when, and the before/after ink. Reads the record through the **existing Reading API** (`readingOf`), never a second projection. |
| `web/changes.test.ts` *(new)* | Unit gates for the above, against hand-built docs. |
| `web/changes-pane.tsx` *(new)* | Preact. The ledger of acts, the unread rule, the last-read rule, the scoped line, selection. |
| `web/changes-pane.test.ts` *(new)* | jsdom gates for the view. |
| `web/pane-shell.ts` | Gains dock **occupancy**: one frame, two occupants, one reservation. |
| `web/attribution.ts` / `attribution-view.tsx` | The lane mark gains states; the standalone avatar mechanism is absorbed. |
| `web/attention-panel.tsx` | "Still unread" retires; the badge counts obligations only. |
| `web/main.ts` | Wiring: dock occupancy, pane state, ledger sharing, scope. Scrub excision. |
| `web/newsprint.css` | Lane-mark states, pane contents, scoped line, `#scrub-open` removal, `is-margin-open` → `is-dock-open`. |
| `web/index.html` | Masthead glyph: scrub host out, changes host in. |
| **deleted** | `scrub-control.tsx`, `scrub-mode.ts`, `scrub-render.ts`, `scrub-fade.ts`, `scrub-strip.ts`, `scrub-strip-model.ts`, `scrub-strip-view.tsx`, their tests, `e2e/scrubber.e2e.ts`, and `passage-arrival.ts`'s `runAfterScrubAtHead` (its only argument is a scrub object; it has no other consumer). |

---

### Task 1: `changes.ts` — a transaction read as a human act

An act is a transaction rendered as who / what / why / when. This task delivers everything except the ink and the blocks (Task 2).

**Files:**
- Create: `tools/newsprint/web/changes.ts`
- Create: `tools/newsprint/web/changes.test.ts`

**Interfaces:**
- Consumes: `classifyTxnActivity`/`ActivityKind` (`./activity.ts`), `agentShaped` (`./attribution.ts`), `txnFromJson`/`rangeStart` (`../../collab-proto/src/txn-io.ts`), `OrderedKey` (`@zettel/marginalia`).
- Produces:
  ```ts
  export interface TxnFileRef { readonly name: string; readonly json: string }
  export interface ChangesSource {
    readonly logKeys: () => readonly OrderedKey[];
    readonly docAt: (count: number) => Doc;
    readonly logTxnAt: (index: number) => Transaction | null;
  }
  export interface ChangeAct {
    readonly file: string;
    readonly seat: string;
    readonly agentShaped: boolean;
    readonly kind: ActivityKind;
    readonly message?: string;
    readonly claimedTime?: number;
    readonly thread?: string;
    readonly logIndex: number | null;
  }
  export const buildChangeActs: (
    arrivalOrder: readonly TxnFileRef[],
    source: ChangesSource,
  ) => readonly ChangeAct[];
  ```
  `arrivalOrder` is **oldest first** (the arrival log's own order). The return is **newest first** — the pane's reading order. That reversal lives here so no caller re-derives it.

- [ ] **Step 1: Write the failing test**

Create `tools/newsprint/web/changes.test.ts`:

```ts
import { test, expect } from "vitest";
import { doc, marker, pid, text } from "@zettel/model";
import { buildChangeActs, type ChangesSource, type TxnFileRef } from "./changes.ts";

// A transaction envelope as it sits on disk. `txnFromJson` validates tv/agent/range/seq/meta/ops
// and nothing else, so a fixture only has to be shaped like the real thing.
const envelope = (over: {
  readonly agent: string;
  readonly range: string;
  readonly seq: number;
  readonly meta?: Record<string, unknown>;
  readonly ops?: readonly unknown[];
}): string => JSON.stringify({
  tv: 0,
  agent: over.agent,
  range: over.range,
  seq: over.seq,
  meta: over.meta ?? { origin: "insert" },
  ops: over.ops ?? [],
});

const file = (name: string, over: Parameters<typeof envelope>[0]): TxnFileRef =>
  ({ name, json: envelope(over) });

// A source that knows nothing: every act resolves to logIndex null. Enough for the fields this
// task delivers, and it proves those fields never depend on the log.
const bareSource: ChangesSource = {
  logKeys: () => [],
  docAt: () => doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "hello")),
  logTxnAt: () => null,
};

test("an act carries the writer's seat, whether it is agent-shaped, and its file", () => {
  const acts = buildChangeActs([file("cc-review.0-3.json", { agent: "cc/review", range: "0-3", seq: 1 })], bareSource);

  expect(acts).toHaveLength(1);
  expect(acts[0]?.file).toBe("cc-review.0-3.json");
  expect(acts[0]?.seat).toBe("cc/review");
  expect(acts[0]?.agentShaped).toBe(true);
});

test("a human seat is not agent-shaped", () => {
  const acts = buildChangeActs([file("julian.5.json", { agent: "julian", range: "5", seq: 1 })], bareSource);
  expect(acts[0]?.agentShaped).toBe(false);
});

// Order is ARRIVAL, and the pane reads newest first. This is the one place that reversal lives.
test("acts come back newest-arrival first, whatever the writers claimed about time", () => {
  const acts = buildChangeActs([
    file("a.0.json", { agent: "julian", range: "0", seq: 1, meta: { origin: "insert", time: 9_000_000_000 } }),
    file("b.0.json", { agent: "cc/review", range: "0", seq: 2, meta: { origin: "insert", time: 1_000 } }),
  ], bareSource);

  expect(acts.map((a) => a.file)).toEqual(["b.0.json", "a.0.json"]);
});

test("a claimed time rides along as a label; an unclaimed one is absent, never zero", () => {
  const acts = buildChangeActs([
    file("claimed.0.json", { agent: "julian", range: "0", seq: 1, meta: { origin: "insert", time: 1_700_000_000_000 } }),
    file("silent.0.json", { agent: "julian", range: "1", seq: 2, meta: { origin: "insert" } }),
  ], bareSource);

  expect(acts[0]?.claimedTime).toBeUndefined();      // silent.0.json, newest
  expect(acts[1]?.claimedTime).toBe(1_700_000_000_000);
});

// The `-m` message from structured-writes. It is the writer's CLAIM, and the type says so by
// being optional: a transaction without one has no message, not an empty string.
test("a claimed message is carried when the writer made one, and absent otherwise", () => {
  const acts = buildChangeActs([
    file("with.0.json", { agent: "julian", range: "0", seq: 1, meta: { origin: "insert", message: "tighten the opening" } }),
    file("without.0.json", { agent: "julian", range: "1", seq: 2, meta: { origin: "insert" } }),
  ], bareSource);

  expect(acts[0]?.message).toBeUndefined();
  expect(acts[1]?.message).toBe("tighten the opening");
});

test("the kind is classifyTxnActivity's, so a body edit reads as a revision", () => {
  const acts = buildChangeActs([file("a.0.json", { agent: "julian", range: "0", seq: 1 })], bareSource);
  expect(acts[0]?.kind).toBe("revision");
});

test("opening a thread reads as a comment and carries the thread handle", () => {
  const ops = [{
    op: "splice",
    insert: {
      after: null,
      content: [{ kind: "island", id: { agent: "julian", counter: 7 }, islandType: "comment-thread", props: {}, slots: {} }],
    },
  }];
  const acts = buildChangeActs([file("a.0.json", { agent: "julian", range: "0-9", seq: 1, ops })], bareSource);

  expect(acts[0]?.kind).toBe("comment");
  expect(acts[0]?.thread).toBeDefined();
});

// A malformed envelope must cost its ROW, not the ledger. A pane that throws on one odd
// transaction is worse than a pane that is one act short.
test("an unreadable envelope is skipped rather than thrown", () => {
  const acts = buildChangeActs([
    { name: "broken.json", json: "{not json" },
    file("good.0.json", { agent: "julian", range: "0", seq: 1 }),
  ], bareSource);

  expect(acts.map((a) => a.file)).toEqual(["good.0.json"]);
});

// The canonical log index is how Task 2 finds this act's own before/after. It is matched on
// (seq, agent, first-counter) -- the same triple the Store files its log under.
test("an act resolves to its canonical log index by seq, agent and first counter", () => {
  const source: ChangesSource = {
    ...bareSource,
    logKeys: () => [
      { seq: 1, agent: "julian", counter: 0 },
      { seq: 2, agent: "cc/review", counter: 4 },
    ],
  };
  const acts = buildChangeActs([
    file("julian.0-3.json", { agent: "julian", range: "0-3", seq: 1 }),
    file("cc-review.4-6.json", { agent: "cc/review", range: "4-6", seq: 2 }),
  ], source);

  expect(acts[0]?.logIndex).toBe(1); // cc/review, newest
  expect(acts[1]?.logIndex).toBe(0);
});

test("a file the log does not carry resolves to a null index rather than a wrong one", () => {
  const source: ChangesSource = { ...bareSource, logKeys: () => [{ seq: 1, agent: "julian", counter: 0 }] };
  const acts = buildChangeActs([file("stranger.9.json", { agent: "peer", range: "9", seq: 4 })], source);

  expect(acts[0]?.logIndex).toBeNull();
});
```

- [ ] **Step 2: Run the test to verify it fails**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes.test.ts
```
Expected: FAIL — `Failed to resolve import "./changes.ts"`.

- [ ] **Step 3: Write the implementation**

Create `tools/newsprint/web/changes.ts`:

```ts
// tools/newsprint/web/changes.ts
//
// A transaction, read as a human act.
//
// The record says what happened; this module says it in the words a reader has. It composes
// machinery that already exists rather than growing a second summarizer: `classifyTxnActivity`
// answers WHAT, the envelope answers WHO and WHY, and (Task 2) `footprintOf` + `Store.docAt`
// answer WHERE and show the ink. Nothing here builds DOM and nothing here writes.
//
// TWO PINS, both inherited from `attention.ts` and both worth restating because the comfortable
// choice is the wrong one:
//
// (1) ORDER IS ARRIVAL, NEVER CLAIMED TIME. `meta.time` is a claim a writer made about its own
//     clock. Sorting by it buries a late-merged offline transaction at the bottom of the ledger
//     precisely when it is the thing you most needed to notice. The claim survives as a LABEL.
//     The input is the arrival log's own order; the output is that order reversed, and this is
//     the ONE place that reversal lives.
// (2) A MALFORMED TRANSACTION COSTS ITS ROW, NOT THE LEDGER. Envelopes off the wire are
//     untrusted input. A shape this code cannot read is skipped, never thrown -- the loader's
//     quarantine remains the authority on whether a transaction integrates at all.
import type { OrderedKey } from "@zettel/marginalia";
import type { Doc, Transaction } from "@zettel/model";
import { rangeStart, txnFromJson } from "../../collab-proto/src/txn-io.ts";
import { classifyTxnActivity, type ActivityKind } from "./activity.ts";
import { agentShaped } from "./attribution.ts";

/** A transaction file as the client holds it: the butler's filename plus its bytes. */
export interface TxnFileRef {
  readonly name: string;
  readonly json: string;
}

/**
 * The three Store reads this module needs, and only those.
 *
 * Deliberately a structural interface rather than a `Client`: the pane needs the scrub reads,
 * not the whole client, so `applyExternal` and the write path stay unreachable from here by
 * construction. `Client` satisfies this shape as-is.
 */
export interface ChangesSource {
  readonly logKeys: () => readonly OrderedKey[];
  readonly docAt: (count: number) => Doc;
  readonly logTxnAt: (index: number) => Transaction | null;
}

export interface ChangeAct {
  /** The transaction filename. Stable, unique per write, and the read-ledger's identity. */
  readonly file: string;
  readonly seat: string;
  /** Agents render italic, humans small-caps -- the same distinction the masthead draws. */
  readonly agentShaped: boolean;
  readonly kind: ActivityKind;
  /** The writer's `-m` claim, when they made one. Never fact, never a stand-in string. */
  readonly message?: string;
  /** The writer's claimed wall-clock. A label. See pin (1). */
  readonly claimedTime?: number;
  readonly thread?: string;
  /** Canonical log position, or null when this file is not in the log the source reports. */
  readonly logIndex: number | null;
}

// Keyed the way `attention-persistence.ts` keys its scope: a JSON array, so no separator
// character can ever collide with an agent name.
const logIndexKey = (seq: number, agent: string, counter: number): string =>
  JSON.stringify([seq, agent, counter]);

/**
 * Acts for every readable file, NEWEST ARRIVAL FIRST.
 *
 * `arrivalOrder` is oldest-first, exactly as `createArrivalLog().events()` reports it.
 */
export const buildChangeActs = (
  arrivalOrder: readonly TxnFileRef[],
  source: ChangesSource,
): readonly ChangeAct[] => {
  const indexByKey = new Map<string, number>();
  source.logKeys().forEach((key, index) => {
    indexByKey.set(logIndexKey(key.seq, key.agent, key.counter), index);
  });

  const acts: ChangeAct[] = [];
  for (const ref of arrivalOrder) {
    let env;
    try {
      env = txnFromJson(ref.json);
    } catch {
      continue; // pin (2)
    }
    const activity = classifyTxnActivity(env.ops);
    const at = indexByKey.get(logIndexKey(env.seq, env.agent, rangeStart(env.range)));
    acts.push({
      file: ref.name,
      seat: env.agent,
      agentShaped: agentShaped(env.agent),
      kind: activity.kind,
      ...(env.meta.message === undefined ? {} : { message: env.meta.message }),
      ...(env.meta.time === undefined ? {} : { claimedTime: env.meta.time }),
      ...(activity.thread === undefined ? {} : { thread: activity.thread }),
      logIndex: at ?? null,
    });
  }
  return acts.reverse(); // pin (1): the pane reads newest first
};
```

- [ ] **Step 4: Run the test to verify it passes**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes.test.ts
```
Expected: PASS, 10 tests.

- [ ] **Step 5: Mutation check at gate granularity**

Change `return acts.reverse();` to `return acts;`. Run **only** the ordering test:
```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes.test.ts -t "newest-arrival first"
```
Expected: that named test FAILS. Restore the line and confirm it passes again.

- [ ] **Step 6: Typecheck and commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/tsc -b
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane add tools/newsprint/web/changes.ts tools/newsprint/web/changes.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane commit -m "newsprint: a transaction read as a human act"
```

---

### Task 2: `changes.ts` — where it landed, and (lazily) the ink

The act gains its blocks: which blocks the transaction touched, each named by its nearest heading
and handle. The **ink** — the before/after text — is deliberately a *separate, on-demand* function.

**Why the split, because getting this wrong is expensive.** `docAt(n)` re-derives a document by
replaying `n` transactions. Computing before/after for every act would cost two replays per act, i.e.
O(log²) over the whole record — and the lane's lit set is recomputed on every scheduled attribution
paint, which `main.ts` guards with an explicit "nothing in this repaint seam may be O(history)"
invariant. So:

- **Blocks** resolve against the **head doc**, once for the whole build. `footprintOf` memoizes its
  `Reading` on `doc.store`, and this is the *same* doc object for every act, so the memo hits every
  time after the first. This is the cheap read the pane list and the lane both need.
- **Ink** is computed for **one act at a time**, only when the reader selects it. That is the only
  moment a before/after is actually shown.

Resolving the footprint against head is not a compromise: `offsetOf` returns a live **collapse
point** for a tombstoned id, which is exactly where a deletion's footprint belongs, and `null` for an
id this version never saw, which `footprintOf` already skips. `footprint.ts`'s own header states both.

**Files:**
- Modify: `tools/newsprint/web/changes.ts`
- Modify: `tools/newsprint/web/changes.test.ts`

**Interfaces:**
- Consumes: Task 1's `ChangeAct`, `ChangesSource`, `buildChangeActs`; `footprintOf` (`@zettel/marginalia`); the **existing Reading API** — `readingOf`, `Reading`, `BlockSpan` (`@zettel/model`). No new reading API, and no second projection: see the note under Step 3.
- Produces:
  ```ts
  export interface ActBlock {
    readonly key: string;      // `agent:counter` — the shape footprintOf mints and view-dom stamps as data-z
    readonly handle: string;   // serializePositionId — the rendered block's DOM id
    readonly heading?: string;
  }
  export interface ActInk {
    readonly key: string;
    readonly before: string;
    readonly after: string;
  }
  export const actInk: (act: ChangeAct, source: ChangesSource) => readonly ActInk[];
  ```
  `ChangeAct` gains `readonly blocks: readonly ActBlock[]` (empty when `logIndex` is null).

- [ ] **Step 1: Write the failing test**

Append to `tools/newsprint/web/changes.test.ts`:

```ts
import { serializePositionId, tx, spliceAt, type Doc, type Transaction } from "@zettel/model";
import { actInk } from "./changes.ts";

// Three real blocks under a heading. Offsets are derived by hand from run lengths -- a `marker`
// occupies one position, a `text` occupies one per character -- NOT from the PositionId
// counters, which are only id-space spacing. Same fixture idiom footprint.test.ts uses.
const article = (): Doc => doc(
  marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Openings"),   // marker@0, text@1-8
  marker(pid("seed", 20), "paragraph"), text(pid("seed", 21), "first"),  // marker@9, text@10-14
  marker(pid("seed", 40), "paragraph"), text(pid("seed", 41), "second"), // marker@15, text@16-21
);

/**
 * A source backed by two real docs and one real transaction: `before` at index 0, `after` (and
 * head) at index 1. Testing against real docs rather than a stub is the whole point -- a stubbed
 * excerpt proves the formatting and nothing about the lookup.
 */
const twoStateSource = (before: Doc, after: Doc, txn: Transaction): ChangesSource => ({
  logKeys: () => [{ seq: 1, agent: "julian", counter: 0 }],
  docAt: (count) => (count === 0 ? before : after),
  logTxnAt: (index) => (index === 0 ? txn : null),
});

const oneAct = (source: ChangesSource) =>
  buildChangeActs([file("julian.0.json", { agent: "julian", range: "0", seq: 1 })], source)[0]!;

test("an act names the blocks its transaction touched, by handle and by nearest heading", () => {
  const before = article();
  const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(before, 12, 0, [text(pid("julian", 0), "X")]));

  const act = oneAct(twoStateSource(before, article(), txn));

  expect(act.blocks).toHaveLength(1);
  expect(act.blocks[0]?.key).toBe("seed:20");
  expect(act.blocks[0]?.handle).toBe(serializePositionId(pid("seed", 20)));
  expect(act.blocks[0]?.heading).toBe("Openings");
});

// THE COUPLING THE FOOTPRINT MODULE CANNOT CLOSE ITSELF (footprint.ts's own header says so):
// `footprintOf` mints `agent:counter` with marginalia's local one-liner, and the rendered DOM is
// addressed by view-dom's SEPARATE `zid` one-liner. Nothing structural ties them together, so a
// drift in either would leave the pane and the lane silently naming nothing while every test in
// both packages stayed green. This asserts the key an act reports resolves to a REAL live block
// through Reading, and that the handle it carries is that block's own serialization.
test("every footprint key an act reports resolves to a live block, with its handle", () => {
  const before = article();
  const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(before, 12, 0, [text(pid("julian", 0), "X")]));
  const head = article();
  const reading = readingOf(head);

  const act = oneAct(twoStateSource(before, head, txn));

  expect(act.blocks.length).toBeGreaterThan(0);
  for (const block of act.blocks) {
    const at = block.key.lastIndexOf(":");
    const span = reading.blockSpan({ agent: block.key.slice(0, at), counter: Number(block.key.slice(at + 1)) });
    expect(span, `${block.key} names a live block`).not.toBeNull();
    expect(block.handle).toBe(span!.key);
  }
});

// `effectiveType`, not the structural type: a paragraph that a `blockType` mark turned into a
// heading IS a heading, and reading the run's own `markerType` would miss it. `turnInto` + `apply`
// is the model's own idiom for this -- see `reading.test.ts`'s "a blockType mark beats the marker
// run's own type", which this mirrors one layer up.
test("a heading created by a mark still names the section below it", () => {
  const plain = doc(
    marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "Openings"),  // marker@0, text@1-8
    marker(pid("seed", 20), "paragraph"), text(pid("seed", 21), "first"),   // marker@9, text@10-14
  );
  const head = apply(plain, tx(
    { origin: "test", agent: "julian" },
    turnInto(plain, pid("seed", 0), "heading", pid("julian", 90)),
  ));
  const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(plain, 12, 0, [text(pid("julian", 0), "X")]));

  expect(oneAct(twoStateSource(plain, head, txn)).blocks[0]?.heading).toBe("Openings");
});

test("a block above every heading has no heading rather than a borrowed one", () => {
  const before = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "lede"));
  const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(before, 3, 0, [text(pid("julian", 0), "X")]));

  expect(oneAct(twoStateSource(before, before, txn)).blocks[0]?.heading).toBeUndefined();
});

// An act the log does not carry has no "own position", so it has no honest footprint. The empty
// list is the refusal; there is no plausible set of blocks to substitute.
test("an act with no log position reports no blocks rather than guessing at some", () => {
  const source: ChangesSource = { ...bareSource, logKeys: () => [] };
  const act = buildChangeActs([file("stranger.9.json", { agent: "peer", range: "9", seq: 4 })], source)[0]!;

  expect(act.logIndex).toBeNull();
  expect(act.blocks).toEqual([]);
});

describe("the ink is computed on demand, one act at a time", () => {
  test("the ink is the block's own text on either side of this act", () => {
    const before = article();
    const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(before, 12, 0, [text(pid("julian", 0), "XY")]));
    const after = doc(
      marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Openings"),
      marker(pid("seed", 20), "paragraph"), text(pid("seed", 21), "fiXYrst"),
      marker(pid("seed", 40), "paragraph"), text(pid("seed", 41), "second"),
    );
    const source = twoStateSource(before, after, txn);

    const ink = actInk(oneAct(source), source);

    expect(ink).toHaveLength(1);
    expect(ink[0]?.before).toBe("first");
    expect(ink[0]?.after).toBe("fiXYrst");
  });

  test("a block that did not exist before the act reads as empty before, not as missing", () => {
    const before = doc(marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Openings"));
    const after = doc(
      marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Openings"),
      marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "new"),
    );
    const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(before, 9, 0, [
      marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "new"),
    ]));
    const source = twoStateSource(before, after, txn);

    const line = actInk(oneAct(source), source).find((i) => i.key === "julian:0");

    expect(line?.before).toBe("");
    expect(line?.after).toBe("new");
  });

  test("an act with no log position has no ink, rather than a fabricated excerpt", () => {
    const source: ChangesSource = { ...bareSource, logKeys: () => [] };
    const act = buildChangeActs([file("stranger.9.json", { agent: "peer", range: "9", seq: 4 })], source)[0]!;

    expect(actInk(act, source)).toEqual([]);
  });

  // THE COST GATE. Building the ledger must not replay the document once per act: the lane's lit
  // set is recomputed on every scheduled attribution paint, and main.ts's repaint seam carries an
  // explicit "nothing here may be O(history)" invariant. Blocks resolve against ONE doc -- head.
  test("building the whole ledger asks for exactly one document", () => {
    const head = article();
    const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(head, 12, 0, [text(pid("julian", 0), "X")]));
    const asked: number[] = [];
    const source: ChangesSource = {
      logKeys: () => [
        { seq: 1, agent: "julian", counter: 0 },
        { seq: 2, agent: "julian", counter: 1 },
        { seq: 3, agent: "julian", counter: 2 },
      ],
      docAt: (count) => { asked.push(count); return head; },
      logTxnAt: () => txn,
    };

    buildChangeActs([
      file("a.0.json", { agent: "julian", range: "0", seq: 1 }),
      file("b.1.json", { agent: "julian", range: "1", seq: 2 }),
      file("c.2.json", { agent: "julian", range: "2", seq: 3 }),
    ], source);

    expect(asked).toEqual([3]); // head only, once -- not two replays per act
  });
});
```

Extend the test file's imports — no `@zettel/projection` anywhere:
```ts
import { describe, test, expect } from "vitest";
import { apply, readingOf, turnInto } from "@zettel/model";
```

- [ ] **Step 2: Run the test to verify it fails**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes.test.ts
```
Expected: FAIL — `blocks` is undefined and `actInk` is not exported.

- [ ] **Step 3: Write the implementation**

Add to the imports of `tools/newsprint/web/changes.ts`:

```ts
import { footprintOf } from "@zettel/marginalia";
import { readingOf, type PositionId, type Reading } from "@zettel/model";
```

**Use `Reading`, not `project()`.** `Reading` is this repo's answer to "what is in this block", and it
is the right door here for four reasons, each of which the alternative gets wrong:

- `footprintOf` **already** calls `readingOf(doc)` internally, and `readingOf` memoizes on the
  `doc.store` OBJECT. Asking for the same doc's `Reading` therefore costs nothing — it is the entry
  footprintOf just paid for. `project()` would be a second O(record) pass through an unrelated
  subsystem to learn something Reading already holds.
- `blockSpan(markerId).effectiveType` is **mark-resolved**, so a paragraph that a `blockType` mark
  turned into a heading reads as a heading. Structural type alone would miss it.
- `blockSpan(markerId).key` **is** `serializePositionId(markerId)` — the handle, for free.
- Every key `footprintOf` returns names a **live** block marker (`blockInfo` refuses a deleted one,
  then `blockAt` falls back to the nearest live marker at-or-before), so `blockSpan` is non-null for
  all of them by construction. No dropped rows, and no shadow-container guard.

Add above `buildChangeActs`:

```ts
export interface ActBlock {
  /**
   * The `agent:counter` block-marker key. The SAME shape `footprintOf` mints and
   * `view-dom`'s `zid` stamps as `data-z` -- see footprint.ts's header on why nothing
   * structural ties those two one-liners together, and why a consumer has to assert the
   * coupling rather than assume it.
   */
  readonly key: string;
  /** `serializePositionId` -- the rendered block's DOM id, for scoping and scrolling. */
  readonly handle: string;
  /** The heading standing above this block, in words. Absent when none does. */
  readonly heading?: string;
}

/** One block's text on either side of one act. Built on demand -- see `actInk`. */
export interface ActInk {
  readonly key: string;
  readonly before: string;
  readonly after: string;
}

// Mark-resolved block types that name a section. Compared against `BlockSpan.effectiveType`, so a
// paragraph a `blockType` mark turned into a heading counts as one.
const HEADING_TYPES: ReadonlySet<string> = new Set(["heading", "heading-2", "heading-3"]);

/**
 * `footprintOf` mints `agent:counter`; `Reading` takes a `PositionId`. `parsePositionId` is NOT the
 * converter -- it parses the dense wire format (`${counter}.${base64url(agent)}`), a different
 * encoding. `lastIndexOf` rather than `split`, because a seat name may contain a slash but the
 * counter is always the final segment.
 */
const parseKey = (key: string): PositionId => {
  const at = key.lastIndexOf(":");
  return { agent: key.slice(0, at), counter: Number(key.slice(at + 1)) };
};

/**
 * `agent:counter` -> the heading standing at or above that block, for every block in the doc.
 *
 * ONE `runs()` PASS, which is `attribution.ts`'s `blockCaptions` idiom next door -- not a second
 * projection. `Reading` deliberately exposes no document-order enumeration, and the tempting
 * substitute is a trap worth naming so nobody reaches for it later: walking backwards with
 * `blockAt` (which IS strictly-preceding, and so is the right primitive for one step) costs
 * O(blocks above) per block per act, i.e. quadratic across a long ledger. One forward pass is
 * linear and is paid once per build.
 *
 * A block with no heading above it is ABSENT from the map rather than mapped to a stand-in
 * string. The caller renders that absence; it does not borrow the next heading down.
 */
const headingsOf = (doc: Doc, reading: Reading): ReadonlyMap<string, string> => {
  const out = new Map<string, string>();
  let heading: string | undefined;
  for (const run of doc.store.runs()) {
    if (run.deleted === true || run.kind !== "marker") continue;
    const span = reading.blockSpan(run.id);
    if (span === null) continue; // a marker with no block of its own
    if (HEADING_TYPES.has(span.effectiveType)) heading = span.text;
    if (heading !== undefined) out.set(`${run.id.agent}:${run.id.counter}`, heading);
  }
  return out;
};
```

Rewrite `buildChangeActs`'s body to resolve blocks against head, once:

```ts
export const buildChangeActs = (
  arrivalOrder: readonly TxnFileRef[],
  source: ChangesSource,
): readonly ChangeAct[] => {
  const keys = source.logKeys();
  const indexByKey = new Map<string, number>();
  keys.forEach((key, index) => {
    indexByKey.set(logIndexKey(key.seq, key.agent, key.counter), index);
  });

  // ONE document for the whole build, and one projection of it.
  //
  // A historical act's ids still resolve here: `offsetOf` gives a tombstoned id a live COLLAPSE
  // POINT -- which is exactly where a deletion's footprint belongs -- and `null` for an id this
  // version never saw, which `footprintOf` already skips. Resolving each act against its own
  // `docAt` instead would cost a full replay per act, and the lane's lit set is recomputed on
  // every scheduled attribution paint. See this task's header for the whole argument.
  //
  // Built lazily so a record with no readable transactions never replays anything at all. The
  // `Reading` here is the SAME memo entry `footprintOf` uses for this doc -- `readingOf` keys its
  // WeakMap on `doc.store`, so asking for it costs nothing beyond what the footprint already paid.
  let headCache: {
    readonly doc: Doc;
    readonly reading: Reading;
    readonly headings: ReadonlyMap<string, string>;
  } | undefined;
  const head = () => (headCache ??= (() => {
    const d = source.docAt(keys.length);
    const reading = readingOf(d);
    return { doc: d, reading, headings: headingsOf(d, reading) };
  })());

  const blocksOf = (logIndex: number): readonly ActBlock[] => {
    const txn = source.logTxnAt(logIndex);
    if (txn === null) return [];
    const { doc: headDoc, reading, headings } = head();
    return footprintOf(headDoc, [txn]).flatMap((key): ActBlock[] => {
      // Non-null by construction: every key `footprintOf` returns names a LIVE block marker.
      // Refusing rather than substituting if that ever stops holding -- a row naming nothing is
      // worse than one row fewer.
      const span = reading.blockSpan(parseKey(key));
      if (span === null) return [];
      const heading = headings.get(key);
      return [{
        key,
        handle: span.key, // BlockSpan.key IS serializePositionId(markerId)
        ...(heading === undefined ? {} : { heading }),
      }];
    });
  };

  const acts: ChangeAct[] = [];
  for (const ref of arrivalOrder) {
    let env;
    try {
      env = txnFromJson(ref.json);
    } catch {
      continue; // pin (2)
    }
    const activity = classifyTxnActivity(env.ops);
    const at = indexByKey.get(logIndexKey(env.seq, env.agent, rangeStart(env.range)));
    acts.push({
      file: ref.name,
      seat: env.agent,
      agentShaped: agentShaped(env.agent),
      kind: activity.kind,
      ...(env.meta.message === undefined ? {} : { message: env.meta.message }),
      ...(env.meta.time === undefined ? {} : { claimedTime: env.meta.time }),
      ...(activity.thread === undefined ? {} : { thread: activity.thread }),
      logIndex: at ?? null,
      blocks: at === undefined ? [] : blocksOf(at),
    });
  }
  return acts.reverse(); // pin (1): the pane reads newest first
};
```

In `ChangeAct`, add after `logIndex`:

```ts
  /** The blocks this act touched. Empty when the act has no canonical log position. */
  readonly blocks: readonly ActBlock[];
```

And add `actInk` at the end of the file:

```ts
/**
 * One act's ink: the text of each block it touched, immediately before and immediately after it.
 *
 * ON DEMAND, ONE ACT AT A TIME. This is the expensive read -- two `docAt` replays -- and it is
 * called only when a reader selects an act, which is the only moment a before/after is shown.
 * Never call it in a loop over the ledger, and never from a paint.
 *
 * A block absent from one side reads as "" rather than as missing: it did not exist yet, or no
 * longer does, and both are ordinary. Absence refuses to substitute a stand-in sentence; it
 * substitutes nothing, and the view says which side is empty.
 */
export const actInk = (act: ChangeAct, source: ChangesSource): readonly ActInk[] => {
  if (act.logIndex === null) return [];
  const txn = source.logTxnAt(act.logIndex);
  if (txn === null) return [];
  // Two FRESH docs, so these are two memo misses by construction -- each pays one `Reading`
  // recompute. That is the same per-position cost the retired scrubber paid on every tick, and
  // it is charged here to one act, on one click.
  const after = readingOf(source.docAt(act.logIndex + 1));
  const before = readingOf(source.docAt(act.logIndex));
  return act.blocks.map((block) => {
    const id = parseKey(block.key);
    // `blockSpan` returns null for a marker this version never saw AND for a deleted one. Both
    // mean "no block on this side", which is exactly what "" says.
    return {
      key: block.key,
      before: before.blockSpan(id)?.text ?? "",
      after: after.blockSpan(id)?.text ?? "",
    };
  });
};
```

- [ ] **Step 4: Run the test to verify it passes**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes.test.ts
```
Expected: PASS, 19 tests.

- [ ] **Step 5: Mutation check at gate granularity**

Two, run one at a time:

1. In `actInk`, change `source.docAt(act.logIndex + 1)` to `source.docAt(act.logIndex)`. Run **only**:
   ```
   cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes.test.ts -t "the ink is the block's own text"
   ```
   Expected: that named test FAILS (`after` would equal `before`). Restore.

2. In `buildChangeActs`, make `blocksOf` build its own per-act reading — `const reading = readingOf(source.docAt(logIndex + 1));` — instead of calling `head()`. Run **only**:
   ```
   cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes.test.ts -t "exactly one document"
   ```
   Expected: that named test FAILS (`asked` would be `[1, 2, 3]`). Restore and re-run both to green.

- [ ] **Step 6: Typecheck and commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/tsc -b
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane add tools/newsprint/web/changes.ts tools/newsprint/web/changes.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane commit -m "newsprint: an act names where it landed; ink on demand"
```

---

### Task 3: `changes-pane.tsx` — the ledger, with the unread rule (gates 2, 4, 8)

**Files:**
- Create: `tools/newsprint/web/changes-pane.tsx`
- Create: `tools/newsprint/web/changes-pane.test.ts`
- Modify: `tools/newsprint/web/newsprint.css` (pane contents)

**Interfaces:**
- Consumes: `ChangeAct`/`ActBlock`/`ActInk` (`./changes.ts`), `formatClaimedTime` (`./attribution.ts`), `activityNoun` (`./activity.ts`), `initialOf` (`./mention-menu.ts`), `agentColor` (`@zettel/marginalia`).
- Produces:
  ```ts
  export interface ChangesPaneState {
    readonly acts: readonly ChangeAct[];
    /** The reader-local read set, straight off `AttentionReadLedger.readFiles`. */
    readonly readFiles: ReadonlySet<string>;
    /** The block handle the pane is scoped to, or null for the whole ledger. */
    readonly scope: string | null;
    /** A human-readable name for the scoped block, when one is available. */
    readonly scopeLabel?: string;
    /** The selected act's file, or null. */
    readonly selected: string | null;
    /**
     * The selected act's ink, and only its ink. Computed by the caller through `actInk` --
     * the expensive read stays out of the view, and out of every unselected row.
     */
    readonly ink: readonly ActInk[];
  }
  export interface ChangesPaneHandlers {
    readonly onSelect: (file: string) => void;
    readonly onClearScope: () => void;
    readonly onClose: () => void;
  }
  export const renderChangesPane: (
    host: HTMLElement,
    state: ChangesPaneState,
    handlers: ChangesPaneHandlers,
  ) => void;
  ```

- [ ] **Step 1: Write the failing test**

Create `tools/newsprint/web/changes-pane.test.ts`:

```ts
// @vitest-environment jsdom
import { test, expect, describe } from "vitest";
import type { ChangeAct } from "./changes.ts";
import { renderChangesPane, type ChangesPaneState } from "./changes-pane.tsx";

const act = (over: Partial<ChangeAct> & { readonly file: string }): ChangeAct => ({
  seat: "julian",
  agentShaped: false,
  kind: "revision",
  logIndex: 0,
  blocks: [],
  ...over,
});

const paint = (over: Partial<ChangesPaneState> = {}): HTMLElement => {
  const host = document.createElement("div");
  document.body.append(host);
  const state: ChangesPaneState = {
    acts: [],
    readFiles: new Set<string>(),
    scope: null,
    selected: null,
    ink: [],
    ...over,
  };
  renderChangesPane(host, state, { onSelect: () => {}, onClearScope: () => {}, onClose: () => {} });
  return host;
};

const rows = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>(".changes-act")];

describe("the ledger", () => {
  // Cardinality, not just presence: `querySelector` prefers the first match, so a test that
  // only asks "is the row there?" is structurally blind to a doubled render.
  test("one row per act, in the order given", () => {
    const host = paint({ acts: [act({ file: "b.0.json" }), act({ file: "a.0.json" })] });
    expect(rows(host).map((r) => r.dataset["file"])).toEqual(["b.0.json", "a.0.json"]);
  });

  test("the row says who, and what kind of act it was", () => {
    const host = paint({ acts: [act({ file: "a.0.json", seat: "cc/review", kind: "comment" })] });
    expect(rows(host)[0]?.textContent).toContain("cc/review");
    expect(rows(host)[0]?.textContent).toContain("comment");
  });

  test("an agent seat renders italic and a human seat does not", () => {
    const host = paint({ acts: [
      act({ file: "a.0.json", seat: "cc/review", agentShaped: true }),
      act({ file: "b.0.json", seat: "julian", agentShaped: false }),
    ] });
    expect(rows(host)[0]?.querySelector("em.changes-seat")).not.toBeNull();
    expect(rows(host)[1]?.querySelector("em.changes-seat")).toBeNull();
  });

  test("the writer's message is shown as their claim, not as fact", () => {
    const host = paint({ acts: [act({ file: "a.0.json", message: "tighten the opening" })] });
    const claim = rows(host)[0]?.querySelector(".changes-act-message");
    expect(claim?.textContent).toContain("tighten the opening");
    expect(claim?.getAttribute("title")).toContain("the writer's own words");
  });

  test("an act with no message shows no message element at all", () => {
    const host = paint({ acts: [act({ file: "a.0.json" })] });
    expect(rows(host)[0]?.querySelector(".changes-act-message")).toBeNull();
  });

  test("the blocks an act touched are named by heading and carry their handle", () => {
    const host = paint({ acts: [act({
      file: "a.0.json",
      blocks: [{ key: "seed:20", handle: "20.c2VlZA", heading: "Openings" }],
    }) ] });
    const where = rows(host)[0]?.querySelector<HTMLElement>(".changes-act-where");
    expect(where?.textContent).toContain("Openings");
    expect(where?.dataset["handle"]).toBe("20.c2VlZA");
  });

  // GATE: the ink lives INSIDE the pane. Nothing in this module may touch the document.
  test("the before and after ink are rendered inside the pane's own excerpt", () => {
    const host = paint({
      acts: [act({ file: "a.0.json", blocks: [{ key: "seed:20", handle: "20.c2VlZA" }] })],
      selected: "a.0.json",
      ink: [{ key: "seed:20", before: "first", after: "fiXrst" }],
    });
    expect(host.querySelector(".changes-ink-before")?.textContent).toBe("first");
    expect(host.querySelector(".changes-ink-after")?.textContent).toBe("fiXrst");
  });

  // The expensive read is charged only to the act the reader asked about.
  test("an unselected act renders no ink at all, however much ink is on hand", () => {
    const host = paint({
      acts: [act({ file: "a.0.json", blocks: [{ key: "seed:20", handle: "20.c2VlZA" }] })],
      ink: [{ key: "seed:20", before: "first", after: "fiXrst" }],
    });
    expect(host.querySelector(".changes-ink")).toBeNull();
  });
});

describe("unread is file identity, never a sequence", () => {
  // GATE 4. A late-merged transaction carries a LOW sequence and arrives now. It must be
  // unread. This is the gate that fails if anyone reintroduces a seq watermark.
  test("a late-merged act with a low sequence is unread when its file is not in the read set", () => {
    const host = paint({
      acts: [
        act({ file: "fresh.9.json", logIndex: 9 }),
        act({ file: "late-offline.0.json", logIndex: 0 }), // oldest position, newly arrived
      ],
      readFiles: new Set(["fresh.9.json"]),
    });

    const painted = rows(host);
    expect(painted[0]?.className).not.toContain("is-unread");
    expect(painted[1]?.className).toContain("is-unread");
  });

  // GATE 2's view half. `markOwnArrivalRead` puts your own file in the read set the moment it
  // echoes back, so the pane inherits "your own acts are never unread" -- and it must still
  // SHOW them. A pane that hides your own work is not a history.
  test("an act already in the read set still appears, merely not as unread", () => {
    const host = paint({ acts: [act({ file: "mine.0.json" })], readFiles: new Set(["mine.0.json"]) });

    expect(rows(host)).toHaveLength(1);
    expect(rows(host)[0]?.className).not.toContain("is-unread");
  });

  // "Where you were last" is a BOUNDARY between unread and read acts, not a timestamp.
  test("a rule marks the boundary between unread and read acts, exactly once", () => {
    const host = paint({
      acts: [act({ file: "c.json" }), act({ file: "b.json" }), act({ file: "a.json" })],
      readFiles: new Set(["a.json", "b.json"]),
    });

    const marks = [...host.querySelectorAll(".changes-last-read")];
    expect(marks).toHaveLength(1);
    expect(marks[0]?.previousElementSibling?.getAttribute("data-file")).toBe("c.json");
  });

  test("with nothing read there is no boundary rule, because the reader was never anywhere", () => {
    const host = paint({ acts: [act({ file: "b.json" }), act({ file: "a.json" })] });
    expect(host.querySelectorAll(".changes-last-read")).toHaveLength(0);
  });

  test("with everything read there is no boundary rule either", () => {
    const host = paint({
      acts: [act({ file: "b.json" }), act({ file: "a.json" })],
      readFiles: new Set(["a.json", "b.json"]),
    });
    expect(host.querySelectorAll(".changes-last-read")).toHaveLength(0);
  });
});

describe("times are claims", () => {
  // GATE 8.
  test("an unclaimed time renders as unclaimed and never as a fabricated instant", () => {
    const host = paint({ acts: [act({ file: "a.0.json" })] });
    const when = rows(host)[0]?.querySelector(".changes-act-when");

    expect(when?.textContent).toBe("time unclaimed");
    expect(when?.getAttribute("title")).toContain("claimed by the writer");
  });

  test("a claimed time is labelled as the writer's claim, with the exact stamp on the title", () => {
    const host = paint({ acts: [act({ file: "a.0.json", claimedTime: 1_700_000_000_000 })] });
    const when = rows(host)[0]?.querySelector(".changes-act-when");

    expect(when?.getAttribute("title")).toContain("2023-11-14");
  });

  test("the pane states on its face that the order is arrival", () => {
    const host = paint({ acts: [act({ file: "a.0.json" })] });
    expect(host.querySelector(".changes-footnote")?.textContent).toContain("arrival");
  });
});

describe("revert has its place reserved and nothing else", () => {
  test("the selected act offers a disabled revert, labelled as a later slice", () => {
    const host = paint({ acts: [act({ file: "a.0.json" })], selected: "a.0.json" });
    const revert = host.querySelector<HTMLButtonElement>(".changes-revert");

    expect(revert?.disabled).toBe(true);
    expect(revert?.getAttribute("title")).toContain("later slice");
  });

  test("an unselected act offers no revert control at all", () => {
    const host = paint({ acts: [act({ file: "a.0.json" })] });
    expect(host.querySelector(".changes-revert")).toBeNull();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes-pane.test.ts
```
Expected: FAIL — cannot resolve `./changes-pane.tsx`.

- [ ] **Step 3: Write the implementation**

Create `tools/newsprint/web/changes-pane.tsx`:

```tsx
/** @jsxImportSource preact */
// tools/newsprint/web/changes-pane.tsx
//
// The record talking about the document, in one time-ordered ledger. Newest act first.
//
// NO TABS, NO SORT CONTROL, NO MODE SELECTOR. A tab strip with one live option is furniture,
// and a mode implies a persistence question ("does it stick, per record or globally?") that
// not having modes deletes. Scope (below) is a STATE the reader can see and clear, not a mode.
//
// TWO RULES THIS FILE MUST NOT BREAK:
//
// (1) UNREAD IS FILE IDENTITY. `readFiles` is the reader-local set of transaction filenames the
//     bell already keeps (attention-persistence.ts). A late-merged offline transaction carries
//     a LOW sequence and is unread the moment it arrives, which is exactly what a seq watermark
//     cannot express -- that module's own header says so. Never derive unread from an index,
//     a count, or arithmetic on either.
// (2) RENDERING AN ACT DOES NOT ACKNOWLEDGE IT. The excerpt below is not the block. Only the
//     block itself, staying readable in the viewport, acknowledges an arrival
//     (attention-read.ts). This module therefore takes NO acknowledgement callback -- it cannot
//     acknowledge anything, which is stronger than remembering not to.
import { agentColor } from "@zettel/marginalia";
import { Fragment, render } from "preact";
import { activityNoun } from "./activity.ts";
import { formatClaimedTime } from "./attribution.ts";
import type { ActBlock, ActInk, ChangeAct } from "./changes.ts";
import { initialOf } from "./mention-menu.ts";

export interface ChangesPaneState {
  /** Newest arrival first, as `buildChangeActs` returns them. */
  readonly acts: readonly ChangeAct[];
  /** The reader-local read set, straight off `AttentionReadLedger.readFiles`. One set, two consumers. */
  readonly readFiles: ReadonlySet<string>;
  /** The block handle the pane is scoped to, or null for the whole ledger. */
  readonly scope: string | null;
  /** A human-readable name for the scoped block, when one is available. */
  readonly scopeLabel?: string;
  readonly selected: string | null;
  /**
   * The SELECTED act's ink, and only its ink.
   *
   * The caller computes it through `actInk`, which replays the document twice. Keeping that
   * read outside the view is what stops a ledger of two hundred acts from replaying the record
   * four hundred times to paint a list nobody has selected anything in.
   */
  readonly ink: readonly ActInk[];
}

export interface ChangesPaneHandlers {
  readonly onSelect: (file: string) => void;
  readonly onClearScope: () => void;
  readonly onClose: () => void;
}

const SeatChip = ({ seat }: { readonly seat: string }) => (
  <span className="changes-seat-chip" style={{ "--agent-color": agentColor(seat) }} aria-hidden="true">
    {initialOf(seat)}
  </span>
);

const Seat = ({ act }: { readonly act: ChangeAct }) => act.agentShaped
  ? <em className="changes-seat">{act.seat}</em>
  : <span className="changes-seat">{act.seat}</span>;

/**
 * Where the act landed. The heading is what a reader recognizes; the handle is what the page
 * can be scrolled to, and it rides on a data attribute so the wiring never has to re-derive it.
 */
const Where = ({ block }: { readonly block: ActBlock }) => (
  <span className="changes-act-where" data-handle={block.handle} data-key={block.key}>
    {block.heading ?? "before the first heading"}
  </span>
);

/**
 * The ink, inside the pane. An empty side is rendered as an explicit absence rather than as a
 * blank line: "" means the block did not exist yet, or no longer does, and a reader cannot tell
 * those from a rendering bug unless the pane says which it is.
 */
const Ink = ({ ink }: { readonly ink: ActInk }) => (
  <div className="changes-ink">
    <p className={`changes-ink-line${ink.before === "" ? " is-absent" : ""}`}>
      <span className="changes-ink-label" aria-hidden="true">−</span>
      <span className="changes-ink-before">{ink.before}</span>
      {ink.before === "" && <span className="changes-ink-absent">(did not exist)</span>}
    </p>
    <p className={`changes-ink-line${ink.after === "" ? " is-absent" : ""}`}>
      <span className="changes-ink-label" aria-hidden="true">+</span>
      <span className="changes-ink-after">{ink.after}</span>
      {ink.after === "" && <span className="changes-ink-absent">(removed)</span>}
    </p>
  </div>
);

const Act = ({ act, unread, selected, ink, onSelect }: {
  readonly act: ChangeAct;
  readonly unread: boolean;
  readonly selected: boolean;
  readonly ink: readonly ActInk[];
  readonly onSelect: (file: string) => void;
}) => {
  // `formatClaimedTime` already returns "time unclaimed" for an absent claim, which is the
  // honest string. The exact ISO stamp rides on a native `title`: a styled tooltip would be
  // clipped by the pane's own scroll box, and a native one is drawn outside the document flow.
  const claimed = formatClaimedTime(act.claimedTime);
  return (
    <li
      className={`changes-act${unread ? " is-unread" : ""}${selected ? " is-selected" : ""}`}
      data-file={act.file}
      data-activity={act.kind}
    >
      <button type="button" className="changes-act-go" onClick={() => onSelect(act.file)}>
        <SeatChip seat={act.seat} />
        <span className="changes-act-body">
          <span className="changes-act-summary">
            <Seat act={act} />
            {" · "}
            {activityNoun(act.kind, 1)}
          </span>
          {act.blocks.length > 0 && (
            <span className="changes-act-places">
              {act.blocks.map((block, index) => (
                <span key={block.key}>{index > 0 ? ", " : ""}<Where block={block} /></span>
              ))}
            </span>
          )}
          {act.message !== undefined && (
            <span className="changes-act-message" title="the writer's own words, not a description of the ops">
              “{act.message}”
            </span>
          )}
          <span className="changes-act-when" title={`claimed by the writer: ${claimed.exact}`}>
            {claimed.text}
          </span>
        </span>
      </button>
      {selected && (
        <>
          {ink.map((line) => <Ink key={line.key} ink={line} />)}
          {/* Reserved, not delivered. Doctrine already banked: a revert is an attributed
              counter-write, never history rewriting -- so the control exists to say the slice
              knows where it goes, and is disabled to say it is not this slice. */}
          <button
            type="button"
            className="changes-revert"
            disabled
            title="Revert arrives in a later slice — it is an attributed counter-write, never a rewrite of history"
          >
            Revert this act
          </button>
        </>
      )}
    </li>
  );
};

/**
 * Where the reader was last: the boundary between unread and read acts.
 *
 * A boundary, not a timestamp -- and therefore drawn only when there IS one. With nothing read
 * the reader was never anywhere; with everything read there is nothing above the line. Both
 * would otherwise render a rule that means nothing.
 */
const boundaryAfter = (acts: readonly ChangeAct[], readFiles: ReadonlySet<string>): number | null => {
  const firstRead = acts.findIndex((act) => readFiles.has(act.file));
  if (firstRead <= 0) return null;      // nothing read, or the newest act is already read
  return firstRead - 1;
};

const Pane = ({ state, handlers }: {
  readonly state: ChangesPaneState;
  readonly handlers: ChangesPaneHandlers;
}) => {
  const boundary = boundaryAfter(state.acts, state.readFiles);
  return (
    <div className="changes">
      <div className="changes-header">
        <h2 className="changes-title">Changes</h2>
        <button type="button" className="changes-close" aria-label="Close changes" title="Close changes" onClick={handlers.onClose}>×</button>
      </div>
      {state.scope !== null && (
        <p className="changes-scope" data-handle={state.scope}>
          Showing {state.scopeLabel ?? "one block"} — {state.acts.length} {state.acts.length === 1 ? "act" : "acts"}
          {" · "}
          <button type="button" className="changes-scope-clear" onClick={handlers.onClearScope}>show all</button>
        </p>
      )}
      {state.acts.length === 0
        ? <p className="changes-empty">nothing has happened here yet</p>
        : (
          <ol className="changes-list">
            {/* The key belongs on the MAPPED element -- the Fragment -- not on a child inside
                it. A keyless fragment in a `.map` reconciles by position, which is exactly wrong
                for a list whose head grows as new acts arrive. */}
            {state.acts.map((act, index) => (
              <Fragment key={act.file}>
                <Act
                  act={act}
                  unread={!state.readFiles.has(act.file)}
                  selected={state.selected === act.file}
                  ink={state.selected === act.file ? state.ink : []}
                  onSelect={handlers.onSelect}
                />
                {boundary === index && <li className="changes-last-read" aria-label="where you were last" />}
              </Fragment>
            ))}
          </ol>
        )}
      <p className="changes-footnote">Ordered by arrival. Times are the writer's own claim.</p>
    </div>
  );
};

export const renderChangesPane = (
  host: HTMLElement,
  state: ChangesPaneState,
  handlers: ChangesPaneHandlers,
): void => {
  render(<Pane state={state} handlers={handlers} />, host);
};
```

- [ ] **Step 4: Run the test to verify it passes**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes-pane.test.ts
```
Expected: PASS, 18 tests. If the boundary test fails on sibling ordering, check that the `.changes-last-read` `<li>` renders *after* its act — `previousElementSibling` must be the `c.json` row.

- [ ] **Step 5: Mutation check at gate granularity**

Replace the `unread` prop with an index-based derivation — `unread={index < 1}` — the shape a seq watermark takes. Run **only**:
```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes-pane.test.ts -t "late-merged act with a low sequence"
```
Expected: that named test FAILS. Restore and re-run to green.

- [ ] **Step 6: Add the pane's CSS**

Append to `tools/newsprint/web/newsprint.css`, after the Margin pane block (search for `body.is-margin-open #pane-resize`):

```css
/* ---- the Changes pane ------------------------------------------------------------
   The record talking about the document. Second occupant of the SAME dock as the Margin --
   the frame, the reservation and the resize edge are `#pane`'s and are not duplicated here.
   Only the contents fork. */
.changes-header { display: flex; align-items: baseline; justify-content: space-between; padding: 1rem 0 0.5rem; }
.changes-title { margin: 0; font-size: 0.78rem; letter-spacing: 0.18em; text-transform: uppercase; color: var(--ink-muted); }
.changes-close { border: 0; background: none; font: inherit; font-size: 1.1rem; line-height: 1; color: var(--accent); cursor: pointer; padding: 0 0.2rem; }
.changes-close:focus-visible { outline: 1px solid rgb(var(--accent-rgb) / 0.45); outline-offset: 2px; }

.changes-scope { margin: 0 0 0.6rem; padding: 0.35rem 0.5rem; border-left: 2px solid rgb(var(--accent-rgb) / 0.4);
  background: rgb(var(--paper-passage-rgb) / 0.5); font-size: 0.72rem; color: var(--ink-soft); }
.changes-scope-clear { border: 0; background: none; font: inherit; font-size: inherit; color: var(--accent); cursor: pointer; padding: 0; text-decoration: underline; }

.changes-list { list-style: none; margin: 0; padding: 0; }
.changes-act { border-top: 1px solid rgb(var(--accent-rgb) / 0.14); }
.changes-act-go { display: flex; gap: 0.5rem; width: 100%; border: 0; background: none; font: inherit; text-align: left;
  padding: 0.55rem 0.2rem; cursor: pointer; color: inherit; }
.changes-act-go:hover { background: rgb(var(--accent-rgb) / 0.04); }
.changes-act-go:focus-visible { outline: 1px solid rgb(var(--accent-rgb) / 0.45); outline-offset: -2px; }
.changes-act-body { display: flex; flex-direction: column; gap: 0.12rem; min-width: 0; }
.changes-act-summary { font-size: 0.78rem; }
.changes-seat { font-style: normal; font-variant-caps: small-caps; letter-spacing: 0.04em; }
em.changes-seat { font-style: italic; font-variant-caps: normal; }
/* `agentColor` hands JS a HEX string, not an rgb triple, so `rgb(var(--agent-color) / a)` would
   be invalid here. `color-mix` is this stylesheet's idiom for it -- see `.attention-seat`. */
.changes-seat-chip { display: inline-grid; place-items: center; flex: none; width: 1.15rem; height: 1.15rem;
  border-radius: 999px;
  background: color-mix(in srgb, var(--agent-color) 18%, transparent);
  color: color-mix(in srgb, var(--agent-color) var(--agent-color-strength), var(--ink));
  font-family: ui-sans-serif, system-ui, sans-serif; font-size: 0.56rem; font-weight: 700; }
.changes-act-places { font-size: 0.68rem; color: var(--ink-subtle); }
.changes-act-message { font-size: 0.72rem; color: var(--ink-soft); font-style: italic; }
.changes-act-when { font-size: 0.66rem; color: var(--ink-caption); }

/* The ink, inside the pane. There is deliberately no counterpart on the document. */
.changes-ink { margin: 0 0 0.6rem 1.65rem; font-size: 0.72rem; line-height: 1.5; }
.changes-ink-line { display: flex; gap: 0.4rem; margin: 0.1rem 0; }
.changes-ink-label { flex: none; opacity: 0.5; font-family: ui-monospace, monospace; }
.changes-ink-before { color: var(--ink-subtle); text-decoration: line-through; text-decoration-thickness: 1px; }
.changes-ink-after { color: var(--ink); background: rgb(var(--paper-passage-rgb) / 0.7); }
.changes-ink-absent { color: var(--ink-caption); font-style: italic; }

.changes-revert { margin: 0 0 0.6rem 1.65rem; border: 1px solid rgb(var(--accent-rgb) / 0.2); border-radius: 2px;
  background: none; font: inherit; font-size: 0.68rem; padding: 0.15rem 0.4rem; color: var(--ink-caption); }
.changes-revert[disabled] { cursor: not-allowed; opacity: 0.55; }

/* Where you were last: a rule across the list, not a timestamp. */
.changes-last-read { height: 0; border-top: 1px solid rgb(var(--accent-rgb) / 0.55); margin: 0.3rem 0; list-style: none; }
.changes-act.is-unread .changes-act-summary { font-weight: 600; }
.changes-act.is-selected { background: rgb(var(--paper-passage-rgb) / 0.35); }
.changes-empty, .changes-footnote { font-size: 0.7rem; color: var(--ink-caption); }
.changes-footnote { margin: 1rem 0; }
```

- [ ] **Step 7: Run the full newsprint suite and commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/tsc -b
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane add tools/newsprint/web/changes-pane.tsx tools/newsprint/web/changes-pane.test.ts tools/newsprint/web/newsprint.css
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane commit -m "newsprint: the changes pane, one time-ordered ledger of acts"
```

---

### Task 4: Scope is a state (gate 5)

Scoping is filtering plus a dismissible line. It is not a mode: nothing about it persists across opens.

**Files:**
- Modify: `tools/newsprint/web/changes.ts` (the filter)
- Modify: `tools/newsprint/web/changes.test.ts`
- Modify: `tools/newsprint/web/changes-pane.test.ts`

**Interfaces:**
- Produces: `export const actsForBlock: (acts: readonly ChangeAct[], handle: string) => readonly ChangeAct[]`

- [ ] **Step 1: Write the failing tests**

Append to `tools/newsprint/web/changes.test.ts`:

```ts
import { actsForBlock } from "./changes.ts";

const withBlocks = (fileName: string, handles: readonly string[]): ChangeAct => ({
  file: fileName,
  seat: "julian",
  agentShaped: false,
  kind: "revision",
  logIndex: 0,
  blocks: handles.map((handle) => ({ key: handle, handle })),
});

test("scoping to a block keeps every act that touched it, in the order given", () => {
  const acts = [withBlocks("c.json", ["H2"]), withBlocks("b.json", ["H1", "H2"]), withBlocks("a.json", ["H1"])];
  expect(actsForBlock(acts, "H1").map((a) => a.file)).toEqual(["b.json", "a.json"]);
});

test("scoping to a block nothing touched yields nothing rather than everything", () => {
  const acts = [withBlocks("a.json", ["H1"])];
  expect(actsForBlock(acts, "H9")).toEqual([]);
});
```

Append to `tools/newsprint/web/changes-pane.test.ts` (inside a new `describe`):

```ts
describe("scope is a state, not a mode", () => {
  // GATE 5, first half: clicking a block filters the ledger AND SAYS SO. A filter with no
  // visible cause is indistinguishable from an empty record.
  test("a scoped pane announces what it is showing and how many acts", () => {
    const host = paint({
      acts: [act({ file: "a.0.json" }), act({ file: "b.0.json" })],
      scope: "20.c2VlZA",
      scopeLabel: "the epoch-mismatch row",
    });
    const line = host.querySelector<HTMLElement>(".changes-scope");

    expect(line?.textContent).toContain("the epoch-mismatch row");
    expect(line?.textContent).toContain("2 acts");
    expect(line?.dataset["handle"]).toBe("20.c2VlZA");
  });

  test("the scoped line carries a control that clears the scope", () => {
    let cleared = 0;
    const host = document.createElement("div");
    document.body.append(host);
    renderChangesPane(
      host,
      { acts: [act({ file: "a.0.json" })], readFiles: new Set(), scope: "H1", selected: null, ink: [] },
      { onSelect: () => {}, onClearScope: () => { cleared += 1; }, onClose: () => {} },
    );
    host.querySelector<HTMLButtonElement>(".changes-scope-clear")?.click();

    expect(cleared).toBe(1);
  });

  // GATE 5, second half: no persisted mode across opens. The pane's own state has one field
  // for this and it starts null; there is nowhere for a mode to be remembered.
  test("an unscoped pane shows no scope line at all", () => {
    const host = paint({ acts: [act({ file: "a.0.json" })] });
    expect(host.querySelector(".changes-scope")).toBeNull();
  });
});
```

- [ ] **Step 2: Run to verify they fail**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes.test.ts tools/newsprint/web/changes-pane.test.ts
```
Expected: FAIL — `actsForBlock` is not exported. (The three pane tests should already pass; the scope line was written in Task 3.)

- [ ] **Step 3: Write the implementation**

Append to `tools/newsprint/web/changes.ts`:

```ts
/**
 * The acts that touched one block, in the order given.
 *
 * A FILTER, not a mode: nothing here is remembered, and the caller holds the scope in ordinary
 * state it can drop. That is the whole difference between "click a block to see its acts" and
 * a mode selector, which would owe the reader an answer about whether it sticks.
 */
export const actsForBlock = (acts: readonly ChangeAct[], handle: string): readonly ChangeAct[] =>
  acts.filter((act) => act.blocks.some((block) => block.handle === handle));
```

- [ ] **Step 4: Run to verify they pass**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes.test.ts tools/newsprint/web/changes-pane.test.ts
```
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/tsc -b
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane add tools/newsprint/web/changes.ts tools/newsprint/web/changes.test.ts tools/newsprint/web/changes-pane.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane commit -m "newsprint: scoping the changes pane to one block is a state"
```

---

### Task 5: One dock, two occupants (gate 6)

The dock — its fixed frame, its `--pane-effective-width`, its 72rem reservation, its rail displacement — is **one** piece of geometry. `pane-shell.ts` already owns it. It gains an occupant.

**Files:**
- Modify: `tools/newsprint/web/pane-shell.ts`
- Modify: `tools/newsprint/web/pane-shell.test.ts`
- Modify: `tools/newsprint/web/newsprint.css` (`is-margin-open` → `is-dock-open`)
- Modify: `tools/newsprint/web/table-of-contents-layout.test.ts`, `e2e/composer-toolbar.e2e.ts`, `e2e/docked-margin.e2e.ts` (the same rename)

**Interfaces:**
- Produces:
  ```ts
  export type DockOccupant = "margin" | "changes";
  export interface PaneShell {
    /** Show one occupant, or none. The dock has ONE seat: opening one closes the other. */
    setOccupant(next: DockOccupant | null): void;
    occupant(): DockOccupant | null;
  }
  ```
  `setOpen(open: boolean)` is **replaced** by `setOccupant`. Its only caller is `main.ts`'s `paintPane` (`paneShell?.setOpen(view !== null)`), which becomes `paneShell?.setOccupant(view === null ? null : "margin")` in Task 9.

- [ ] **Step 1: Rename the reservation class**

The reservation must not be named after one of its two occupants. Rename first, mechanically, and verify by count:

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane
grep -c "is-margin-open" tools/newsprint/web/newsprint.css       # expect 27
sed -i '' 's/is-margin-open/is-dock-open/g' tools/newsprint/web/newsprint.css
grep -c "is-dock-open" tools/newsprint/web/newsprint.css          # expect 27
grep -c "is-margin-open" tools/newsprint/web/newsprint.css || true # expect 0 matches
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane diff --stat tools/newsprint/web/newsprint.css
```

Read the diff before continuing — the substitution must have touched only class selectors. Then edit the remaining references by hand (there are eight, in four files):

- `tools/newsprint/web/pane-shell.ts:180` — `document.body.classList.toggle("is-margin-open", nextOpen)` (rewritten wholesale in Step 3)
- `tools/newsprint/web/pane-shell.test.ts` — 2 occurrences
- `tools/newsprint/web/table-of-contents-layout.test.ts` — 3 occurrences (including the regex `body:not\(\.is-margin-open\)`)
- `tools/newsprint/e2e/composer-toolbar.e2e.ts` — 1 occurrence
- `tools/newsprint/e2e/docked-margin.e2e.ts` — 2 occurrences

Also update the CSS comment above the 72rem block, which explains the reservation in terms of "an open Margin": it now describes an open **dock**.

- [ ] **Step 2: Write the failing test**

Append to `tools/newsprint/web/pane-shell.test.ts` a new describe block. Match the existing file's setup idiom for `createPaneShell` (read the top of that file first and reuse its helper):

```ts
describe("one dock, two occupants", () => {
  // GATE 6. The dock's geometry is the most incident-prone code in the chrome (see the
  // rail/dock breakpoint band in newsprint.css). A second dock would double that surface;
  // instead there is one frame with one seat.
  test("opening Changes closes the Margin, and vice versa", () => {
    const { shell, paneEl } = shellFixture();

    shell.setOccupant("margin");
    expect(shell.occupant()).toBe("margin");
    expect(paneEl.dataset["occupant"]).toBe("margin");

    shell.setOccupant("changes");
    expect(shell.occupant()).toBe("changes");
    expect(paneEl.dataset["occupant"]).toBe("changes");
  });

  // The reservation is applied EXACTLY ONCE, whichever occupant holds the dock. `classList`
  // deduplicates, so counting the class is not the test -- the test is that the class is the
  // SAME class for both, so the 72rem padding rule can never be charged twice.
  test("the layout reservation is one class, applied for either occupant", () => {
    const { shell } = shellFixture();

    shell.setOccupant("margin");
    expect(document.body.classList.contains("is-dock-open")).toBe(true);
    const withMargin = [...document.body.classList].filter((c) => c.endsWith("-open"));

    shell.setOccupant("changes");
    expect(document.body.classList.contains("is-dock-open")).toBe(true);
    expect([...document.body.classList].filter((c) => c.endsWith("-open"))).toEqual(withMargin);
  });

  test("closing the dock removes the reservation and names no occupant", () => {
    const { shell, paneEl } = shellFixture();
    shell.setOccupant("changes");
    shell.setOccupant(null);

    expect(shell.occupant()).toBeNull();
    expect(document.body.classList.contains("is-dock-open")).toBe(false);
    expect(paneEl.dataset["occupant"]).toBeUndefined();
    expect(paneEl.getAttribute("aria-hidden")).toBe("true");
  });

  // The pane announces WHICH surface it is. Two occupants under one unchanged label is how a
  // reader ends up reading the record's history believing it is a conversation.
  test("the dock's accessible name names its occupant", () => {
    const { shell, paneEl } = shellFixture();

    shell.setOccupant("margin");
    expect(paneEl.getAttribute("aria-label")).toBe("thread");

    shell.setOccupant("changes");
    expect(paneEl.getAttribute("aria-label")).toBe("changes");
  });

  // Switching occupant is not a close: the focus-restore path must not fire between the two,
  // or the caret lands back in the document every time the reader flips surfaces.
  test("switching occupants does not restore focus to the opener", () => {
    let restored = 0;
    const { shell } = shellFixture({ restoreFocus: () => { restored += 1; return null; } });

    shell.setOccupant("margin");
    shell.setOccupant("changes");
    expect(restored).toBe(0);
  });
});
```

Add the fixture helper at the top of that describe (or reuse the file's existing one if it already builds a shell — read the file first):

```ts
const shellFixture = (over: Partial<Parameters<typeof createPaneShell>[0]> = {}) => {
  document.body.className = "";
  const paneEl = document.createElement("aside");
  paneEl.id = "pane";
  document.body.append(paneEl);
  const shell = createPaneShell({ paneEl, onClose: () => {}, storage: null, ...over });
  return { shell, paneEl };
};
```

- [ ] **Step 3: Run to verify it fails**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/pane-shell.test.ts
```
Expected: FAIL — `shell.setOccupant is not a function`.

- [ ] **Step 4: Write the implementation**

In `tools/newsprint/web/pane-shell.ts`, replace the `PaneShell` interface:

```ts
/**
 * WHICH SURFACE IS IN THE DOCK.
 *
 * The Margin is people talking about the document; Changes is the record talking about it.
 * They share one frame because that frame -- the fixed geometry, the `--pane-effective-width`,
 * the 72rem reservation and the rail displacement band -- is the most incident-prone code in
 * this chrome, and a second dock would double it. Only the CONTENTS fork.
 */
export type DockOccupant = "margin" | "changes";

export interface PaneShell {
  /** Show one occupant, or none. The dock has ONE seat: setting one displaces the other. */
  setOccupant(next: DockOccupant | null): void;
  occupant(): DockOccupant | null;
}
```

Add beside it:

```ts
const OCCUPANT_LABEL: Record<DockOccupant, string> = { margin: "thread", changes: "changes" };
```

Replace the returned object at the end of `createPaneShell`:

```ts
  let occupant: DockOccupant | null = null;

  return {
    occupant: () => occupant,
    setOccupant(next) {
      const wasOpen = occupant !== null;
      const nowOpen = next !== null;
      occupant = next;

      paneEl.classList.toggle("is-open", nowOpen);
      // ONE class for the reservation, named after the DOCK and not after either occupant.
      // The 72rem padding rule keys off this and nothing else, so it cannot be charged twice.
      document.body.classList.toggle("is-dock-open", nowOpen);
      paneEl.setAttribute("aria-hidden", nowOpen ? "false" : "true");
      if (next === null) delete paneEl.dataset["occupant"];
      else {
        paneEl.dataset["occupant"] = next;
        paneEl.setAttribute("aria-label", OCCUPANT_LABEL[next]);
      }

      // Swapping occupants is NOT a close. The focus-restore path exists for the reader who
      // dismissed the dock; firing it mid-swap would throw the caret back into the document
      // every time they flipped surfaces.
      if (nowOpen === wasOpen) return;
      open = nowOpen;
      opts.onLayoutChange?.();
      if (open) {
        returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        focusInside = false;
        document.addEventListener("keydown", handleKeyDown);
        document.addEventListener("focusin", handleFocusIn);
      } else {
        document.removeEventListener("keydown", handleKeyDown);
        document.removeEventListener("focusin", handleFocusIn);
        const target = focusInside ? opts.restoreFocus?.() ?? returnFocus : null;
        focusInside = false;
        returnFocus = null;
        if (target?.isConnected) target.focus();
      }
    },
  };
```

Also update the `aria-label="Resize thread pane"` default on the resize handle to `"Resize pane"` — it now serves both occupants.

`main.ts` still calls `setOpen` at this point and will not compile. Temporarily change that one line (`web/main.ts`, in `paintPane`) to:

```ts
  paneShell?.setOccupant(view === null ? null : "margin");
```

- [ ] **Step 5: Run to verify it passes**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/pane-shell.test.ts tools/newsprint/web/table-of-contents-layout.test.ts
```
Expected: PASS.

- [ ] **Step 6: Mutation check at gate granularity**

Apply the reservation per-occupant — add `document.body.classList.toggle("is-changes-open", next === "changes")` beside the `is-dock-open` line. Run **only**:
```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/pane-shell.test.ts -t "one class, applied for either occupant"
```
Expected: that named test FAILS. Remove the line and re-run to green.

- [ ] **Step 7: Full suite, typecheck, commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/tsc -b
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane add tools/newsprint/web/pane-shell.ts tools/newsprint/web/pane-shell.test.ts tools/newsprint/web/newsprint.css tools/newsprint/web/main.ts tools/newsprint/web/table-of-contents-layout.test.ts tools/newsprint/e2e/composer-toolbar.e2e.ts tools/newsprint/e2e/docked-margin.e2e.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane commit -m "newsprint: one dock, two occupants"
```

---

### Task 6: The attention panel keeps what is owed (gate 1's negative arm)

"Still unread" retires into the pane. The bell counts **obligations** only.

**Files:**
- Modify: `tools/newsprint/web/attention-panel.tsx`
- Modify: `tools/newsprint/web/attention-panel.test.ts`

**Interfaces:**
- `bellLabel(model)` and the badge now read `model.unreadMentions`, never `model.unreadCount`.
- `triageAttention(model).since` loses its only consumer here; `attention.ts` keeps the function (the pane's unread derivation and the rail's thread counts both still use `unreadItems`).

- [ ] **Step 1: Write the failing test**

Replace the existing `describe("the bell")` cases that assert combined counts, and add:

```ts
describe("two badges, two meanings", () => {
  // Today's label sums two unlike things behind a parenthetical. Afterwards each number means
  // exactly one thing: the bell counts what you OWE. What merely happened is the pane's.
  test("the bell counts mentions of you, not activity in general", () => {
    const m = model(
      [txn("a.1.json", "julian"), txn("b.1.json", "cc/codex"),
       { kind: "mention", file: "c.1.json", seat: "cc/codex", to: "me/seat" }],
      "me/seat",
      -1,
    );
    expect(bellLabel(m)).toBe("attention: 1 mention of you");
  });

  test("unread activity with no mention leaves the bell quiet", () => {
    const m = model([txn("a.1.json", "julian"), txn("b.1.json", "cc/codex")], "me/seat", -1);
    expect(bellLabel(m)).toBe("attention: nothing for you");
  });

  test("the badge carries the mention count, not the activity count", () => {
    const host = paint({ model: model(
      [txn("a.1.json", "julian"), { kind: "mention", file: "b.1.json", seat: "cc/codex", to: "me/seat" }],
      "me/seat",
      -1,
    ) });
    expect(host.querySelector(".attention-badge")?.textContent).toBe("1");
  });

  test("no badge is painted when nothing is owed, however much has happened", () => {
    const host = paint({ model: model(
      [txn("a.1.json", "julian"), txn("b.1.json", "cc/codex")], "me/seat", -1,
    ) });
    expect(host.querySelector(".attention-badge")).toBeNull();
  });
});

describe("what merely happened has left the panel", () => {
  // GATE 1, negative arm: the panel no longer carries the document's other acts at all, so
  // answering a mention cannot mark them read -- there is nothing here to mark.
  test("the panel has no Still unread section", () => {
    const host = paint({ model: model(
      [txn("a.1.json", "julian"), txn("b.1.json", "cc/codex")], "me/seat", -1,
    ) });
    const headings = [...host.querySelectorAll(".attention-heading")].map((h) => h.textContent);

    expect(headings).not.toContain("Still unread");
    expect(headings.slice(0, 2)).toEqual(["Needs you", "Working now"]);
  });

  // THE LESSON THIS ROW CARRIES, MOVED RATHER THAN DROPPED. Unread-per-row was originally
  // derived by arithmetic on unreadCount (`lastArrival > newestArrival - unreadCount`) instead
  // of reading the ledger. Entry counts and arrival indices are different spaces once bursts
  // coalesce, so the arithmetic is only accidentally right. It took a second attempt to find a
  // scenario where the two disagree: with ONE unread burst, or with unread singletons at the
  // tail, the wrong formula returns the right answer and the test proves nothing. It needs TWO
  // unread bursts. Here that lesson applies to MENTIONS: two mention bursts from two seats,
  // with plain activity between them, is the smallest case where a count-derived badge and a
  // ledger-derived one disagree.
  test("two mention bursts both count, where arithmetic on the activity count said otherwise", () => {
    const events = [
      ...Array.from({ length: 5 }, (_, i) => txn(`codex.${i}.json`, "cc/codex")),
      { kind: "mention" as const, file: "m1.json", seat: "cc/codex", to: "me/seat" },
      ...Array.from({ length: 5 }, (_, i) => txn(`julian.${i}.json`, "julian")),
      { kind: "mention" as const, file: "m2.json", seat: "julian", to: "me/seat" },
    ];
    const host = paint({ model: model(events, "me/seat", -1) });

    expect(host.querySelector(".attention-badge")?.textContent).toBe("2");
    expect(rows(host)).toHaveLength(2);
    for (const row of rows(host)) expect(row.className).toContain("attention-entry-mention");
  });
});
```

Delete the now-superseded bell tests: `"counts unread activity"`, `"leads with mentions of you when there are any"`, `"the badge carries the count and the bell is labelled for screen readers"` (keep its icon assertions by folding them into the new badge test), and the two `"both bursts stay unread…"` / `"a read burst is absent…"` cases that assert `.attention-entry` rows for non-mention activity. Also update the `headings.slice(0, 3)` assertion at line ~300.

- [ ] **Step 2: Run to verify it fails**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/attention-panel.test.ts
```
Expected: FAIL — the bell still says `"attention: 3 unread, including 1 mention of you"`, and a `Still unread` heading is still rendered.

- [ ] **Step 3: Write the implementation**

In `tools/newsprint/web/attention-panel.tsx`, replace `bellLabel`:

```tsx
/**
 * What the bell says out loud.
 *
 * The bell counts OBLIGATIONS -- mentions of this reader's seat -- and nothing else. It used to
 * sum two unlike things behind a parenthetical ("2 unread, including 1 mention of you"), which
 * made both numbers unreadable: neither could be acted on without first decomposing the other.
 * What merely HAPPENED lives in the Changes pane, which carries its own dot. Two badges, two
 * meanings.
 */
export const bellLabel = (model: AttentionModel): string => {
  if (model.unreadMentions === 0) return "attention: nothing for you";
  return model.unreadMentions === 1
    ? "attention: 1 mention of you"
    : `attention: ${model.unreadMentions} mentions of you`;
};
```

In `Panel`, change the badge condition and content:

```tsx
        {model.unreadMentions > 0 && (
          <span className="attention-badge attention-badge-mention">
            {model.unreadMentions}
          </span>
        )}
```

Remove the second `TriageSection` (the `"Still unread"` one) entirely, and change the mark-read control's condition from `model.unreadCount > 0` to `triage.needsYou.length > 0`, relabelling it:

```tsx
          {triage.needsYou.length > 0 && (
            <Button className="attention-mark-read" onClick={handlers.onMarkAllRead}>
              Mark mentions read
            </Button>
          )}
```

Update the panel's own footnote and the module header comment to say the panel carries obligations and presence, and that history lives in the Changes pane.

- [ ] **Step 4: Run to verify it passes**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/attention-panel.test.ts
```
Expected: PASS.

- [ ] **Step 5: Mutation check at gate granularity**

Change the badge back to `{model.unreadCount}`. Run **only**:
```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/attention-panel.test.ts -t "two mention bursts both count"
```
Expected: that named test FAILS (the badge reads `12`, not `2`). Restore and re-run to green.

- [ ] **Step 6: Full suite, typecheck, commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/tsc -b
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane add tools/newsprint/web/attention-panel.tsx tools/newsprint/web/attention-panel.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane commit -m "newsprint: the bell counts obligations; what happened moves to the pane"
```

---

### Task 7: One lane mark, three depths (gate 7)

The left lane's L1 attribution avatar gains **states** instead of a neighbour. Its geometry claims travel with it.

**Files:**
- Modify: `tools/newsprint/web/attribution.ts`
- Modify: `tools/newsprint/web/attribution.test.ts`
- Modify: `tools/newsprint/web/newsprint.css`

**Interfaces:**
- `applyBlockCaptions(editorEl, captions, now?)` gains a fourth parameter:
  ```ts
  applyBlockCaptions(
    editorEl: HTMLElement,
    captions: readonly BlockCaption[],
    now?: number,
    /** Block keys changed since this reader last read. Reader-local; clears with the ledger. */
    lit?: ReadonlySet<string>,
  ): void
  ```
- The DOM attribute `data-attribution-avatar` is replaced by `data-lane-mark` (the mark's initials), plus `data-lane-lit` (present when changed-since-read). `createAttributionPainter` gains `readonly lit?: () => ReadonlySet<string>`.

- [ ] **Step 1: Write the failing test**

In `tools/newsprint/web/attribution.test.ts`, rewrite the three avatar tests to the merged mark and add the state and geometry cases:

```ts
describe("the lane mark", () => {
  const litFixture = () => {
    const editorEl = document.createElement("div");
    const p = document.createElement("p");
    p.dataset["z"] = "seed:0";
    const quote = document.createElement("blockquote");
    quote.dataset["z"] = "seed:10";
    editorEl.append(p, quote);
    return { editorEl, p, quote };
  };
  const captions = [
    { blockId: "seed:0", seat: "julian", others: 0 },
    { blockId: "seed:10", seat: "cc/review", others: 1 },
  ];

  // RESTING: every block with a recorded hand carries the mark. That is the hairline rule;
  // the initials only appear on hover, which is CSS, not this function's business.
  test("a block with a recorded hand carries the lane mark and its seat colour", () => {
    const { editorEl, p } = litFixture();
    applyBlockCaptions(editorEl, captions);

    expect(p.getAttribute("data-lane-mark")).toBe("J");
    expect(p.style.getPropertyValue("--zattrib-color")).not.toBe("");
  });

  // LIT: reader-local, and the ONLY input is the passed set. There is no clock and no seq here.
  test("only the blocks named as changed-since-read are lit", () => {
    const { editorEl, p, quote } = litFixture();
    applyBlockCaptions(editorEl, captions, undefined, new Set(["seed:10"]));

    expect(p.hasAttribute("data-lane-lit")).toBe(false);
    expect(quote.hasAttribute("data-lane-lit")).toBe(true);
  });

  test("a repaint with an empty lit set clears every lit mark rather than leaving it burning", () => {
    const { editorEl, quote } = litFixture();
    applyBlockCaptions(editorEl, captions, undefined, new Set(["seed:10"]));
    applyBlockCaptions(editorEl, captions, undefined, new Set());

    expect(quote.hasAttribute("data-lane-lit")).toBe(false);
    // Resting, and still a recorded hand. `initialOf` takes the LAST path segment's first
    // letter, so "cc/review" is R, not C -- check `mention-menu.ts` before changing this.
    expect(quote.getAttribute("data-lane-mark")).toBe("R+1");
  });

  test("hover resolves to the deepest marked block, as the avatar did", () => {
    const { editorEl, p } = litFixture();
    const nested = document.createElement("span");
    p.append(nested);
    applyBlockCaptions(editorEl, captions);

    expect(nested.closest("[data-lane-mark]")).toBe(p);
  });
});
```

Create `tools/newsprint/web/lane-mark-style.test.ts` for the geometry gates. It follows the local
CSS-assertion idiom exactly — `passage-marker-style.test.ts` is the model: read the stylesheet off
disk with `process.cwd()`-relative `resolve`, and match a rule with a `[^}]*` regex over the block.

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

// The @media (max-width: 759px) body -- the band where the lane has collapsed. Sliced out so a
// rule matching somewhere ELSE in the sheet cannot satisfy a narrow-viewport assertion.
const narrow = (): string => {
  const at = css.indexOf("@media (max-width: 759px)");
  expect(at, "the narrow-viewport band exists").toBeGreaterThan(-1);
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open, i);
  }
  throw new Error("unbalanced @media block");
};

// GATE 7. These are the retired avatar's geometry claims, asserted against the MERGED mark. Both
// are real bug fixes, not decoration: the blockquote offset is where a pill sits beside an
// indented block, and the sub-760px fallback is where the mark goes when the lane collapses.
// Rewriting an assertion is fine; letting it go vacuous because its subject was renamed is the
// counted-red lesson in reverse.
test("a blockquote's lane mark clears the indent, in both the pill and the rule", () => {
  expect(css).toMatch(
    /#editor blockquote\[data-lane-mark\]::before\s*\{[^}]*right:\s*calc\(100% \+ var\(--zattrib-gap\) \+ 0\.65rem\);/s,
  );
  expect(css).toMatch(
    /#editor blockquote\[data-lane-mark\]::after\s*\{[^}]*right:\s*calc\(100% \+ var\(--zattrib-gap\) \+ 0\.65rem\);/s,
  );
});

test("below 760px the lane collapses and the mark moves above the block", () => {
  expect(narrow()).toMatch(/#editor \[data-lane-mark\]::before\s*\{[^}]*left:\s*0;/s);
  expect(narrow()).toMatch(/#editor \[data-lane-mark\]::after\s*\{[^}]*left:\s*0;/s);
});

// The lit state needs the narrow-viewport answer as much as the pill does. That is exactly why
// the geometry had to travel with the merge rather than lapse: today's tick has no such answer.
test("the lit state has its own narrow-viewport placement, not only the resting one", () => {
  expect(narrow()).toMatch(/#editor \[data-lane-mark\]\[data-lane-lit\]::after\s*\{[^}]*left:\s*0;/s);
});
```

- [ ] **Step 2: Run to verify it fails**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/attribution.test.ts tools/newsprint/web/lane-mark-style.test.ts
```
Expected: FAIL — `data-lane-mark` is never set.

- [ ] **Step 3: Write the implementation**

In `tools/newsprint/web/attribution.ts`, replace `applyBlockCaptions`:

```ts
/**
 * The lane mark: one mark, three depths.
 *
 *   resting  a hairline rule           -- this block has a recorded hand
 *   lit      the same rule, in amber   -- changed since you last read (reader-local)
 *   hover    the seat's initials       -- who (CSS; the text rides on `data-lane-mark`)
 *
 * This ABSORBS the standalone L1 avatar rather than sitting beside it: the avatar's geometry
 * claims -- the blockquote offset, and the sub-760px fallback where the lane collapses and the
 * mark moves above its block -- travel to the merged mark, because the amber state needs that
 * narrow-viewport answer too and today's tick does not have one.
 *
 * `lit` is a set of `agent:counter` block keys, supplied by the caller from the reader-local
 * read ledger. It is not derived here and it is not persisted here: this function paints what
 * it is told, and clears every mark it is not told about, so a stale lit block cannot survive
 * a repaint.
 */
export const applyBlockCaptions = (
  editorEl: HTMLElement,
  captions: readonly BlockCaption[],
  now?: number,
  lit: ReadonlySet<string> = new Set(),
): void => {
  const byBlock = new Map(captions.map((caption) => [caption.blockId, caption]));
  for (const el of editorEl.querySelectorAll<HTMLElement>("[data-attribution-caption], [data-lane-mark]")) {
    el.removeAttribute("data-attribution-caption");
    el.removeAttribute("data-lane-mark");
    el.removeAttribute("data-lane-lit");
    el.removeAttribute("data-attribution-time");
    el.removeAttribute("aria-label");
    el.removeAttribute("title");
    el.style.removeProperty("--zattrib-color");
    el.classList.remove("zattrib-hover");
    el.classList.remove("zattrib-caret");
  }
  for (const el of editorEl.querySelectorAll<HTMLElement>("[data-z]")) {
    const key = el.dataset["z"];
    const caption = key === undefined ? undefined : byBlock.get(key);
    if (caption === undefined || key === undefined) continue;
    const time = formatClaimedTime(caption.time, now);
    el.setAttribute("data-attribution-caption", captionText(caption, now));
    el.setAttribute("data-lane-mark", captionAvatarText(caption));
    if (lit.has(key)) el.setAttribute("data-lane-lit", "");
    el.setAttribute("data-attribution-time", time.text);
    el.setAttribute("aria-label", `${captionText(caption, now)}; ${time.exact}`);
    el.style.setProperty("--zattrib-color", agentColor(caption.seat));
  }
};
```

Update `syncHoverCaption`'s selector from `"[data-attribution-avatar]"` to `"[data-lane-mark]"`.

Add to `createAttributionPainter`'s options and `paintNow`:

```ts
  /**
   * Block keys changed since this reader last read, for the lit state. Reader-local and
   * DERIVED, never stored: it comes from the same read ledger the bell and the pane share.
   * Absent means nothing is lit, which is the correct answer before the ledger has hydrated.
   */
  readonly lit?: () => ReadonlySet<string>;
```
```ts
    applyBlockCaptions(opts.editorEl, blockCaptions(d, index), undefined, opts.lit?.() ?? new Set());
```

Rename `captionAvatarText` to `laneMarkText` (same body) and update its two call sites, keeping the doc comment.

- [ ] **Step 4: Update the CSS**

In `tools/newsprint/web/newsprint.css`, replace the L1 avatar block (search `#editor [data-attribution-avatar]`) with:

```css
/* The lane mark: one mark, three depths. Resting is a hairline rule saying "this block has a
   recorded hand"; lit is the same rule in amber, meaning "changed since you last read"; hover
   swaps in the seat's initials. The pill's geometry is the retired L1 avatar's, absorbed here
   rather than lapsing -- including the blockquote offset and the narrow-viewport fallback. */
#editor [data-lane-mark] { position: relative; }
#editor [data-lane-mark]::after {
  content: "";
  position: absolute;
  right: calc(100% + var(--zattrib-gap));
  top: 0.5lh;
  width: 0.9rem;
  height: 1px;
  background: rgb(var(--ink-muted-rgb) / 0.32);
  transform: translateY(-50%);
  transition: background 140ms ease, opacity 140ms ease;
}
#editor [data-lane-mark][data-lane-lit]::after {
  background: rgb(var(--accent-rgb) / 0.85);
  height: 2px;
}
#editor [data-lane-mark]::before {
  content: attr(data-lane-mark);
  position: absolute;
  right: calc(100% + var(--zattrib-gap));
  top: 0.5lh;
  display: inline-grid;
  place-items: center;
  box-sizing: border-box;
  min-width: 1.08rem;
  height: 1.08rem;
  padding: 0 0.22rem;
  border: 1px solid rgb(var(--ink-muted-rgb) / 0.38);
  border-radius: 999px;
  background: rgb(var(--paper-rgb) / 0.74);
  opacity: 0;
  pointer-events: none;
  font-family: ui-sans-serif, system-ui, sans-serif;
  font-size: 0.54rem;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0;
  text-transform: uppercase;
  text-align: center;
  color: rgb(var(--ink-soft-rgb) / 0.72);
  box-shadow: none;
  transform: translateY(-50%);
  transition: opacity 140ms ease 100ms;
}
#editor [data-lane-mark].zattrib-hover::before { opacity: 0.82; }
#editor [data-lane-mark].zattrib-hover::after { opacity: 0; }
/* A pill beside an indented block needs the indent's own offset, or it collides with the rule. */
#editor blockquote[data-lane-mark]::before { right: calc(100% + var(--zattrib-gap) + 0.65rem); }
#editor blockquote[data-lane-mark]::after { right: calc(100% + var(--zattrib-gap) + 0.65rem); }

/* Below the dock's narrow breakpoint the lane has collapsed: there is no gutter to sit in, so
   both the resting rule and the lit state move ABOVE the block. The lit state needs this answer
   as much as the pill does -- that is why the geometry travelled with the merge. */
@media (max-width: 759px) {
  #editor [data-lane-mark]::before {
    left: 0;
    right: auto;
    top: -1.55em;
    width: auto;
    text-align: left;
  }
  #editor [data-lane-mark]::after {
    left: 0;
    right: auto;
    top: -0.55em;
    width: 1.6rem;
  }
  #editor [data-lane-mark][data-lane-lit]::after {
    left: 0;
    right: auto;
  }
}
```

- [ ] **Step 5: Run to verify it passes**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/attribution.test.ts tools/newsprint/web/lane-mark-style.test.ts
```
Expected: PASS.

- [ ] **Step 6: Mutation check at gate granularity**

Delete the `@media (max-width: 759px)` block above. Run **only**:
```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/lane-mark-style.test.ts -t "below 760px the lane collapses"
```
Expected: that named test FAILS. Restore and re-run to green. Repeat for the blockquote rule and its own named test.

- [ ] **Step 7: Full suite, typecheck, commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/tsc -b
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane add tools/newsprint/web/attribution.ts tools/newsprint/web/attribution.test.ts tools/newsprint/web/lane-mark-style.test.ts tools/newsprint/web/newsprint.css
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane commit -m "newsprint: one lane mark, three depths; the avatar is absorbed"
```

---

### Task 8: Retire the time machine

Four surfaces answering one question badly. `Store.docAt`/`logTxnAt`/`logKeys`, `footprintOf` and `ticksFrom`'s siblings survive as **model reads** — the scrub *UI* does not.

**Files:**
- Delete: `web/scrub-control.tsx`, `web/scrub-mode.ts`, `web/scrub-mode.test.ts`, `web/scrub-render.ts`, `web/scrub-render.test.ts`, `web/scrub-fade.ts`, `web/scrub-fade.test.ts`, `web/scrub-strip.ts`, `web/scrub-strip.test.ts`, `web/scrub-strip-model.ts`, `web/scrub-strip-view.tsx`, `e2e/scrubber.e2e.ts`
- Modify: `web/main.ts` (imports, the scrub wiring block, the two `runAfterScrubAtHead` call sites)
- Modify: `web/passage-arrival.ts`, `web/passage-arrival.test.ts` (drop `runAfterScrubAtHead`)
- Modify: `web/index.html`, `web/newsprint.css`, `ARCHITECTURE.md`

- [ ] **Step 1: Prove the deletions are safe to make**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane
grep -rn "scrub-mode\|scrub-render\|scrub-fade\|scrub-strip\|scrub-control" tools packages --include='*.ts' --include='*.tsx' --include='*.html' 2>/dev/null | grep -v node_modules | grep -v "^tools/newsprint/web/scrub-"
```
Expected: only `main.ts` and `index.html`. Anything else is a consumer this plan did not know about — stop and report it.

- [ ] **Step 2: Delete the files**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane
git rm tools/newsprint/web/scrub-control.tsx tools/newsprint/web/scrub-mode.ts tools/newsprint/web/scrub-mode.test.ts \
       tools/newsprint/web/scrub-render.ts tools/newsprint/web/scrub-render.test.ts \
       tools/newsprint/web/scrub-fade.ts tools/newsprint/web/scrub-fade.test.ts \
       tools/newsprint/web/scrub-strip.ts tools/newsprint/web/scrub-strip.test.ts \
       tools/newsprint/web/scrub-strip-model.ts tools/newsprint/web/scrub-strip-view.tsx \
       tools/newsprint/e2e/scrubber.e2e.ts
```

- [ ] **Step 3: Excise the wiring from `main.ts`**

Remove these imports (lines ~16-19 and ~89):
```ts
import { createScrubMode } from "./scrub-mode.ts";
import { renderScrub } from "./scrub-render.ts";
import { clearStrip, renderStrip, scrubKeyIntent, type SlipDetail } from "./scrub-strip.ts";
import { applyFootprintFade } from "./scrub-fade.ts";
import { createScrubControl } from "./scrub-control.tsx";
```
and from the `@zettel/marginalia` import, drop `ticksFrom` and `stepPosition` (keep `footprintOf`, `mentionedSeats`, `seatsFromEnvelopes`). Drop `runAfterScrubAtHead` from the `./passage-arrival.ts` import.

Remove `const scrubControl = createScrubControl($("scrub-control-host"));` (line ~119).

Remove the whole scrub wiring block — from the comment beginning `// Scrub mode is a DIFFERENT rendering path` (~line 1583) through the keydown listener that ends the block (~line 1853). That covers `scrubPrevPosition`, `scrubEntryPending`, `paintScrubStrip`, `syncScrubButton`, `exitScrub`, `const scrub = createScrubMode({...})`, `enterScrub`, `retryScrubEntryIfPending`, `scrubControl.onToggle(...)` and the scrub keydown handler.

Remove the `retryScrubEntryIfPending();` call at ~line 1501 and the comment block above it that explains it.

Replace the two `runAfterScrubAtHead` call sites (~lines 1855-1868). They read:

```ts
  requestPassageArrival = (handle, source) => {
    runAfterScrubAtHead({
      active: scrub.active,
      exit: exitScrub,
      requestFrame: requestAnimationFrame,
    }, () => { passageArrival?.arrive(handle, source); });
  };
  requestPassageRestore = (handle) => {
    runAfterScrubAtHead({
      active: scrub.active,
      exit: exitScrub,
      requestFrame: requestAnimationFrame,
    }, () => { passageArrival?.restore(handle); });
  };
```

and become:

```ts
  requestPassageArrival = (handle, source) => { passageArrival?.arrive(handle, source); };
  requestPassageRestore = (handle) => { passageArrival?.restore(handle); };
```

The indirection existed only to leave the past before navigating. With no past to leave, the
navigation is the whole statement.

Widen nothing else: `createAttributionPainter`'s `doc: () => Doc | null` stays, and its "null is a real answer" comment keeps its point (there is still no editor before mount, and during a remount). Update that comment's *example* from scrub to boot/remount, but leave the type and the reasoning alone.

- [ ] **Step 4: Drop `runAfterScrubAtHead`**

Remove it from `web/passage-arrival.ts` and remove `test("an arrival during scrub exits to head and waits for remounted geometry", …)` from `web/passage-arrival.test.ts`. Its only parameter was a scrub object; with the scrubber gone it has no reachable caller and no way to be exercised.

- [ ] **Step 5: Retire the masthead glyph and its CSS**

In `web/index.html`, remove `<span id="scrub-control-host"></span>` and the `<div id="scrub-strip-host"></div>` element, plus the long comment blocks that describe them (the "ICON, NOT A WORD" and "A TOGGLE, NOT A DOOR" blocks, and the scrub-strip-host comment). Replace the scrub host with the Changes glyph host:

```html
        <span id="changes-control-host"></span>
```

Also strip the `class="scrub-surface"` off `<div id="editor">` and the comment above it that explains it.

In `web/newsprint.css`, remove every `#scrub-open` selector (lines ~209-231; they are grouped with `#theme-toggle`, so delete only the `#scrub-open` lines from each selector list) and the whole scrub strip block at the end of the file (from the `position: sticky` war-story comment through `.scrub-strip__exit:focus-visible`), plus `body:has(#scrub-strip-host:not(:empty))` and `#scrub-strip-host:not(:empty)`.

Add the Changes glyph to the grouped button rules so it joins the family — change `#theme-toggle,\n#scrub-open {` to `#theme-toggle,\n#changes-open {` (and the same for the `:hover` and `:focus-visible` groups), then add:

```css
/* A dot on the glyph for unseen changes. The bell counts obligations; this counts what
   happened. Two badges, two meanings -- so this one is a DOT, not a number: a count here would
   invite the reader to compare it with the bell's, which measures a different thing. */
#changes-open { position: relative; }
#changes-open[data-unseen]::after {
  content: "";
  position: absolute;
  top: 0.18rem;
  right: 0.18rem;
  width: 0.35rem;
  height: 0.35rem;
  border-radius: 999px;
  background: var(--accent);
}
```

- [ ] **Step 6: Update `ARCHITECTURE.md`**

Line ~28 reads "The focused pane, composer, rail, scrub, and browser tests gate these contracts." Replace `scrub` with `changes`. Read the surrounding section and correct any other scrub mention in the same pass.

- [ ] **Step 7: Run the full suite and typecheck**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/tsc -b
```
Expected: green, with the test count down by the deleted files' tests. **Record the new count** — it is the baseline for the remaining tasks.

- [ ] **Step 8: Verify no orphans remain**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane
grep -rn "scrub" tools/newsprint --include='*.ts' --include='*.tsx' --include='*.css' --include='*.html' | grep -v node_modules
```
Expected: only prose in `writes.ts`/`writes.test.ts` comments (which describe a historical hazard and remain accurate as history) — and if those comments now name a mechanism that no longer exists, rewrite them to say the editor can be absent, without claiming a scrub session as the cause.

- [ ] **Step 9: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane add -u tools/newsprint
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane commit -m "newsprint: retire the time machine"
```

---

### Task 9: Wire the pane (gates 1, 2, 3, 9)

**Files:**
- Modify: `tools/newsprint/web/main.ts`
- Create: `tools/newsprint/web/changes-wiring.test.ts`

**Interfaces:**
- Consumes everything built above.
- The wiring's testable seam is extracted so it is not buried in `main.ts`'s 1900 lines:
  ```ts
  // in changes.ts
  export interface ChangesView {
    readonly acts: readonly ChangeAct[];
    /** Block keys changed since this reader last read — the lane's lit set. */
    readonly lit: ReadonlySet<string>;
    /** Whether anything at all is unseen — the masthead dot. */
    readonly unseen: boolean;
  }
  export const changesView: (
    acts: readonly ChangeAct[],
    readFiles: ReadonlySet<string>,
    scope: string | null,
  ) => ChangesView;
  ```

- [ ] **Step 1: Write the failing test**

Create `tools/newsprint/web/changes-wiring.test.ts`:

```ts
import { test, expect, describe } from "vitest";
import { changesView, type ChangeAct } from "./changes.ts";

const act = (file: string, handles: readonly string[], key = handles[0] ?? "k"): ChangeAct => ({
  file,
  seat: "julian",
  agentShaped: false,
  kind: "revision",
  logIndex: 0,
  blocks: handles.map((handle, i) => ({ key: `${key}:${i}`, handle, before: "a", after: "b" })),
});

describe("one ledger, two consumers", () => {
  // GATE 1. The lane's lit set and the pane's unread rows are BOTH derived from the same
  // `readFiles`. Two watermarks would drift, and each would then lie about the other.
  test("a file in the read set lights nothing and reads as seen", () => {
    const acts = [act("a.json", ["H1"])];
    expect(changesView(acts, new Set(["a.json"]), null).lit.size).toBe(0);
    expect(changesView(acts, new Set(["a.json"]), null).unseen).toBe(false);
  });

  test("a file absent from the read set lights its blocks and reads as unseen", () => {
    const view = changesView([act("a.json", ["H1"])], new Set(), null);
    expect([...view.lit]).toEqual(["H1:0"]);
    expect(view.unseen).toBe(true);
  });

  // GATE 2. `markOwnArrivalRead` puts your own file in the read set the moment the butler
  // echoes it, so it is never unread -- and it is still in the history.
  test("your own act is in the ledger and lights nothing", () => {
    const view = changesView([act("mine.json", ["H1"])], new Set(["mine.json"]), null);
    expect(view.acts.map((a) => a.file)).toEqual(["mine.json"]);
    expect(view.lit.size).toBe(0);
  });

  // The lit state is PANE-SCOPED by default: a heavily worked record would otherwise open as a
  // column of amber, which is noise rather than information.
  test("scoping the pane narrows both the ledger and the lit set to that block", () => {
    const acts = [act("a.json", ["H1"]), act("b.json", ["H2"], "kb")];
    const view = changesView(acts, new Set(), "H1");

    expect(view.acts.map((a) => a.file)).toEqual(["a.json"]);
    expect([...view.lit]).toEqual(["H1:0"]);
  });

  // Unseen is about the RECORD, not the current scope: a dot that goes dark because you
  // happened to scope to a quiet block is a dot that lies.
  test("the masthead dot ignores the scope and answers about the whole record", () => {
    const acts = [act("a.json", ["H1"]), act("b.json", ["H2"], "kb")];
    expect(changesView(acts, new Set(["a.json"]), "H1").unseen).toBe(true);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes-wiring.test.ts
```
Expected: FAIL — `changesView` is not exported.

- [ ] **Step 3: Write `changesView` in `changes.ts`**

```ts
export interface ChangesView {
  /** The acts to paint, scoped if the reader scoped them. Newest first. */
  readonly acts: readonly ChangeAct[];
  /**
   * Block keys changed since this reader last read -- the lane's lit set.
   *
   * PANE-SCOPED BY DEFAULT. A heavily worked record would otherwise open as a column of amber,
   * which is noise rather than information.
   */
  readonly lit: ReadonlySet<string>;
  /**
   * Whether anything in the WHOLE record is unseen -- the masthead dot.
   *
   * Deliberately blind to the scope: a dot that goes dark because the reader happened to scope
   * to a quiet block is a dot that lies about the document.
   */
  readonly unseen: boolean;
}

export const changesView = (
  acts: readonly ChangeAct[],
  readFiles: ReadonlySet<string>,
  scope: string | null,
): ChangesView => {
  const scoped = scope === null ? acts : actsForBlock(acts, scope);
  const lit = new Set<string>();
  for (const act of scoped) {
    if (readFiles.has(act.file)) continue;
    for (const block of act.blocks) lit.add(block.key);
  }
  return { acts: scoped, lit, unseen: acts.some((act) => !readFiles.has(act.file)) };
};
```

- [ ] **Step 4: Run to verify it passes**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes-wiring.test.ts
```
Expected: PASS, 5 tests.

- [ ] **Step 5: Wire it in `main.ts`**

Add the imports:

```ts
import { actInk, buildChangeActs, changesView, type ChangeAct } from "./changes.ts";
import { renderChangesPane } from "./changes-pane.tsx";
import { createChangesControl } from "./changes-control.tsx";
```

Create `tools/newsprint/web/changes-control.tsx` — the masthead glyph, modelled exactly on the deleted `scrub-control.tsx` (a toggle owning `aria-pressed`, `aria-label` and `title` together so its announced action cannot drift from its state):

```tsx
import { render } from "preact";

export interface ChangesControl {
  setState(opts: { readonly open: boolean; readonly unseen: boolean }): void;
  onToggle(action: () => void): void;
}

export const createChangesControl = (host: HTMLElement): ChangesControl => {
  let open = false;
  let unseen = false;
  let toggle = (): void => {};
  const paint = (): void => {
    const label = open ? "Close changes" : "Changes — what happened to this document";
    render(<button
      type="button"
      id="changes-open"
      aria-pressed={open}
      aria-label={unseen ? `${label} (unseen changes)` : label}
      title={label}
      {...(unseen ? { "data-unseen": "" } : {})}
      onClick={() => toggle()}
    ><span aria-hidden="true">≡</span></button>, host);
  };
  paint();
  return {
    setState(next) { open = next.open; unseen = next.unseen; paint(); },
    onToggle(action) { toggle = action; paint(); },
  };
};
```

Beside the other reader-local state near line 190, add:

```ts
// The Changes pane's own reader-local state. It is state, not a mode: `changesScope` starts null
// on every open and is never persisted, so there is nowhere for a mode to be remembered.
let changesOpen = false;
let changesScope: string | null = null;
let changesScopeLabel: string | undefined;
let selectedAct: string | null = null;
const changesControl = createChangesControl($("changes-control-host"));
```

Add the paint function beside `paintAttention`:

```ts
/**
 * THE PANE'S EXCERPT IS NOT THE BLOCK.
 *
 * Nothing in this function acknowledges an arrival, and that is a GATE, not a note.
 * `renderChangesPane` takes no acknowledgement callback and `changesView` takes no ledger
 * writer, so acknowledging from a pane render is unconstructible rather than merely
 * discouraged. Acknowledgement happens in exactly one place: `visibleReadTracker`, after the
 * real block has stayed readable in the viewport (attention-read.ts).
 *
 * ONE LEDGER. `attentionReadFiles` is the same set the bell reads. Two watermarks would drift,
 * and each would then lie about the other.
 */
// Memoized on the arrival count, exactly as `createAttributionIndexCache` memoizes on the file
// count. `changesActs()` is called from the lane's `lit` accessor, which runs on every scheduled
// attribution paint -- and building the ledger projects the head document. Recomputing it per
// paint would put a projection on a seam main.ts explicitly forbids to be O(history).
let cachedActs: { readonly at: number; readonly acts: readonly ChangeAct[] } | null = null;

const changesActs = (): readonly ChangeAct[] => {
  const c = client;
  if (c === null) return [];
  const events = arrivals.events();
  if (cachedActs !== null && cachedActs.at === events.length) return cachedActs.acts;
  // Index the record's files ONCE. `Client.files()` is an array, so a `.find` per arrival would
  // be O(record²) on a surface whose whole point is a long history.
  const byName = new Map(c.files().map((f) => [f.name, f.json]));
  const refs = events.flatMap((event) => {
    const json = byName.get(event.file);
    // An arrival whose file the client does not hold is not an act we can read. Skipping it is
    // the refusal; there is no substitute envelope. (It is also transient: the arrival log sees
    // the SSE frame, and the file lands with the integration that follows.)
    return json === undefined ? [] : [{ name: event.file, json }];
  });
  const acts = buildChangeActs(refs, c);
  cachedActs = { at: events.length, acts };
  return acts;
};

const paintChanges = (): void => {
  const view = changesView(changesActs(), attentionReadFiles, changesScope);
  changesControl.setState({ open: changesOpen, unseen: view.unseen });
  if (!changesOpen) return;
  // The expensive read, charged to exactly one act: the one the reader selected. `actInk`
  // replays the document twice, so it is called here and nowhere else.
  const chosen = selectedAct === null ? undefined : view.acts.find((a) => a.file === selectedAct);
  renderChangesPane(
    $("pane"),
    {
      acts: view.acts,
      readFiles: attentionReadFiles,
      scope: changesScope,
      ...(changesScopeLabel === undefined ? {} : { scopeLabel: changesScopeLabel }),
      selected: selectedAct,
      ink: chosen === undefined || client === null ? [] : actInk(chosen, client),
    },
    {
      onSelect: (file) => {
        selectedAct = selectedAct === file ? null : file;
        paintChanges();
        // Selecting an act lights its block in the EXISTING passage wash and scrolls to it. The
        // page acquires no other treatment: no redline ink on the document.
        const act = view.acts.find((a) => a.file === file);
        const handle = act?.blocks[0]?.handle;
        if (handle !== undefined) requestPassageArrival(handle, "in-page-link");
      },
      onClearScope: () => { changesScope = null; changesScopeLabel = undefined; paintChanges(); },
      onClose: () => { closeChanges(); },
    },
  );
};
```

Add the open/close/scope functions:

```ts
const openChanges = (scope: string | null = null, label?: string): void => {
  // ONE DOCK, TWO OCCUPANTS. Opening Changes closes the Margin, through the same shell, so the
  // layout reservation is applied once and by one owner.
  closeActiveThread();
  changesOpen = true;
  changesScope = scope;
  changesScopeLabel = label;
  paneShell?.setOccupant("changes");
  paintChanges();
  scheduleAttribution(); // repaint the lane in its new, pane-scoped lit set
};

const closeChanges = (): void => {
  changesOpen = false;
  changesScope = null;
  changesScopeLabel = undefined;
  selectedAct = null;
  render(null, $("pane"));
  paneShell?.setOccupant(null);
  paintChanges();
  scheduleAttribution();
};

changesControl.onToggle(() => { if (changesOpen) closeChanges(); else openChanges(); });
```

(`render` from `preact` needs adding to main.ts's imports if it is not already there — check first.)

In `paintPane`, make opening the Margin displace Changes:

```ts
  if (view !== null && changesOpen) {
    changesOpen = false;
    changesScope = null;
    selectedAct = null;
    paintChanges();
  }
  paneShell?.setOccupant(view === null ? null : "margin");
```

Wire the lane's lit set and the click-to-scope. In the `createAttributionPainter({...})` call, add:

```ts
    lit: () => changesView(changesActs(), attentionReadFiles, changesScope).lit,
```

Add the lane click handler beside the editor wiring:

```ts
// Clicking a lane mark scopes the pane to that block. Exactly how the Margin already behaves:
// you do not choose "thread mode", you click a comment. Clicking the same block again unscopes.
$("editor").addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const block = target?.closest<HTMLElement>("[data-lane-mark][data-z][id]");
  if (block === null || block === undefined) return;
  // Only the lane strip itself, never the prose: a click in the text is a caret placement.
  if (event.clientX > block.getBoundingClientRect().left) return;
  event.preventDefault();
  if (changesOpen && changesScope === block.id) { closeChanges(); return; }
  openChanges(block.id, block.textContent?.trim().slice(0, 48));
});
```

Finally, call `paintChanges()` wherever `paintAttention()` is already called on arrival (the SSE frame handler, ~line 1078) so the dot and the ledger stay current.

- [ ] **Step 6: Prove the pane's excerpt is not the block (gate 3)**

The spec's mutation check is "let the pane render acknowledge arrivals → gate 3 red". The wiring
above makes that *unconstructible* — `renderChangesPane` takes no acknowledgement callback — which is
stronger than a gate, but only if it is checked rather than asserted. Add the gate, then prove it can
fail, in `tools/newsprint/web/changes-wiring.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// GATE 3. The pane's excerpt is not the block. Acknowledgement happens in exactly one place --
// `visibleReadTracker`, after the real block has stayed readable in the viewport. This is a
// STRUCTURAL gate because the property is structural: the ledger writer must not be reachable
// from the pane's render path at all.
test("neither the changes pane nor its model can reach the read ledger", () => {
  const read = (f: string) => readFileSync(resolve(process.cwd(), "tools/newsprint/web", f), "utf8");

  for (const f of ["changes.ts", "changes-pane.tsx"]) {
    expect(read(f), `${f} must not import the ledger`).not.toMatch(/attention-persistence|attention-read/);
    expect(read(f), `${f} must not acknowledge anything`).not.toMatch(/markRead|markAttentionRead|markOwnArrivalRead/);
  }
});

// The other half: acknowledgement still requires the block itself. Rendering an act whose block
// is off-screen must not acknowledge it -- and it cannot, because the only path runs through the
// visibility dwell.
test("the visible-read tracker is the sole caller of the ledger's markRead in this surface", () => {
  const main = readFileSync(resolve(process.cwd(), "tools/newsprint/web/main.ts"), "utf8");
  const callers = [...main.matchAll(/markAttentionRead\(/g)];

  // Three legitimate callers, all outside any pane render: the visible-read tracker's onRead,
  // the bell's explicit "mark mentions read", and `markOwnArrivalRead` on the writer's own echo.
  expect(callers.length).toBe(3);
  expect(main).not.toMatch(/paintChanges[\s\S]{0,2000}?markAttentionRead\(/);
});
```

Prove it can fail: temporarily add `markAttentionRead([act.file]);` inside `paintChanges`'s
`onSelect` handler and run **only**:
```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint/web/changes-wiring.test.ts -t "sole caller"
```
Expected: that named test FAILS on the count. Remove it and re-run to green. Adjust the expected
count if the wiring legitimately grows a fourth caller — but say so in the report, because the
number *is* the gate.

- [ ] **Step 7: Prove reading never writes (gate 9)**

This one cannot be a unit test — it is a claim about the record directory. Verify it by hand, once, and record the result:

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane
# From a scratch record: `zettel init` one, note the digest, then run the surface through a full
# open / scroll / scope / mark-read cycle in the browser, and compare.
find <record>.zettel/txns -type f | wc -l
shasum -a 256 <record>.zettel/txns/* | shasum -a 256
```
Take both readings before and after the cycle. They must be identical. **Quote the replica identity in the task report** — txn count plus digest — as CLAUDE.md requires of any claim about record state.

The structural half of the gate is already load-bearing and should be stated in the report: `changes.ts` imports no writer, `changes-pane.tsx` takes no acknowledgement callback, and `ChangesSource` exposes only `logKeys`/`docAt`/`logTxnAt` — so there is no path from this surface to `applyExternal` or `POST /txn`.

- [ ] **Step 8: Full suite, typecheck, commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/vitest run tools/newsprint
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/tsc -b
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane add tools/newsprint/web/main.ts tools/newsprint/web/changes.ts tools/newsprint/web/changes-control.tsx tools/newsprint/web/changes-wiring.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane commit -m "newsprint: wire the changes pane into the dock"
```

---

### Task 10: The browser gate

The unit gates prove the parts; one e2e proves the dock actually holds one occupant at a time in a real layout.

**Files:**
- Create: `tools/newsprint/e2e/changes-pane.e2e.ts`

- [ ] **Step 1: Write the failing test**

The harness is `tools/newsprint/e2e/harness.ts` — `startSession` boots the butler and the surface and
returns a `Session` (`.url`, `.rec`, `.seat`, `.home`); `waitUntilReady(page)` waits for the mount;
`typeInto(page, text, delay)` types into the document; `zettel(args, home)` runs the real CLI;
`txnNames(rec)` lists the record's transactions. `docked-margin.e2e.ts` is the closest model — read
its `seedWrappingThread` before writing this, and reuse the `blockHandleFor` helper verbatim.

Create `tools/newsprint/e2e/changes-pane.e2e.ts`:

```ts
import { expect, test } from "@playwright/test";
import { startSession, txnNames, typeInto, waitUntilReady, zettel, type Session } from "./harness.ts";

const blockHandleFor = (s: Session, needle: string): string => {
  const out = zettel(["read", s.rec, "--handles"], s.home).stdout;
  const line = out.split("\n").find((candidate) => candidate.includes(needle));
  if (!line) throw new Error(`no block contains ${JSON.stringify(needle)}:\n${out}`);
  return line.trim().split(/\s+/)[0]!;
};

// GATE 6, in a real layout. The unit test proves the shell's bookkeeping; this proves the
// GEOMETRY: one reservation, one visible occupant, and the rail not buried in the dock/rail
// breakpoint band -- the band whose buried-index bug is commented at length in newsprint.css.
test("the dock holds one occupant at a time and reserves its width once", async ({ page }) => {
  const s = await startSession();
  await page.setViewportSize({ width: 1280, height: 900 }); // inside the 72rem dock band
  await page.goto(s.url);
  await waitUntilReady(page);

  await typeInto(page, "the second paragraph carries the docked margin anchor", 5);
  await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(0);

  // A thread, so the Margin has something to occupy the dock with.
  const block = blockHandleFor(s, "second paragraph carries");
  const filed = zettel([
    "--agent", s.seat, "comment", s.rec, block, "Does this still read?",
  ], s.home);
  expect(filed.status, filed.stderr || filed.stdout).toBe(0);
  await expect(page.locator("#rail > .rail-card").first()).toBeVisible({ timeout: 10_000 });

  // Changes takes the dock.
  await page.locator("#changes-open").click();
  await expect(page.locator("#pane")).toHaveAttribute("data-occupant", "changes");
  await expect(page.locator("body")).toHaveClass(/is-dock-open/);
  const reserved = await page.evaluate(() => getComputedStyle(document.body).paddingRight);
  expect(Number.parseFloat(reserved)).toBeGreaterThan(0);

  // Opening a thread DISPLACES Changes rather than stacking beside it -- and the reservation is
  // the same one number, because it is the same one class.
  await page.locator("#rail > .rail-card").first().click();
  await expect(page.locator("#pane")).toHaveAttribute("data-occupant", "margin");
  expect(await page.evaluate(() => getComputedStyle(document.body).paddingRight)).toBe(reserved);

  // The rail stays reachable: it must not sit under the dock.
  const rail = await page.locator("#rail").boundingBox();
  const pane = await page.locator("#pane").boundingBox();
  expect(rail!.x + rail!.width).toBeLessThanOrEqual(pane!.x);
});
```

- [ ] **Step 2: Run it**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/changes-pane; ./node_modules/.bin/playwright test --project=newsprint tools/newsprint/e2e/changes-pane.e2e.ts
```
**Use `./node_modules/.bin/playwright`, never `npx playwright`** — npx resolves the *primary's*
binary, loads two copies of `playwright/test`, and dies with "Error: No tests found" plus a
two-stack "Second:" trace that looks nothing like the real problem. `newsprint` is the project name
in `playwright.config.ts`.

- [ ] **Step 3: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane add tools/newsprint/e2e/changes-pane.e2e.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/changes-pane commit -m "newsprint: browser gate for the dock's single occupancy"
```

---

## Final verification

- [ ] Full newsprint suite green, with the count stated: `./node_modules/.bin/vitest run tools/newsprint`
- [ ] `./node_modules/.bin/tsc -b` clean
- [ ] Whole-branch read: `git -C <worktree> diff main...HEAD` read as ONE diff, not per commit. Per-commit review inspects intentions; whole-branch inspects compositions.
- [ ] Re-run the suite in the **primary** on the branch's tip before treating any worktree failure as pre-existing — a mirrored `node_modules` manufactures phantom failures, and a copied tree loses subtests as well as passes.
- [ ] Each of the nine spec gates has a named test; list them with `file:line` in the report.
- [ ] Merge to local `main` (Newsprint-Only Delivery). **Do not push** — pushing is Julian's call.

## Gate map

| Spec gate | Where it lives |
|---|---|
| 1. One ledger | `changes-wiring.test.ts` "one ledger, two consumers"; `attention-panel.test.ts` "what merely happened has left the panel" |
| 2. Your own acts are never unread, and still appear | `changes-pane.test.ts` "already in the read set still appears"; `changes-wiring.test.ts` "your own act is in the ledger" |
| 3. The excerpt is not the block | `changes-wiring.test.ts` "cannot reach the read ledger" + "sole caller", both mutation-proved (Task 9 Step 6) |
| 4. A late-merged transaction is unread on arrival | `changes-pane.test.ts` "late-merged act with a low sequence" |
| 5. Scope is a state | `changes.test.ts` `actsForBlock`; `changes-pane.test.ts` "scope is a state, not a mode" |
| 6. One dock | `pane-shell.test.ts` "one dock, two occupants"; `e2e/changes-pane.e2e.ts` |
| 7. Lane-mark geometry survives the merge | `lane-mark-style.test.ts` blockquote offset + sub-760px fallback; `attribution.test.ts` lit states |
| 8. Times are claims | `changes-pane.test.ts` "times are claims" |
| 9. Reading never writes | Task 9 Step 6, by hand with a quoted replica identity, plus the structural argument |
