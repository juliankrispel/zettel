import { describe, expect, test } from "vitest";
import {
  anchorAt, apply, applyOp, arrayMarkStore, arrayStore, attributesAt, createDoc,
  EMPTY_MARK_STORE, indent, marker, markSlice, markStore, pid, readingOf, retireMark,
  spliceAt, sumTree, text, turnInto, tx, winningMarkAt,
  type Doc, type MarkOp, type MarkStoreFactory, type RunStore,
} from "./index.js";
import { debugMarkTreeVisits, debugResetMarkTreeVisits } from "./testing.js";

const factories: readonly [string, MarkStoreFactory][] = [
  ["markStore", markStore],
  ["arrayMarkStore", arrayMarkStore],
];

const storeBackends: readonly [string, (runs: Parameters<typeof arrayStore>[0]) => RunStore][] = [
  ["arrayStore", arrayStore],
  ["sumTree", sumTree],
];

describe("RunStore.fullOffsetOf", () => {
  test.each(storeBackends)("strictly monotonic across live and tombstoned positions (%s)", (_name, makeStore) => {
    const m0 = pid("a", 0);
    const t0 = pid("a", 1);
    const m1 = pid("a", 10);
    const t1 = pid("a", 11);
    let s = makeStore([marker(m0, "paragraph"), text(t0, "hello"), marker(m1, "paragraph"), text(t1, "world")]);
    // Tombstone "ell" (counters 2, 3, 4) and marker m1 (counter 10)
    s = s.applySplice([pid("a", 2), pid("a", 3), pid("a", 4), m1], [], pid("d", 1), "doc-start", []);
    const allIds = [
      m0, pid("a", 1), pid("a", 2), pid("a", 3), pid("a", 4), pid("a", 5),
      m1, pid("a", 11), pid("a", 12), pid("a", 13), pid("a", 14), pid("a", 15),
    ];
    const full = allIds.map((id) => s.fullOffsetOf(id));
    expect(full).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(s.fullOffsetOf(pid("unknown", 0))).toBeNull();
  });
});

