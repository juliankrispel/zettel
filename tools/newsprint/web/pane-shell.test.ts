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

test("opening the non-modal pane focuses it, Escape closes it, and close restores focus", () => {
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
  expect(opener.hasAttribute("inert")).toBe(false);
  expect(paneEl.getAttribute("role")).toBe("dialog");
  expect(paneEl.getAttribute("aria-modal")).toBeNull();

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(closes).toBe(1);

  shell.setOpen(false);
  expect(opener.hasAttribute("inert")).toBe(false);
  expect(document.activeElement).toBe(opener);
});

test("the persistent masthead, write alarm, and editor remain live while the pane is open", () => {
  const masthead = document.createElement("header");
  masthead.id = "masthead";
  const alarm = document.createElement("div");
  alarm.id = "alarm";
  alarm.setAttribute("role", "alert");
  const measure = document.createElement("div");
  measure.className = "measure";
  const editor = document.createElement("div");
  editor.id = "editor";
  measure.append(editor);
  document.body.append(masthead, alarm, measure);
  const { paneEl, scrimEl } = shellEls();

  const shell = createPaneShell({ paneEl, scrimEl, onClose: () => {} });
  shell.setOpen(true);

  expect(masthead.hasAttribute("inert")).toBe(false);
  expect(alarm.hasAttribute("inert")).toBe(false);
  expect(measure.hasAttribute("inert")).toBe(false);
  expect(editor.hasAttribute("inert")).toBe(false);
  shell.setOpen(false);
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

test("the non-modal pane does not trap Tab", () => {
  const { paneEl, scrimEl } = shellEls();
  const first = document.createElement("button");
  const last = document.createElement("button");
  paneEl.append(first, last);
  const shell = createPaneShell({ paneEl, scrimEl, onClose: () => {} });
  shell.setOpen(true);

  first.focus();
  const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  document.dispatchEvent(tab);
  expect(tab.defaultPrevented).toBe(false);
  shell.setOpen(false);
});

test("a nested control can consume Escape without closing the pane", () => {
  const { paneEl, scrimEl } = shellEls();
  let closes = 0;
  const shell = createPaneShell({ paneEl, scrimEl, onClose: () => { closes += 1; } });
  shell.setOpen(true);

  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  escape.preventDefault(); // mention menu / link editor consumed it first
  document.dispatchEvent(escape);

  expect(closes).toBe(0);
  shell.setOpen(false);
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
