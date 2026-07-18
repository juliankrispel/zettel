import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { applyOp } from "./ops.js";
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
