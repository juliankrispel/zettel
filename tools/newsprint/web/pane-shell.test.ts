// @vitest-environment jsdom
import { afterEach, test, expect } from "vitest";
import { createPaneShell } from "./pane-shell.ts";

afterEach(() => document.body.replaceChildren());

const shellEls = (): { paneEl: HTMLElement; scrimEl: HTMLElement } => {
  const paneEl = document.createElement("aside");
  paneEl.hidden = true;
  const resize = document.createElement("div");
  resize.id = "pane-resize";
  paneEl.append(resize);
  const scrimEl = document.createElement("div");
  scrimEl.hidden = true;
  document.body.append(scrimEl, paneEl);
  return { paneEl, scrimEl };
};

test("the pane shell toggles classes instead of display-hiding, so CSS can slide it", () => {
  const { paneEl, scrimEl } = shellEls();
  const shell = createPaneShell({ paneEl, scrimEl, onClose: () => {} });

  expect(paneEl.hidden).toBe(false);
  expect(scrimEl.hidden).toBe(false);
  expect(paneEl.classList.contains("is-open")).toBe(false);

  shell.setOpen(true);
  expect(paneEl.classList.contains("is-open")).toBe(true);
  expect(scrimEl.classList.contains("is-open")).toBe(true);
  expect(paneEl.getAttribute("aria-hidden")).toBe("false");

  shell.setOpen(false);
  expect(paneEl.classList.contains("is-open")).toBe(false);
  expect(scrimEl.classList.contains("is-open")).toBe(false);
  expect(paneEl.hidden).toBe(false);
});

test("clicking the scrim closes the pane", () => {
  const { paneEl, scrimEl } = shellEls();
  let closes = 0;
  createPaneShell({ paneEl, scrimEl, onClose: () => { closes += 1; } });

  scrimEl.click();

  expect(closes).toBe(1);
});

test("opening the pane contains focus, Escape closes it, and close restores focus", () => {
  const opener = document.createElement("button");
  opener.textContent = "Open thread";
  document.body.append(opener);
  opener.focus();
  const { paneEl, scrimEl } = shellEls();
  const close = document.createElement("button");
  close.className = "pane-close";
  paneEl.append(close);
  let closes = 0;
  const shell = createPaneShell({ paneEl, scrimEl, onClose: () => { closes += 1; } });

  shell.setOpen(true);
  expect(document.activeElement).toBe(close);
  expect(opener.hasAttribute("inert")).toBe(true);
  expect(paneEl.getAttribute("role")).toBe("dialog");
  expect(paneEl.getAttribute("aria-modal")).toBe("true");

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(closes).toBe(1);

  shell.setOpen(false);
  expect(opener.hasAttribute("inert")).toBe(false);
  expect(document.activeElement).toBe(opener);
});

test("a rebuilt opener can be resolved when the pane closes", () => {
  const oldOpener = document.createElement("button");
  const replacement = document.createElement("button");
  document.body.append(oldOpener);
  oldOpener.focus();
  const { paneEl, scrimEl } = shellEls();
  const shell = createPaneShell({ paneEl, scrimEl, onClose: () => {}, restoreFocus: () => replacement });
  shell.setOpen(true);
  oldOpener.replaceWith(replacement);

  shell.setOpen(false);
  expect(document.activeElement).toBe(replacement);
});

test("Tab stays within an open pane", () => {
  const { paneEl, scrimEl } = shellEls();
  const first = document.createElement("button");
  const last = document.createElement("button");
  paneEl.append(first, last);
  const shell = createPaneShell({ paneEl, scrimEl, onClose: () => {} });
  shell.setOpen(true);

  last.focus();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
  expect(document.activeElement).toBe(first);

  first.focus();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
  expect(document.activeElement).toBe(last);
});

test("dragging the pane edge resizes it and remembers the width", () => {
  const { paneEl, scrimEl } = shellEls();
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
  createPaneShell({ paneEl, scrimEl, onClose: () => {}, storage });

  paneEl.querySelector<HTMLElement>("#pane-resize")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 740 }));
  document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 620 }));
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

  expect(paneEl.style.getPropertyValue("--pane-width")).toBe("380px");
  expect(values.get("newsprint:pane-width")).toBe("380px");

  const again = shellEls();
  createPaneShell({ paneEl: again.paneEl, scrimEl: again.scrimEl, onClose: () => {}, storage });
  expect(again.paneEl.style.getPropertyValue("--pane-width")).toBe("380px");
});
