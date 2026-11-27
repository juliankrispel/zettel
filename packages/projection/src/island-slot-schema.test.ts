import { beforeAll, expect, test } from "vitest";
import { apply, createSchema, defineBlock, doc, island, marker, pid, spliceAt, text, tx, type Doc } from "@zettel/model";
import { commentThreadIsland, registerCommentIsland } from "@zettel/test-islands";
import { project } from "./project.js";
import { projector } from "./projector.js";
import type { IslandNode, ProjTree } from "./tree.js";

// An island slot's content is read with the same schema as the doc that holds it. The slot
// below holds a list inside a quote: the default schema allows that, `strict` does not, so a
// slot read with the wrong schema keeps the list inside the quote.

beforeAll(() => registerCommentIsland());

const strict = createSchema({ name: "strict", version: 1, textBlock: "paragraph", use: [
  defineBlock("paragraph"), defineBlock("list", { text: false, contains: ["list-item"] }),
  defineBlock("list-item", { contains: ["paragraph"], defaultContainer: "list" }),
  defineBlock("blockquote", { contains: ["paragraph"] }),
] });

// blockquote > list > list-item "x"
const slotBody = (): Doc => doc(
  marker(pid("s", 0), "blockquote"),
  marker(pid("s", 1), "list", {}, pid("s", 0)),
  marker(pid("s", 2), "list-item", {}, pid("s", 1)),
  text(pid("s", 3), "x"),
);

const outer = (isl: ReturnType<typeof island>): Doc =>
  doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "host"), isl);

const slotTopLevel = (t: ProjTree, slot: string): string[] => {
  const host = t.children[0];
  if (host?.kind !== "block") throw new Error("expected a block at root");
  const isl = host.inline.find((n): n is IslandNode => n.kind === "island");
  if (isl === undefined) throw new Error("expected an island in the host block");
  const tree = isl.slots[slot];
  if (tree === undefined) throw new Error(`expected a slot "${slot}"`);
  return tree.children.map((c) => c.blockType);
};

const fixtures = {
  // A registered island type: its projection facet reads the slot through the callback it is handed.
  registered: { d: outer(commentThreadIsland(pid("c", 0), slotBody())), slot: "body" },
  // An island type nothing registered: the reading projects each slot itself.
  unregistered: { d: outer(island(pid("c", 0), "no-such-island", {}, { cell: slotBody() })), slot: "cell" },
};

for (const [name, { d, slot }] of Object.entries(fixtures)) {
  test(`${name} island: the slot reads under the default schema, and is corrected by a custom one, through project`, () => {
    expect(slotTopLevel(project(d), slot)).toEqual(["blockquote"]);
    expect(slotTopLevel(project(d, undefined, { schema: strict }), slot)).toEqual(["blockquote", "list"]);
  });

  test(`${name} island: the slot is corrected by a custom schema through one projector, across an edit`, () => {
    const p = projector(strict);
    expect(slotTopLevel(p.project(d), slot)).toEqual(["blockquote", "list"]);
    const d1 = apply(d, tx({ origin: "t", agent: "t" }, spliceAt(d, 2, 0, [text(pid("e", 0), "!")]))); // type in the host block
    expect(slotTopLevel(p.project(d1), slot)).toEqual(["blockquote", "list"]);
    expect(slotTopLevel(projector().project(d1), slot)).toEqual(["blockquote"]);
  });
}
