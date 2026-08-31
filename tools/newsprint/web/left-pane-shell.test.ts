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

test("dragging a folded rail past the turn opens it, and it stays where you put it", () => {
  const { shell, toggle, handle } = shellWith();
  toggle.click();
  expect(shell.collapsed(), "folded to begin with").toBe(true);

  drag(handle, 48, 320);
  expect(shell.collapsed(), "past the turn is a request to see it").toBe(false);
  expect(shell.metrics().leftWidth, "and the width is the one you dragged to").toBe(320);
});

test("letting go before the turn puts the rail back", () => {
  const { shell, toggle, handle } = shellWith();
  toggle.click();
  drag(handle, 48, 60);
  expect(shell.collapsed()).toBe(true);
});

// THE WIDTH SURVIVES A CHANGE OF MIND. Keeping whatever the pointer last reached would mean a
// reader who flicks the edge and thinks better of it has silently thrown away the width they chose
// -- and finds a minimum-width pane the next time they open it.
test("a drag that folds restores the width you had, not the one you passed through", () => {
  const { shell, toggle, handle } = shellWith();
  drag(handle, 300, 380);
  expect(shell.metrics().leftWidth).toBe(380);

  toggle.click();
  expect(shell.collapsed()).toBe(true);

  drag(handle, 48, 55);
  expect(shell.collapsed(), "back to folded").toBe(true);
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
