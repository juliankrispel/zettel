import { describe, expect, test } from "vitest";
import {
  apply, deserialize, doc, highClock, island, marker, pid, propsIds, serialize, text, tx, withClock,
  type Doc, type Transaction,
} from "./index.js";
import { addMark } from "@zettel/test-islands/bound";

const mkBase = (): Doc => doc(text(pid("t", 0), "abcdef"));
// A copy no one has read: highClock on it can only walk.
const cold = (d: Doc): Doc => deserialize(serialize(d));
const del = (peer: string, counter: number, clock: number, from: number, to: number): Transaction => {
  const base = mkBase();
  const ids = [];
  for (let o = from; o < to; o++) ids.push(base.store.positionIdAt(o));
  return { meta: { origin: "t", peer, clock }, ops: [{ op: "splice", deleteIds: ids, livenessId: pid(peer, counter) }] };
};

// A text run carrying a liveness stamp at `clock`: the one stamp an island's slot can hold
// without a transaction to stamp it.
const stamped = (peer: string, counter: number, clock: number) =>
  ({ ...text(pid(peer, counter), "z"), livenessId: withClock(pid(peer, counter + 1), clock) });

describe("highClock", () => {
  test("a clockless document is zero", () => {
    expect(highClock(mkBase())).toBe(0);
  });
  test("it sees a liveness stamp", () => {
    expect(highClock(cold(apply(mkBase(), del("a", 1, 4, 1, 4))))).toBe(4);
  });
  test("it sees a mark stamp", () => {
    const base = mkBase();
    const t = tx({ origin: "t", peer: "a", clock: 7 }, addMark(base, 1, 4, "bold", pid("a", 1), true));
    expect(highClock(cold(apply(base, t)))).toBe(7);
  });
  test("it sees a stamp in a slot of an island inside a slot of an island", () => {
    const inner = island(pid("i", 2), "hc-inner", {}, { body: doc(marker(pid("i", 0), "paragraph"), stamped("a", 5, 9)) });
    const slotDoc: Doc = doc(marker(pid("i", 1), "paragraph"), inner);
    const outer = island(pid("i", 3), "hc-outer", {}, { caption: slotDoc });
    const d: Doc = doc(marker(pid("p", 0), "paragraph"), outer);
    expect(highClock(d)).toBe(9);
    expect(highClock(doc(marker(pid("p", 0), "paragraph")))).toBe(0);
  });
  test("an island whose props are malformed reads as clock zero and inserting it does not throw", () => {
    const bad = island(pid("i", 6), "hc-malformed", { proposal: {} }, {});
    const d0: Doc = doc(marker(pid("p", 0), "paragraph"));
    expect(highClock(d0)).toBe(0);
    const ins: Transaction = {
      meta: { origin: "peer", peer: "peer", clock: 2 },
      ops: [{ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [bad] } }],
    };
    expect(() => apply(d0, ins)).not.toThrow();
    expect(highClock(cold(apply(d0, ins)))).toBe(0);
  });
  test("it survives a serialize round-trip", () => {
    expect(highClock(cold(apply(mkBase(), del("a", 1, 4, 1, 4))))).toBe(4);
  });
  // A pure insert stamps no liveness, so a walk of the result would read 0 while the carried
  // value is the transaction's clock: only a carry (no walk) can answer 5.
  const insertAt = (peer: string, counter: number, clock: number): Transaction => ({
    meta: { origin: "t", peer, clock },
    ops: [{ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [text(pid(peer, counter), "x")] } }],
  });
  test("apply carries it forward without walking", () => {
    const d0: Doc = doc(text(pid("t", 0), "abcdef"));
    expect(highClock(d0)).toBe(0);
    const d1 = apply(d0, insertAt("a", 1, 5));
    expect(highClock(d1)).toBe(5);
    // a lower clock never lowers the value
    expect(highClock(apply(d1, insertAt("a", 2, 2)))).toBe(5);
  });
  test("apply folds in stamps carried by inserted content, as a fresh walk would", () => {
    const d0: Doc = doc(text(pid("t", 0), "abcdef"));
    expect(highClock(d0)).toBe(0);
    const inner = island(pid("i", 2), "hc-inner", {}, { body: doc(marker(pid("i", 0), "paragraph"), stamped("a", 5, 9)) });
    const outer = island(pid("i", 3), "hc-outer", {}, { s: doc(marker(pid("i", 1), "paragraph"), inner) });
    const ins: Transaction = {
      meta: { origin: "t", peer: "a", clock: 2 },
      ops: [{ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [outer] } }],
    };
    const d1 = apply(d0, ins);
    expect(highClock(d1)).toBe(9);
    expect(highClock(d1)).toBe(highClock(cold(d1)));
    const d2 = apply(d0, { meta: { origin: "t", peer: "a", clock: 2 }, ops: [{ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [stamped("a", 7, 11)] } }] });
    expect(highClock(d2)).toBe(11);
  });
  test("apply does not memoize when the input value is unknown", () => {
    const d0: Doc = doc(text(pid("t", 0), "abcdef"));
    const d1 = apply(d0, insertAt("a", 1, 5));
    // d0 was never read, so nothing was carried: the next read walks and finds no stamp
    expect(highClock(d1)).toBe(0);
  });
  test("an apply that changes nothing keeps the memo intact", () => {
    const d0 = apply(mkBase(), del("a", 1, 3, 0, 1));
    expect(highClock(d0)).toBe(3);
    expect(apply(d0, { meta: { origin: "t", peer: "a", clock: 50 }, ops: [] })).toBe(d0);
    expect(highClock(d0)).toBe(3);
  });
  // Props arrive from peers, so their depth is theirs to choose: a recursive scan overflowed the
  // stack at about 8000 levels, and the txn loop runs `propsIds` over inserted content. Built
  // iteratively, and never serialized (serialize is recursive and out of this scan's scope).
  test("props nested 50,000 deep are scanned for ids without overflowing the stack", () => {
    let deep: unknown = { by: pid("z", 21) };
    for (let i = 0; i < 25_000; i++) deep = { a: deep };
    for (let i = 0; i < 25_000; i++) deep = [deep];
    let ids: unknown;
    expect(() => { ids = propsIds({ deep }); }).not.toThrow();
    expect(ids).toEqual([pid("z", 21)]);
  });
});
