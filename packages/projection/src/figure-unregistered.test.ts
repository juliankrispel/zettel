import { describe, expect, test } from "vitest";
import { pid, marker, text, doc, apply, tx, setIslandAttr, island } from "@zettel/model";
import { figureIsland, testSchema } from "@zettel/test-islands";
import { project } from "./project.js";
import { projector } from "./projector.js";
import { corrections } from "./repairs.js";
import { getIslandProjection } from "./island-registry.js";
import { rootBlocks, type IslandNode, type ProjTree } from "./tree.js";
import type { TextNode } from "./tree.js";

// Nothing in this file registers the figure: core's fallback reads it like any island type.
const FIG = pid("f", 0);
const media = doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG"));
const caption = doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP"));
const withWidth = (d: ReturnType<typeof doc>) => apply(d, tx({ peer: "a", origin: "test" }, setIslandAttr(FIG, "width", 240, pid("a", 1))));

const figureOf = (tree: ProjTree): IslandNode =>
  rootBlocks(tree)[0]!.inline.find((c): c is IslandNode => c.kind === "island")!;
const textOf = (tree: ProjTree): string => (rootBlocks(tree)[0]!.inline[0] as TextNode).text;

const readers: [string, (d: ReturnType<typeof doc>) => ProjTree][] = [
  ["project", (d) => project(d, undefined, { schema: testSchema })],
  ["projector", (d) => projector(testSchema).project(d)],
];

describe.each(readers)("%s", (_name, read) => {
  test("a figure is projected with no registration: its stored slots under their keys, its attrs, and nothing for a slot it does not store", () => {
    expect(getIslandProjection("figure")).toBeUndefined();
    const full = withWidth(doc(marker(pid("p", 0), "paragraph"), figureIsland(FIG, media, caption)));
    const node = figureOf(read(full));
    expect(Object.keys(node.slots).sort()).toEqual(["caption", "media"]);
    expect(textOf(node.slots["media"]!)).toBe("IMG");
    expect(textOf(node.slots["caption"]!)).toBe("CAP");
    expect(node.attrs).toEqual({ width: 240 });

    const uncaptioned = doc(marker(pid("p", 0), "paragraph"), island(FIG, "figure", {}, { media }));
    expect(Object.keys(figureOf(read(uncaptioned)).slots)).toEqual(["media"]);
    const bare = doc(marker(pid("p", 0), "paragraph"), island(FIG, "figure", { asset: "x" }, {}));
    expect(figureOf(read(bare)).slots).toEqual({});
  });
});

test("repairs reach a figure's stored slots with no registration", () => {
  const bad = doc(
    marker(pid("s", 0), "list-item"),
    marker(pid("s", 1), "blockquote", {}, pid("s", 0)),
    text(pid("s", 2), "x"),
  );
  const d = doc(figureIsland(FIG, media, bad));
  expect(getIslandProjection("figure")).toBeUndefined();
  const rep = corrections(d).find((r) => r.reason === "invalid-nesting");
  expect(rep).toBeDefined();
  expect(rep!.tx.ops[0]!.path).toEqual([{ islandId: FIG, slotId: "caption" }]);
  expect(corrections(apply(d, rep!.tx)).some((r) => r.reason === "invalid-nesting")).toBe(false);
});
