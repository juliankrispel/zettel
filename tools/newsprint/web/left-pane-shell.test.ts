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
