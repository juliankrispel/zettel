import { expect, test } from "vitest";
import { createSchema, defineBlock, doc, marker, pid, text } from "@zettel/model";
import { project } from "./project.js";
import { projector } from "./projector.js";
import { diffReading } from "./diff-reading.js";
import type { ChangeSet } from "./change-set.js";
import type { ProjTree } from "./tree.js";

// A schema in which a quote may NOT hold a list (the default allows it).
const strict = createSchema({ name: "strict", version: 1, textBlock: "paragraph", use: [
  defineBlock("paragraph"), defineBlock("list", { text: false, contains: ["list-item"] }),
  defineBlock("list-item", { contains: ["paragraph"], defaultContainer: "list" }),
  defineBlock("blockquote", { contains: ["paragraph"] }),
] });

const topLevelTypes = (tree: ProjTree): string[] => tree.children.map((c) => c.blockType);

// A blockquote holding a list holding one list-item with text.
const d = doc(
  marker(pid("a", 0), "blockquote"),
  marker(pid("a", 1), "list", {}, pid("a", 0)),
  marker(pid("a", 2), "list-item", {}, pid("a", 1)),
  text(pid("a", 3), "x"),
);

test("the same doc reads differently under two schemas, in either order", () => {
  const underDefault = project(d);
  const underStrict = project(d, undefined, { schema: strict });
  expect(topLevelTypes(underDefault)).toEqual(["blockquote"]);
  expect(topLevelTypes(underStrict)).toEqual(["blockquote", "list"]); // the list is moved out
  expect(topLevelTypes(project(d))).toEqual(["blockquote"]); // not a cached strict tree
});

test("a projector is bound to its schema", () => {
  const a = projector(), b = projector(strict);
  expect(topLevelTypes(a.project(d))).toEqual(["blockquote"]);
  expect(topLevelTypes(b.project(d))).toEqual(["blockquote", "list"]);
  expect(topLevelTypes(a.project(d))).toEqual(["blockquote"]);
});

test("diffReading does not hand one schema's tree to another", () => {
  const changes: ChangeSet = { writes: [] };
  const one = diffReading(d, changes), two = diffReading(d, changes, undefined, strict);
  expect(topLevelTypes(one)).toEqual(["blockquote"]);
  expect(topLevelTypes(two)).toEqual(["blockquote", "list"]);
  expect(topLevelTypes(diffReading(d, changes))).toEqual(["blockquote"]);
});

test("a block typed like a prototype key is an ordinary unknown block", () => {
  const d2 = doc(marker(pid("a", 0), "constructor"), text(pid("a", 1), "x"));
  expect(() => project(d2)).not.toThrow();
  expect(project(d2).children.map((c) => c.blockType)).toEqual(["constructor"]);

  // As a parent it is an unknown block like any other: it keeps its child, and reading it does not throw.
  const d3 = doc(
    marker(pid("a", 0), "constructor"), text(pid("a", 1), "x"),
    marker(pid("a", 2), "paragraph", {}, pid("a", 0)), text(pid("a", 3), "y"),
  );
  expect(() => project(d3)).not.toThrow();
  expect(topLevelTypes(project(d3))).toEqual(["constructor"]);
  expect(project(d3).children[0]!.children.map((c) => c.blockType)).toEqual(["paragraph"]);
});
