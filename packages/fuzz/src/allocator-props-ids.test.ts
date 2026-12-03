// The id allocator's floor must not depend on knowing an island's type. The loop scans props
// structurally (`propsIds`, @zettel/model), both in its seed doc and in what it integrates.
// Lives in fuzz because it needs real island types.
import { describe, expect, test } from "vitest";
import {
  createAllocator, doc, findIsland, island, marker, materialize, pid, propsIds, spliceAt, text, tx,
  type Doc, type IslandRun, type Op, type PositionId, type Run, type Transaction,
} from "@zettel/model";
import { createTxnLoop } from "@zettel/test-islands/bound";
import { PROBE_TYPE, probeIsland, type ProbeProps } from "@zettel/test-islands";

const P = pid("s", 1);
const base = (...more: Run[]): Doc => doc(marker(pid("s", 0), "paragraph"), text(P, "h"), ...more);
const insertIsland = (isl: IslandRun): Transaction => ({
  meta: { origin: "peer", peer: "peer" },
  ops: [{ op: "splice", deleteIds: [], insert: { after: P, content: [isl] } }],
});
// A probe island whose `ranges` prop is not a list of id ranges.
const malformed = (): IslandRun => island(pid("peer", 1), PROBE_TYPE, { ranges: {} }, {});

describe("malformed island props do not break the loop", () => {
  test("createTxnLoop on a base holding the malformed probe does not throw", () => {
    const loop = createTxnLoop(base(malformed()), { peer: "u" });
    expect(findIsland(loop.getDoc(), pid("peer", 1))).toBeDefined();
    expect(loop.alloc.alloc(1)[0]!.peer).toBe("u");
  });
  test("createTxnLoop on a base holding the malformed probe starts its logical clock at 1", () => {
    expect(createTxnLoop(base(malformed()), { peer: "u" }).nextClock()).toBe(1);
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
// must land above it, whatever the island's type.
const byU40 = (type: string): IslandRun =>
  island(pid("peer", 1), type, { by: pid("u", 40) }, {});
const cases: readonly (readonly [string, () => IslandRun])[] = [
  ["a probe", () => byU40(PROBE_TYPE)],
  ["a type nothing declares", () => byU40("allocator-props-ids-unregistered")],
];

describe("an id only inside island props is never re-minted", () => {
  for (const [name, make] of cases) {
    test(`txn-loop, ${name} in the seed`, () => {
      const loop = createTxnLoop(base(make()), { peer: "u" });
      expect(loop.alloc.alloc(1)[0]!.counter).toBeGreaterThan(40);
    });
    test(`txn-loop, ${name} inserted by a peer`, () => {
      const loop = createTxnLoop(base(), { peer: "u" });
      loop.applyExternal(insertIsland(make()), {});
      expect(loop.alloc.alloc(1)[0]!.counter).toBeGreaterThan(40);
    });
  }
});

// The structural scan reports BOTH ends of an id range (`{ id, length }`): a replica that
// never minted the tail counter must still learn it exists.
describe("an id range's last counter is never re-minted", () => {
  const ranged = (type: string): IslandRun => island(pid("peer", 1), type, {
    ranges: [{ id: pid("u", 5), length: 4 }],
  } satisfies ProbeProps as Readonly<Record<string, unknown>>, {});
  for (const type of [PROBE_TYPE, "allocator-props-ids-unregistered-ranges"]) {
    test(`txn-loop, ${type} in the seed`, () => {
      expect(createTxnLoop(base(ranged(type)), { peer: "u" }).alloc.alloc(1)[0]!.counter).toBeGreaterThan(8);
    });
    test(`txn-loop, ${type}`, () => {
      const loop = createTxnLoop(base(), { peer: "u" });
      loop.applyExternal(insertIsland(ranged(type)), {});
      expect(loop.alloc.alloc(1)[0]!.counter).toBeGreaterThan(8);
    });
  }
});

describe("an op of a kind this version does not know does not break txn-loop integration", () => {
  const T = pid("t", 1);
  const probeBase = (): Doc => doc(marker(pid("s", 0), "paragraph"), text(P, "h"), probeIsland(T, doc()));
  // A newer peer's op: its shape is the newer version's, so nothing in it is read but its ids.
  const unknown = (payload: Record<string, unknown>): Op => ({ op: "future", ...payload }) as unknown as Op;
  const bad: Transaction = { meta: { origin: "peer", peer: "p" }, ops: [unknown({ target: T, id: pid("p", 8), after: 5 })] };
  const next: Transaction = { meta: { origin: "peer", peer: "p" }, ops: [{ op: "splice", deleteIds: [], insert: { after: P, content: [text(pid("p", 20), "X")] } }] };
  test("applyExternal of [bad, next] does not throw, and applies next", () => {
    const loop = createTxnLoop(probeBase(), { peer: "u" });
    let painted = false;
    expect(() => loop.applyExternal([bad, next], { afterApply: () => { painted = true; } })).not.toThrow();
    expect(materialize(loop.getDoc())).toContain("X");
    expect(painted).toBe(true);
    expect(loop.takeHints()?.map((h) => h.txn)).toEqual([bad, next]);
  });
  test("observeIds of the bad op does not throw", () => {
    const loop = createTxnLoop(probeBase(), { peer: "u" });
    expect(() => loop.observeIds([bad, next])).not.toThrow();
  });
  test("an id only inside an op of an unknown kind is observed: the next mint lands above it", () => {
    const loop = createTxnLoop(probeBase(), { peer: "u" });
    loop.applyExternal({ meta: { origin: "peer", peer: "p" }, ops: [unknown({ target: T, by: pid("u", 60) })] }, {});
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
    test(`txn-loop, ${name} in the seed: alloc refuses and hands out nothing`, () => {
      const loop = createTxnLoop(base(make()), { peer: "u" });
      expect(() => loop.alloc.alloc(1)).toThrow(NO_IDS);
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
