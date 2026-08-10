// @vitest-environment jsdom
import { afterEach, test, expect } from "vitest";
import { createPaneShell } from "./pane-shell.ts";

afterEach(() => {
  document.body.replaceChildren();
  document.body.className = "";
  document.body.removeAttribute("style");
  document.documentElement.style.fontSize = "";
});

const shellEls = (): { paneEl: HTMLElement } => {
  const paneEl = document.createElement("aside");
  paneEl.hidden = true;
  const resize = document.createElement("div");
  resize.id = "pane-resize";
  paneEl.append(resize);
  document.body.append(paneEl);
  return { paneEl };
};

test("the complementary pane has no scrim or modal semantics", () => {
  const { paneEl } = shellEls();
  const shell = createPaneShell({ paneEl, onClose: () => {} });

  expect(paneEl.hidden).toBe(false);
  expect(paneEl.classList.contains("is-open")).toBe(false);
  expect(paneEl.getAttribute("role")).toBeNull();
  expect(paneEl.getAttribute("aria-modal")).toBeNull();
  expect(document.querySelector("#pane-scrim")).toBeNull();

  shell.setOpen(true);
  expect(paneEl.classList.contains("is-open")).toBe(true);
  expect(paneEl.getAttribute("aria-hidden")).toBe("false");

  shell.setOpen(false);
  expect(paneEl.classList.contains("is-open")).toBe(false);
  expect(paneEl.hidden).toBe(false);
});

test("opening the non-modal pane preserves outside focus and marks the page as docked", () => {
  const opener = document.createElement("button");
  opener.textContent = "Open thread";
  document.body.append(opener);
  opener.focus();
  const { paneEl } = shellEls();
  const close = document.createElement("button");
  close.className = "pane-close";
  paneEl.append(close);
  let closes = 0;
  const shell = createPaneShell({ paneEl, onClose: () => { closes += 1; } });

  shell.setOpen(true);
  expect(document.activeElement).toBe(opener);
  expect(document.body.classList.contains("is-margin-open")).toBe(true);
  expect(opener.hasAttribute("inert")).toBe(false);
  expect(paneEl.getAttribute("aria-modal")).toBeNull();

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(closes).toBe(1);

  shell.setOpen(false);
  expect(document.body.classList.contains("is-margin-open")).toBe(false);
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
  const { paneEl } = shellEls();

  const shell = createPaneShell({ paneEl, onClose: () => {} });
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
  const { paneEl } = shellEls();
  const inside = document.createElement("button");
  paneEl.append(inside);
  const shell = createPaneShell({ paneEl, onClose: () => {}, restoreFocus: () => replacement });
  shell.setOpen(true);
  oldOpener.replaceWith(replacement);
  inside.focus();

  shell.setOpen(false);
  expect(document.activeElement).toBe(replacement);
});

test("the non-modal pane does not trap Tab", () => {
  const { paneEl } = shellEls();
  const first = document.createElement("button");
  const last = document.createElement("button");
  paneEl.append(first, last);
  const shell = createPaneShell({ paneEl, onClose: () => {} });
  shell.setOpen(true);

  first.focus();
  const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  document.dispatchEvent(tab);
  expect(tab.defaultPrevented).toBe(false);
  shell.setOpen(false);
});

test("a nested control can consume Escape without closing the pane", () => {
  const { paneEl } = shellEls();
  let closes = 0;
  const shell = createPaneShell({ paneEl, onClose: () => { closes += 1; } });
  shell.setOpen(true);

  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  escape.preventDefault(); // mention menu / link editor consumed it first
  document.dispatchEvent(escape);

  expect(closes).toBe(0);
  shell.setOpen(false);
});

test("dragging the pane edge resizes it and remembers the width", () => {
  const { paneEl } = shellEls();
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
  createPaneShell({ paneEl, onClose: () => {}, storage });

  paneEl.querySelector<HTMLElement>("#pane-resize")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 740 }));
  document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 620 }));
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

  expect(document.body.style.getPropertyValue("--pane-width")).toBe("380px");
  expect(values.get("newsprint:pane-width")).toBe("380px");

  const again = shellEls();
  createPaneShell({ paneEl: again.paneEl, onClose: () => {}, storage });
  expect(document.body.style.getPropertyValue("--pane-width")).toBe("380px");
});

test("an oversized saved width is clamped to 24rem at the live root size", () => {
  const { paneEl } = shellEls();
  document.documentElement.style.fontSize = "16px";
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
  const values = new Map([["newsprint:pane-width", "920px"]]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };

  createPaneShell({ paneEl, onClose: () => {}, storage });

  expect(document.body.style.getPropertyValue("--pane-width")).toBe("384px");
});

test("the saved-width clamp follows a non-16px live root size", () => {
  const { paneEl } = shellEls();
  document.documentElement.style.fontSize = "20px";
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1400 });
  const values = new Map([["newsprint:pane-width", "920px"]]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };

  createPaneShell({ paneEl, onClose: () => {}, storage });

  expect(document.body.style.getPropertyValue("--pane-width")).toBe("480px");
});

test("open, close, and drag announce layout changes exactly when geometry changes", () => {
  const { paneEl } = shellEls();
  document.documentElement.style.fontSize = "16px";
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
  let changes = 0;
  const shell = createPaneShell({
    paneEl,
    onClose: () => {},
    onLayoutChange: () => { changes += 1; },
    storage: null,
  });

  shell.setOpen(true);
  shell.setOpen(true);
  expect(changes).toBe(1);

  paneEl.querySelector<HTMLElement>("#pane-resize")!
    .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 700 }));
  document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 620 }));
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  expect(changes).toBe(2);

  shell.setOpen(false);
  expect(changes).toBe(3);
});