describe.each(factories)("MarkStore contract (%s)", (_name, factory) => {
  const mkDoc = (runs: Parameters<typeof arrayStore>[0], ops: readonly MarkOp[] = []): Doc =>
    createDoc(sumTree(runs), ops, factory);

  test("pure text splices reuse doc.marks by reference in O(1)", () => {
    const M = pid("a", 0);
    const d0 = mkDoc([marker(M, "paragraph"), text(pid("a", 1), "hello")]);
    const d1 = applyOp(d0, spliceAt(d0, 3, 0, [text(pid("b", 10), "XYZ")]));
    expect(d1.marks).toBe(d0.marks);
    const d2 = applyOp(d1, spliceAt(d1, 2, 2, undefined, undefined, undefined, pid("b", 20)));
    expect(d2.marks).toBe(d1.marks);
  });

  test("marker point claims, runner-up promotion, and live child counts stay exact", () => {
    const L = pid("a", 0), I = pid("a", 1), T = pid("a", 2);
    let d = mkDoc([marker(L, "list"), marker(I, "list-item", {}, L), text(T, "item")]);
    expect(readingOf(d).hasChildren(L)).toBe(true);
    expect(readingOf(d).blockInfo(I)?.type).toBe("list-item");

    // Two competing blockType claims: c1 (clock 1) then c2 (clock 2), then retire c2 -> c1 promoted.
    const c1 = turnInto(d, I, "heading", pid("p", 1));
    const c2 = turnInto(d, I, "blockquote", pid("q", 1));
    d = apply(d, tx({ origin: "t", peer: "p", clock: 1 }, c1));
    d = apply(d, tx({ origin: "t", peer: "q", clock: 2 }, c2));
    expect(readingOf(d).blockInfo(I)?.type).toBe("blockquote");
    expect(winningMarkAt(d, 1, "blockType")?.value).toBe("blockquote");

    const c2Op = [...d.marks.ops()].find((m) => m.id.peer === "q")!;
    d = apply(d, tx({ origin: "t", peer: "r", clock: 3 }, retireMark(c2Op, pid("r", 1))));
    expect(readingOf(d).blockInfo(I)?.type).toBe("heading");

    // Move I to root -> L loses its child.
    d = apply(d, tx({ origin: "t", peer: "p", clock: 4 }, indent(d, I, "root", pid("p", 2))));
    expect(readingOf(d).hasChildren(L)).toBe(false);
    expect(readingOf(d).blockInfo(I)?.parent).toBe("root");
  });

  test("order-free retirement suppresses a claim that arrives after its retirement", () => {
    const d0 = mkDoc([marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdef")]);
    const start = anchorAt(d0, 1, "after");
    const end = anchorAt(d0, 5, "before");
    const claim: MarkOp = { id: pid("p", 1), type: "bold", action: "add", start, end, value: true };
    const ret: MarkOp = { id: pid("q", 1), type: "bold", action: "remove", start, end, target: claim.id };

    const claimFirst = apply(apply(d0, tx({ origin: "t", peer: "p" }, { op: "mark", markOp: claim })), tx({ origin: "t", peer: "q" }, { op: "mark", markOp: ret }));
    const retFirst = apply(apply(d0, tx({ origin: "t", peer: "q" }, { op: "mark", markOp: ret })), tx({ origin: "t", peer: "p" }, { op: "mark", markOp: claim }));
    expect(attributesAt(claimFirst, 2)).toEqual({});
    expect(attributesAt(retFirst, 2)).toEqual({});
    expect(winningMarkAt(retFirst, 2, "bold")).toBeUndefined();
  });

  test("MarkSlice.nextEdge and slices coalesce uniform runs cleanly", () => {
    const d0 = mkDoc([text(pid("a", 0), "0123456789")]);
    const mk = (from: number, to: number, type: string, id: ReturnType<typeof pid>, val: unknown = true): MarkOp =>
      ({ id, type, action: "add", start: anchorAt(d0, from, "before"), end: anchorAt(d0, to, "after"), value: val });
    let d = d0;
    d = apply(d, tx({ origin: "t", peer: "p", clock: 1 }, { op: "mark", markOp: mk(1, 8, "bold", pid("p", 1)) }));
    d = apply(d, tx({ origin: "t", peer: "p", clock: 2 }, { op: "mark", markOp: mk(3, 6, "italic", pid("p", 2)) }));
    // Losing bold claim over [2, 4) creates an edge whose winning attrs don't change -> slices() coalesces!
    d = apply(d, tx({ origin: "t", peer: "a", clock: 0 }, { op: "mark", markOp: mk(2, 4, "bold", pid("a", 1)) }));

    const sl = markSlice(d, 0, 10);
    expect([...sl.slices(0, 10)]).toEqual([
      { from: 0, to: 1, attrs: {} },
      { from: 1, to: 3, attrs: { bold: true } },
      { from: 3, to: 6, attrs: { bold: true, italic: true } },
      { from: 6, to: 8, attrs: { bold: true } },
      { from: 8, to: 10, attrs: {} },
    ]);
  });

  test("exotic multi-position blockType and parent marks stay consistent before and after retirement", () => {
    const M0 = pid("a", 0), M1 = pid("a", 10);
    const d0 = mkDoc([marker(M0, "paragraph"), text(pid("a", 1), "abc"), marker(M1, "paragraph"), text(pid("a", 11), "def")]);
    const wideType: MarkOp = {
      id: pid("e", 1), type: "blockType", action: "add",
      start: anchorAt(d0, 0, "before"), end: anchorAt(d0, 6, "after"), value: "heading",
    };
    const wideParent: MarkOp = {
      id: pid("e", 2), type: "parent", action: "add",
      start: anchorAt(d0, 3, "before"), end: anchorAt(d0, 6, "after"), value: M0,
    };
    let d = apply(d0, tx({ origin: "t", peer: "e", clock: 1 }, { op: "mark", markOp: wideType }, { op: "mark", markOp: wideParent }));
    expect(readingOf(d).blockInfo(M0)?.type).toBe("heading");
    expect(readingOf(d).blockInfo(M1)?.type).toBe("heading");
    expect(readingOf(d).blockInfo(M1)?.parent).toEqual(M0);
    expect(readingOf(d).hasChildren(M0)).toBe(true);

    // Retire both exotic marks -> falls back to fast HAMT path and restores original facts.
    const ops = [...d.marks.ops()];
    d = apply(d, tx({ origin: "t", peer: "e", clock: 2 }, retireMark(ops[0]!, pid("e", 3)), retireMark(ops[1]!, pid("e", 4))));
    expect(readingOf(d).blockInfo(M0)?.type).toBe("paragraph");
    expect(readingOf(d).blockInfo(M1)?.parent).toBe("root");
    expect(readingOf(d).hasChildren(M0)).toBe(false);
  });

  test("opsSince verifies multi-step ancestry, empty deltas on splices, and rejects branches", () => {
    const d0 = mkDoc([marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdef")]);
    const op1: MarkOp = { id: pid("p", 1), type: "bold", action: "add", start: anchorAt(d0, 1, "before"), end: anchorAt(d0, 3, "after"), value: true };
    const op2: MarkOp = { id: pid("p", 2), type: "italic", action: "add", start: anchorAt(d0, 2, "before"), end: anchorAt(d0, 5, "after"), value: true };
    const opBranch: MarkOp = { id: pid("q", 1), type: "underline", action: "add", start: anchorAt(d0, 1, "before"), end: anchorAt(d0, 4, "after"), value: true };

    const d1 = applyOp(d0, { op: "mark", markOp: op1 });
    const d2 = applyOp(d1, { op: "mark", markOp: op2 });
    const d3 = applyOp(d2, spliceAt(d2, 2, 0, [marker(pid("p", 10), "paragraph")]));
    const branch = applyOp(d1, { op: "mark", markOp: opBranch });

    expect(d2.marks.opsSince(d0.marks)?.map((m) => m.id)).toEqual([op1.id, op2.id]);
    expect(d3.marks.opsSince(d2.marks)).toEqual([]); // marker-only splice left op log unchanged
    expect(d3.marks.opsSince(d0.marks)?.map((m) => m.id)).toEqual([op1.id, op2.id]);
    expect(d2.marks.opsSince(branch.marks)).toBeNull();
    expect(branch.marks.opsSince(d2.marks)).toBeNull();
    expect(d0.marks.opsSince(d2.marks)).toBeNull();
  });
});

test("markStore interval tree scales O(log m + k) across 100 to 5,000 marks", () => {
  const measure = (markCount: number): number => {
    const len = markCount * 10;
    let d = createDoc(sumTree([text(pid("base", 0), "x".repeat(len))]));
    for (let i = 0; i < markCount; i++) {
      const from = i * 10 + 1;
      const op: MarkOp = {
        id: pid("m", i), type: "bold", action: "add",
        start: anchorAt(d, from, "before"), end: anchorAt(d, from + 4, "after"), value: true,
      };
      d = applyOp(d, { op: "mark", markOp: op });
    }
    const mid = Math.floor(len / 2);
    debugResetMarkTreeVisits();
    const sl = d.marks.slice(d.store, mid, mid + 20);
    expect(sl.marks.length).toBeGreaterThanOrEqual(1);
    expect(sl.marks.length).toBeLessThanOrEqual(4);
    return debugMarkTreeVisits();
  };

  const v100 = measure(100);
  const v1000 = measure(1000);
  const v5000 = measure(5000);
  // Logarithmic growth: 50x more marks must visit far fewer than 4x as many nodes.
  expect(v5000).toBeLessThan(v100 * 4);
  expect(v5000).toBeLessThan(120);
  expect(v1000).toBeLessThan(100);
});

test("EMPTY_MARK_STORE works as a zero-allocation base and opsSince origin", () => {
  const s = sumTree([text(pid("a", 0), "hi")]);
  const d0: Doc = { store: s, marks: EMPTY_MARK_STORE };
  const op: MarkOp = { id: pid("p", 1), type: "bold", action: "add", start: anchorAt(d0, 0, "before"), end: anchorAt(d0, 2, "after"), value: true };
  const d1 = applyOp(d0, { op: "mark", markOp: op });
  expect(d1.marks.opsSince(EMPTY_MARK_STORE)?.map((m) => m.id)).toEqual([op.id]);
});
