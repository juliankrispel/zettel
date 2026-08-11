import { test, expect, vi } from "vitest";
import { createScrubMode } from "./scrub-mode.ts";

const harness = (over: Partial<Parameters<typeof createScrubMode>[0]> = {}) => {
  const calls = { flush: 0, destroy: 0, remount: 0, clearSelection: 0, render: [] as number[] };
  const mode = createScrubMode({
    composing: () => false,
    pendingLocalEdits: () => 0,
    flush: () => { calls.flush++; },
    destroyEditor: () => { calls.destroy++; },
    remountEditor: () => { calls.remount++; },
    clearPresence: () => { calls.clearSelection++; },
    renderAt: (n: number) => { calls.render.push(n); },
    logLength: () => 10,
    ...over,
  });
  return { mode, calls };
};

test("entering scrub flushes pending work BEFORE tearing the editor down", () => {
  const order: string[] = [];
  const { mode } = harness({
    pendingLocalEdits: () => 1,
    flush: () => order.push("flush"),
    destroyEditor: () => order.push("destroy"),
  });
  mode.enter();
  expect(order).toEqual(["flush", "destroy"]);
});

test("entering scrub while composing is refused, and nothing is torn down", () => {
  const { mode, calls } = harness({ composing: () => true });
  expect(mode.enter()).toBe(false);
  expect(mode.active()).toBe(false);
  expect(calls.destroy).toBe(0);
  expect(calls.flush).toBe(0);
});

// WHAT THIS TEST DOES AND DOES NOT SAY -- and the correction is the point of the comment.
//
// It says the ORDER OF OPERATIONS is right: entering calls the clear-presence callback exactly
// once, which is this module's contract and all this module can be responsible for. It was for a
// long time read as saying presence was cleared, and it never said that: main.ts's callback POSTed
// `/selection/clear` with no body, the butler answered `400 {"error":"selection clear requires
// seat"}`, and boundary (3) of this file's own header -- "PRESENCE PAUSES, AND SAYS SO" -- silently
// did not happen for the whole life of the feature. Peers kept painting the scrubber's caret at a
// position in a document that screen was no longer showing, and this test stayed green throughout,
// because "the function was called" and "the thing the function is for happened" are different
// claims and only the first one was ever being made.
//
// The second claim is now gated where it can actually be observed: `e2e/scrubber.e2e.ts`'s
// "entering scrub actually clears this seat's presence at the butler" watches the same
// `event: selection` frames peers consume, proves this seat's frame is published FIRST, and then
// requires it gone. Keep both -- the unit pins the sequence, the e2e pins the effect. Deleting
// either leaves half the claim untested.
test("entering scrub clears this seat's presence frame", () => {
  const { mode, calls } = harness();
  mode.enter();
  expect(calls.clearSelection).toBe(1);
});

test("entering scrub renders at head first", () => {
  const { mode, calls } = harness();
  mode.enter();
  expect(calls.render).toEqual([10]);
});

test("positionTo renders the requested prefix and clamps to the log", () => {
  const { mode, calls } = harness();
  mode.enter();
  mode.positionTo(3);
  mode.positionTo(999);
  mode.positionTo(-1);
  expect(calls.render).toEqual([10, 3, 10, 0]);
});

test("exiting re-mounts the editor at head", () => {
  const { mode, calls } = harness();
  mode.enter();
  mode.exit();
  expect(calls.remount).toBe(1);
  expect(mode.active()).toBe(false);
});

// Final whole-branch review, Minor-B: `position()` shipped with NO test at all, while its one
// consumer (main.ts's arrow-key listener) substituted on absence -- `scrub.position() ?? 0`, which
// would have teleported the reader to the base document rather than refusing. Both halves are
// closed: the consumer now refuses, and the contract it refuses on is pinned here.
test("position is null when not scrubbing, and the live count while it is", () => {
  const { mode } = harness();
  expect(mode.position()).toBeNull();       // before entry -- "not scrubbing", not "position 0"
  mode.enter();
  expect(mode.position()).toBe(10);         // entry lands at head (logLength)
  mode.positionTo(3);
  expect(mode.position()).toBe(3);
  mode.positionTo(0);
  // 0 is a REAL position (the base document) and is reported as such -- which is exactly why null
  // must never be silently read as 0: the two mean opposite things.
  expect(mode.position()).toBe(0);
  mode.exit();
  expect(mode.position()).toBeNull();
});

test("positionTo does nothing when scrub is not active", () => {
  const { mode, calls } = harness();
  mode.positionTo(3);
  expect(calls.render).toEqual([]);
});
