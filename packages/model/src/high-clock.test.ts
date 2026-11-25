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
  test("an unregistered island type contributes nothing from props but its slots are walked", () => {
    const inner = island(pid("i", 2), "hc-inner", { stamp: withClock(pid("a", 5), 6) }, {});
    const outer = island(pid("i", 3), "hc-unregistered", { stamp: withClock(pid("a", 6), 99) }, { s: doc(inner) });
    expect(highClock(doc(outer))).toBe(6);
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
});
