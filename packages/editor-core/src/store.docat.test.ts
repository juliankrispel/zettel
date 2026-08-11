import { test, expect } from "vitest";
import {
  doc, marker, text, island, pid, tx, spliceAt, materialize,
  type Doc, type IslandChange,
} from "@zettel/model";
import { createStore, type ExternalEntry, type OrderKey } from "./store.js";

const seed = (): Doc => doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "A"));

// One peer insert of a single character at offset 0, built against `base` -- the same shape
// store.test.ts's own `ext` helper uses. Each entry adds exactly one character, so the document
// after k entries is 1 + k characters long, whatever order the concurrent inserts interleave in.
const ext = (base: Doc, agent: string, key: OrderKey): ExternalEntry => ({
  txn: tx({ origin: "insert", agent }, spliceAt(base, 0, 0, [text(pid(agent, key.counter), "x")])),
  order: key,
  consumed: key.counter,
});

const storeOf = (n: number) => {
  const base = seed();
  const store = createStore(base, { agent: "local" });
  store.applyExternal(Array.from({ length: n }, (_, i) => ext(base, "peer", { seq: i + 1, agent: "peer", counter: i + 1 })));
  return store;
};

const len = (d: Doc): number => materialize(d).length;

// NOTE: `materialize` renders a marker run as one placeholder character (doc.ts:26), so
// `seed()` (one marker + the text "A") materializes to length 2, not 1 -- the brief's literal
// assumed markers materialize to nothing. Deriving the expected length from `seed()` itself
// keeps the assertion honest without hardcoding a count that depends on materialize's internals.
const seedLen = len(seed());

test("docAt(0) is the base document", () => {
  expect(len(storeOf(5).docAt(0))).toBe(seedLen);  // just the seed's marker + "A"
});

test("docAt(log length) equals the live doc", () => {
  const store = storeOf(5);
  expect(materialize(store.docAt(5))).toBe(materialize(store.getDoc()));
});

test("docAt(k) is the doc after exactly k entries", () => {
  expect(len(storeOf(5).docAt(3))).toBe(seedLen + 3);
});

test("docAt clamps out-of-range counts instead of throwing", () => {
  const store = storeOf(5);
  expect(materialize(store.docAt(-1))).toBe(materialize(store.docAt(0)));
  expect(materialize(store.docAt(99))).toBe(materialize(store.docAt(5)));
});

test("docAt does not disturb the live memo: getDoc costs nothing extra afterwards", () => {
  const store = storeOf(5);
  store.getDoc();                       // derive, so the memo is warm
  const before = store.debugApplyCount();
  store.docAt(2);
  store.getDoc();                       // must still be memoized
  expect(store.debugApplyCount()).toBe(before);
});

test("docAt does not spend the keypress apply budget", () => {
  const store = storeOf(5);
  store.getDoc();
  const before = store.debugApplyCount();
  store.docAt(0); store.docAt(3); store.docAt(5);
  expect(store.debugApplyCount()).toBe(before);
  expect(store.debugScrubApplyCount()).toBeGreaterThan(0);
});

test("docAt resumes from a checkpoint rather than from base", () => {
  // 200 entries => checkpoints at 64, 128, 192 (CHECKPOINT_STRIDE = 64).
  const store = storeOf(200);
  store.getDoc();                       // populate the ladder
  const before = store.debugScrubApplyCount();
  store.docAt(200);
  // From the checkpoint at 192, not from base: 8 applies, not 200.
  expect(store.debugScrubApplyCount() - before).toBe(8);
  // And AGAIN, at the same count: still 8. A `docAt` that pushed a checkpoint of its own would
  // not change this number (192 is already the resume point), which is exactly why the real
  // checkpoint-purity gate is the next test, on a store whose ladder is EMPTY.
  const between = store.debugScrubApplyCount();
  store.docAt(200);
  expect(store.debugScrubApplyCount() - between).toBe(8);
});

// ── THE PURITY CLAIM, BOTH HALVES ───────────────────────────────────────────────────────────
//
// `docAt`'s docstring claims it "writes NOTHING -- not `docMemo`, not `memoCount`, not `hints`,
// not `checkpoints`". The two tests above pin the docMemo/memoCount half (the live apply budget is
// untouched) and the counter split. The `hints`/`checkpoints` half was pinned by NOTHING: the final
// whole-branch review PROVED it by adding both writes inside `docAt`'s replay loop -- a
// `hints.push(recordHint(...))` with the HINT_CHAIN_LIMIT drop, and a `checkpoints.push(...)` at the
// stride -- and the FULL SUITE stayed green (256 files / 1955 tests). These two close that.

