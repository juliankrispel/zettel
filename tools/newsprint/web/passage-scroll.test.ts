// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { scrollPassageIntoView, type PassageScrollRuntime } from "./passage-scroll.ts";

const runtime = () => {
  const frames: FrameRequestCallback[] = [];
  const timers: Array<() => void> = [];
  const value: PassageScrollRuntime = {
    events: document,
    requestFrame: (callback) => frames.push(callback) - 1,
    setTimer: (callback) => timers.push(callback) - 1,
    clearTimer: () => {},
  };
  return { value, frames, timers };
};

test("a smooth passage scroll completes only after document scrolling settles", () => {
  const target = document.createElement("h2");
  const scrollIntoView = vi.fn();
  target.scrollIntoView = scrollIntoView;
  const complete = vi.fn();
  const run = runtime();

  scrollPassageIntoView(target, "smooth", complete, run.value);

  expect(scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
  expect(complete).not.toHaveBeenCalled();
  document.dispatchEvent(new Event("scroll"));
  document.dispatchEvent(new Event("scrollend"));
  expect(complete).toHaveBeenCalledOnce();
});

test("a passage that needs no scrolling settles after the browser has had three frames", () => {
  const target = document.createElement("h2");
  target.scrollIntoView = vi.fn();
  const complete = vi.fn();
  const run = runtime();

  scrollPassageIntoView(target, "smooth", complete, run.value);
  for (let index = 0; index < 3; index += 1) run.frames.shift()!(index);

  expect(complete).toHaveBeenCalledOnce();
});
