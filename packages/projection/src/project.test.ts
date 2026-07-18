import { expect, test } from "vitest";
import { pid, text, marker, doc, applyOp, addMark } from "@zettel/model";
import { project } from "./project.js";

test("segments text under paragraph markers", () => {
  const d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi"),
                marker(pid("a", 3), "paragraph"), text(pid("a", 4), "yo"));
  const tree = project(d);
  expect(tree.children.map((b) => b.children.map((c) => c.text).join(""))).toEqual(["hi", "yo"]);
});

test("empty document projects one implicit paragraph", () => {
  expect(project(doc()).children).toHaveLength(1);
  expect(project(doc()).children[0]!.children).toEqual([]);
});

test("leading text with no marker gets an implicit paragraph", () => {
  const d = doc(text(pid("a", 0), "loose"));
  expect(project(d).children[0]!.children[0]!.text).toBe("loose");
});

test("orphaned parent does not throw and lands at root", () => {
  const d = doc(marker(pid("a", 0), "paragraph", {}, pid("z", 99)), text(pid("a", 1), "x"));
  expect(() => project(d)).not.toThrow();
  expect(project(d).children).toHaveLength(1);
});

test("project splits text into styled segments at mark boundaries", () => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcd")); // offsets: marker@0, a@1..d@4
  d = applyOp(d, addMark(d, 2, 4, "bold", pid("a", 5), true)); // bold over 'bc' (offsets 2..3)
  const block = project(d).children[0]!;
  expect(block.children.map((c) => [c.text, c.attrs])).toEqual([
    ["a", {}],
    ["bc", { bold: true }],
    ["d", {}],
  ]);
});
