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
