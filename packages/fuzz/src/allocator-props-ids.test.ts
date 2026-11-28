// The id allocator's floor must not depend on an island facet. Both engines used to ask each
// island type's `idsInProps` for the ids its props carry, so a facet that throws on malformed peer
// props made `createStore` throw and made `loop.applyExternal` throw AFTER the loop's doc had
// advanced. They now scan props structurally (`propsIds`, @zettel/model), the way `highClock`
// finds clocks. Lives in fuzz because it needs both engines and real island types.
import { describe, expect, test } from "vitest";
import {
  createAllocator, doc, findIsland, getIslandModel, island, marker, materialize, pid, propsIds, serialize, spliceAt, text, tx,
  type Allocator, type Doc, type IslandRun, type PositionId, type Run, type Transaction,
} from "@zettel/model";
import { createStore, createTxnLoop } from "@zettel/editor-core";
import { commentThreadIsland, figureIsland, registerBuiltinIslandsForTest, tableIsland, type CommentProps } from "@zettel/test-islands";

registerBuiltinIslandsForTest();

const P = pid("s", 1);
const base = (...more: Run[]): Doc => doc(marker(pid("s", 0), "paragraph"), text(P, "h"), ...more);
const insertIsland = (isl: IslandRun): Transaction => ({
  meta: { origin: "peer", peer: "peer" },
  ops: [{ op: "splice", deleteIds: [], insert: { after: P, content: [isl] } }],
});
// A comment thread whose props the comment facet's `idsInProps` throws on
// ("props.proposal.removes is not iterable").
const malformed = (): IslandRun => island(pid("peer", 1), "comment-thread", { proposal: {} }, {});

// A local commit that mints one id, returned so the test can read its counter.
const bang = (d: Doc, a: { alloc(n: number): PositionId[] }) => {
  const id = a.alloc(1)[0]!;
  return { txn: tx({ origin: "user", peer: "u" }, spliceAt(d, 1, 0, [text(id, "!")])), extra: id };
};

describe("malformed island props do not break the engines", () => {
  test("the facet really does throw on these props", () => {
    expect(() => getIslandModel("comment-thread")!.idsInProps!(malformed().props)).toThrow(/not iterable/);
  });
  test("createStore on a base holding the malformed thread does not throw", () => {
    const s = createStore(base(malformed()), { peer: "u" });
    expect(findIsland(s.getDoc(), pid("peer", 1))).toBeDefined();
    expect(s.commit(1, bang).extra.peer).toBe("u");
  });
  test("loop.applyExternal of a transaction inserting it does not throw and leaves the loop consistent", () => {
    const loop = createTxnLoop(base(), { peer: "u" });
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
    loop.commit(tx({ origin: "user", peer: "u" }, spliceAt(d, 1, 0, [text(loop.alloc.alloc(1)[0]!, "!")])), "edit");
    expect(loop.getHistory().log.length).toBe(historyBefore.log.length + 1);
    expect(loop.undoRedo("undo")).toBe(true);
    expect(findIsland(loop.getDoc(), pid("peer", 1))).toBeDefined();
  });
});

// An id that appears ONLY inside island props, under this seat's own peer: the next local mint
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
      const s = createStore(base(make()), { peer: "u" });
      expect(s.commit(1, bang).extra.counter).toBeGreaterThan(40);
    });
    test(`txn-loop, ${name} inserted by a peer`, () => {
      const loop = createTxnLoop(base(), { peer: "u" });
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
      expect(createStore(base(proposal(type)), { peer: "u" }).commit(1, bang).extra.counter).toBeGreaterThan(8);
    });
    test(`txn-loop, ${type}`, () => {
      const loop = createTxnLoop(base(), { peer: "u" });
      loop.applyExternal(insertIsland(proposal(type)), {});
      expect(loop.alloc.alloc(1)[0]!.counter).toBeGreaterThan(8);
    });
  }
});

