import { expect, test } from "vitest";
import { pid, text, marker, doc, applyOp, addMark, island, inlineObject } from "@zettel/model";
import { tableIsland, registerBuiltinIslandsForTest, cellKey } from "@zettel/test-islands";
import { project } from "./project.js";
import type { TextNode } from "./tree.js";
import { rootBlocks } from "./tree.js";

registerBuiltinIslandsForTest();

test("segments text under paragraph markers", () => {
  const d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi"),
                marker(pid("a", 3), "paragraph"), text(pid("a", 4), "yo"));
  const tree = project(d);
  expect(rootBlocks(tree).map((b) => b.inline.filter((c) => c.kind === "text").map((c) => (c as TextNode).text).join(""))).toEqual(["hi", "yo"]);
});

test("empty document projects one implicit paragraph", () => {
  expect(project(doc()).children).toHaveLength(1);
  expect(rootBlocks(project(doc()))[0]!.inline).toEqual([]);
});

test("leading text with no marker gets an implicit paragraph", () => {
  const d = doc(text(pid("a", 0), "loose"));
  expect((rootBlocks(project(d))[0]!.inline[0]! as TextNode).text).toBe("loose");
});

test("orphaned parent does not throw and lands at root", () => {
  const d = doc(marker(pid("a", 0), "paragraph", {}, pid("z", 99)), text(pid("a", 1), "x"));
  expect(() => project(d)).not.toThrow();
  expect(project(d).children).toHaveLength(1);
});

test("project splits text into styled segments at mark boundaries", () => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcd")); // offsets: marker@0, a@1..d@4
  d = applyOp(d, addMark(d, 2, 4, "bold", pid("a", 5), true)); // bold over 'bc' (offsets 2..3)
  const block = rootBlocks(project(d))[0]!;
  expect(block.inline.map((c) => [(c as TextNode).text, (c as TextNode).attrs])).toEqual([
    ["a", {}],
    ["bc", { bold: true }],
    ["d", {}],
  ]);
});

test("project renders an island with recursively projected slots", () => {
  const inner = doc(marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hi"));
  const d = doc(marker(pid("a", 0), "paragraph"), island(pid("a", 1), "figure", {}, { caption: inner }));
  const block = rootBlocks(project(d))[0]!;
  const isl = block.inline.find((c) => c.kind === "island")!;
  expect(isl.islandType).toBe("figure");
  expect(((rootBlocks(isl.slots.caption!)[0]!.inline[0]!) as TextNode).text).toBe("hi");
});

test("project renders a table island as projected cells under its slots", () => {
  const t = tableIsland(pid("t", 0), [pid("r", 0)], [pid("c", 0), pid("c", 1)], {
    [cellKey(pid("r", 0), pid("c", 0))]: doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "A")),
  });
  const d = doc(marker(pid("p", 0), "paragraph"), t);
  const isl = rootBlocks(project(d))[0]!.inline.find((c) => c.kind === "island")!;
  const written = isl.slots[cellKey(pid("r", 0), pid("c", 0))]!;
  const unwritten = isl.slots[cellKey(pid("r", 0), pid("c", 1))]!;
  expect(Object.keys(isl.slots)).toHaveLength(2);        // 1 row x 2 cols
  expect(((rootBlocks(written)[0]!.inline[0]!) as TextNode).text).toBe("A");
  // empty cell projects like an empty doc: one implicit empty paragraph
  expect(unwritten.children).toHaveLength(1);
  expect(unwritten.children[0]!.blockType).toBe("paragraph");
  expect(rootBlocks(unwritten)[0]!.inline).toEqual([]);
});

test("nests markers under their parent", () => {
  // list(L) > item(I1)"a", item(I2)"b"
  const d = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "a"),
    marker(pid("a", 3), "list-item", {}, pid("a", 0)), text(pid("a", 4), "b"),
  );
  const root = project(d);
  expect(root.children).toHaveLength(1);           // just the list at root
  const list = root.children[0]!;
  expect(list.blockType).toBe("list");
  expect(list.children.map((b) => b.inline[0] && (b.inline[0] as any).text)).toEqual(["a", "b"]);
});

// An orphaned block is still re-homed to root — but a `list-item` may not LIVE at root
// (the schema's nesting rule), so the reading encloses it in a shadow container rather than emitting a
// structurally invalid tree. See shadow-containment.test.ts for the full contract.
test("orphaned parent re-homes the block to root, enclosed so root stays valid", () => {
  const d = doc(marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "x"));
  const root = project(d);
  expect(root.children).toHaveLength(1);
  const shadow = root.children[0]!;
  expect(shadow.kind).toBe("shadow");
  expect(shadow.blockType).toBe("list");           // no evidence of an ordered parent
  expect(shadow.children).toHaveLength(1);
  expect(shadow.children[0]!.inline[0] && (shadow.children[0]!.inline[0] as any).text).toBe("x");
});

test("a parent cycle does not throw and flattens to root", () => {
  const d = doc(
    marker(pid("a", 0), "list-item", {}, pid("a", 1)),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
  );
  expect(() => project(d)).not.toThrow();
  // Both break to root; each is enclosed under the container implied by its OWN declared
  // parent, so the two do not merge into one list.
  const kids = project(d).children;
  expect(kids).toHaveLength(2);
  expect(kids.every((c) => c.kind === "shadow" && c.children.length === 1)).toBe(true);
});

test("invalid nesting promotes the block to root", () => {
  // a heading parented under a paragraph (paragraph is a leaf, cannot contain blocks)
  const d = doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "p"),
    marker(pid("a", 2), "heading", {}, pid("a", 0)), text(pid("a", 3), "h"),
  );
  const root = project(d);
  expect(root.children).toHaveLength(2);           // heading promoted to root, not nested under paragraph
  expect(root.children.map((b) => b.blockType)).toEqual(["paragraph", "heading"]);
});

test("valid nesting is preserved (list-item under list)", () => {
  const d = doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "x"));
  const root = project(d);
  expect(root.children).toHaveLength(1);
  expect(root.children[0]!.children).toHaveLength(1); // list-item nested under list
});

test("projection ignores tombstoned runs", () => {
  const d = doc(
    marker(pid("a", 0), "paragraph"),
    { kind: "text", startId: pid("a", 1), text: "X", attrs: {}, deleted: true }, // dead
    text(pid("a", 2), "ab"),
  );
  const block = rootBlocks(project(d))[0]!;
  expect(block.inline.map((i) => ("text" in i ? i.text : "")).join("")).toBe("ab"); // dead X not rendered
});
