// @vitest-environment jsdom
// tools/newsprint/web/boot-settle.test.ts
//
// `data-booting` suppresses every transition on the page while the bundle applies the state it
// restored from storage -- the fold, the dock's width, the outline's. Without it a restored fold
// ANIMATES into place, which animates a fact rather than an act; and one of those animations was
// caught wedged, `playState: "running"` with `currentTime: 0`, holding a pre-fold gutter over the
// correctly computed one for the life of the page.
//
// WHAT THIS FILE IS REALLY FOR is the second half of that lesson. The first fix cleared the flag
// on a double `requestAnimationFrame` -- and a hidden tab does not run rAF at all. Measured in
// Chrome on this very page: `visibilityState: "hidden"`, no callback after 1.5s. So a record
// opened in a background tab would have kept the flag forever and had no transitions for the life
// of the page: the same disease as the cure.
import { beforeEach, expect, test, vi } from "vitest";

/** The shape main.ts's `settled()` has, kept here so the property is testable without booting. */
const settledWith = (raf: (cb: () => void) => void): void => {
  const clear = (): void => { delete document.documentElement.dataset["booting"]; };
  raf(() => raf(clear));
  setTimeout(clear, 250);
};

beforeEach(() => {
  document.documentElement.dataset["booting"] = "";
  vi.useFakeTimers();
});

test("with frames, the flag clears on the second one", () => {
  const frames: (() => void)[] = [];
  settledWith((cb) => { frames.push(cb); });

  frames.shift()!();
  expect(document.documentElement.dataset["booting"], "not on the first frame -- that one paints")
    .toBe("");
  frames.shift()!();
  expect(document.documentElement.dataset["booting"]).toBeUndefined();
  vi.useRealTimers();
});

test("with NO frames -- a hidden tab -- the timer still clears it", () => {
  // rAF that never calls back, which is what a background tab is.
  settledWith(() => {});
  expect(document.documentElement.dataset["booting"], "still suppressed while waiting").toBe("");

  vi.advanceTimersByTime(250);
  expect(
    document.documentElement.dataset["booting"],
    "a fix for 'never gets a frame' must not wait for a frame",
  ).toBeUndefined();
  vi.useRealTimers();
});

test("both paths running is harmless", () => {
  const frames: (() => void)[] = [];
  settledWith((cb) => { frames.push(cb); });
  vi.advanceTimersByTime(250);
  expect(document.documentElement.dataset["booting"]).toBeUndefined();

  // The frames arrive late, after the timer already cleared it. `delete` on an absent key is a
  // no-op; this asserts the pair is idempotent rather than order-dependent.
  frames.shift()!();
  frames.shift()!();
  expect(document.documentElement.dataset["booting"]).toBeUndefined();
  vi.useRealTimers();
});
