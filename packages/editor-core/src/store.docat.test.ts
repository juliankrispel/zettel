import { test, expect } from "vitest";
import {
  doc, marker, text, pid, tx, spliceAt, materialize,
  type Doc,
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
});

test("a scrub reports no skips, because the live derivation already did", () => {
  const seen: unknown[] = [];
  const base = seed();
  const store = createStore(base, { agent: "local", onSkip: (s) => seen.push(s) });
  store.applyExternal(Array.from({ length: 3 }, (_, i) => ext(base, "peer", { seq: i + 1, agent: "peer", counter: i + 1 })));
  store.getDoc();
  const after = seen.length;
  store.docAt(1); store.docAt(2);
  expect(seen.length).toBe(after);
});
