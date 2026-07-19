import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, marker, doc, island, inlineObject } from "./fixtures.js";
import { positionCount, positionIdAt, offsetOf, materialize, isDeleted } from "./doc.js";
import { runLength, liveLength } from "./runs.js";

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

test("a dead run has liveLength 0 but retains full runLength", () => {
  const dead = { kind: "text", startId: pid("a", 0), text: "ab", attrs: {}, deleted: true } as const;
  expect(runLength(dead)).toBe(2);
  expect(liveLength(dead)).toBe(0);
});

test("positionCount/materialize skip dead runs; offsetOf gives the collapse point for a dead id", () => {
  const d = doc(
    { kind: "text", startId: pid("b", 0), text: "B", attrs: {}, deleted: true } as const,
    text(pid("a", 0), "A"),
  );
  expect(positionCount(d)).toBe(1); // only A is live
  expect(materialize(d)).toBe("A");
  expect(offsetOf(d, pid("a", 0))).toBe(0); // A at live offset 0
  expect(offsetOf(d, pid("b", 0))).toBe(0); // dead B collapses to live offset 0 (before A)
  expect(isDeleted(d, pid("b", 0))).toBe(true);
  expect(isDeleted(d, pid("a", 0))).toBe(false);
});
