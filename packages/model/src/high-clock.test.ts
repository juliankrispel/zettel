import { describe, expect, test } from "vitest";
import {
  addMark, apply, defineIslandModel, deserialize, doc, highClock, island, marker, pid, serialize, text, tx, withClock,
  type Doc, type Transaction,
} from "./index.js";

const mkBase = (): Doc => doc(text(pid("t", 0), "abcdef"));
// A copy no one has read: highClock on it can only walk.
const cold = (d: Doc): Doc => deserialize(serialize(d));
const del = (agent: string, counter: number, clock: number, from: number, to: number): Transaction => {
  const base = mkBase();
  const ids = [];
  for (let o = from; o < to; o++) ids.push(base.store.positionIdAt(o));
  return { meta: { origin: "t", agent, clock }, ops: [{ op: "splice", deleteIds: ids, livenessId: pid(agent, counter) }] };
};

defineIslandModel("hc-inner", {
  applyChange: (isl) => isl,
  fieldTouches: {},
  idsInProps: (props) => (props["stamp"] === undefined ? [] : [props["stamp"] as ReturnType<typeof pid>]),
});
defineIslandModel("hc-outer", { applyChange: (isl) => isl, fieldTouches: {} });

describe("highClock", () => {
  test("a clockless document is zero", () => {
    expect(highClock(mkBase())).toBe(0);
  });
  test("it sees a liveness stamp", () => {
    expect(highClock(cold(apply(mkBase(), del("a", 1, 4, 1, 4))))).toBe(4);
  });
  test("it sees a mark stamp", () => {
    const base = mkBase();
    const t = tx({ origin: "t", agent: "a", clock: 7 }, addMark(base, 1, 4, "bold", pid("a", 1), true));
    expect(highClock(cold(apply(base, t)))).toBe(7);
  });
  test("it sees a stamp in island props inside a slot inside an island, placed or unplaced", () => {
    const inner = island(pid("i", 2), "hc-inner", { stamp: withClock(pid("a", 5), 9) }, {});
    const slotDoc: Doc = doc(marker(pid("i", 1), "paragraph"), inner);
    const outer = island(pid("i", 3), "hc-outer", {}, { caption: slotDoc });
    const d: Doc = doc(marker(pid("p", 0), "paragraph"), outer);
    expect(highClock(d)).toBe(9);
    expect(highClock(doc(marker(pid("p", 0), "paragraph")))).toBe(0);
    const unplaced: Doc = { ...doc(marker(pid("p", 0), "paragraph")), unplaced: new Map([["u", outer]]) };
    expect(highClock(unplaced)).toBe(9);
  });
  // Changed by design: props are scanned structurally, never through a facet, so an unregistered
  // type's stamped props count (an upper bound), and its slots are still walked.
  test("an unregistered island type's stamped props count and its slots are walked", () => {
    const inner = island(pid("i", 2), "hc-inner", { stamp: withClock(pid("a", 5), 6) }, {});
    const outer = island(pid("i", 3), "hc-unregistered", { stamp: withClock(pid("a", 6), 99) }, { s: doc(inner) });
    expect(highClock(doc(outer))).toBe(99);
    const inSlotOnly = island(pid("i", 3), "hc-unregistered", {}, { s: doc(inner) });
    expect(highClock(doc(inSlotOnly))).toBe(6);
  });
  test("props are scanned through nested objects and arrays without asking any facet", () => {
    const deep = island(pid("i", 4), "hc-unregistered-2", {
      log: [{ by: withClock(pid("a", 1), 3) }, [{ x: { by: withClock(pid("b", 1), 12) } }]],
      plain: "x", n: 4, nothing: null,
    }, {});
    expect(highClock(doc(deep))).toBe(12);
  });
  test("a type registered after the first read does not change the answer", () => {
    const late = island(pid("i", 5), "hc-late", { by: withClock(pid("z", 1), 9) }, {});
    const d: Doc = doc(marker(pid("p", 0), "paragraph"), late);
    expect(highClock(d)).toBe(9);
    defineIslandModel("hc-late", { applyChange: (isl) => isl, fieldTouches: {}, idsInProps: () => [] });
    expect(highClock(cold(d))).toBe(9);
  });
  test("a facet that throws on malformed props is never called", () => {
    defineIslandModel("hc-throws", {
      applyChange: (isl) => isl, fieldTouches: {},
      idsInProps: () => { throw new TypeError("malformed props"); },
    });
    const bad = island(pid("i", 6), "hc-throws", { proposal: {} }, {});
    const d0: Doc = doc(marker(pid("p", 0), "paragraph"));
    expect(highClock(d0)).toBe(0);
    const ins: Transaction = {
      meta: { origin: "peer", agent: "peer", clock: 2 },
      ops: [{ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [bad] } }],
    };
    expect(() => apply(d0, ins)).not.toThrow();
    expect(highClock(cold(apply(d0, ins)))).toBe(0);
  });
  test("a carried value equals a cold walk after inserting an unregistered island with stamped props", () => {
    const d0: Doc = doc(marker(pid("p", 0), "paragraph"));
    expect(highClock(d0)).toBe(0);
    const isl = island(pid("i", 7), "hc-unregistered-3", { by: withClock(pid("z", 1), 14) }, {});
    const d1 = apply(d0, { meta: { origin: "t", agent: "a", clock: 1 }, ops: [{ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [isl] } }] });
    expect(highClock(d1)).toBe(14);
    expect(highClock(cold(d1))).toBe(14);
  });
  test("it survives a serialize round-trip", () => {
    expect(highClock(cold(apply(mkBase(), del("a", 1, 4, 1, 4))))).toBe(4);
  });
  // A pure insert stamps no liveness, so a walk of the result would read 0 while the carried
  // value is the transaction's clock: only a carry (no walk) can answer 5.
  const insertAt = (agent: string, counter: number, clock: number): Transaction => ({
    meta: { origin: "t", agent, clock },
    ops: [{ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [text(pid(agent, counter), "x")] } }],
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
    const inner = island(pid("i", 2), "hc-inner", { stamp: withClock(pid("a", 5), 9) }, {});
    const outer = island(pid("i", 3), "hc-outer", {}, { s: doc(marker(pid("i", 1), "paragraph"), inner) });
    const ins: Transaction = {
      meta: { origin: "t", agent: "a", clock: 2 },
      ops: [{ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [outer] } }],
    };
    const d1 = apply(d0, ins);
    expect(highClock(d1)).toBe(9);
    expect(highClock(d1)).toBe(highClock(cold(d1)));
    const filed = apply(d0, { meta: { origin: "t", agent: "a", clock: 2 }, ops: [{ op: "island-file", island: outer }] });
    expect(highClock(filed)).toBe(9);
    const runStamp = { ...text(pid("a", 7), "z"), livenessId: withClock(pid("a", 8), 11) };
    const d2 = apply(d0, { meta: { origin: "t", agent: "a", clock: 2 }, ops: [{ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [runStamp] } }] });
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
    expect(apply(d0, { meta: { origin: "t", agent: "a", clock: 50 }, ops: [] })).toBe(d0);
    expect(highClock(d0)).toBe(3);
  });
  // Props arrive from peers, so their depth is theirs to choose: a recursive scan overflowed the
  // stack at about 8000 levels, and `apply` runs the same scan over inserted content. Built
  // iteratively, and never serialized (serialize is recursive and out of this scan's scope).
  test("props nested 50,000 deep are scanned without overflowing the stack", () => {
    let deep: unknown = { by: withClock(pid("z", 1), 21) };
    for (let i = 0; i < 25_000; i++) deep = { a: deep };
    for (let i = 0; i < 25_000; i++) deep = [deep];
    const isl = island(pid("i", 9), "hc-deep", { deep }, {});
    expect(highClock(doc(marker(pid("p", 0), "paragraph"), isl))).toBe(21);
    const d0: Doc = doc(marker(pid("p", 0), "paragraph"));
    expect(highClock(d0)).toBe(0); // known, so `apply` carries — and so scans the inserted island
    const ins: Transaction = {
      meta: { origin: "peer", agent: "peer" },
      ops: [{ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [isl] } }],
    };
    let d1: Doc | undefined;
    expect(() => { d1 = apply(d0, ins); }).not.toThrow();
    expect(highClock(d1!)).toBe(21);
  });
});
