import { expect, test } from "vitest";
import { apply, deserialize, doc, highClock, island, marker, pid, requireIsland, serialize, tx, type Doc } from "@zettel/model";
import { registerFigureIsland } from "./index.js";

registerFigureIsland();

// The width register is decided by clock, then name: `z` writes 320 at clock 1, `a` writes 240 at
// clock 2, and 240 stands in either arrival order.
test("width: the later clock wins over the higher name, in both orders", () => {
  const id = pid("image", 1);
  const seed = doc(marker(pid("image", 0), "paragraph"), island(id, "figure", {}, {}));
  const write = (agent: string, clock: number, width: number) =>
    tx({ agent, origin: "test", clock }, { op: "island", islandId: id, change: { kind: "setWidth", width, id: pid(agent, 5) } });
  const z = write("z", 1, 320);
  const a = write("a", 2, 240);
  const props = (d: Doc) => requireIsland(d, id).island.props;
  const zThenA = apply(apply(seed, z), a);
  const aThenZ = apply(apply(seed, a), z);
  expect(props(zThenA)["width"]).toBe(240);
  expect(props(aThenZ)["width"]).toBe(240);
  expect(props(zThenA)["widthId"]).toEqual({ agent: "a", counter: 5, clock: 2 });
  expect(serialize(zThenA)).toEqual(serialize(aThenZ));
});

// The width stamp carries the TRANSACTION's clock and nothing else: a clock that rode in on the
// change's id (a peer's clockless transaction, or JSON `1e999` read as Infinity) is not stored, so
// the carried high-water mark stays the one a cold walk finds and `serialize` cannot throw.
for (const bad of [50, Infinity]) {
  test(`width: a clockless change whose id carries clock ${bad} stores no clock`, () => {
    const id = pid("image", 1);
    const before: Doc = doc(marker(pid("image", 0), "paragraph"), island(id, "figure", {}, {}));
    expect(highClock(before)).toBe(0);
    const after = apply(before, tx({ agent: "p", origin: "peer" },
      { op: "island", islandId: id, change: { kind: "setWidth", width: 240, id: { agent: "p", counter: 5, clock: bad } } }));
    const widthId = requireIsland(after, id).island.props["widthId"] as object;
    expect(widthId).toEqual({ agent: "p", counter: 5 });
    expect("clock" in widthId).toBe(false);
    expect(() => serialize(after)).not.toThrow();
    expect(highClock(after)).toBe(highClock(deserialize(serialize(after))));
  });
}
