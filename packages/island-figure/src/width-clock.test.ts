import { expect, test } from "vitest";
import { apply, doc, island, marker, pid, requireIsland, serialize, tx, type Doc } from "@zettel/model";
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
