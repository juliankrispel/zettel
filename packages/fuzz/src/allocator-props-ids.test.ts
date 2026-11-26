// The id allocator's floor must not depend on an island facet. Both engines used to ask each
// island type's `idsInProps` for the ids its props carry, so a facet that throws on malformed peer
// props made `createStore` throw and made `loop.applyExternal` throw AFTER the loop's doc had
// advanced. They now scan props structurally (`propsIds`, @zettel/model), the way `highClock`
// finds clocks. Lives in fuzz because it needs both engines and real island types.
import { describe, expect, test } from "vitest";
import {
  doc, findIsland, getIslandModel, island, marker, materialize, pid, propsIds, spliceAt, text, tx,
  type Allocator, type Doc, type IslandRun, type PositionId, type Transaction,
} from "@zettel/model";
import { createStore, createTxnLoop } from "@zettel/editor-core";
import { commentThreadIsland, figureIsland, registerBuiltinIslandsForTest, tableIsland, type CommentProps } from "@zettel/test-islands";

registerBuiltinIslandsForTest();

const P = pid("s", 1);
const base = (...more: IslandRun[]): Doc => doc(marker(pid("s", 0), "paragraph"), text(P, "h"), ...more);
const insertIsland = (isl: IslandRun): Transaction => ({
  meta: { origin: "peer", agent: "peer" },
  ops: [{ op: "splice", deleteIds: [], insert: { after: P, content: [isl] } }],
});
// A comment thread whose props the comment facet's `idsInProps` throws on
// ("props.proposal.removes is not iterable").
const malformed = (): IslandRun => island(pid("peer", 1), "comment-thread", { proposal: {} }, {});

// A local commit that mints one id, returned so the test can read its counter.
const bang = (d: Doc, a: { alloc(n: number): PositionId[] }) => {
  const id = a.alloc(1)[0]!;
  return { txn: tx({ origin: "user", agent: "u" }, spliceAt(d, 1, 0, [text(id, "!")])), extra: id };
};

describe("malformed island props do not break the engines", () => {
  test("the facet really does throw on these props", () => {
    expect(() => getIslandModel("comment-thread")!.idsInProps!(malformed().props)).toThrow(/not iterable/);
  });
  test("createStore on a base holding the malformed thread does not throw", () => {
    const s = createStore(base(malformed()), { agent: "u" });
    expect(findIsland(s.getDoc(), pid("peer", 1))).toBeDefined();
    expect(s.commit(1, bang).extra.agent).toBe("u");
  });
  test("loop.applyExternal of a transaction inserting it does not throw and leaves the loop consistent", () => {
    const loop = createTxnLoop(base(), { agent: "u" });
    const historyBefore = loop.getHistory();
    const t = insertIsland(malformed());
    let ok: boolean | undefined;
    expect(() => { ok = loop.applyExternal(t, {}); }).not.toThrow();
    expect(ok).toBe(true);
    expect(findIsland(loop.getDoc(), pid("peer", 1))).toBeDefined();
    // integration bypasses History, and the hint chain names exactly the applied transaction
    expect(loop.getHistory()).toBe(historyBefore);
    expect(loop.takeHints()?.map((h) => h.txn)).toEqual([t]);
    // the loop still commits and undoes normally afterwards
    const d = loop.getDoc();
    loop.commit(tx({ origin: "user", agent: "u" }, spliceAt(d, 1, 0, [text(loop.alloc.alloc(1)[0]!, "!")])), "edit");
    expect(loop.getHistory().log.length).toBe(historyBefore.log.length + 1);
    expect(loop.undoRedo("undo")).toBe(true);
    expect(findIsland(loop.getDoc(), pid("peer", 1))).toBeDefined();
  });
});

// An id that appears ONLY inside island props, under this seat's own agent: the next local mint
// must land above it, whether or not the island's type is registered.
const resolvedByU40 = (type: string): IslandRun =>
  island(pid("peer", 1), type, { resolved: true, resolvedBy: pid("u", 40) }, {});
