import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, marker, doc, island, inlineObject } from "./fixtures.js";
import { positionCount, positionIdAt, offsetOf, materialize } from "./doc.js";

const d = doc(
  marker(pid("a", 0), "paragraph"),
  text(pid("a", 1), "hi"),
);

test("positionCount sums run lengths (marker = 1, text = code units)", () => {
  expect(positionCount(d)).toBe(3); // marker + 'h' + 'i'
});

test("positionIdAt walks into text runs by code-unit offset", () => {
  expect(positionIdAt(d, 0)).toEqual(pid("a", 0)); // marker
  expect(positionIdAt(d, 1)).toEqual(pid("a", 1)); // 'h'
  expect(positionIdAt(d, 2)).toEqual(pid("a", 2)); // 'i'
});

test("offsetOf finds a position inside a run", () => {
  expect(offsetOf(d, pid("a", 2))).toBe(2);
  expect(offsetOf(d, pid("a", 9))).toBeNull();
});

test("materialize renders text with marker sentinels", () => {
  expect(materialize(d)).toBe(" hi");
});

test("islands and inline objects are single-position atoms", () => {
  const d = doc(text(pid("a", 0), "a"), island(pid("a", 1), "figure"), inlineObject(pid("a", 2), "mention"), text(pid("a", 3), "b"));
  expect(positionCount(d)).toBe(4);
  expect(positionIdAt(d, 1)).toEqual(pid("a", 1)); // island
  expect(positionIdAt(d, 2)).toEqual(pid("a", 2)); // inline object
  expect(offsetOf(d, pid("a", 1))).toBe(1);
  expect(materialize(d)).toBe("a￼￼b");
});
