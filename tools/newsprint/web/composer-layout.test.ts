// @vitest-environment jsdom
import { expect, test } from "vitest";
import { caretScrollTarget, composerHeightBounds } from "./composer-layout.ts";

test("composer height bounds reserve reading room and respect the rem caps", () => {
  expect(composerHeightBounds(900, 16)).toEqual({ min: 128, max: 352, initial: 160 });
  const medium = composerHeightBounds(400, 16);
  expect(medium).toMatchObject({ min: 128, initial: 160 });
  expect(medium.max).toBeCloseTo(232);

  // A very short viewport cannot manufacture the ordinary 8rem minimum; it yields to the
  // actual available height instead of forcing the reply surface off screen.
  expect(composerHeightBounds(100, 16)).toEqual({ min: 100, max: 100, initial: 100 });
});

test("a visible caret requests no scroll", () => {
  expect(caretScrollTarget({
    scrollTop: 120,
    scrollHeight: 600,
    clientHeight: 160,
    caretTop: 230,
    caretBottom: 248,
    visibleTop: 100,
    visibleBottom: 260,
  })).toBeNull();
});

test("an offscreen caret scrolls only far enough to regain its gutter", () => {
  expect(caretScrollTarget({
    scrollTop: 120,
    scrollHeight: 600,
    clientHeight: 160,
    caretTop: 275,
    caretBottom: 293,
    visibleTop: 100,
    visibleBottom: 260,
  })).toBe(163);

  expect(caretScrollTarget({
    scrollTop: 120,
    scrollHeight: 600,
    clientHeight: 160,
    caretTop: 92,
    caretBottom: 110,
    visibleTop: 100,
    visibleBottom: 260,
  })).toBe(102);
});

test("a non-scrollable editor never receives a corrective scroll", () => {
  expect(caretScrollTarget({
    scrollTop: 0,
    scrollHeight: 140,
    clientHeight: 160,
    caretTop: 300,
    caretBottom: 318,
    visibleTop: 100,
    visibleBottom: 260,
  })).toBeNull();
});
