// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHoverHandoff } from "./popover-hover.ts";

describe("popover hover handoff", () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it("waits before opening, so a pointer crossing a list opens nothing", () => {
    const opened = vi.fn();
    const hover = createHoverHandoff({ pauseMs: 300, graceMs: 360 });

    hover.point(opened);
    vi.advanceTimersByTime(299);
    expect(opened).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(opened).toHaveBeenCalledOnce();
  });

  it("opens at once when the reader asked deliberately", () => {
    const opened = vi.fn();
    createHoverHandoff().point(opened, { now: true });
    expect(opened).toHaveBeenCalledOnce();
  });

  // THE DEFECT THIS EXISTS FOR (owner, on screen, 2026-09-22): without the grace, the float went
  // the moment the pointer left the row, so its buttons could not be reached.
  it("keeps the float alive while the pointer travels to it", () => {
    const closed = vi.fn();
    const hover = createHoverHandoff({ pauseMs: 300, graceMs: 360 });

    hover.release(closed);
    vi.advanceTimersByTime(200);
    expect(closed).not.toHaveBeenCalled();

    // The pointer arrived on the float itself.
    hover.hold();
    vi.advanceTimersByTime(1000);
    expect(closed).not.toHaveBeenCalled();
  });

  it("closes once the pointer is gone for good", () => {
    const closed = vi.fn();
    const hover = createHoverHandoff({ pauseMs: 300, graceMs: 360 });

    hover.release(closed);
    vi.advanceTimersByTime(360);

    expect(closed).toHaveBeenCalledOnce();
  });

  it("pointing again cancels a pending close, so crossing back does not flicker", () => {
    const opened = vi.fn(), closed = vi.fn();
    const hover = createHoverHandoff({ pauseMs: 300, graceMs: 360 });

    hover.release(closed);
    vi.advanceTimersByTime(100);
    hover.point(opened);
    vi.advanceTimersByTime(300);

    expect(closed).not.toHaveBeenCalled();
    expect(opened).toHaveBeenCalledOnce();
  });

  it("settles at once, with nothing left pending", () => {
    const opened = vi.fn(), closed = vi.fn();
    const hover = createHoverHandoff({ pauseMs: 300, graceMs: 360 });

    hover.point(opened);
    hover.settle(closed);
    vi.advanceTimersByTime(1000);

    expect(closed).toHaveBeenCalledOnce();
    expect(opened).not.toHaveBeenCalled();
  });

  it("forgets its timers when destroyed", () => {
    const opened = vi.fn();
    const hover = createHoverHandoff({ pauseMs: 300 });

    hover.point(opened);
    hover.destroy();
    vi.advanceTimersByTime(1000);

    expect(opened).not.toHaveBeenCalled();
  });
});
