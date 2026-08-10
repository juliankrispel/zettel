// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { createVisibleReadTracker, markOwnArrivalRead, type ObserveVisibility } from "./attention-read.ts";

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

  test("a reconciled replacement takes over the same unread files from the detached target", () => {
    vi.useFakeTimers();
    const reports = new Map<Element, (visible: boolean) => void>();
    const stopped = new Set<Element>();
    const reads: string[][] = [];
    const tracker = createVisibleReadTracker({
      observe: (element, onVisibility) => {
        reports.set(element, onVisibility);
        return () => { stopped.add(element); };
      },
      dwellMs: 500,
      onRead: (files) => reads.push([...files]),
    });
    const stale = document.createElement("div");
    const replacement = document.createElement("div");

    tracker.watch(stale, ["reply.json"]);
    reports.get(stale)?.(true);
    vi.advanceTimersByTime(300);
    tracker.watch(replacement, ["reply.json"]);

    expect(stopped.has(stale)).toBe(true);
    vi.advanceTimersByTime(500);
    expect(reads).toEqual([]);
    reports.get(replacement)?.(true);
    vi.advanceTimersByTime(500);
    expect(reads).toEqual([["reply.json"]]);
  });
});

test("the butler's echo of my own file starts read while a peer's file does not", () => {
  const readFiles = new Set<string>();
  const markRead = (files: readonly string[]): boolean => {
    const fresh = files.filter((file) => !readFiles.has(file));
    for (const file of fresh) readFiles.add(file);
    return fresh.length > 0;
  };
  expect(markOwnArrivalRead("mine.json", "julian", "julian", markRead)).toBe(true);
  expect(markOwnArrivalRead("peer.json", "cc/codex", "julian", markRead)).toBe(false);
  expect(readFiles).toEqual(new Set(["mine.json"]));
});
