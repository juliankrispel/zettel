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

test("observe bumps the high-water mark past a same-agent id, so subsequent alloc()s strictly dominate it", () => {
  const alloc = createAllocator("a", 1);
  alloc.observe(pid("a", 500));
  expect(alloc.alloc(1)).toEqual([pid("a", 501)]);
});

test("observe is a no-op for a lower-or-equal same-agent counter (never rewinds)", () => {
  const alloc = createAllocator("a", 1);
  alloc.alloc(10); // next is now 11
  alloc.observe(pid("a", 3)); // strictly behind -- must not rewind
  alloc.observe(pid("a", 10)); // still behind -- must not rewind
  expect(alloc.alloc(1)).toEqual([pid("a", 11)]);
});

test("observe is a no-op for a different agent (this allocator only ever mints under its own agent)", () => {
  const alloc = createAllocator("a", 1);
  alloc.observe(pid("peer", 9_999));
  expect(alloc.alloc(1)).toEqual([pid("a", 1)]);
});
