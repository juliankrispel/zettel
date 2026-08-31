// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { createLeftPaneShell } from "./left-pane-shell.ts";
import { createPaneShell } from "./pane-shell.ts";

afterEach(() => {
  document.body.replaceChildren();
  document.body.className = "";
  document.body.removeAttribute("style");
});

test("the left-pane fold always names the action that gets you back", () => {
  const pane = document.createElement("nav");
  const handle = document.createElement("div");
  const toggle = document.createElement("button");
  document.body.append(pane, handle, toggle);
  const memory = new Map<string, string>();
  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
  };

  const shell = createLeftPaneShell({ paneEl: pane, handleEl: handle, toggleEl: toggle, storage });
  expect(shell.collapsed()).toBe(false);
  expect(handle.getAttribute("aria-label")).toBe("Resize the navigation pane");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(toggle.getAttribute("aria-label")).toBe("Collapse contents");
  expect(toggle.title).toBe("Collapse contents");

  toggle.click();
  expect(shell.collapsed()).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.getAttribute("aria-label")).toBe("Expand contents");
  expect(toggle.title).toBe("Expand contents");

  toggle.click();
  expect(shell.collapsed()).toBe(false);
  expect(toggle.getAttribute("aria-label")).toBe("Collapse contents");
});

test("resizing the left pane preserves a right-pane resize made after both shells started", () => {
  const leftPane = document.createElement("nav");
  const leftHandle = document.createElement("div");
  const rightPane = document.createElement("aside");
  const rightHandle = document.createElement("div");
  rightHandle.id = "pane-resize";
  document.body.append(leftPane, leftHandle, rightPane, rightHandle);
  const memory = new Map<string, string>();
  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
  };

  createLeftPaneShell({ paneEl: leftPane, handleEl: leftHandle, storage });
  createPaneShell({ paneEl: rightPane, onClose: () => {}, storage });

  rightHandle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  expect(document.body.style.getPropertyValue("--pane-width")).toBe("368px");

  leftHandle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  const stored = JSON.parse(memory.get("newsprint:pane-metrics") ?? "null") as { rightWidth: number };
  expect(stored.rightWidth).toBe(368);
  expect(document.body.style.getPropertyValue("--pane-width")).toBe("368px");
});

// ---- dragging the edge, and where it lands when you let go -------------------------------------
//
// The fold used to be leaveable only through its control. Dragging the edge now unfolds -- widening
// a folded pane is a request to see it -- which makes the release position a decision: a short
// flick means "put it back", a real drag means "this wide".
//
// THE TURN IS DERIVED, not chosen: halfway from the folded rail (`--contents-collapsed-width`) to
// the narrowest legal expanded pane (the band's own minimum). Both ends are in `rem`, so a reader
// who has scaled their type gets a proportionally scaled turn.

/** A shell wired to real elements, with storage we can read back. */
const shellWith = (initial?: Record<string, string>) => {
  // THE TOKEN HAS TO BE HERE OR THE TEST IS TESTING THE FALLBACK. `turnPx` reads
  // `--contents-collapsed-width` off the body, and jsdom loads no stylesheet -- so without this
  // the token is absent, the turn falls back to the band's minimum, and BOTH thresholds land on
  // the same number. The hysteresis tests below then pass or fail for reasons that have nothing
  // to do with the hysteresis. (Found exactly that way: two of them failed against a turn that
  // was silently equal to the minimum.)
  document.body.style.setProperty("--contents-collapsed-width", "3rem");
  const pane = document.createElement("nav");
  const handle = document.createElement("div");
  const toggle = document.createElement("button");
  document.body.append(pane, handle, toggle);
  const memory = new Map<string, string>(Object.entries(initial ?? {}));
  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
  };
  const shell = createLeftPaneShell({ paneEl: pane, handleEl: handle, toggleEl: toggle, storage });
  return { shell, handle, toggle, memory };
};

/** Press the edge, move to `x`, release at `x`. jsdom has no layout; the numbers are the input. */
const drag = (handle: HTMLElement, from: number, to: number): void => {
  handle.dispatchEvent(new MouseEvent("mousedown", { clientX: from, bubbles: true }));
  document.dispatchEvent(new MouseEvent("mousemove", { clientX: to, bubbles: true }));
  document.dispatchEvent(new MouseEvent("mouseup", { clientX: to, bubbles: true }));
};

/** Press and move, but DO NOT release -- the state under the hand, mid-drag. */
const dragTo = (handle: HTMLElement, from: number, ...stops: number[]): void => {
  handle.dispatchEvent(new MouseEvent("mousedown", { clientX: from, bubbles: true }));
  for (const x of stops) document.dispatchEvent(new MouseEvent("mousemove", { clientX: x, bubbles: true }));
};
const release = (x: number): void => {
  document.dispatchEvent(new MouseEvent("mouseup", { clientX: x, bubbles: true }));
};

