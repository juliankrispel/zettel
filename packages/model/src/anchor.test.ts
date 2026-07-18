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

test("resolveAnchor re-anchors to the collapse point when ref is deleted", () => {
  // a:1 is genuinely absent: two runs skip counter 1 (base was "abc", 'b'=a:1 deleted).
  const deleted = doc(text(pid("a", 0), "a"), text(pid("a", 2), "c"));
  // anchor was (ref a:1, after) = "between b and c"; after deleting b it collapses
  // to "between a and c" = offset 1.
  expect(resolveAnchor(deleted, { ref: pid("a", 1), bias: "after" })).toBe(1);
});
