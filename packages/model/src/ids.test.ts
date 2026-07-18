import { expect, test } from "vitest";
import { pid, pidEquals, pidCompare, createAllocator } from "./ids.js";

test("pidEquals compares agent and counter", () => {
  expect(pidEquals(pid("a", 1), pid("a", 1))).toBe(true);
  expect(pidEquals(pid("a", 1), pid("a", 2))).toBe(false);
  expect(pidEquals(pid("a", 1), pid("b", 1))).toBe(false);
});

test("pidCompare is a total order: agent then counter", () => {
  expect(pidCompare(pid("a", 5), pid("a", 6))).toBeLessThan(0);
  expect(pidCompare(pid("a", 9), pid("b", 0))).toBeLessThan(0);
  expect(pidCompare(pid("b", 0), pid("a", 9))).toBeGreaterThan(0);
  expect(pidCompare(pid("a", 1), pid("a", 1))).toBe(0);
});

test("allocator hands out sequential ids", () => {
  const alloc = createAllocator("a");
  expect(alloc.alloc(3)).toEqual([pid("a", 0), pid("a", 1), pid("a", 2)]);
  expect(alloc.alloc(2)).toEqual([pid("a", 3), pid("a", 4)]);
});
