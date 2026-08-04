# The editor derives from the Store - Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the editor consume the Store's canonical materialization instead of folding peer transactions into a doc of its own, so the editor-diverges-from-record class becomes unconstructible.

**Architecture:** The Store gains a suffix-replay fast path (in-order arrivals apply incrementally; out-of-order arrivals replay from the nearest checkpoint at or before their insertion point). The editor then stops owning a doc and consumes doc transitions through a new `setDoc` seam that preserves the local caret. Both characterization tests of the old divergence are deleted.

**Tech Stack:** TypeScript, pnpm workspaces, vitest (workspace root), `node --import tsx --test` (tools/butler, tools/collab-proto), jsdom for view-dom.

## Global Constraints

- **Suffix replay is a shipping gate.** It lands in this same change or the change does not land. Moving the editor onto an O(log-size) read would create an ADR 022 violation as the fix for an ADR-022-family bug. Tasks 1-3 must be complete and green before Task 7 begins.
- **No code outside the Store may place a run. A second materializer is a regression, not an option.** (ADR 023.)
- **Call-count gates, never wall time** (ADR 022 enforcement): spy on counters exposed by the object under test, following `projector()`'s `recomputes()` / `blockRecomputes()` idiom in `packages/fuzz/src/keypress-scaling.test.ts`.
- **`cd X && cmd` silently runs nothing in this repo's shell** - the nvm `cd` wrapper exits 1 without a `.nvmrc`, short-circuiting the `&&`. Use `;` or `git -C`.
- Workspace test command: `CI=true pnpm -w exec vitest run <path>`. The root vitest `include` is `packages/*/src/**/*.test.ts, tools/newsprint/web/**/*.test.ts, scripts/**/*.test.ts` - `tools/collab-proto` and `tools/butler` tests run via `node --import tsx --test test/*.test.ts` from their own package dir.
- Never push to any remote. Merging to local main is normal; pushing is Julian-gated.

## File Structure

| File | Responsibility |
|---|---|
| `packages/editor-core/src/store.ts` | Modify. Sorted log, memo bookkeeping, checkpoints, suffix replay, `debugApplyCount()`. |
| `packages/editor-core/src/store.suffix-replay.test.ts` | Create. Call-count gates for in-order and out-of-order arrival. |
| `packages/fuzz/src/concurrency-fixture.ts` | Create. Two-seat scripted interleavings; the fixture the Duel slice will extend. |
| `packages/fuzz/src/order-free.test.ts` | Create. Shuffled-order materialization property. |
| `packages/fuzz/src/store-scaling.test.ts` | Create. Suffix replay call counts across record sizes, on the aged record. |
| `packages/view-dom/src/mount.ts` | Modify. Add `setDoc`; retire `applyExternal` from the live path. |
| `packages/editor/src/editor.ts` | Modify. Surface `setDoc` on the facade. |
| `packages/view-dom/src/mount.setdoc.test.ts` | Create. Transition-in contract: no History, no `onCommit`, caret preserved. |
| `tools/newsprint/web/main.ts` | Modify. `refresh()` stops calling `editor.applyExternal`. |
| `packages/view-dom/src/mount.sibling-order.test.ts` | **Delete** at Task 9. |
| `tools/collab-proto/test/sibling-order-live.test.ts` | **Delete** at Task 9. |

---

### Task 1: Store keeps its log sorted, and can be asked how much work it did

Pure refactor plus instrumentation. No behaviour change - it exists so Tasks 2 and 3 have somewhere to stand and something to measure.

**Files:**
- Modify: `packages/editor-core/src/store.ts`
- Test: `packages/editor-core/src/store.suffix-replay.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `Store.debugApplyCount(): number` - total `apply()` calls made by doc derivation since construction. Used by every gate in Tasks 2, 3 and 8.

- [ ] **Step 1: Write the failing test**

Create `packages/editor-core/src/store.suffix-replay.test.ts`:

```ts
import { expect, test } from "vitest";
import { doc, marker, text, pid, tx, spliceAt, positionCount, type Doc } from "@zettel/model";
import { createStore } from "./store.js";

const base: Doc = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hello"));

const insertAt = (agent: string, counter: number, d: Doc, at: number, s: string) =>
  tx({ origin: agent, agent }, spliceAt(d, at, 0, [text(pid(agent, counter), s)]));

