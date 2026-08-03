import { expect, test } from "vitest";
import { apply, doc, marker, serialize, text, pid, tx, spliceAt, positionCount, type Doc, type Transaction } from "@zettel/model";
import { createStore, type OrderKey } from "./store.js";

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

// CORRECTNESS gate for the checkpoint-rewind branch (invalidateFrom's checkpoint pop + resume),
// not just cost. `compareOrder` mirrors store.ts's private comparator EXACTLY (seq, then agent,
// then counter) -- the oracle below sorts the FULL entry set by this key and reduces `apply` from
// `base`, i.e. the naive full replay the checkpoint path exists to shortcut. If the checkpoint
// path ever resumes from the wrong snapshot, or `docMemo`/`memoCount` fall out of sync with the
// surviving checkpoint, this diverges from the oracle even though the apply COUNT might still
// look fine (a wrong-but-cheap replay is exactly what a cost-only gate cannot see).
const compareOrder = (a: OrderKey, b: OrderKey): number =>
  a.seq !== b.seq ? a.seq - b.seq
    : a.agent < b.agent ? -1 : a.agent > b.agent ? 1
      : a.counter - b.counter;

test("checkpoint rewinds replay to a byte-identical doc, across insertion indices spanning every stride boundary", () => {
  interface Entry { readonly txn: Transaction; readonly order: OrderKey }

  // 200 in-order "b" entries, each independently anchored against `base` (not the evolving doc,
  // so the fixture needs no read-modify-write chain) -- enough to cross CHECKPOINT_STRIDE (64)
  // THREE times, landing checkpoints at counts 64, 128, 192. Seq is one-per-unit (10..209) so a
  // straggler's seq alone -- no agent tiebreak -- determines its exact sorted position.
  const bEntries: Entry[] = Array.from({ length: 200 }, (_, i) => ({
    txn: insertAt("b", i, base, 1, "x"),
    order: { seq: i + 10, agent: "b", counter: i },
  }));

  // Straggler insertion indices spanning all three stride boundaries (63/64/65, 127/128/129,
  // 191/192/193 -- the brief's own examples plus the third boundary) and two edges (0, 200), so
  // this is a genuine RANGE, not just the two boundaries named in the brief.
  const targets = [0, 63, 64, 65, 100, 127, 128, 129, 191, 192, 193, 200];

  for (const k of targets) {
    const store = createStore(base, { agent: "a" });
    store.applyExternal(bEntries.map((e) => ({ txn: e.txn, order: e.order, consumed: e.order.counter })));
    store.getDoc(); // force full derivation so checkpoints at 64/128/192 actually exist

    // seq strictly between the seqs that will sort immediately before/after index k in the
    // 200-entry log (entries occupy seq 10..209, one per unit) places the straggler at EXACTLY
    // sorted position k, deterministically -- no reliance on the agent tiebreak or on arrival order.
    const seq = k === 0 ? 5 : k === 200 ? 210 : k + 9.5;
    const straggler: Entry = { txn: insertAt("c", 0, base, 1, "S"), order: { seq, agent: "c", counter: 0 } };
    store.applyExternal([{ txn: straggler.txn, order: straggler.order, consumed: 0 }]);

    const got = store.getDoc();

    const all = [...bEntries, straggler].sort((a, b) => compareOrder(a.order, b.order));
    let want = base;
    for (const e of all) want = apply(want, e.txn);

    expect(
      serialize(got),
      `insertion index ${k}: checkpoint-rewind replay diverged from the full oracle replay`,
    ).toEqual(serialize(want));
  }
});