const tableWithU40 = (): IslandRun => tableIsland(pid("peer", 2), [pid("u", 40)], [pid("peer", 3)]);
const cases: readonly (readonly [string, () => IslandRun])[] = [
  ["a registered comment thread", () => resolvedByU40("comment-thread")],
  ["an unregistered type with comment props", () => resolvedByU40("allocator-props-ids-unregistered")],
  ["a registered table", tableWithU40],
  ["an unregistered type with table props", () => ({ ...tableWithU40(), islandType: "allocator-props-ids-unregistered-table" })],
];

describe("an id only inside island props is never re-minted", () => {
  for (const [name, make] of cases) {
    test(`Store, ${name} in the base`, () => {
      const s = createStore(base(make()), { agent: "u" });
      expect(s.commit(1, bang).extra.counter).toBeGreaterThan(40);
    });
    test(`txn-loop, ${name} inserted by a peer`, () => {
      const loop = createTxnLoop(base(), { agent: "u" });
      loop.applyExternal(insertIsland(make()), {});
      expect(loop.alloc.alloc(1)[0]!.counter).toBeGreaterThan(40);
    });
  }
});

// The comment facet reports BOTH ends of a proposal's id range (`{ id, length }`): a replica that
// never minted the tail counter must still learn it exists. The structural scan keeps that.
describe("a proposal range's last counter is never re-minted", () => {
  const proposal = (type: string): IslandRun => island(pid("peer", 1), type, {
    proposal: { status: "open", removes: [], inserts: [{ id: pid("u", 5), length: 4 }] },
  } satisfies CommentProps as Readonly<Record<string, unknown>>, {});
  for (const type of ["comment-thread", "allocator-props-ids-unregistered-proposal"]) {
    test(`Store, ${type}`, () => {
      expect(createStore(base(proposal(type)), { agent: "u" }).commit(1, bang).extra.counter).toBeGreaterThan(8);
    });
    test(`txn-loop, ${type}`, () => {
      const loop = createTxnLoop(base(), { agent: "u" });
      loop.applyExternal(insertIsland(proposal(type)), {});
      expect(loop.alloc.alloc(1)[0]!.counter).toBeGreaterThan(8);
    });
  }
});

// The structural scan must never see LESS than a built-in facet does: for every agent, its
// highest counter is at least the facet's.
describe("propsIds dominates every built-in idsInProps", () => {
  const highs = (ids: readonly PositionId[]): Map<string, number> => {
    const m = new Map<string, number>();
    for (const id of ids) m.set(id.agent, Math.max(m.get(id.agent) ?? -1, id.counter));
    return m;
  };
  const thread = commentThreadIsland(pid("c", 1), doc(), {
    resolved: true, resolvedBy: pid("a", 3),
    reactions: { k: { present: true, opId: pid("b", 4), emoji: "x", target: pid("c", 9), agent: "b" } },
    proposal: {
      status: "accepted", decidedBy: pid("d", 2), conversation: { thread: pid("e", 1), reply: pid("e", 2) },
      removes: [{ id: pid("f", 10), length: 3 }], inserts: [{ id: pid("g", 20), length: 1 }, { id: pid("g", 30), length: 7 }],
    },
  });
  const table = tableIsland(pid("t", 1), [pid("r", 1), pid("r", 2)], [pid("k", 1)]);
  const merged: IslandRun = {
    ...table,
    props: {
      ...table.props,
      merges: [{ id: pid("m", 1), anchorRow: pid("r", 1), anchorCol: pid("k", 1), rows: [pid("r", 1), pid("r", 2)], cols: [pid("k", 1)] }],
      rowLiveness: { x: { deleted: true, livenessId: pid("l", 6) } },
      deletedRows: [pid("r", 9)],
    },
  };
  const figure: IslandRun = { ...figureIsland(pid("fg", 1), doc(), doc()), props: { widthId: pid("w", 5), width: 300 } };
  for (const isl of [thread, merged, figure]) {
    test(isl.islandType, () => {
      const facet = getIslandModel(isl.islandType)!.idsInProps!(isl.props);
      expect(facet.length).toBeGreaterThan(0);
      const scan = highs(propsIds(isl.props));
      for (const [agent, hi] of highs(facet)) expect(scan.get(agent) ?? -1).toBeGreaterThanOrEqual(hi);
    });
  }
});

