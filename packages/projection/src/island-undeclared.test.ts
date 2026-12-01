import { describe, expect, test } from "vitest";
import { pid, marker, text, doc, apply, tx, island, spliceAt, requireIsland, type Doc } from "@zettel/model";
import { project } from "./project.js";
import { projector } from "./projector.js";
import { rootBlocks, type IslandNode, type ProjTree, type TextNode } from "./tree.js";

const ID = pid("u", 0);
const slotDoc = (tag: string, body: string): Doc => doc(marker(pid(tag, 0), "paragraph"), text(pid(tag, 1), body));
const withIsland = (type: string, props: Record<string, unknown>, slots: Record<string, Doc>): Doc =>
  doc(marker(pid("p", 0), "paragraph"), island(ID, type, props, slots));

const islandOf = (tree: ProjTree): IslandNode => rootBlocks(tree)[0]!.inline.find((c): c is IslandNode => c.kind === "island")!;
const textOf = (tree: ProjTree): string => (rootBlocks(tree)[0]!.inline[0] as TextNode).text;

const readers: [string, () => (d: Doc) => ProjTree][] = [
  ["project", () => (d) => project(d)],
  ["projector", () => { const p = projector(); return (d) => p.project(d); }],
];

describe.each(readers)("%s", (_name, reader) => {
  test("an island type nobody declared is projected by its stored slots, drawn as the placeholder, and takes a path splice", () => {
    const read = reader();
    const d = withIsland("x-nobody", { n: 1 }, { left: slotDoc("l", "LEFT"), right: slotDoc("r", "RIGHT") });
    const node = islandOf(read(d));
    expect(node.islandType).toBe("x-nobody");
    expect(node.props).toEqual({ n: 1 });
    expect(Object.keys(node.slots).sort()).toEqual(["left", "right"]);
    expect(textOf(node.slots["left"]!)).toBe("LEFT");
    expect(textOf(node.slots["right"]!)).toBe("RIGHT");

    const path = [{ islandId: ID, slotId: "left" }];
    const op = { ...spliceAt(slotDoc("l", "LEFT"), 2, 0, [text(pid("a", 9), "!")]), path };
    const after = apply(d, tx({ peer: "a", origin: "test" }, op));
    expect(textOf(islandOf(read(after)).slots["left"]!)).toBe("L!EFT");
    expect(requireIsland(after, ID).island.slots["right"]).toBe(requireIsland(d, ID).island.slots["right"]);
  });

  test("a file card is projected with no slots when it stores none; a slot it does store is projected like any island's", () => {
    const read = reader();
    const props = { asset: `assets/${"a".repeat(64)}.bin`, name: "a.bin", bytes: 3 };
    const bare = islandOf(read(withIsland("file", props, {})));
    expect(bare.slots).toEqual({});
    expect(bare.props).toEqual(props);
    const stored = islandOf(read(withIsland("file", props, { note: slotDoc("n", "NOTE") })));
    expect(Object.keys(stored.slots)).toEqual(["note"]);
  });
});
