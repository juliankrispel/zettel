import { expect, test } from "vitest";
import { pid, pidCompare, pidEquals, serializePositionId, withClock, stampCompare, stampEquals } from "./ids.js";

test("a higher clock beats a higher name", () => {
  expect(stampCompare(withClock(pid("a", 1), 2), withClock(pid("z", 9), 1))).toBeGreaterThan(0);
});
test("equal clocks fall back to pidCompare", () => {
  expect(stampCompare(withClock(pid("a", 1), 3), withClock(pid("z", 1), 3))).toBe(pidCompare(pid("a", 1), pid("z", 1)));
});
test("a missing clock is clock zero", () => {
  expect(stampCompare(pid("z", 9), withClock(pid("a", 1), 1))).toBeLessThan(0);
  expect(stampCompare(pid("a", 1), pid("z", 1))).toBe(pidCompare(pid("a", 1), pid("z", 1)));
});
test("withClock leaves the id untouched at clock zero", () => {
  const id = pid("a", 1);
  expect(withClock(id, 0)).toBe(id);
  expect(withClock(id, undefined)).toBe(id);
  expect("clock" in withClock(id, 0)).toBe(false);
});
test("identity ignores the clock", () => {
  expect(pidEquals(withClock(pid("a", 1), 7), pid("a", 1))).toBe(true);
  expect(serializePositionId(withClock(pid("a", 1), 7))).toBe(serializePositionId(pid("a", 1)));
  expect(stampEquals(withClock(pid("a", 1), 7), pid("a", 1))).toBe(false);
});
