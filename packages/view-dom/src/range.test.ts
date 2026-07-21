// @vitest-environment jsdom
import { expect, test } from "vitest";
import { doc, marker, text, pid } from "@zettel/model";
import { project } from "@zettel/projection";
import { render } from "./render.js";
import { offsetToDomPoint } from "./selection.js";
import { targetRangeToModel, type StaticRangeLike } from "./range.js";

// Fixture: two paragraph blocks, "ab" and "cd" (same shape as input.test.ts's
// twoBlockDoc). Live offsets: 0=marker(block1) 1='a' 2='b' 3=marker(block2) 4='c' 5='d'
const twoBlockDoc = () =>
  doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab"),
    marker(pid("a", 20), "paragraph"), text(pid("a", 21), "cd"),
  );

test("targetRangeToModel resolves a range within one block", () => {
  const d = twoBlockDoc();
  const { map } = render(d, project(d));
  // "a" to "ab" -- offsets 1 to 2, both inside block1's text node
  const start = offsetToDomPoint(d, map, 1);
  const end = offsetToDomPoint(d, map, 2);
  const r: StaticRangeLike = { startContainer: start.node, startOffset: start.offset, endContainer: end.node, endOffset: end.offset };
  expect(targetRangeToModel(r, d, map)).toEqual({ lo: 1, hi: 2 });
});

test("targetRangeToModel resolves a range spanning two blocks", () => {
  const d = twoBlockDoc();
  const { map } = render(d, project(d));
  // offset 2 (after 'a', before 'b' in block1) to offset 5 (after 'c', before 'd' in block2)
  const start = offsetToDomPoint(d, map, 2);
  const end = offsetToDomPoint(d, map, 5);
  const r: StaticRangeLike = { startContainer: start.node, startOffset: start.offset, endContainer: end.node, endOffset: end.offset };
  expect(targetRangeToModel(r, d, map)).toEqual({ lo: 2, hi: 5 });
});

test("targetRangeToModel resolves a collapsed range to lo === hi", () => {
  const d = twoBlockDoc();
  const { map } = render(d, project(d));
  const p = offsetToDomPoint(d, map, 4);
  const r: StaticRangeLike = { startContainer: p.node, startOffset: p.offset, endContainer: p.node, endOffset: p.offset };
  expect(targetRangeToModel(r, d, map)).toEqual({ lo: 4, hi: 4 });
});

test("targetRangeToModel normalizes a reversed range (end before start in DOM order)", () => {
  const d = twoBlockDoc();
  const { map } = render(d, project(d));
  const hiPoint = offsetToDomPoint(d, map, 5);
  const loPoint = offsetToDomPoint(d, map, 2);
  // Deliberately swapped: startContainer/startOffset carry the LATER model offset.
  const r: StaticRangeLike = { startContainer: hiPoint.node, startOffset: hiPoint.offset, endContainer: loPoint.node, endOffset: loPoint.offset };
  expect(targetRangeToModel(r, d, map)).toEqual({ lo: 2, hi: 5 });
});
