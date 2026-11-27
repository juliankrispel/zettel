import { expect, test } from "vitest";
import { apply, defineIslandModel, doc, getIslandModel, island, marker, pid, requireIsland, serialize, tx, type Doc, type IslandRun } from "./index.js";

// A facet written with two parameters ignores the clock; it must still converge in both orders
// and be handed the transaction's clock as the third argument by `applyOp`.
const TYPE = "clock-blind";
const seen: number[] = [];

test("a facet that ignores the clock still converges, and applyOp passes the clock", () => {
  defineIslandModel(TYPE, {
    applyChange: (isl: IslandRun, change: unknown) => {
      const c = change as { v: string; id: { peer: string; counter: number } };
      const prev = isl.props["by"] as string | undefined;
      const key = `${c.id.peer}:${c.id.counter}`;
      if (prev !== undefined && prev >= key) return isl;
      return { ...isl, props: { ...isl.props, v: c.v, by: key } };
    },
    fieldTouches: {},
  });
  const id = pid("i", 1);
  const seed: Doc = doc(marker(pid("p", 0), "paragraph"), island(id, TYPE, {}, {}));
  const w = (peer: string, clock: number, v: string) =>
    tx({ peer, origin: "test", clock }, { op: "island", islandId: id, change: { v, id: pid(peer, 5) } });
  const z = w("z", 1, "z"), a = w("a", 2, "a");
  const x = apply(apply(seed, z), a), y = apply(apply(seed, a), z);
  expect(requireIsland(x, id).island.props["v"]).toBe(requireIsland(y, id).island.props["v"]);
  expect(serialize(x)).toEqual(serialize(y));

  // and the clock reaches a three-parameter facet
  defineIslandModel("clock-spy", {
    applyChange: (isl: IslandRun, _c: unknown, clock: number) => { seen.push(clock); return isl; },
    fieldTouches: {},
  });
  const sid = pid("s", 1);
  apply(doc(marker(pid("p", 0), "paragraph"), island(sid, "clock-spy", {}, {})),
    tx({ peer: "a", origin: "test", clock: 7 }, { op: "island", islandId: sid, change: {} }),
  );
  apply(doc(marker(pid("p", 0), "paragraph"), island(sid, "clock-spy", {}, {})),
    tx({ peer: "a", origin: "test" }, { op: "island", islandId: sid, change: {} }),
  );
  expect(seen).toEqual([7, 0]);
  expect(getIslandModel("clock-spy")).toBeDefined();
});
