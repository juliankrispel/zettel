import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { anchorAt, resolveAnchor } from "./anchor.js";

const d = doc(text(pid("a", 0), "abc"));

test("anchorAt at offset 0 refers to doc-start", () => {
  expect(anchorAt(d, 0, "before")).toEqual({ ref: "doc-start", bias: "before" });
});

test("anchorAt refers to the position immediately left", () => {
  expect(anchorAt(d, 2, "after")).toEqual({ ref: pid("a", 1), bias: "after" });
});

test("resolveAnchor round-trips within one version", () => {
  for (let o = 0; o <= 3; o++) expect(resolveAnchor(d, anchorAt(d, o, "after"))).toBe(o);
});

test("resolveAnchor re-anchors when ref is gone", () => {
  const deleted = doc(text(pid("a", 0), "ac")); // 'b' (id a:1) removed
  // anchor was (ref a:1, after) meaning 'between b and c'; now a:1='c' at offset 1 -> just after is offset 2
  expect(resolveAnchor(deleted, { ref: pid("a", 1), bias: "after" })).toBe(2);
});