test("docAt writes no checkpoints: an un-derived store pays the same price every time", () => {
  // NEVER derived, so the ladder is EMPTY and `docAt` walks from base -- the O(count) cost class
  // the docstring states rather than hides. If `docAt` pushed a checkpoint at the stride, the
  // SECOND identical call would resume from the one at 192 and cost 8 instead of 200. Equal
  // prices are what makes "writes no checkpoints" observable; a store whose ladder is already
  // populated by `getDoc` cannot see the difference, because the resume point is the same either way.
  const store = storeOf(200);
  const a = store.debugScrubApplyCount();
  store.docAt(200);
  const first = store.debugScrubApplyCount() - a;
  const b = store.debugScrubApplyCount();
  store.docAt(200);
  const second = store.debugScrubApplyCount() - b;
  expect(first).toBe(200);
  expect(second).toBe(200);
});

test("docAt writes no hint links, and cannot drop the chain a reader is owed", () => {
  // 60 < HINT_CHAIN_LIMIT (64), so the LIVE derivation's own chain survives intact and is
  // observable. Three scrubs across it would contribute 20 + 40 + 60 = 120 more links if `docAt`
  // recorded hints -- past the limit, so the chain would be DROPPED and `takeHints` would answer
  // `undefined`. Both failure directions (a longer chain, or no chain at all) are covered here.
  const store = storeOf(60);
  store.getDoc();
  store.docAt(20); store.docAt(40); store.docAt(60);
  const chain = store.takeHints();
  expect(chain).toBeDefined();
  expect(chain?.length).toBe(60);   // the 60 LIVE applies, and not one more
});

// A path-scoped op targeting an UNREGISTERED island type -- the fixture `store.skips.test.ts`
// uses to prove the Store's replay reports skips at all (ADR 021). A plain-text splice (the
// `ext()` fixture above) never touches ops.ts's skip conditions (ops.ts:52,68,71: island-absent
// or unregistered-island-type), so it could never distinguish "docAt forwards onSkip" from
// "docAt doesn't" -- both read as zero skips either way. This fixture actually trips the
// unregistered-island-type branch, so the two behaviours diverge and the test can tell them apart.
const UNREGISTERED = "no-such-island-type/v1";

const islandBase = (): Doc => doc(
  marker(pid("julian", 0), "paragraph"),
  text(pid("julian", 1), "hello"),
  island(pid("julian", 2), UNREGISTERED),
);

const islandOp: IslandChange =
  { op: "island", islandId: pid("julian", 2), change: { kind: "setResolved", value: true } };

test("a scrub reports no skips, because the live derivation already did", () => {
  const seen: unknown[] = [];
  const store = createStore(islandBase(), { agent: "obs", onSkip: (s) => seen.push(s) });
  store.applyExternal([{
    txn: tx({ origin: "user", agent: "julian" }, islandOp),
    order: { seq: 1, agent: "julian", counter: 10 },
    consumed: 10,
  }]);
  store.getDoc();
  // Half 1: the fixture actually provokes a skip on the LIVE path -- otherwise "docAt adds none"
  // would be true vacuously, in the other direction, the same failure mode being fixed here.
  expect(seen.length).toBeGreaterThan(0);
  const after = seen.length;
  // Half 2: replaying the SAME range through docAt must add nothing -- the live derivation
  // already reported this skip once; docAt must not report it again.
  store.docAt(1); store.docAt(1);
  expect(seen.length).toBe(after);
});

// Final whole-branch review, Minor-A: this test USED to build its fixture with `storeOf(3)`, which
// hands `applyExternal` seqs 1, 2, 3 ALREADY ASCENDING -- arrival order and canonical order
// coincide, so the assertion held whether or not the Store sorted anything at all. A test that
// cannot fail is not a gate. The seqs are handed over DESCENDING here, so `[1, 2, 3]` comes back
// only if the log is genuinely canonically ordered.
test("logKeys returns one key per log entry, in canonical order -- not arrival order", () => {
  const base = seed();
  const store = createStore(base, { agent: "local" });
  store.applyExternal([3, 2, 1].map((n) => ext(base, "peer", { seq: n, agent: "peer", counter: n })));
  const keys = store.logKeys();
  expect(keys.length).toBe(3);
  expect(keys.map((k) => k.seq)).toEqual([1, 2, 3]);
});

test("logTxnAt returns the transaction at an index, and null outside the log", () => {
  const store = storeOf(3);
  expect(store.logTxnAt(0)).not.toBeNull();
  expect(store.logTxnAt(3)).toBeNull();
  expect(store.logTxnAt(-1)).toBeNull();
});