// The same for a CHANGE payload: `loop.applyExternal` found a change's ids through the target
// type's `idsInChange`, which throws on a malformed payload AFTER the loop's doc has advanced
// (the rest of the batch then never applied). It now scans the payload with `propsIds` too, so
// that scan must never see less than a shipped facet does.
describe("propsIds dominates every built-in idsInChange", () => {
  const changes: readonly (readonly [string, Record<string, unknown>])[] = [
    ["table", { kind: "addRow", id: pid("a", 1), after: pid("r", 7) }],
    ["table", { kind: "addColumn", id: pid("a", 2), after: "start" }],
    ["table", { kind: "mergeCells", id: pid("m", 3), anchorRow: pid("r", 1), anchorCol: pid("k", 1), rows: [pid("r", 1), pid("r", 9)], cols: [pid("k", 1), pid("k", 4)] }],
    ["table", { kind: "setRowLiveness", id: pid("r", 2), deleted: true, livenessId: pid("l", 5) }],
    ["table", { kind: "setColLiveness", id: pid("k", 2), deleted: false, livenessId: pid("l", 6) }],
    ["table", { kind: "setMergeLiveness", id: pid("m", 3), deleted: true, livenessId: pid("l", 8) }],
    ["comment-thread", { kind: "setResolved", id: pid("a", 4), value: true }],
    ["comment-thread", { kind: "setProposal", id: pid("a", 5), status: "accepted" }],
    ["comment-thread", { kind: "react", id: pid("b", 6), target: pid("c", 9), emoji: "x", value: true }],
    ["figure", { kind: "setWidth", id: pid("w", 7), width: 300 }],
  ];
  const highs = (ids: readonly PositionId[]): Map<string, number> => {
    const m = new Map<string, number>();
    for (const id of ids) m.set(id.agent, Math.max(m.get(id.agent) ?? -1, id.counter));
    return m;
  };
  for (const [type, change] of changes) {
    test(`${type} ${String(change["kind"])}`, () => {
      const facet = getIslandModel(type)!.idsInChange!(change);
      expect(facet.length).toBeGreaterThan(0);
      const scan = highs(propsIds(change));
      for (const [agent, hi] of highs(facet)) expect(scan.get(agent) ?? -1).toBeGreaterThanOrEqual(hi);
    });
  }
});

describe("a malformed island change does not break txn-loop integration", () => {
  const T = pid("t", 1);
  const tableBase = (): Doc => doc(marker(pid("s", 0), "paragraph"), text(P, "h"), tableIsland(T, [pid("r", 0)], [pid("c", 0)]));
  // `rows: 5` applies cleanly (the table facet stores it), but `idsInChange` spreads `c.rows`.
  const bad: Transaction = { meta: { origin: "peer", agent: "p" }, ops: [{ op: "island", islandId: T, change: {
    kind: "mergeCells", id: pid("p", 8), anchorRow: pid("r", 0), anchorCol: pid("c", 0), rows: 5, cols: [pid("c", 0)],
  } }] };
  const next: Transaction = { meta: { origin: "peer", agent: "p" }, ops: [{ op: "splice", deleteIds: [], insert: { after: P, content: [text(pid("p", 20), "X")] } }] };
  test("the facet really does throw on this change", () => {
    expect(() => getIslandModel("table")!.idsInChange!((bad.ops[0] as { change: unknown }).change)).toThrow(/not iterable/);
  });
  test("applyExternal of [bad, next] does not throw, and applies both", () => {
    const loop = createTxnLoop(tableBase(), { agent: "u" });
    let painted = false;
    expect(() => loop.applyExternal([bad, next], { afterApply: () => { painted = true; } })).not.toThrow();
    expect((findIsland(loop.getDoc(), T)!.island.props as { merges?: unknown[] }).merges).toHaveLength(1);
    expect(materialize(loop.getDoc())).toContain("X");
    expect(painted).toBe(true);
    expect(loop.takeHints()?.map((h) => h.txn)).toEqual([bad, next]);
  });
  test("observeIds of the bad change does not throw", () => {
    const loop = createTxnLoop(tableBase(), { agent: "u" });
    expect(() => loop.observeIds([bad, next])).not.toThrow();
  });
  test("an id only inside a change payload is observed: the next mint lands above it", () => {
    const loop = createTxnLoop(tableBase(), { agent: "u" });
    loop.applyExternal({ meta: { origin: "peer", agent: "p" }, ops: [{ op: "island", islandId: T, change: {
      kind: "mergeCells", id: pid("p", 9), anchorRow: pid("r", 0), anchorCol: pid("c", 0), rows: [pid("u", 60)], cols: [pid("c", 0)],
    } }] }, {});
    expect(loop.alloc.alloc(1)[0]!.counter).toBeGreaterThan(60);
  });
});

