// @vitest-environment jsdom
import { test, expect, vi } from "vitest";
import { renderStrip, slipTextFor, scrubKeyIntent } from "./scrub-strip.ts";

const ticks = [
  { index: 0, agent: "julian", color: "#7a5a2e", seq: 1 },
  { index: 1, agent: "cc/one", color: "#4a6a5a", seq: 2 },
];

// Default handlers; each test overrides only what it asserts on. `slipFor` is REQUIRED by
// StripHandlers, so every call site supplies one.
const H = (over: Partial<Parameters<typeof renderStrip>[3]> = {}) => ({
  onScrubTo: () => {},
  onExit: () => {},
  slipFor: (index: number) => ({ agent: ticks[index]!.agent, kind: "comment", claimedTime: undefined }),
  ...over,
});

test("one tick element per transaction, carrying its agent's colour", () => {
  const into = document.createElement("div");
  renderStrip(into, ticks, 2, H());
  const els = into.querySelectorAll("[data-tick]");
  expect(els.length).toBe(2);
  expect((els[0] as HTMLElement).style.getPropertyValue("--tick-color")).toBe("#7a5a2e");
});

test("clicking a tick scrubs to the position just after it", () => {
  const into = document.createElement("div");
  const onScrubTo = vi.fn();
  renderStrip(into, ticks, 2, H({ onScrubTo }));
  (into.querySelector('[data-tick="0"]') as HTMLElement).click();
  expect(onScrubTo).toHaveBeenCalledWith(1);
});

test("the strip carries an unambiguous exit", () => {
  const into = document.createElement("div");
  const onExit = vi.fn();
  renderStrip(into, ticks, 1, H({ onExit }));
  const exit = into.querySelector("[data-scrub-exit]") as HTMLElement;
  expect(exit.textContent).toMatch(/return to now/i);
  exit.click();
  expect(onExit).toHaveBeenCalled();
});

test("the strip states that presence is paused and the rail is showing now", () => {
  const into = document.createElement("div");
  renderStrip(into, ticks, 1, H());
  expect(into.textContent).toMatch(/presence paused/i);
  expect(into.textContent).toMatch(/threads shown at now/i);
});

// THE SLIP IS GATED AT THE RENDERED SURFACE, ON BOTH ENTRY PATHS.
//
// Asserting only that `slipTextFor` returns the right string is the layer-local green that lets a
// tested-but-unreachable helper exist -- a suite certifying a function the product never runs. Both
// gates below hover/focus a real tick and read the slip out of the DOM.

test("hovering a tick shows a slip carrying agent, kind, and the time labelled as claimed", () => {
  const into = document.createElement("div");
  renderStrip(into, ticks, 2, {
    onScrubTo: () => {}, onExit: () => {},
    slipFor: (index) => ({ agent: ticks[index]!.agent, kind: "comment", claimedTime: 1754900000000 }),
  });
  const tick = into.querySelector('[data-tick="0"]') as HTMLElement;
  tick.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  const slip = into.querySelector("[data-scrub-slip]") as HTMLElement;
  expect(slip.textContent).toContain("julian");
  expect(slip.textContent).toContain("comment");
  expect(slip.textContent).toMatch(/claimed/i);
});

test("focusing a tick shows the same slip, so keyboard scrubbing is not blind", () => {
  const into = document.createElement("div");
  renderStrip(into, ticks, 2, {
    onScrubTo: () => {}, onExit: () => {},
    slipFor: (index) => ({ agent: ticks[index]!.agent, kind: "reply", claimedTime: undefined }),
  });
  const tick = into.querySelector('[data-tick="1"]') as HTMLElement;
  tick.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
  const slip = into.querySelector("[data-scrub-slip]") as HTMLElement;
  expect(slip.textContent).toContain("cc/one");
  expect(slip.textContent).toContain("reply");
});

test("the slip labels the time as claimed, never as fact", () => {
  expect(slipTextFor("comment", "julian", 1754900000000)).toMatch(/claimed/i);
  expect(slipTextFor("comment", "julian", undefined)).not.toMatch(/claimed/i);
});

test("arrow keys step one transaction; Escape exits; other keys are inert", () => {
  expect(scrubKeyIntent("ArrowLeft")).toEqual({ kind: "step", delta: -1 });
  expect(scrubKeyIntent("ArrowRight")).toEqual({ kind: "step", delta: +1 });
  expect(scrubKeyIntent("Escape")).toEqual({ kind: "exit" });
  expect(scrubKeyIntent("a")).toBeNull();
});
