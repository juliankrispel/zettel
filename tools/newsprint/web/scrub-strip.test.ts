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

// Fix round 1, Minor-1 (elevated): a position change rebuilds the whole strip
// (`replaceChildren`), which destroys whichever `<button data-tick>` currently holds focus.
// Without restoring focus onto the tick now marked `data-current`, the keyboard slip path (the
// owner's explicit ruling: focus must be real, not decorative) survives exactly one arrow press.
test("re-rendering the strip while a tick is focused moves focus to the NEW current tick", () => {
  const into = document.createElement("div");
  document.body.appendChild(into);
  renderStrip(into, ticks, 1, H());
  const firstTick = into.querySelector('[data-tick="0"]') as HTMLElement;
  firstTick.focus();
  expect(document.activeElement).toBe(firstTick);

  // A position change: index 1's tick is now current (`onScrubTo(t.index + 1)` scrubs to
  // position 2), exactly what an ArrowRight press in main.ts would trigger.
  renderStrip(into, ticks, 2, H());

  const newCurrentTick = into.querySelector('[data-tick="1"]') as HTMLElement;
  expect(document.activeElement).toBe(newCurrentTick);
  // The OLD element is gone -- proof this is a real rebuild, not a no-op that left the original
  // node (and therefore its focus) untouched by coincidence.
  expect(into.contains(firstTick)).toBe(false);
  into.remove();
});

test("re-rendering the strip when nothing was tick-focused does not steal focus", () => {
  const into = document.createElement("div");
  document.body.appendChild(into);
  const input = document.createElement("input");
  document.body.appendChild(input);
  renderStrip(into, ticks, 1, H());
  input.focus();
  expect(document.activeElement).toBe(input);

  renderStrip(into, ticks, 2, H());

  expect(document.activeElement).toBe(input);
  into.remove();
  input.remove();
});

// ⚠️ THE WHOLE POSITION RANGE, NOT ONE PRESS (final whole-branch review, Important-3 -- the THIRD
// miss on the same owner ruling). Round 1 fixed "focus does not survive the rebuild"; round 2 fixed
// "entry never focuses anything"; both were verified with SINGLE-press tests, and a single press is
// exactly what let this one through: reaching POSITION 0 (the base document, one ArrowLeft from
// position 1) used to leave the rail with NO `[data-current]`, so the refocus no-opped, focus fell
// to `<body>`, and `hadTickFocus` read false for the rest of the session -- the slip never came
// back, at ANY position. Walking the range end to end and asserting at EVERY step is the only
// shape of test that could have caught it.
test("the slip survives arrowing to position 0 and back -- every step of the range", () => {
  const into = document.createElement("div");
  document.body.appendChild(into);

  // The keyboard journey, exactly as main.ts drives it: enter at head (position 2 for two ticks),
  // focus the current tick, then step down to 0 and back up to 2.
  const walk = [2, 1, 0, 1, 2];
  renderStrip(into, ticks, walk[0]!, H());
  into.querySelector<HTMLElement>("[data-current]")!.focus();

  for (const position of walk) {
    renderStrip(into, ticks, position, H());
    const current = into.querySelector<HTMLElement>("[data-tick][data-current]");
    // Every position in [0, ticks.length] has a current tick -- including 0, which names no
    // transaction of its own.
    expect(current, `no [data-current] at position ${position}`).not.toBeNull();
    // ...and exactly one, so "current" still means something on the rail.
    expect(into.querySelectorAll("[data-tick][data-current]")).toHaveLength(1);
    // Focus followed the rebuild, which is what fires the `focus` listener that fills the slip.
    expect(document.activeElement, `focus lost at position ${position}`).toBe(current);
    const slip = into.querySelector("[data-scrub-slip]") as HTMLElement;
    expect(slip.hidden, `slip hidden at position ${position}`).toBe(false);
    expect(slip.textContent).not.toBe("");
  }

  into.remove();
});

test("arrow keys step one transaction; Escape exits; other keys are inert", () => {
  expect(scrubKeyIntent("ArrowLeft")).toEqual({ kind: "step", delta: -1 });
  expect(scrubKeyIntent("ArrowRight")).toEqual({ kind: "step", delta: +1 });
  expect(scrubKeyIntent("Escape")).toEqual({ kind: "exit" });
  expect(scrubKeyIntent("a")).toBeNull();
});