// A counter is a SAFE integer. `observe` sets `next = counter + 1`, which sticks at 2^53 (2^53 + 1
// is not representable), so one unsafe id used to make the loop mint the same id twice and make
// every Store commit throw "transaction consumed no ids". Such an id never moves an allocator.
describe("an id whose counter is not a safe integer never moves the allocator", () => {
  const unsafe = 2 ** 53;
  const poisoned: readonly (readonly [string, Readonly<Record<string, unknown>>])[] = [
    ["a props id with counter 2^53", { by: { agent: "u", counter: unsafe } }],
    ["a props id range whose last counter is 2^53", { r: { id: { agent: "u", counter: 2 ** 52 }, length: 2 ** 52 + 1 } }],
  ];
  const mintTwice = (d: Doc, a: Allocator) => {
    const [x] = a.alloc(1);
    return { txn: tx({ origin: "user", agent: "u" }, spliceAt(d, 1, 0, [text(x!, "!")])), extra: x! };
  };
  for (const [name, props] of poisoned) {
    test(`txn-loop, ${name} inserted by a peer: two local commits mint distinct safe ids`, () => {
      const loop = createTxnLoop(base(), { agent: "u" });
      loop.applyExternal(insertIsland(island(pid("peer", 1), "allocator-unsafe-unregistered", props, {})), {});
      const a = loop.alloc.alloc(1)[0]!;
      loop.commit(tx({ origin: "user", agent: "u" }, spliceAt(loop.getDoc(), 1, 0, [text(a, "!")])), "edit");
      const b = loop.alloc.alloc(1)[0]!;
      loop.commit(tx({ origin: "user", agent: "u" }, spliceAt(loop.getDoc(), 1, 0, [text(b, "?")])), "edit");
      expect(Number.isSafeInteger(a.counter) && Number.isSafeInteger(b.counter)).toBe(true);
      expect(b.counter).not.toBe(a.counter);
    });
    test(`Store, ${name} in the base: two commits do not throw and mint distinct ids`, () => {
      const s = createStore(base(island(pid("peer", 1), "allocator-unsafe-unregistered", props, {})), { agent: "u" });
      let x: PositionId | undefined, y: PositionId | undefined;
      expect(() => { x = s.commit(1, mintTwice).extra; y = s.commit(2, mintTwice).extra; }).not.toThrow();
      expect(Number.isSafeInteger(x!.counter)).toBe(true);
      expect(y!.counter).not.toBe(x!.counter);
    });
  }
  test("txn-loop, a peer's deleteIds naming counter 2^53: two local commits mint distinct safe ids", () => {
    const loop = createTxnLoop(base(), { agent: "u" });
    loop.applyExternal({ meta: { origin: "peer", agent: "peer" }, ops: [{ op: "splice", deleteIds: [{ agent: "u", counter: unsafe }], livenessId: pid("peer", 3) }] }, {});
    const [a, b] = loop.alloc.alloc(2);
    expect(Number.isSafeInteger(a!.counter)).toBe(true);
    expect(b!.counter).not.toBe(a!.counter);
  });
  test("propsIds reports no unsafe counter and no range whose last counter is unsafe", () => {
    expect(propsIds({ a: { agent: "u", counter: unsafe }, b: { agent: "u", counter: 1e300 } })).toEqual([]);
    expect(propsIds({ r: { id: { agent: "u", counter: 2 ** 52 }, length: 2 ** 52 + 1 } })).toEqual([{ agent: "u", counter: 2 ** 52 }]);
  });
});
