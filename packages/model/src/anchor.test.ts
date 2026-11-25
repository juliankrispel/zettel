import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { anchorAt, resolveAnchor } from "./anchor.js";
import { applyOp, spliceAt } from "./ops.js";
import { apply, tx } from "./transaction.js";

const d = doc(text(pid("a", 0), "abc"));

test("anchorAt at offset 0 refers to doc-start", () => {
  expect(anchorAt(d, 0, "after")).toEqual({ ref: "doc-start", bias: "after" });
});

test("anchorAt refers to the position immediately left", () => {
  expect(anchorAt(d, 2, "after")).toEqual({ ref: pid("a", 1), bias: "after" });
});

test("resolveAnchor round-trips within one version", () => {
  for (let o = 0; o <= 3; o++) expect(resolveAnchor(d, anchorAt(d, o, "after"))).toBe(o);
});

test("resolveAnchor re-anchors to the exact tombstone point when ref is deleted", () => {
  // a:1 ('b') is deleted and RETAINED as a tombstone (Slice 5: tombstone re-anchoring).
  const base = doc(text(pid("a", 0), "abc"));
  const deleted = applyOp(base, spliceAt(base, 1, 1, undefined, undefined, undefined, pid("del", 0)));
  // anchor was (ref a:1, after) = "between b and c"; after deleting b it collapses
  // to "between a and c" = offset 1 (dead ref: exact collapse point, bias has no live width).
  expect(resolveAnchor(deleted, { ref: pid("a", 1), bias: "after" })).toBe(1);
});

test("before/after round-trip identically on an unedited doc", () => {
  const d = doc(text(pid("a", 0), "abc"));
  for (let o = 0; o <= 3; o++) {
    expect(resolveAnchor(d, anchorAt(d, o, "after"))).toBe(o);
    expect(resolveAnchor(d, anchorAt(d, o, "before"))).toBe(o);
  }
});

test("bias diverges after an insert at the anchor point", () => {
  const d = doc(text(pid("a", 0), "ab")); // a:0='a', a:1='b'
  const aBefore = anchorAt(d, 1, "before"); // binds right neighbour a:1
  const aAfter = anchorAt(d, 1, "after");   // binds left neighbour a:0
  const d2 = apply(d, tx({ origin: "x", agent: "x" }, spliceAt(d, 1, 0, [text(pid("x", 0), "X")])));
  // "aXb": a:0@0, x:0@1, a:1@2
  expect(resolveAnchor(d2, aBefore)).toBe(2); // stayed right of X (before b)
  expect(resolveAnchor(d2, aAfter)).toBe(1);  // stayed left of X (after a)
});

test("doc-end anchor resolves to the position count", () => {
  const d = doc(text(pid("a", 0), "ab"));
  expect(anchorAt(d, 2, "before")).toEqual({ ref: "doc-end", bias: "before" });
  expect(resolveAnchor(d, { ref: "doc-end", bias: "before" })).toBe(2);
});