// The structural scan must never see LESS than a built-in facet does: for every peer, its
// highest counter is at least the facet's.
describe("propsIds dominates every built-in idsInProps", () => {
  const highs = (ids: readonly PositionId[]): Map<string, number> => {
    const m = new Map<string, number>();
    for (const id of ids) m.set(id.peer, Math.max(m.get(id.peer) ?? -1, id.counter));
    return m;
  };
  const thread = commentThreadIsland(pid("c", 1), doc(), {
    resolved: true, resolvedBy: pid("a", 3),
    reactions: { k: { present: true, opId: pid("b", 4), emoji: "x", target: pid("c", 9), peer: "b" } },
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
      for (const [peer, hi] of highs(facet)) expect(scan.get(peer) ?? -1).toBeGreaterThanOrEqual(hi);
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
    for (const id of ids) m.set(id.peer, Math.max(m.get(id.peer) ?? -1, id.counter));
    return m;
  };
  for (const [type, change] of changes) {
    test(`${type} ${String(change["kind"])}`, () => {
      const facet = getIslandModel(type)!.idsInChange!(change);
      expect(facet.length).toBeGreaterThan(0);
      const scan = highs(propsIds(change));
      for (const [peer, hi] of highs(facet)) expect(scan.get(peer) ?? -1).toBeGreaterThanOrEqual(hi);
    });
  }
});

describe("a malformed island change does not break txn-loop integration", () => {
  const T = pid("t", 1);
  const tableBase = (): Doc => doc(marker(pid("s", 0), "paragraph"), text(P, "h"), tableIsland(T, [pid("r", 0)], [pid("c", 0)]));
  // `rows: 5` applies cleanly (the table facet stores it), but `idsInChange` spreads `c.rows`.
  const bad: Transaction = { meta: { origin: "peer", peer: "p" }, ops: [{ op: "island", islandId: T, change: {
    kind: "mergeCells", id: pid("p", 8), anchorRow: pid("r", 0), anchorCol: pid("c", 0), rows: 5, cols: [pid("c", 0)],
  } }] };
  const next: Transaction = { meta: { origin: "peer", peer: "p" }, ops: [{ op: "splice", deleteIds: [], insert: { after: P, content: [text(pid("p", 20), "X")] } }] };
  test("the facet really does throw on this change", () => {
    expect(() => getIslandModel("table")!.idsInChange!((bad.ops[0] as { change: unknown }).change)).toThrow(/not iterable/);
  });
  test("applyExternal of [bad, next] does not throw, and applies both", () => {
    const loop = createTxnLoop(tableBase(), { peer: "u" });
    let painted = false;
    expect(() => loop.applyExternal([bad, next], { afterApply: () => { painted = true; } })).not.toThrow();
    expect((findIsland(loop.getDoc(), T)!.island.props as { merges?: unknown[] }).merges).toHaveLength(1);
    expect(materialize(loop.getDoc())).toContain("X");
    expect(painted).toBe(true);
    expect(loop.takeHints()?.map((h) => h.txn)).toEqual([bad, next]);
  });
  test("observeIds of the bad change does not throw", () => {
    const loop = createTxnLoop(tableBase(), { peer: "u" });
    expect(() => loop.observeIds([bad, next])).not.toThrow();
  });
  test("an id only inside a change payload is observed: the next mint lands above it", () => {
    const loop = createTxnLoop(tableBase(), { peer: "u" });
    loop.applyExternal({ meta: { origin: "peer", peer: "p" }, ops: [{ op: "island", islandId: T, change: {
      kind: "mergeCells", id: pid("p", 9), anchorRow: pid("r", 0), anchorCol: pid("c", 0), rows: [pid("u", 60)], cols: [pid("c", 0)],
    } }] }, {});
    expect(loop.alloc.alloc(1)[0]!.counter).toBeGreaterThan(60);
  });
});

// An allocator EXHAUSTS rather than steps past the largest safe counter, S. It used to step past
// it (2^53 + 1 is not representable, so `next++` stuck and the same id was minted forever), and
// "ignore an id whose counter + 1 is unsafe" was no fix: an ignored id's neighbours are still
// reachable, so the allocator then re-minted live or claimed ids silently. Now an observed id at
// or past S for this peer (a range tail included), or a request that would cross S, exhausts
// the allocator, and every later `alloc` throws: a missing id is refused, never substituted.
describe("an exhausted allocator refuses; it never re-mints", () => {
  const S = Number.MAX_SAFE_INTEGER;
  const NO_IDS = "allocator: peer u has no ids left";
  const unreg = "allocator-exhaustion-unregistered";
  const rangeToS = (): IslandRun => island(pid("peer", 1), unreg, { r: { id: { peer: "u", counter: S - 4 }, length: 5 } }, {});
  const textToS = (): Run => text(pid("u", S - 1), "ab"); // atoms S-1 and S
  const mintN = (n: number) => (d: Doc, a: Allocator) => {
    const ids = a.alloc(n);
    return { txn: tx({ origin: "user", peer: "u" }, spliceAt(d, 1, 0, ids.map((id) => text(id, "!")))), extra: ids };
  };
  const exhausting: readonly (readonly [string, () => Run])[] = [
    ["peer text u:(S-1) \"ab\" (atoms S-1, S)", textToS],
    ["a props range {u:(S-4), length 5} (last counter S)", rangeToS],
    ["a props id with counter 2^53", () => island(pid("peer", 1), unreg, { by: { peer: "u", counter: 2 ** 53 } }, {})],
    ["a props range whose tail overflows past S", () => island(pid("peer", 1), unreg, { r: { id: { peer: "u", counter: 2 ** 52 }, length: 2 ** 52 + 1 } }, {})],
  ];
  for (const [name, make] of exhausting) {
    test(`txn-loop, ${name} inserted by a peer: alloc refuses and hands out nothing`, () => {
      const loop = createTxnLoop(base(), { peer: "u" });
      loop.applyExternal({ meta: { origin: "peer", peer: "peer" }, ops: [{ op: "splice", deleteIds: [], insert: { after: P, content: [make()] } }] }, {});
      expect(() => loop.alloc.alloc(2)).toThrow(NO_IDS);
      expect(() => loop.alloc.alloc(1)).toThrow(NO_IDS);
    });
    test(`Store, ${name} in the base: commit refuses, log and doc unchanged`, () => {
      const s = createStore(base(make()), { peer: "u" });
      const logBefore = s.logKeys().length;
      const docBefore = serialize(s.getDoc());
      expect(() => s.commit(1, mintN(1))).toThrow(NO_IDS);
      expect(s.logKeys().length).toBe(logBefore);
      expect(serialize(s.getDoc())).toBe(docBefore);
    });
  }
  test("txn-loop, a peer's deleteIds naming u:2^53 exhausts u", () => {
    const loop = createTxnLoop(base(), { peer: "u" });
    loop.applyExternal({ meta: { origin: "peer", peer: "peer" }, ops: [{ op: "splice", deleteIds: [{ peer: "u", counter: 2 ** 53 }], livenessId: pid("peer", 3) }] }, {});
    expect(() => loop.alloc.alloc(1)).toThrow(NO_IDS);
  });
  test("txn-loop: after observing u:(S-2), alloc(4) would cross S, so it refuses whole", () => {
    const loop = createTxnLoop(base(), { peer: "u" });
    loop.alloc.observe(pid("u", S - 2));
    expect(() => loop.alloc.alloc(4)).toThrow(NO_IDS);
    expect(() => loop.alloc.alloc(1)).toThrow(NO_IDS); // a failed request exhausts
  });
  test("txn-loop: after observing u:(S-2), alloc(2) is [S-1, S] and the next alloc refuses", () => {
    const loop = createTxnLoop(base(), { peer: "u" });
    loop.alloc.observe(pid("u", S - 2));
    expect(loop.alloc.alloc(2).map((id) => id.counter)).toEqual([S - 1, S]);
    expect(() => loop.alloc.alloc(1)).toThrow(NO_IDS);
  });
  test("Store: with u:(S-2) in the base, a commit taking 4 ids refuses whole", () => {
    const s = createStore(base(text(pid("u", S - 2), "x")), { peer: "u" });
    expect(() => s.commit(1, mintN(4))).toThrow(NO_IDS);
    expect(s.logKeys().length).toBe(0);
    expect(() => s.commit(2, mintN(1))).toThrow(NO_IDS); // a failed request exhausts
  });
  test("Store: with u:(S-2) in the base, a commit takes [S-1, S] and the next refuses", () => {
    const s = createStore(base(text(pid("u", S - 2), "x")), { peer: "u" });
    expect(s.commit(1, mintN(2)).extra.map((id) => id.counter)).toEqual([S - 1, S]);
    const logBefore = s.logKeys().length;
    expect(() => s.commit(2, mintN(1))).toThrow(NO_IDS);
    expect(s.logKeys().length).toBe(logBefore);
  });
  test("Store: undo and redo refuse once exhausted, before anything is logged", () => {
    const s = createStore(base(text(pid("u", S - 3), "x")), { peer: "u" });
    s.commit(1, mintN(1)); // takes S-2
    s.commit(2, mintN(1)); // takes S-1
    expect(s.undo(3)).not.toBeNull(); // takes S
    const logBefore = s.logKeys().length;
    const docBefore = serialize(s.getDoc());
    expect(() => s.undo(4)).toThrow(NO_IDS);
    expect(() => s.redo(5)).toThrow(NO_IDS);
    expect(s.logKeys().length).toBe(logBefore);
    expect(serialize(s.getDoc())).toBe(docBefore);
  });
  // Counters rise together across peers, so this is an accepted limit, not a defended one.
  test("an id at the largest counter from any peer leaves every allocator with no ids left", () => {
    const loop = createTxnLoop(base(), { peer: "u" });
    loop.applyExternal({ meta: { origin: "peer", peer: "peer" }, ops: [{ op: "splice", deleteIds: [], insert: { after: P, content: [text(pid("v", S), "z")] } }] }, {});
    expect(() => loop.alloc.alloc(1)).toThrow(NO_IDS);
    const other = createAllocator("w", 0);
    other.observe(pid("v", S));
    expect(() => other.alloc(1)).toThrow("allocator: peer w has no ids left");
  });
  test("txn-loop: the refusal surfaces from a commit and from undo without advancing doc or history", () => {
    const loop = createTxnLoop(base(), { peer: "u" });
    loop.commit(tx({ origin: "user", peer: "u" }, spliceAt(loop.getDoc(), 1, 0, [text(loop.alloc.alloc(1)[0]!, "!")])), "edit");
    loop.alloc.observe(pid("u", S));
    const doc0 = loop.getDoc(), history0 = loop.getHistory();
    expect(() => loop.commit(tx({ origin: "user", peer: "u" }, spliceAt(loop.getDoc(), 1, 0, [text(loop.alloc.alloc(1)[0]!, "?")])), "edit")).toThrow(NO_IDS);
    expect(() => loop.undoRedo("undo")).toThrow(NO_IDS);
    expect(loop.getDoc()).toBe(doc0);
    expect(loop.getHistory()).toBe(history0);
  });
  test("propsIds reports a counter at or past S, and a range tail reaching or passing S, as S", () => {
    expect(propsIds({ a: { peer: "u", counter: S } })).toEqual([{ peer: "u", counter: S }]);
    expect(propsIds({ a: { peer: "u", counter: 2 ** 53 }, b: { peer: "u", counter: 1e300 } })).toEqual([{ peer: "u", counter: S }, { peer: "u", counter: S }]);
    const byCounter = (ids: PositionId[]) => [...ids].sort((x, y) => x.counter - y.counter); // order is unpromised
    expect(byCounter(propsIds({ r: { id: { peer: "u", counter: S - 4 }, length: 5 } }))).toEqual([{ peer: "u", counter: S - 4 }, { peer: "u", counter: S }]);
    expect(byCounter(propsIds({ r: { id: { peer: "u", counter: 2 ** 52 }, length: 2 ** 52 + 1 } }))).toEqual([{ peer: "u", counter: 2 ** 52 }, { peer: "u", counter: S }]);
    // a range starting at counter 0 whose length is itself past the ceiling: the tail is S, not S - 1
    for (const length of [2 ** 53, 2 ** 60, 1e300]) {
      expect(byCounter(propsIds({ r: { id: { peer: "u", counter: 0 }, length } }))).toEqual([{ peer: "u", counter: 0 }, { peer: "u", counter: S }]);
    }
    // malformed counters are not ids
    expect(propsIds({ a: { peer: "u", counter: -1 }, b: { peer: "u", counter: 1.5 }, c: { peer: "u", counter: NaN }, d: { peer: "u", counter: "7" } })).toEqual([]);
  });
});