// jsdom reports a 16px root, so the band's minimum is 12rem = 192px and the turn -- halfway from
// the 3rem folded rail to that minimum -- is 120px. Named here so a reader is not
// reverse-engineering them from the assertions, and asserted below so a change to either the band
// or the folded width fails loudly here rather than quietly making these tests vacuous.
const MIN = 192;
const TURN = 120;

test("the fixture's assumptions about the band still hold", () => {
  // Not ceremony: every threshold test below is written against these two numbers, and if the
  // band moves they would keep passing while testing the wrong boundary.
  const { shell, handle } = shellWith();
  dragTo(handle, 300, 1);
  expect(shell.collapsed(), "1px is below any turn").toBe(true);
  release(1);
  dragTo(handle, 1, MIN);
  expect(shell.metrics().leftWidth, "the minimum is where an opening drag first bites").toBe(MIN);
  release(MIN);
});

// THE STATE CHANGES UNDER YOUR HAND. Deciding on release made both directions feel wrong in
// opposite ways: contracting had to be finished blind, and opening had no resistance at all.
// These four tests never call `release` before asserting -- that is the point of them.
test("a folded rail resists until the pointer reaches a width the pane could have", () => {
  const { shell, toggle, handle } = shellWith();
  toggle.click();
  expect(shell.collapsed(), "folded to begin with").toBe(true);

  dragTo(handle, 48, TURN + 10);
  expect(shell.collapsed(), "past the turn is not yet a request to open").toBe(true);

  dragTo(handle, 48, MIN - 1);
  expect(shell.collapsed(), "and neither is one pixel short of a legal width").toBe(true);

  dragTo(handle, 48, 320);
  expect(shell.collapsed(), "at a width the pane can actually have, it opens -- mid-drag").toBe(false);
  expect(shell.metrics().leftWidth, "at the width you are already holding, with no jump").toBe(320);
  release(320);
});

test("an open rail folds the moment the pointer drops past the turn, without releasing", () => {
  const { shell, handle } = shellWith();
  expect(shell.collapsed()).toBe(false);

  dragTo(handle, 300, MIN + 40);
  expect(shell.collapsed(), "still open above the minimum").toBe(false);

  dragTo(handle, 300, TURN + 10);
  expect(shell.collapsed(), "above the turn it is narrow, not folded").toBe(false);

  dragTo(handle, 300, TURN - 10);
  expect(shell.collapsed(), "past the turn it folds under your hand").toBe(true);
  release(TURN - 10);
});

// TWO THRESHOLDS, NOT ONE -- and the gap between them is what stops the control fluttering when a
// hand rests near the boundary. A single threshold cannot make opening deliberate AND closing
// free: the point that does one is the wrong point for the other.
test("the point that opens it and the point that closes it are not the same point", () => {
  const { shell, toggle, handle } = shellWith();
  toggle.click();

  // Between the two thresholds, a folded rail stays folded...
  dragTo(handle, 48, TURN + 20);
  expect(shell.collapsed()).toBe(true);
  release(TURN + 20);

  // ...while an open one, at that same x, is still open.
  toggle.click();
  expect(shell.collapsed()).toBe(false);
  dragTo(handle, 300, TURN + 20);
  expect(shell.collapsed(), "the same pointer position, the opposite answer").toBe(false);
  release(TURN + 20);
});

// THE WIDTH SURVIVES A CHANGE OF MIND. Keeping whatever the pointer last reached would mean a
// reader who flicks the edge and thinks better of it has silently thrown away the width they chose
// -- and finds a minimum-width pane the next time they open it.
test("dragging the rail shut keeps the width you chose", () => {
  const { shell, toggle, handle } = shellWith();
  drag(handle, 300, 380);
  expect(shell.metrics().leftWidth).toBe(380);

  // Straight past the turn, in one drag, without releasing first.
  dragTo(handle, 380, TURN - 20);
  expect(shell.collapsed(), "folded under the hand").toBe(true);
  release(TURN - 20);
  expect(shell.metrics().leftWidth, "and 380 is not lost").toBe(380);

  toggle.click();
  expect(shell.metrics().leftWidth, "so opening it again returns you to 380").toBe(380);
});

// A PRESS IS NOT A DRAG. The edge sits left of the turn whenever the rail is folded, so without
// this a click on the edge would fold an already-folded rail -- and, worse, a click on the edge of
// an OPEN pane whose width is below the turn would collapse it by accident.
test("pressing the edge without moving changes nothing", () => {
  const { shell, handle } = shellWith();
  const before = shell.metrics().leftWidth;

  handle.dispatchEvent(new MouseEvent("mousedown", { clientX: 40, bubbles: true }));
  document.dispatchEvent(new MouseEvent("mouseup", { clientX: 40, bubbles: true }));

  expect(shell.collapsed()).toBe(false);
  expect(shell.metrics().leftWidth).toBe(before);
});
