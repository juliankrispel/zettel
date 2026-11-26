// The id allocator's floor must not depend on an island facet. Both engines used to ask each
// island type's `idsInProps` for the ids its props carry, so a facet that throws on malformed peer
// props made `createStore` throw and made `loop.applyExternal` throw AFTER the loop's doc had
// advanced. They now scan props structurally (`propsIds`, @zettel/model), the way `highClock`
// finds clocks. Lives in fuzz because it needs both engines and real island types.
import { describe, expect, test } from "vitest";
import {
  doc, findIsland, getIslandModel, island, marker, pid, propsIds, spliceAt, text, tx,
  type Doc, type IslandRun, type PositionId, type Transaction,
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
