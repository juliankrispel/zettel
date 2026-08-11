import { test, expect } from "vitest";
import { ticksFrom, clampPosition, stepPosition } from "./scrub.js";

const keys = [
  { seq: 1, agent: "julian", counter: 1 },
  { seq: 2, agent: "cc/one", counter: 2 },
  { seq: 3, agent: "julian", counter: 3 },
];

test("one tick per key, carrying its index and its agent's colour", () => {
  const ticks = ticksFrom(keys);
  expect(ticks.length).toBe(3);
  expect(ticks[0]!.index).toBe(0);
  expect(ticks[0]!.agent).toBe("julian");
  expect(ticks[0]!.color).toMatch(/^#[0-9a-f]{6}$/);
});

test("one identity, one colour -- the same agent gets the same colour across ticks", () => {
  const ticks = ticksFrom(keys);
  expect(ticks[0]!.color).toBe(ticks[2]!.color);
  expect(ticks[0]!.color).not.toBe(ticks[1]!.color);
});

test("clampPosition keeps a position inside [0, count]", () => {
  expect(clampPosition(-5, 3)).toBe(0);
  expect(clampPosition(99, 3)).toBe(3);
  expect(clampPosition(2, 3)).toBe(2);
});

test("stepPosition moves by delta and clamps at both ends", () => {
  expect(stepPosition(0, -1, 3)).toBe(0);
  expect(stepPosition(3, +1, 3)).toBe(3);
  expect(stepPosition(1, +1, 3)).toBe(2);
});