test("debugApplyCount reports the apply() calls doc derivation actually made", () => {
  const store = createStore(base, { agent: "a" });
  expect(store.debugApplyCount(), "no derivation has happened yet").toBe(0);
  store.getDoc();
  expect(store.debugApplyCount(), "empty log derives with zero applies").toBe(0);

  store.applyExternal([
    { txn: insertAt("b", 0, base, 1, "X"), order: { seq: 1, agent: "b", counter: 0 }, consumed: 0 },
  ]);
  store.getDoc();
  expect(store.debugApplyCount(), "one logged txn == one apply").toBe(1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `CI=true pnpm -w exec vitest run packages/editor-core/src/store.suffix-replay.test.ts`
Expected: FAIL - `store.debugApplyCount is not a function`.

- [ ] **Step 3: Add the counter and keep the log sorted on insert**

In `packages/editor-core/src/store.ts`, add to the `Store` interface (next to `subscribe`):

```ts
  // Total `apply()` calls doc derivation has made since construction. Exists for ADR 022
  // call-count gates (spy on calls, never wall time) -- the same role `projector()`'s
  // `recomputes()` plays for projection. Not part of the convergence contract.
  debugApplyCount(): number;
```

Replace the `log`/`getDoc`/`invalidate` block with a sorted-insert log plus the counter:

```ts
  // The log is kept SORTED by `compareOrder` at insert time rather than sorted on every read.
  // Two reasons: an in-order arrival (the overwhelmingly common case) is then a push, and an
  // out-of-order one has a known insertion INDEX -- which is what Task 3's suffix replay needs
  // to avoid re-deriving from base. `insertSorted` returns that index.
  const log: LogEntry[] = [];
  let applyCount = 0;

  // Rightmost position such that every entry before it is <= `order`. Linear from the END, so an
  // in-order append is O(1) and an out-of-order one costs only the distance it travels back --
  // the concurrency window, not the record.
  const insertSorted = (entry: LogEntry): number => {
    let i = log.length;
    while (i > 0 && compareOrder(log[i - 1]!.order, entry.order) > 0) i--;
    log.splice(i, 0, entry);
    return i;
  };

  let docMemo: Doc | null = null;
  const getDoc = (): Doc => {
    if (docMemo === null) {
      docMemo = log.reduce((d, e) => { applyCount++; return apply(d, e.txn, opts.onSkip); }, base);
    }
    return docMemo;
  };
  const invalidate = () => { docMemo = null; };
```

Replace every `log.push({ ... })` with `insertSorted({ ... })` - there are three sites: `commit`, `undoRedo`, and the loop in `applyExternal`.

Add `debugApplyCount: () => applyCount,` to the returned object.

- [ ] **Step 4: Run the test and the full editor-core + collab-proto suites**

Run: `CI=true pnpm -w exec vitest run packages/editor-core packages/fuzz packages/model`
Expected: PASS.

Run: `cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing/tools/collab-proto; node --import tsx --test test/*.test.ts`
Expected: 111/111 pass - the store-oracle differential is the real proof this refactor changed nothing.

- [ ] **Step 5: Commit**

```bash
git add packages/editor-core/src/store.ts packages/editor-core/src/store.suffix-replay.test.ts
git commit -m "store: keep the replay log sorted at insert, and count applies

Pure refactor plus instrumentation, ahead of suffix replay. Sorting at insert
rather than on read gives an out-of-order arrival a known insertion index, which
is what replaying from a checkpoint needs. debugApplyCount exists for ADR 022
call-count gates. store-oracle differential unchanged."
```

---

### Task 2: In-order arrivals apply incrementally

**Files:**
- Modify: `packages/editor-core/src/store.ts`
- Test: `packages/editor-core/src/store.suffix-replay.test.ts`

**Interfaces:**
- Consumes: `insertSorted` (index), `applyCount`, `docMemo` from Task 1.
- Produces: no new API. Behaviour: a transaction sorting at or after every logged entry costs exactly one `apply`.

- [ ] **Step 1: Write the failing test**

Append to `packages/editor-core/src/store.suffix-replay.test.ts`:

```ts
test("an in-order arrival costs ONE apply, whatever the log already holds", () => {
  const store = createStore(base, { agent: "a" });
  // Twenty prior transactions, all in order.
  for (let i = 0; i < 20; i++) {
    store.applyExternal([
      { txn: insertAt("b", i, store.getDoc(), 1, "x"), order: { seq: i + 1, agent: "b", counter: i }, consumed: i },
    ]);
  }
  store.getDoc(); // derive once, so the memo is warm
  const before = store.debugApplyCount();

  store.applyExternal([
    { txn: insertAt("b", 99, store.getDoc(), 1, "Z"), order: { seq: 100, agent: "b", counter: 99 }, consumed: 99 },
  ]);
  store.getDoc();

  expect(store.debugApplyCount() - before, "in-order arrival must not re-derive from base").toBe(1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `CI=true pnpm -w exec vitest run packages/editor-core/src/store.suffix-replay.test.ts -t "in-order arrival"`
Expected: FAIL - received 21 (a full re-derivation), expected 1.

- [ ] **Step 3: Implement the append fast path**

In `store.ts`, replace `invalidate` with an index-aware version and track how much of the log the memo covers:

```ts
  // `docMemo` is the doc after the FIRST `memoCount` entries of the (sorted) log. When an entry
  // lands at index >= memoCount the memo is still a valid prefix -- so the doc is derived by
  // applying only the entries after it, never from base. This is the whole point of ADR 023's
  // condition 1: the editor reads this on every peer keystroke.
  let docMemo: Doc | null = null;
  let memoCount = 0;

  const getDoc = (): Doc => {
    if (docMemo === null) { docMemo = base; memoCount = 0; }
    for (let i = memoCount; i < log.length; i++) {
      applyCount++;
      docMemo = apply(docMemo, log[i]!.txn, opts.onSkip);
    }
    memoCount = log.length;
    return docMemo;
  };

  // Invalidate only back to `fromIndex`: everything before it is untouched, so the memo prefix
  // survives. `invalidateAll()` is the base-reset, kept for mutations that cannot name an index.
  const invalidateFrom = (fromIndex: number) => {
    if (fromIndex >= memoCount) return;   // memo is still a valid prefix; nothing to drop
    docMemo = null; memoCount = 0;        // Task 3 replaces this with checkpoint replay
  };
```

At the three insertion sites, pass the returned index to `invalidateFrom`:

```ts
    const at = insertSorted({ txn: ctxn, order: { seq, agent, counter: from } });
    nextCounter = from + used;
    invalidateFrom(at);
```

and in `applyExternal`:

```ts
    let lowest = log.length;
    for (const e of entries) {
      const at = insertSorted({ txn: canon(e.txn), order: e.order });
      if (at < lowest) lowest = at;
      if (e.order.agent === agent) nextCounter = Math.max(nextCounter, e.consumed + 1);
    }
    invalidateFrom(lowest);
```

- [ ] **Step 4: Run the tests**

Run: `CI=true pnpm -w exec vitest run packages/editor-core packages/fuzz packages/model`
Expected: PASS.

Run: `cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing/tools/collab-proto; node --import tsx --test test/*.test.ts`
Expected: 111/111.

- [ ] **Step 5: Commit**

```bash
git add packages/editor-core/src/store.ts packages/editor-core/src/store.suffix-replay.test.ts
git commit -m "store: an in-order arrival costs one apply, not a re-derivation

The memo is now a known PREFIX of the sorted log, so an entry landing at or
after it extends the memo instead of dropping it. Pinned by call count, not
wall time (ADR 022)."
```

---

### Task 3: Out-of-order arrivals replay from a checkpoint, not from base

**Files:**
- Modify: `packages/editor-core/src/store.ts`
- Test: `packages/editor-core/src/store.suffix-replay.test.ts`

**Interfaces:**
- Consumes: Task 2's `memoCount` / `invalidateFrom`.
- Produces: no new API. Behaviour: an out-of-order arrival costs at most `CHECKPOINT_STRIDE + (log.length - insertionIndex)` applies.

- [ ] **Step 1: Write the failing test**

Append to `store.suffix-replay.test.ts`:

```ts
test("an out-of-order arrival replays from a checkpoint, not from base", () => {
  const store = createStore(base, { agent: "a" });
  for (let i = 0; i < 200; i++) {
    store.applyExternal([
      { txn: insertAt("b", i, store.getDoc(), 1, "x"), order: { seq: i + 10, agent: "b", counter: i }, consumed: i },
    ]);
  }
  store.getDoc();
  const before = store.debugApplyCount();

  // A straggler whose seq places it near the END of a 200-entry log (a realistic concurrency
  // window -- seconds, not the whole record).
  store.applyExternal([
    { txn: insertAt("c", 0, base, 1, "S"), order: { seq: 205, agent: "c", counter: 0 }, consumed: 0 },
  ]);
  store.getDoc();

  const cost = store.debugApplyCount() - before;
  expect(cost, `replayed ${cost} txns; must be bounded by the window, not the 200-entry log`).toBeLessThanOrEqual(70);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `CI=true pnpm -w exec vitest run packages/editor-core/src/store.suffix-replay.test.ts -t "out-of-order"`
Expected: FAIL - received 201 (full re-derivation from base).

- [ ] **Step 3: Implement checkpoints**

In `store.ts`, add above `getDoc`:

```ts
  // Checkpoints let an out-of-order arrival re-derive from the nearest snapshot AT OR BEFORE its
  // insertion index instead of from base. Stride is a space/time trade: one retained Doc per 64
  // log entries (Docs share structure, so a checkpoint is a pointer, not a copy). Worst case for
  // an arrival at index i is (i mod STRIDE) + (log.length - i) applies -- bounded by the
  // concurrency window plus the stride, never by record size.
  const CHECKPOINT_STRIDE = 64;
  const checkpoints: { count: number; doc: Doc }[] = [];
```

Rewrite `getDoc` and `invalidateFrom`:

```ts
  const getDoc = (): Doc => {
    if (docMemo === null) { docMemo = base; memoCount = 0; }
    for (let i = memoCount; i < log.length; i++) {
      applyCount++;
      docMemo = apply(docMemo, log[i]!.txn, opts.onSkip);
      if ((i + 1) % CHECKPOINT_STRIDE === 0) checkpoints.push({ count: i + 1, doc: docMemo });
    }
    memoCount = log.length;
    return docMemo;
  };

  const invalidateFrom = (fromIndex: number) => {
    if (fromIndex >= memoCount) return;
    // Drop every checkpoint at or after the disturbance, then restart from the newest survivor.
    while (checkpoints.length > 0 && checkpoints[checkpoints.length - 1]!.count > fromIndex) checkpoints.pop();
    const cp = checkpoints[checkpoints.length - 1];
    docMemo = cp ? cp.doc : base;
    memoCount = cp ? cp.count : 0;
  };
```

- [ ] **Step 4: Run the tests**

Run: `CI=true pnpm -w exec vitest run packages/editor-core packages/fuzz packages/model`
Expected: PASS.

Run: `cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing/tools/collab-proto; node --import tsx --test test/*.test.ts`
Expected: 111/111. The store-oracle differential is the gate that proves checkpoints did not change a single byte.

- [ ] **Step 5: Commit**

```bash
git add packages/editor-core/src/store.ts packages/editor-core/src/store.suffix-replay.test.ts
git commit -m "store: out-of-order arrivals replay from a checkpoint

One retained Doc per 64 log entries (structural sharing makes a checkpoint a
pointer). A straggler re-derives from the nearest snapshot at or before its
insertion index, so cost is bounded by the concurrency window plus the stride,
never by record size. Condition 1 of ADR 023."
```

---

### Task 4: The two-seat concurrency fixture

The fixture the Duel slice will extend rather than replace (ADR 023 spec, Sequencing).

**Files:**
- Create: `packages/fuzz/src/concurrency-fixture.ts`
- Test: `packages/fuzz/src/concurrency-fixture.test.ts`

**Prerequisite - `packages/fuzz` cannot import the Store yet.** Its dependencies are `@zettel/model`, `@zettel/projection`, `fast-check` only, so Tasks 5 and 6 would fail with `ERR_MODULE_NOT_FOUND`. Do this first, as Step 0 below.

**Interfaces:**
- Produces:
  - `type Arrival = { txn: Transaction; order: OrderKey; consumed: number }`
  - `twoSeatInterleaving(opts: { steps: number; coincident: boolean; seed: number }): { base: Doc; arrivals: Arrival[] }` - two seats (`"seat-a"`, `"seat-b"`) editing from the same base. `coincident: true` biases both seats onto the SAME offset (the divergence-producing shape); `false` spreads them apart.
  - `shuffleArrivals(arrivals: readonly Arrival[], seed: number): Arrival[]` - a delivery permutation. Per-seat order is preserved (a causal delivery), cross-seat order is free.

- [ ] **Step 0: Give `packages/fuzz` the Store dependency**

Add to `dependencies` in `packages/fuzz/package.json`:

```json
    "@zettel/editor-core": "workspace:*",
```

**Do NOT run `pnpm install` from the worktree.** This repo's worktrees carry their own per-package `node_modules`, and installing from one is a known way to corrupt the primary checkout's links. Instead mirror the symlink additively:

```bash
ln -s ../../editor-core /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing/packages/fuzz/node_modules/@zettel/editor-core
```

Verify before writing any test that depends on it:

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing; CI=true pnpm -w exec vitest run packages/fuzz/src/delivery-order.test.ts
```

Expected: PASS (an existing fuzz test still resolves). If it now fails with `ERR_MODULE_NOT_FOUND`, the symlink is wrong - fix it before continuing rather than proceeding into Task 5, where the same error will look like a bug in new code.

- [ ] **Step 1: Write the failing test**

Create `packages/fuzz/src/concurrency-fixture.test.ts`:

```ts
import { expect, test } from "vitest";
import { twoSeatInterleaving, shuffleArrivals } from "./concurrency-fixture.js";

test("the fixture produces two seats' transactions from one base", () => {
  const { base, arrivals } = twoSeatInterleaving({ steps: 10, coincident: true, seed: 1 });
  expect(base).toBeDefined();
  expect(arrivals).toHaveLength(10);
  expect(new Set(arrivals.map((a) => a.order.agent))).toEqual(new Set(["seat-a", "seat-b"]));
});

test("shuffleArrivals preserves each seat's own order (a causal delivery)", () => {
  const { arrivals } = twoSeatInterleaving({ steps: 20, coincident: true, seed: 2 });
  const seatOrder = (xs: readonly { order: { agent: string; counter: number } }[], seat: string) =>
    xs.filter((x) => x.order.agent === seat).map((x) => x.order.counter);
  for (let seed = 0; seed < 5; seed++) {
    const shuffled = shuffleArrivals(arrivals, seed);
    expect(shuffled).toHaveLength(arrivals.length);
    for (const seat of ["seat-a", "seat-b"])
      expect(seatOrder(shuffled, seat), `seed ${seed} broke ${seat}'s causal order`)
        .toEqual(seatOrder(arrivals, seat));
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `CI=true pnpm -w exec vitest run packages/fuzz/src/concurrency-fixture.test.ts`
Expected: FAIL - cannot resolve `./concurrency-fixture.js`.

- [ ] **Step 3: Implement the fixture**

Create `packages/fuzz/src/concurrency-fixture.ts`:

```ts
// The two-seat concurrency fixture. Built for ADR 023's condition-1 gates, and deliberately
// general enough that the Duel slice EXTENDS it rather than birthing its own: Duel's gates stop
// needing equivalence machinery once the editor derives from the Store, so what it needs from
// here is scripted interleavings, not a second harness.
import { apply, doc, marker, pid, spliceAt, text, tx, type Doc, type Transaction } from "@zettel/model";

export interface OrderKey { readonly seq: number; readonly agent: string; readonly counter: number }
export interface Arrival { readonly txn: Transaction; readonly order: OrderKey; readonly consumed: number }

// mulberry32, same deterministic PRNG the store-oracle differential uses -- any failure
// reproduces from its seed, and no Math.random ever enters a gate.
const rng = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const SEATS = ["seat-a", "seat-b"] as const;
const CHARS = "abcXYZ.";

export const fixtureBase = (): Doc =>
  doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "the quick brown fox"));

export const twoSeatInterleaving = (
  opts: { steps: number; coincident: boolean; seed: number },
): { base: Doc; arrivals: Arrival[] } => {
  const rand = rng(opts.seed);
  const base = fixtureBase();
  const arrivals: Arrival[] = [];
  // Each seat edits against ITS OWN view (base plus only its own prior edits) -- that is what
  // makes these genuinely concurrent rather than sequential.
  const seatDoc: Record<string, Doc> = { "seat-a": base, "seat-b": base };
  const counter: Record<string, number> = { "seat-a": 0, "seat-b": 0 };

  for (let i = 0; i < opts.steps; i++) {
    const seat = SEATS[Math.floor(rand() * SEATS.length)]!;
    // coincident: both seats aim at the SAME offset -- the shape that produced "heBAllo" vs
    // "heABllo". Otherwise spread them, which must stay order-free either way.
    const at = opts.coincident ? 3 : 1 + Math.floor(rand() * 8);
    const c = counter[seat]!;
    const t = tx(
      { origin: seat, agent: seat },
      spliceAt(seatDoc[seat]!, at, 0, [text(pid(seat, c), CHARS[Math.floor(rand() * CHARS.length)]!)]),
    );
    seatDoc[seat] = apply(seatDoc[seat]!, t);
    counter[seat] = c + 1;
    arrivals.push({ txn: t, order: { seq: i + 1, agent: seat, counter: c }, consumed: c });
  }
  return { base, arrivals };
};

// A causal delivery permutation: each seat's own transactions keep their relative order,
// cross-seat interleaving is free. Merges the two per-seat queues by coin flip.
export const shuffleArrivals = (arrivals: readonly Arrival[], seed: number): Arrival[] => {
  const rand = rng(seed);
  const queues = new Map<string, Arrival[]>();
  for (const a of arrivals) {
    const q = queues.get(a.order.agent) ?? [];
    q.push(a);
    queues.set(a.order.agent, q);
  }
  const out: Arrival[] = [];
  while (out.length < arrivals.length) {
    const live = [...queues.values()].filter((q) => q.length > 0);
    out.push(live[Math.floor(rand() * live.length)]!.shift()!);
  }
  return out;
};
```

- [ ] **Step 4: Run the test**

Run: `CI=true pnpm -w exec vitest run packages/fuzz/src/concurrency-fixture.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/fuzz/src/concurrency-fixture.ts packages/fuzz/src/concurrency-fixture.test.ts
git commit -m "fuzz: the two-seat concurrency fixture

Scripted interleavings from one base, each seat editing its own view so the
transactions are genuinely concurrent; coincident mode aims both seats at one
offset (the divergence-producing shape). shuffleArrivals gives causal delivery
permutations. Built so the Duel slice extends this rather than birthing its own."
```

---

### Task 5: The order-free materialization property

The test that would have caught the original finding.

**Files:**
- Create: `packages/fuzz/src/order-free.test.ts`

**Interfaces:**
- Consumes: `twoSeatInterleaving`, `shuffleArrivals` from Task 4; `createStore` from `@zettel/editor-core`.

- [ ] **Step 1: Write the test**

Create `packages/fuzz/src/order-free.test.ts`:

```ts
// ADR 023, gate 1. The same op set delivered in N different causal orders must materialize
// byte-identically. This is the property whose absence let the editor's arrival-order fold
// diverge from the record for as long as nobody looked.
import { expect, test } from "vitest";
import { materialize } from "@zettel/model";
import { createStore } from "@zettel/editor-core";
import { twoSeatInterleaving, shuffleArrivals } from "./concurrency-fixture.js";

const materializeUnder = (base: Parameters<typeof createStore>[0], arrivals: ReturnType<typeof shuffleArrivals>) => {
  const store = createStore(base, { agent: "reader" });
  // One entry at a time, exactly as the wire delivers them.
  for (const a of arrivals) store.applyExternal([a]);
  return materialize(store.getDoc());
};

for (const coincident of [true, false]) {
  test(`Store materialization is order-free across causal deliveries (coincident=${coincident})`, () => {
    for (let seed = 0; seed < 8; seed++) {
      const { base, arrivals } = twoSeatInterleaving({ steps: 24, coincident, seed });
      const readings = new Set<string>();
      for (let d = 0; d < 12; d++) readings.add(materializeUnder(base, shuffleArrivals(arrivals, d)));
      expect(
        [...readings],
        `seed ${seed} coincident=${coincident}: ${readings.size} distinct readings across 12 causal deliveries`,
      ).toHaveLength(1);
    }
  });
}
```

- [ ] **Step 2: Run it and confirm it passes**

Run: `CI=true pnpm -w exec vitest run packages/fuzz/src/order-free.test.ts`
Expected: PASS. The Store is already canonical, so this is green on arrival - it is a *guard*, not a red-first fix. To prove the gate can fail, temporarily change `compareOrder` in `store.ts` to `return 0` and re-run.

- [ ] **Step 3: Prove the gate fails for the right reason**

Edit `packages/editor-core/src/store.ts`, make `compareOrder` return `0` unconditionally.
Run: `CI=true pnpm -w exec vitest run packages/fuzz/src/order-free.test.ts`
Expected: FAIL with more than one distinct reading in the `coincident=true` case.
**Revert the change** (`git checkout packages/editor-core/src/store.ts`) and re-run to confirm green.

- [ ] **Step 4: Commit**

```bash
git add packages/fuzz/src/order-free.test.ts
git commit -m "fuzz: pin order-free materialization across causal deliveries

Gate 1 of ADR 023 -- the test that would have caught the editor's arrival-order
divergence years ago. Verified it can fail: neutering compareOrder produces
multiple distinct readings in the coincident case."
```

---

### Task 6: Suffix-replay scaling gate on the aged record

**Files:**
- Create: `packages/fuzz/src/store-scaling.test.ts`

**Interfaces:**
- Consumes: `Store.debugApplyCount()` (Task 1), `buildAgedRecord` from `./aged-record.js`.

- [ ] **Step 1: Write the test**

Create `packages/fuzz/src/store-scaling.test.ts`:

```ts
// Tier-2 scaling for ADR 023's condition 1, in the shape ADR 022's enforcement section requires:
// spy on call counts, sweep sizes, never wall time. A bound proven at one small fixture is one
// point on a curve nobody swept.
import { expect, test } from "vitest";
import { pid, text, tx, spliceAt } from "@zettel/model";
import { createStore } from "@zettel/editor-core";
import { buildAgedRecord } from "./aged-record.js";

const SIZES = [8, 80, 800] as const;

test("an in-order peer transaction costs ONE apply at every record size", () => {
  for (const n of SIZES) {
    const base = buildAgedRecord(n);
    const store = createStore(base, { agent: "local" });
    store.getDoc();
    const before = store.debugApplyCount();

    const t = tx({ origin: "peer", agent: "peer" }, spliceAt(store.getDoc(), 1, 0, [text(pid("peer", 0), "Z")]));
    store.applyExternal([{ txn: t, order: { seq: 1, agent: "peer", counter: 0 }, consumed: 0 }]);
    store.getDoc();

    expect(store.debugApplyCount() - before, `n=${n}: an in-order arrival must not re-derive`).toBe(1);
  }
});

test("an out-of-order peer transaction costs the window, not the record", () => {
  for (const n of SIZES) {
    const base = buildAgedRecord(n);
    const store = createStore(base, { agent: "local" });
    // 100 in-order peer transactions.
    for (let i = 0; i < 100; i++) {
      const t = tx({ origin: "peer", agent: "peer" }, spliceAt(store.getDoc(), 1, 0, [text(pid("peer", i), "x")]));
      store.applyExternal([{ txn: t, order: { seq: i + 10, agent: "peer", counter: i }, consumed: i }]);
    }
    store.getDoc();
    const before = store.debugApplyCount();

    const s = tx({ origin: "late", agent: "late" }, spliceAt(base, 1, 0, [text(pid("late", 0), "S")]));
    store.applyExternal([{ txn: s, order: { seq: 105, agent: "late", counter: 0 }, consumed: 0 }]);
    store.getDoc();

    const cost = store.debugApplyCount() - before;
    expect(cost, `n=${n}: replayed ${cost}; must be window-bounded, not record-bounded`).toBeLessThanOrEqual(70);
  }
});
```

- [ ] **Step 2: Run it**

Run: `CI=true pnpm -w exec vitest run packages/fuzz/src/store-scaling.test.ts`
Expected: PASS at all three sizes. The constant cost across `n` is the evidence: if either bound scaled with `n`, the second assertion would fail at 800 while passing at 8.

- [ ] **Step 3: Commit**

```bash
git add packages/fuzz/src/store-scaling.test.ts
git commit -m "fuzz: tier-2 scaling gate for suffix replay

Sweeps record size and pins apply counts for in-order and out-of-order peer
arrivals. Call counts, not wall time (ADR 022) -- a regression cannot hide
behind a fast machine."
```

---

### Task 7: The `setDoc` transition seam on the mount

**Files:**
- Modify: `packages/view-dom/src/mount.ts`
- Modify: `packages/editor/src/editor.ts`
- Test: `packages/view-dom/src/mount.setdoc.test.ts`

**Interfaces:**
- Produces: `MountHandle.setDoc(doc: Doc): void` and `Editor.setDoc(doc: Doc): void` - replace the displayed document with an already-integrated one. Adds NO History entry, does NOT fire `onCommit`, DOES fire `subscribe`, and preserves the local caret through the anchor snapshot/restore pair.

- [ ] **Step 1: Write the failing test**

Create `packages/view-dom/src/mount.setdoc.test.ts`:

```ts
// @vitest-environment jsdom
// ADR 023: the editor stops integrating and starts being SHOWN a document. `setDoc` inherits
// every clause of the old applyExternal contract -- no History, no onCommit echo, a repaint
// ping, and a surviving caret. The caret clause is not theoretical: refresh() shipped without
// it and a peer moving their cursor dropped the local caret to block start.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, tx, spliceAt, apply, materialize, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

const base: Doc = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "abcdefgh"));

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const selectAt = (el: Element, charOffset: number): void => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const node = walker.nextNode() as Text;
  const range = document.createRange();
  range.setStart(node, charOffset);
  range.setEnd(node, charOffset);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

test("setDoc shows the new document, pings subscribers, and echoes nothing", () => {
  handle = mount(root, base, { agent: "local" });
  let commits = 0, changes = 0;
  handle.onCommit(() => { commits++; });
  handle.subscribe(() => { changes++; });

  const next = apply(base, tx({ origin: "peer", agent: "peer" }, spliceAt(base, 2, 0, [text(pid("peer", 0), "XY")])));
  handle.setDoc(next);

  expect(materialize(handle.getDoc())).toBe(materialize(next));
  expect(commits, "a shown document must never echo onto the wire").toBe(0);
  expect(changes, "the UI must be told to repaint").toBe(1);
});

test("setDoc preserves the local caret across the swap", () => {
  handle = mount(root, base, { agent: "local" });
  selectAt(root.querySelector("p")!, 4); // model offset 5
  const next = apply(base, tx({ origin: "peer", agent: "peer" }, spliceAt(base, 2, 0, [text(pid("peer", 0), "XY")])));

  handle.setDoc(next);

  const sel = window.getSelection()!;
  expect(sel.rangeCount, "the local selection must survive").toBe(1);
  expect(handle.debugResolveDomPoint(sel.anchorNode!, sel.anchorOffset)).toBe(7);
});

test("setDoc adds no undo unit", () => {
  handle = mount(root, base, { agent: "local" });
  const next = apply(base, tx({ origin: "peer", agent: "peer" }, spliceAt(base, 2, 0, [text(pid("peer", 0), "XY")])));
  handle.setDoc(next);
  const after = handle.getDoc();
  handle.undo();
  expect(materialize(handle.getDoc()), "a peer's edit is never in your undo stack").toBe(materialize(after));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `CI=true pnpm -w exec vitest run packages/view-dom/src/mount.setdoc.test.ts`
Expected: FAIL - `handle.setDoc is not a function`.

- [ ] **Step 3: Implement `setDoc`**

In `packages/view-dom/src/mount.ts`, add to the `MountHandle` interface next to `applyExternal`:

```ts
  // ADR 023: show an ALREADY-INTEGRATED document. The Store is the only materializer; this
  // surface's job is to display its transitions, not to fold transactions of its own. Adds no
  // History entry, fires `subscribe` but never `onCommit`, and preserves the local caret.
  setDoc(doc: Doc): void;
```

Add to the returned object, beside `refresh`:

```ts
    setDoc: (next) => loop.runExclusive(() => {
      const snap = rootBinding.debugSnapshotCaretAsAnchor();
      loop.setDoc(next);
      rootBinding.update();
      refreshCellLayer();
      if (snap !== null) {
        try {
          rootBinding.debugRestoreCaretFromAnchor(snap, next);
        } catch (e) {
          opts?.onSkip?.({ code: "hook-threw", detail: `setDoc restoreCaret: ${e instanceof Error ? e.message : String(e)}` });
        }
      }
      notify();
    }),
```

In `packages/editor-core/src/txn-loop.ts`, add a `setDoc` to the loop that swaps the doc and advances the id clock, without touching History or the commit stream:

```ts
  // ADR 023: replace the doc with one the Store already derived. Deliberately NOT `commit`
  // (no History, no pendingCommits) and NOT `applyExternal` (nothing to integrate -- the
  // ordering decision already happened upstream, which is the entire point).
  const setDoc = (next: Doc): void => { doc = next; };
```

Export it on the loop's returned object, and add the passthrough in `packages/editor/src/editor.ts`:

```ts
    setDoc(next) { need().setDoc(next); },
```

with the matching `setDoc(doc: Doc): void;` line on the `Editor` interface, documented as above.

- [ ] **Step 4: Run the tests**

Run: `CI=true pnpm -w exec vitest run packages/view-dom packages/editor packages/editor-core`
Expected: PASS, including the three new ones.

- [ ] **Step 5: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/editor/src/editor.ts packages/editor-core/src/txn-loop.ts packages/view-dom/src/mount.setdoc.test.ts
git commit -m "editor: add setDoc, the transition-in seam

The mount can now be SHOWN an already-integrated document instead of folding a
transaction itself. Inherits every applyExternal clause -- no History, no
onCommit echo, a repaint ping, and a caret that survives (the clause refresh()
shipped without)."
```

---

### Task 8: newsprint renders the Store at flush-safe boundaries

Re-specced after Task 7's review found that the original Task 8 (`editor.setDoc(client.doc)` on every peer transaction) would **discard un-posted keystrokes**: local edits reach the Client only through the idle-batching commit scheduler, which never flushes while composing. See ADR 023's Amendment (2026-08-03) — it governs this task.

The rule: **the Store and allocator learn at arrival, unconditionally; only rendering waits for a flush-safe boundary. A peer arrival while dirty expedites that boundary.**

**Files:**
- Modify: `packages/view-dom/src/mount.ts` (add `observeIds`; extend the existing composition gate to hold a pending peer render)
- Modify: `packages/editor/src/editor.ts` (surface `observeIds`)
- Modify: `tools/newsprint/web/main.ts` (`refresh()` — arrival vs render split; expedited flush)
- Modify: `tools/newsprint/web/commit-scheduler.ts` (expose whether a burst is pending, and an expedite entry point)
- Modify: `tools/newsprint/web/writes.ts` (the one write door stops calling `applyExternal`)
- Test: `packages/view-dom/src/mount.observeids.test.ts`
- Test: `tools/newsprint/web/boundary-render.test.ts`

**Interfaces:**
- Consumes: `Editor.setDoc` (Task 7), `Client.doc` / `Client.integrate` (existing), `twoSeatInterleaving` (Task 4).
- Produces:
  - `MountHandle.observeIds(txn: Transaction | readonly Transaction[]): void` — advance the id clock past every id these transactions carry, WITHOUT applying, rendering, or notifying. Exactly the `alloc.observe` half of `applyExternal`, split out so clock correctness never waits for paint.
  - `Editor.observeIds(txn: Transaction | readonly Transaction[]): void` — passthrough.
  - `CommitScheduler.pending(): number` already exists as a test hook; expose it in the type if it is not public.

- [ ] **Step 1: Write the four failing gates**

All four are red-first. Gates 1, 2 and 4 must fail against the ORIGINAL Task 8 shape (`setDoc(client.doc)` with no boundary rule) — that is what makes them gates rather than descriptions.

Create `packages/view-dom/src/mount.observeids.test.ts`:

```ts
// @vitest-environment jsdom
// ADR 023 amendment, refinement 1: the id clock learns at ARRIVAL, never at paint. `observeIds`
// is the `alloc.observe` half of applyExternal, split out — because a render deferred to a
// flush-safe boundary must not defer clock correctness with it. tools/newsprint/web/writes.ts
// used to route Client-minted same-agent ids through applyExternal for exactly this effect.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, tx, spliceAt, createAllocator, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

const base: Doc = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "abc"));

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

test("observeIds advances the id clock past same-agent ids without rendering or notifying", () => {
  const alloc = createAllocator("local");
  handle = mount(root, base, { agent: "local", alloc });
  let changes = 0, commits = 0;
  handle.subscribe(() => { changes++; });
  handle.onCommit(() => { commits++; });
  const domBefore = root.innerHTML;

  // A transaction minted elsewhere under OUR OWN agent (the two-allocators-one-seat case).
  const foreign = tx({ origin: "client", agent: "local" }, spliceAt(base, 1, 0, [text(pid("local", 500), "Z")]));
  handle.observeIds(foreign);

  expect(root.innerHTML, "observeIds must not render").toBe(domBefore);
  expect(changes, "observeIds must not notify").toBe(0);
  expect(commits, "observeIds must never echo").toBe(0);
  // The next locally-minted id must strictly outrank the observed one.
  expect(alloc.alloc(1)[0]!.counter).toBeGreaterThan(500);
});
```

Create `tools/newsprint/web/boundary-render.test.ts` with the three surface gates. This file drives the boundary logic directly (it must be importable — put the boundary decision in a small exported helper rather than inline in `load()`, since `main.ts` itself cannot be imported by a test):

```ts
// ADR 023 amendment: the four scenarios the Task 7 review uncovered. Gates 1, 2 and 4 are red
// against the original "setDoc(client.doc) on arrival" shape — that is the point of them.
import { test, expect } from "vitest";
import { createPeerRenderBoundary } from "./boundary-render.ts";

// A fake scheduler + editor pair, so the boundary rule is tested without a live DOM surface.
const harness = () => {
  const calls: string[] = [];
  let dirty = 0, composing = false;
  const boundary = createPeerRenderBoundary({
    pendingLocalEdits: () => dirty,
    composing: () => composing,
    flush: () => { calls.push("flush"); dirty = 0; },
    render: () => { calls.push("render"); },
  });
  return {
    calls,
    type: () => { dirty++; },
    startComposing: () => { composing = true; },
    endComposing: () => { composing = false; boundary.compositionEnded(); },
    peerArrived: () => boundary.peerArrived(),
  };
};

// GATE 1 — the data-loss case. Unflushed keystrokes, a peer txn arrives, a render happens.
// Every typed character must survive, which means the flush MUST precede the render.
test("a peer arriving with unflushed local edits flushes BEFORE rendering", () => {
  const h = harness();
  h.type(); h.type();
  h.peerArrived();
  expect(h.calls, "render before flush would discard the user's typing").toEqual(["flush", "render"]);
});

// GATE 2 — IME. A peer arriving mid-composition must not interrupt it; the render lands after
// compositionend, and only after the flush that folds the composed run in.
test("a peer arriving mid-composition defers to compositionend, flush first", () => {
  const h = harness();
  h.startComposing();
  h.type();
  h.peerArrived();
  expect(h.calls, "composition must not be interrupted").toEqual([]);
  h.endComposing();
  expect(h.calls).toEqual(["flush", "render"]);
});

// GATE 4 — the starvation bound, asserted by COUNT not time. Under continuous typing, peer ink
// must render within one expedited-flush boundary, not "whenever the typist rests".
test("continuous typing cannot starve peer ink beyond one boundary", () => {
  const h = harness();
  for (let i = 0; i < 50; i++) {
    h.type();
    if (i === 10) h.peerArrived();
  }
  const firstRender = h.calls.indexOf("render");
  expect(firstRender, "peer ink never rendered under continuous typing").toBeGreaterThanOrEqual(0);
  expect(h.calls.slice(0, firstRender + 1).filter((c) => c === "flush").length,
    "peer ink must render within ONE expedited flush").toBe(1);
});

// A clean arrival needs no flush — batching is only paid under actual concurrency.
test("a peer arriving with nothing pending renders without forcing a flush", () => {
  const h = harness();
  h.peerArrived();
  expect(h.calls).toEqual(["render"]);
});
```

- [ ] **Step 2: Run the gates to verify they fail**

Run: `cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing; CI=true pnpm -w exec vitest run packages/view-dom/src/mount.observeids.test.ts tools/newsprint/web/boundary-render.test.ts`
Expected: FAIL — `handle.observeIds is not a function`, and `./boundary-render.ts` does not resolve.

- [ ] **Step 3: Implement `observeIds`**

In `packages/view-dom/src/mount.ts`, `applyExternal` already advances the clock via the loop's `idsInOp` walk. Split that half out and expose it. Add to the `MountHandle` interface:

```ts
  // ADR 023 amendment, refinement 1: advance the id clock past every id these transactions
  // carry, WITHOUT applying, rendering, or notifying. Rendering may be deferred to a
  // flush-safe boundary; clock correctness may not be deferred with it.
  observeIds(txn: Transaction | readonly Transaction[]): void;
```

Implement it beside `setDoc`, reusing the same id-walk `applyExternal` uses (do not duplicate the walk — extract it if it is currently inline). Add the matching passthrough and interface line in `packages/editor/src/editor.ts`.

- [ ] **Step 4: Implement the boundary rule**

Create `tools/newsprint/web/boundary-render.ts`:

```ts
// ADR 023 amendment, refinement 2. The boundary rule, extracted so it is testable: main.ts
// cannot be imported by a test (fetch/EventSource/location.search run at module top level),
// and this decision is too load-bearing to live only where no test can reach it.
//
// The rule: a peer transaction has already been folded into the Store by the caller. What
// this decides is WHEN the screen may show it. Rendering is only safe once pending local
// keystrokes have been folded in too — otherwise the render overwrites the user's typing with
// a Store that does not contain it yet. So: flush first when dirty, then render. While
// composing, both wait for compositionend, which is always a boundary.
export interface PeerRenderBoundaryOptions {
  readonly pendingLocalEdits: () => number;
  readonly composing: () => boolean;
  readonly flush: () => void;
  readonly render: () => void;
}

export interface PeerRenderBoundary {
  // A peer transaction has landed in the Store. Render it now if that is safe, otherwise
  // remember that a render is owed and take the next boundary.
  peerArrived(): void;
  // compositionend — always a boundary. Drains an owed render.
  compositionEnded(): void;
  // Test hook: is a peer render currently owed?
  pending(): boolean;
}

export const createPeerRenderBoundary = (opts: PeerRenderBoundaryOptions): PeerRenderBoundary => {
  let owed = false;

  const drain = (): void => {
    if (!owed) return;
    // Expedite: fold the user's pending keystrokes in FIRST, so the Store we are about to
    // render already contains them. This is what makes data loss unconstructible rather than
    // merely unlikely.
    if (opts.pendingLocalEdits() > 0) opts.flush();
    owed = false;
    opts.render();
  };

  return {
    peerArrived: () => { owed = true; if (!opts.composing()) drain(); },
    compositionEnded: () => drain(),
    pending: () => owed,
  };
};
```

- [ ] **Step 5: Wire it in `main.ts`**

In `refresh()`, split arrival from render. The Store and the clock learn immediately and unconditionally; the screen waits for the boundary:

```ts
    // ADR 023 amendment: ARRIVAL is unconditional -- the Store folds the peer's work and the
    // editor's allocator observes its ids right now, whatever the editor is doing. Only the
    // RENDER waits for a flush-safe boundary (peerArrived below), because rendering a Store
    // that does not yet hold the user's unflushed keystrokes would discard them.
    client.integrate(fresh);
    const arriving = fresh.map((f) => txnOf(txnFromJson(f.json)));
    editor.observeIds(arriving);
    for (const agent of agentsFromFiles(fresh)) seatsInRecord.add(agent);
    recomputeMentionSeats();
    peerBoundary.peerArrived();
```

Create the boundary alongside the scheduler in `load()`:

```ts
  const peerBoundary = createPeerRenderBoundary({
    pendingLocalEdits: () => scheduler.pending(),
    composing: () => composing,
    flush: () => scheduler.flush(),
    render: () => { editor!.setDoc(client!.doc); },
  });
```

and drain it at composition end, next to the existing `setComposing(false)` call:

```ts
  $("editor").addEventListener("compositionend", () => {
    composing = false;
    scheduler.setComposing(false);   // flushes the composed run
    peerBoundary.compositionEnded(); // then any peer render owed while composing
  });
```

Delete the old `fresh.sort(compareOrder); for (const f of fresh) editor.applyExternal(...)` loop. Keep the `compareOrder` helper — `seedAttentionFromRecord` still uses it.

- [ ] **Step 6: Close the write door's channel**

`tools/newsprint/web/writes.ts` currently calls `editor.applyExternal(txn)` for Client-minted transactions, partly to advance the editor's allocator. The write door already flushes the scheduler first, so the Store is current there and an immediate render is safe. Replace that call with:

```ts
  editor.observeIds(txn);
  editor.setDoc(client.doc);
```

- [ ] **Step 7: Run everything**

Run: `CI=true pnpm -w exec vitest run packages/view-dom packages/editor packages/editor-core tools/newsprint/web`
Expected: PASS, including all four new gates.

Run: `CI=true pnpm -w typecheck` — clean. Run `pnpm --dir tools/newsprint build` — bundle builds.

- [ ] **Step 8: Prove gates 1, 2 and 4 discriminate**

Temporarily change `drain()` in `boundary-render.ts` to render WITHOUT the flush (delete the `if (opts.pendingLocalEdits() > 0) opts.flush();` line) — this is the original Task 8 shape. Confirm gates 1 and 2 go red. Then temporarily make `peerArrived` a no-op when dirty (pure "render only when clean", no expedite) and confirm gate 4 goes red. Revert both; confirm `git diff` is clean and all gates pass. Record the failure output in the report.

- [ ] **Step 9: Commit**

```bash
git add -A
git commit -m "newsprint: render the Store at flush-safe boundaries

The editor stops folding peer transactions. But rendering client.doc on arrival
would have discarded un-posted keystrokes -- local edits reach the Client only
through the idle-batching commit scheduler, which never flushes while composing.

So arrival and render are split. The Store folds the peer's work and the
editor's allocator observes its ids immediately and unconditionally (observeIds
-- clock correctness never waits for paint, and this also closes the channel
writes.ts used applyExternal for). Only the render waits for a flush-safe
boundary, and a peer arriving while dirty expedites that boundary: flush first,
then render, so setDoc is only ever handed a Store that already contains the
user's pending keystrokes. Composition end is always a boundary.

Four red-first gates: the data-loss case, the IME case, allocator continuity,
and the starvation bound asserted by count rather than time. ADR 023 amended."
```

---

### Task 9: Re-purpose the pins, and correct the stale invariants

**Re-specced after this task reported BLOCKED.** The original said to DELETE two characterization tests because the divergence they describe would be unconstructible. It isn't — not everywhere. Task 8 migrated `tools/newsprint` only; `tools/homepage/web/main.ts`, `tools/homepage/web/region-editors.ts` and `tools/collab-proto/web/seam-demo.ts` still fold peer transactions in arrival order through `MountHandle.applyExternal`. The tests still pass, unmodified, because they are still telling the truth about those surfaces.

ADR 023 has been rescoped accordingly. **Both tests are KEPT.** Their job changes: they stop being characterization of a defect and become pins on a named debt with a named expiry — homepage retires at Revision 4, and the day someone migrates it these pins go red, which is the intended tripwire rather than a regression.

**Files:**
- Modify: `packages/view-dom/src/mount.sibling-order.test.ts` (re-purpose its header and test names)
- Modify: `tools/collab-proto/test/sibling-order-live.test.ts` (same)
- Modify: `packages/editor-core/src/store.ts` (the `docMemo` invariant comment)
- Modify: `packages/model/src/rebase.ts` (what `rebase` is actually for)

- [ ] **Step 1: Confirm the pins still hold, and record why**

Run both files and confirm they pass:

```
cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing; CI=true pnpm -w exec vitest run packages/view-dom/src/mount.sibling-order.test.ts
cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing/tools/collab-proto; node --import tsx --test test/sibling-order-live.test.ts
```

Both must PASS. If either fails, something migrated `MountHandle.applyExternal` out from under this plan — stop and report BLOCKED rather than editing.

- [ ] **Step 2: Re-purpose both files' framing**

Do NOT change a single assertion or any test logic. Change only the header comment and the test names, so the files describe what they now guard. Every existing assertion stays exactly as it is — the behaviour is unchanged, only its meaning in the codebase has.

In `packages/view-dom/src/mount.sibling-order.test.ts`, replace the header comment with:

```ts
// @vitest-environment jsdom
// A PIN ON A NAMED DEBT, not a defect report (ADR 023, Consequences — Scope).
//
// `MountHandle.applyExternal` folds peer transactions in ARRIVAL order, so two replicas holding
// the same transactions can materialize differently at a coincident anchor. newsprint no longer
// reaches this path — it derives from the Store (ADR 023). Three surfaces still do:
// tools/homepage/web/main.ts, tools/homepage/web/region-editors.ts, and
// tools/collab-proto/web/seam-demo.ts.
//
// So this file guards the residue. It is expected to PASS for as long as those surfaces exist.
// EXPECTED RESOLUTION: homepage retires at Revision 4. When someone migrates or removes these
// callers, this file goes red — that is the tripwire firing correctly, and the right response is
// to DELETE this file, never to adjust an assertion to keep it green.
```

Rename its two tests so the names carry the same meaning:
- `"sibling order at the real editor: two seats typing at the same offset leave the two screens showing different text"` → `"unmigrated surfaces: applyExternal's arrival-order fold still leaves two screens showing different text"`
- `"sibling order is anchor-local: concurrent inserts at DIFFERENT offsets are order-free"` → keep as-is; it is a control row and its meaning has not changed.

In `tools/collab-proto/test/sibling-order-live.test.ts`, replace its header comment with the same framing in its own terms — it drives the wire level (Store leg converging, editor leg diverging, screen-vs-reload drift) rather than two mounts. State plainly that row 1 (the Store leg) is what newsprint now uses, and rows 2 and 3 are what the unmigrated surfaces still do. Name the same expiry.

- [ ] **Step 3: Correct the `docMemo` invariant comment**

`packages/editor-core/src/store.ts`'s `docMemo` comment has been rewritten during Tasks 2 and 3, so read what is there NOW rather than assuming. The requirement is that it must no longer forbid the keypress-path read this design depends on — the old text said this replay "belongs on cold paths only", which was written when the mount kept a doc of its own. It must now say that the live editor reads it on every keystroke and peer transaction, that this is sound only because of the suffix fast path (in-order arrival costs one apply; out-of-order replays from the nearest checkpoint), and it must point at `packages/fuzz/src/store-scaling.test.ts` as the gate.

Reminder: `packages/editor-core` source text (comments included) is grepped by `txn-loop.purity.test.ts` for whole-word `document`, `window`, `HTMLElement`, `Node`, `Selection`, `Range`, `Element`, `getSelection`. Avoid all of them.

- [ ] **Step 4: Record what `rebase` is for, at its definition**

At the top of `packages/model/src/rebase.ts`, above `export const rebase`, add a comment recording that this IS a sibling-order rule (pinned by `packages/fuzz/src/regressions/001-coincident-insert-tiebreak.test.ts`, where two agents inserting at the same anchor converge under it), but that its only production caller is `reconcileOverLive` in `packages/model/src/history.ts`, whose own comment records that the branch never fires today — it is pre-built machinery for the deferred *selective* (non-contiguous) undo case. So this is the selective-undo reconciler, not the live path's ordering rule.

Read both `rebase.ts` and `history.ts`'s `reconcileOverLive` first so what you write is accurate rather than a paraphrase of this brief. `packages/model` is NOT scanned by the purity gate.

- [ ] **Step 5: Full verification**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing; CI=true pnpm -w exec vitest run
cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing/tools/collab-proto; node --import tsx --test test/*.test.ts
cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing/tools/butler; node --import tsx --test test/*.test.ts
cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing; CI=true pnpm -w typecheck
cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing; pnpm --dir tools/newsprint build
```

All green. Test COUNTS must be unchanged from before this task — you renamed tests, you did not remove or add any.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "Re-purpose the sibling-order pins; correct two stale invariants

The divergence is not unconstructible everywhere -- only on surfaces that derive
from the Store, which today is newsprint alone. homepage and seam-demo still
fold peers in arrival order, so these two files still tell the truth and are
kept, re-framed as pins on a named debt expiring when homepage retires at
Revision 4. If they ever go red, the debt was paid: delete them, never adjust
an assertion to keep them green.

Also corrects the Store's docMemo comment, which forbade exactly the keypress-
path read this design requires (it was written when the mount kept its own
doc), and records at rebase's definition that it is the selective-undo
reconciler rather than the live path's ordering rule."
```

---

### Task 10: Make `typecheck` able to see the directory this branch migrated

This branch reported "typecheck clean" at the end of every task. For `tools/newsprint` — the directory it actually migrated — that claim carried no information: the root `tsconfig.json`'s project references cover `packages/*` only, so the typechecker never looked. A real type error there reached an implementer as a runtime `TypeError` under vitest instead of a compile failure.

Bounded deliberately: fix `tools/newsprint` and nothing else. Every other `tools/*` directory is equally unseen; that goes to the roadmap groom as its own row and must NOT be chased here.

**Files:**
- Modify: root `tsconfig.json`
- Modify: whichever `tools/newsprint/web/*.test.ts` files carry the four pre-existing errors

- [ ] **Step 1: See the errors**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing; npx tsc -p tools/newsprint/tsconfig.json --noEmit
```

Expected: four errors, in `attention-panel.test.ts`, `composer.test.ts`, `input-rules-wiring.test.ts`, and `ui.test.ts`. Record the verbatim output in your report — it is the evidence for what was invisible.

- [ ] **Step 2: Add the reference**

Add `tools/newsprint` to the root `tsconfig.json`'s `references` array, following the exact shape the existing `packages/*` entries use.

- [ ] **Step 3: Confirm the hole is closed, red-first**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing; CI=true pnpm -w typecheck
```

Expected: it now FAILS, reporting those four errors. That failure is the proof the reference works — before this step the same command was silent about them.

- [ ] **Step 4: Fix the four errors**

Fix them properly. Do not suppress with `@ts-expect-error`, `any`, or by loosening the tsconfig — the point of this task is that these were real and unseen. If any one of them is not a genuine error but a config artifact, say so explicitly in your report rather than papering over it.

- [ ] **Step 5: Verify**

```
cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing; CI=true pnpm -w typecheck
cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing; CI=true pnpm -w exec vitest run
cd /Users/juliankrispel/projects/zettel/.worktrees/live-co-typing; pnpm --dir tools/newsprint build
```

All green, and typecheck now genuinely covers `tools/newsprint`.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "typecheck: actually look at tools/newsprint

The root tsconfig referenced packages/* only, so every 'typecheck clean' claim
this branch made was silent about the exact directory it migrated -- a real type
error surfaced as a runtime TypeError under vitest instead. Adds the reference
and fixes the four pre-existing errors it exposed.

Scoped deliberately to the directory this branch touched; every other tools/*
is equally unseen and goes to the roadmap as its own row. See docs/war-stories.md,
'typecheck clean was indistinguishable from typecheck never ran'."
```

---

## Self-Review

**Spec coverage.** Architecture (Store as sole materializer) → Tasks 7-8. Suffix replay, both arrival shapes → Tasks 1-3, gated by 6. Editor-as-view including the inherited caret clause → Task 7. Local edits routed through the Store → already the case via `Client.commit`; the fast path in Task 2 is what makes reading the result per keystroke affordable, and Task 6's first assertion pins it. Gate 1 order-free differential → Task 5. Gate 2 call counts → Tasks 2, 3, 6. Gate 4 deletions → Task 9. Concurrency fixture, named and extensible → Task 4. `rebase` comment → Task 9. Forbidden-pattern doctrine → Global Constraints.

**Not covered here, by design:** the roadmap record correction (Julian owns it; wording is in the spec), the revert-got-cheaper note (record grooming), and contiguity gate re-runs (Task 9 Step 5 runs the full suite, which includes them; if a dedicated contiguity harness is added later it inherits `concurrency-fixture`).

**Type consistency.** `Arrival`/`OrderKey` in Task 4 match `ExternalEntry`'s shape (`{ txn, order: { seq, agent, counter }, consumed }`) used in Tasks 1-3 and 6. `debugApplyCount()` is defined in Task 1 and used in 2, 3, 6. `setDoc(doc: Doc): void` is defined in Task 7 and consumed in Task 8 with the same signature.
