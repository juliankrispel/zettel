import { describe, expect, test } from "vitest";
import { apply, deserialize, doc, highClock, marker, pid, requireIsland, serialize, tx, type Doc, type PositionId, type Transaction } from "@zettel/model";
import { registerTableIsland, tableIsland, isRowDead, isColDead, isMergeDead, type TableProps } from "./index.js";

registerTableIsland();

// Island registers are decided by the transaction's clock first, the writer's name only on a tie:
// `z` (sorts high) writes at clock 1, `a` (sorts low) writes the opposite at clock 2, and `a` wins
// in either arrival order.
const T = pid("t", 1);
const R = pid("r", 1);
const C = pid("c", 1);
const M = pid("m", 1);

const seed = (): Doc => {
  const t = tableIsland(T, [pid("r", 0), R], [pid("c", 0), C]);
  const props = { ...(t.props as unknown as TableProps), merges: [{ id: M, anchorRow: pid("r", 0), anchorCol: pid("c", 0), rows: [pid("r", 0), R], cols: [pid("c", 0)] }] };
  return doc(marker(pid("p", 0), "paragraph"), { ...t, props: props as unknown as typeof t.props });
};

const write = (agent: string, clock: number, change: Record<string, unknown>): Transaction =>
  tx({ agent, origin: "test", clock }, { op: "island", islandId: T, change });

const propsOf = (d: Doc): TableProps => requireIsland(d, T).island.props as unknown as TableProps;

const bothOrders = (z: Transaction, a: Transaction): [Doc, Doc] => [apply(apply(seed(), z), a), apply(apply(seed(), a), z)];

describe("table liveness registers: clock, then name", () => {
  const cases: [string, string, (id: PositionId, d: Doc) => boolean, PositionId][] = [
    ["row", "setRowLiveness", (id, d) => isRowDead(requireIsland(d, T).island, id), R],
    ["column", "setColLiveness", (id, d) => isColDead(requireIsland(d, T).island, id), C],
    ["merge", "setMergeLiveness", (id, d) => isMergeDead(requireIsland(d, T).island, id), M],
  ];
  for (const [name, kind, dead, id] of cases) {
    test(`${name}: the later clock wins over the higher name, in both orders`, () => {
      const z = write("z", 1, { kind, id, deleted: true, livenessId: pid("z", 5) });
      const a = write("a", 2, { kind, id, deleted: false, livenessId: pid("a", 5) });
      const [zThenA, aThenZ] = bothOrders(z, a);
      expect(dead(id, zThenA)).toBe(false);
      expect(dead(id, aThenZ)).toBe(false);
      expect(serialize(zThenA)).toEqual(serialize(aThenZ));
    });
  }
  test("the stored livenessId carries the winning clock", () => {
    const a = write("a", 2, { kind: "setRowLiveness", id: R, deleted: true, livenessId: pid("a", 5) });
    const entry = Object.values(propsOf(apply(seed(), a)).rowLiveness!)[0]!;
    expect(entry.livenessId).toEqual({ agent: "a", counter: 5, clock: 2 });
  });
});

// A register's stamp carries the TRANSACTION's clock and nothing else: a clock that rode in on the
// change's id (a peer's clockless transaction, or JSON `1e999` read as Infinity) is not stored, so
// the carried high-water mark stays the one a cold walk finds and `serialize` cannot throw.
describe("table liveness registers: a clock on the change's id is not stored", () => {
  const regs: [string, keyof TableProps, PositionId][] = [
    ["setRowLiveness", "rowLiveness", R], ["setColLiveness", "colLiveness", C], ["setMergeLiveness", "mergeLiveness", M],
  ];
  for (const [kind, field, id] of regs) {
    for (const bad of [50, Infinity]) {
      test(`${kind}: a clockless change whose id carries clock ${bad}`, () => {
        const before = seed();
        expect(highClock(before)).toBe(0);
        const after = apply(before, tx({ agent: "p", origin: "peer" },
          { op: "island", islandId: T, change: { kind, id, deleted: true, livenessId: { agent: "p", counter: 5, clock: bad } } }));
        const entry = Object.values(propsOf(after)[field] as Record<string, { livenessId: PositionId }>)[0]!;
        expect(entry.livenessId).toEqual({ agent: "p", counter: 5 });
        expect("clock" in entry.livenessId).toBe(false);
        expect(() => serialize(after)).not.toThrow();
        expect(highClock(after)).toBe(highClock(deserialize(serialize(after))));
      });
    }
  }
});
