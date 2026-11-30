import { beforeAll, expect, test } from "vitest";
import { apply, createSchema, defineBlock, doc, island, marker, pid, spliceAt, text, tx, type Doc } from "@zettel/model";
import { probeIsland, registerProbeIsland } from "@zettel/test-islands";
import { project } from "./project.js";
import { projector } from "./projector.js";
import type { IslandNode, ProjTree } from "./tree.js";

// An island slot's content is read with the same schema as the doc that holds it. The slot
// below holds a list inside a quote: the default schema allows that, `strict` does not, so a
// slot read with the wrong schema keeps the list inside the quote.

beforeAll(() => registerProbeIsland());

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
  registered: { d: outer(probeIsland(pid("c", 0), slotBody())), slot: "body" },
  // An island type nothing registered: the reading projects each slot itself.
  unregistered: { d: outer(island(pid("c", 0), "no-such-island", {}, { cell: slotBody() })), slot: "cell" },
};

// A slot id is data: one keyed "__proto__" is an ordinary slot, in both readings.
const protoSlotDoc = (): Doc => outer(island(pid("c", 0), "no-such-island", {}, Object.fromEntries([
  ["__proto__", doc(marker(pid("s", 0), "paragraph"), text(pid("s", 1), "hi"))],
])));

const protoSlotText = (t: ProjTree): string => {
  const host = t.children[0];
  if (host?.kind !== "block") throw new Error("expected a block at root");
  const isl = host.inline.find((n): n is IslandNode => n.kind === "island");
  if (isl === undefined) throw new Error("expected an island in the host block");
  expect([Object.prototype, null]).toContain(Object.getPrototypeOf(isl.slots));
  expect(Object.hasOwn(isl.slots, "__proto__")).toBe(true);
  const tree = Object.getOwnPropertyDescriptor(isl.slots, "__proto__")?.value as ProjTree;
  const para = tree.children[0];
  if (para?.kind !== "block") throw new Error("expected a block in the slot");
  return para.inline.map((n) => (n.kind === "text" ? n.text : "")).join("");
};

test("a slot keyed __proto__ survives project", () => {
  expect(protoSlotText(project(protoSlotDoc()))).toBe("hi");
});

test("a slot keyed __proto__ survives the incremental projector", () => {
  expect(protoSlotText(projector().project(protoSlotDoc()))).toBe("hi");
});

for (const [name, { d, slot }] of Object.entries(fixtures)) {
  test(`${name} island: the slot reads under the default schema, and is corrected by a custom one, through project`, () => {
    expect(slotTopLevel(project(d), slot)).toEqual(["blockquote"]);
    expect(slotTopLevel(project(d, undefined, { schema: strict }), slot)).toEqual(["blockquote", "list"]);
  });

  test(`${name} island: the slot is corrected by a custom schema through one projector, across an edit`, () => {
    const p = projector(strict);
    expect(slotTopLevel(p.project(d), slot)).toEqual(["blockquote", "list"]);
    const d1 = apply(d, tx({ origin: "t", peer: "t" }, spliceAt(d, 2, 0, [text(pid("e", 5), "!")]))); // type in the host block
    expect(slotTopLevel(p.project(d1), slot)).toEqual(["blockquote", "list"]);
    expect(slotTopLevel(projector().project(d1), slot)).toEqual(["blockquote"]);
  });
}
