import { expect, test } from "vitest";
import { apply, createAllocator, doc, getIslandModel, invert, island, marker, pid, requireIsland, tx } from "@zettel/model";
import { registerFigureIsland } from "./index.js";

registerFigureIsland();
test("width writes converge, undo restores automatic sizing, and clocks expose the write", () => {
  const id = pid("image", 1);
  const seed = doc(marker(pid("image", 0), "paragraph"), island(id, "figure", {}, {}));
  const a = tx({ agent: "a", origin: "test" }, { op: "island", islandId: id,
    change: { kind: "setWidth", width: 320, id: pid("a", 5) } });
  const b = tx({ agent: "b", origin: "test" }, { op: "island", islandId: id,
    change: { kind: "setWidth", width: 240, id: pid("b", 5) } });
  const props = (d: typeof seed) => requireIsland(d, id).island.props;
  expect(props(apply(apply(seed, a), b))).toEqual(props(apply(apply(seed, b), a)));
  expect(props(apply(apply(seed, b), b))["width"]).toBe(240);
  const inverse = invert(a, seed, createAllocator("a", 6));
  expect(inverse.barrier).toBe(false);
  if (inverse.barrier) return;
  expect(props(apply(apply(seed, a), inverse.tx))["width"]).toBeNull();
  const facet = getIslandModel("figure")!;
  expect(facet.idsInChange!(a.ops[0]!.op === "island" ? a.ops[0]!.change : null)).toEqual([pid("a", 5)]);
  expect(facet.idsInProps!(props(apply(seed, a)))).toEqual([pid("a", 5)]);
});
