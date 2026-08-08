// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { createVisibleReadTracker, type ObserveVisibility } from "./attention-read.ts";

afterEach(() => vi.useRealTimers());

describe("visible-read acknowledgement", () => {
  test("opening or targeting an element is not enough; it must remain visibly readable", () => {
    vi.useFakeTimers();
    let report: (visible: boolean) => void = () => {};
    const observe: ObserveVisibility = (_element, onVisibility) => {
      report = onVisibility;
      return () => { report = () => {}; };
    };
    const reads: string[][] = [];
    const tracker = createVisibleReadTracker({ observe, dwellMs: 800, onRead: (files) => reads.push([...files]) });
    tracker.watch(document.createElement("div"), ["reply.json"]);

    expect(reads).toEqual([]);
    report(true);
    vi.advanceTimersByTime(799);
    expect(reads).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(reads).toEqual([["reply.json"]]);
  });

  test("leaving the target before the dwell cancels acknowledgement", () => {
    vi.useFakeTimers();
    let report: (visible: boolean) => void = () => {};
    const reads: string[][] = [];
    const tracker = createVisibleReadTracker({
      observe: (_element, onVisibility) => { report = onVisibility; return () => {}; },
      dwellMs: 500,
      onRead: (files) => reads.push([...files]),
    });
    tracker.watch(document.createElement("div"), ["reply.json"]);
    report(true);
    vi.advanceTimersByTime(300);
    report(false);
    vi.advanceTimersByTime(500);
    expect(reads).toEqual([]);
  });
});
