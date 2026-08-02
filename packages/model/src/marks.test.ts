import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { applyOp, spliceAt } from "./ops.js";
import { attributesAt, addMark, removeMark } from "./marks.js";

const base = doc(text(pid("base", 0), "abcd")); // offsets 0..3

test("addMark makes attributesAt report the value over its span", () => {
  const d = applyOp(base, addMark(base, 1, 3, "bold", pid("a", 0), true));
  expect(attributesAt(d, 0)).toEqual({});          // before span
  expect(attributesAt(d, 1)).toEqual({ bold: true }); // in [1,3)
  expect(attributesAt(d, 2)).toEqual({ bold: true });
  expect(attributesAt(d, 3)).toEqual({});          // end exclusive
});

test("a later removeMark overrides an earlier addMark (LWW by op id)", () => {
  let d = applyOp(base, addMark(base, 0, 4, "bold", pid("a", 0), true));
  d = applyOp(d, removeMark(d, 0, 4, "bold", pid("a", 1))); // a:1 > a:0
  expect(attributesAt(d, 2)).toEqual({});
});

test("an earlier op never overrides a later one regardless of apply order", () => {
  let d = applyOp(base, removeMark(base, 0, 4, "bold", pid("a", 5)));
  d = applyOp(d, addMark(d, 0, 4, "bold", pid("a", 1), true)); // a:1 < a:5 -> remove still wins
  expect(attributesAt(d, 2)).toEqual({});
});

test("valued marks carry their value", () => {
  const d = applyOp(base, addMark(base, 0, 2, "link", pid("a", 0), "http://x"));
  expect(attributesAt(d, 1)).toEqual({ link: "http://x" });
});

test("code is non-expanding at its right edge, so typing after inline code exits it", () => {
  let d = applyOp(base, addMark(base, 1, 3, "code", pid("a", 0), true));
  d = applyOp(d, spliceAt(d, 3, 0, [text(pid("user", 0), "X")]));
  expect(attributesAt(d, 1)).toEqual({ code: true });
  expect(attributesAt(d, 2)).toEqual({ code: true });
  expect(attributesAt(d, 3)).toEqual({});
});

import { turnInto, indent, blockTypeAt, parentAt } from "./marks.js";
import { marker } from "./fixtures.js";
import { offsetOf } from "./doc.js";

test("turnInto overrides a marker's block type via a mark", () => {
  const d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi"));
  const d2 = applyOp(d, turnInto(d, pid("a", 0), "heading", pid("a", 3)));
  expect(blockTypeAt(d2, offsetOf(d2, pid("a", 0))!)).toBe("heading");
});

test("indent sets a marker's parent via a mark; 'root' clears it", () => {
  const d = doc(marker(pid("a", 0), "list-item"), marker(pid("a", 1), "list-item"));
  const withParent = applyOp(d, indent(d, pid("a", 1), pid("a", 0), pid("a", 3)));
  expect(parentAt(withParent, offsetOf(withParent, pid("a", 1))!)).toEqual(pid("a", 0));
  const rooted = applyOp(withParent, indent(withParent, pid("a", 1), "root", pid("a", 4)));
  expect(parentAt(rooted, offsetOf(rooted, pid("a", 1))!)).toBe("root");
});

test("concurrent turnInto resolves last-writer-wins", () => {
  const base = doc(marker(pid("a", 0), "paragraph"));
  const t1 = applyOp(base, turnInto(base, pid("a", 0), "heading", pid("a", 5)));
  const t2 = applyOp(t1, turnInto(t1, pid("a", 0), "quote", pid("a", 2))); // lower id -> heading (a:5) still wins
  expect(blockTypeAt(t2, offsetOf(t2, pid("a", 0))!)).toBe("heading");
});
