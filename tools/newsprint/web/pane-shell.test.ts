// @vitest-environment jsdom
import { afterEach, describe, test, expect } from "vitest";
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
  document.body.append(paneEl, resize);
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

  shell.setOccupant("comments");
  expect(paneEl.classList.contains("is-open")).toBe(true);
  expect(paneEl.getAttribute("aria-hidden")).toBe("false");

  shell.setOccupant(null);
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

  shell.setOccupant("comments");
  expect(document.activeElement).toBe(opener);
  expect(document.body.classList.contains("is-dock-open")).toBe(true);
  expect(opener.hasAttribute("inert")).toBe(false);
  expect(paneEl.getAttribute("aria-modal")).toBeNull();

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(closes).toBe(1);

  shell.setOccupant(null);
  expect(document.body.classList.contains("is-dock-open")).toBe(false);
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
  shell.setOccupant("comments");

  expect(masthead.hasAttribute("inert")).toBe(false);
  expect(alarm.hasAttribute("inert")).toBe(false);
  expect(measure.hasAttribute("inert")).toBe(false);
  expect(editor.hasAttribute("inert")).toBe(false);
  shell.setOccupant(null);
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
  shell.setOccupant("comments");
  oldOpener.replaceWith(replacement);
  inside.focus();

  shell.setOccupant(null);
  expect(document.activeElement).toBe(replacement);
});

// The close path as `paintPane` actually orders it: `renderPane` empties `.pane-head` and only
// THEN is the shell told the pane closed. Every real close reaches the shell with the focused
// control already detached and `document.activeElement` already `<body>` -- so a shell that asks
// `activeElement` at that moment concludes focus was outside and restores nothing. The test
// above it survives that bug because its `inside` button is never removed.
test("a close that rebuilt the node holding focus still restores the opener", () => {
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const { paneEl } = shellEls();
  const head = document.createElement("div");
  const close = document.createElement("button");
  close.className = "pane-close";
  head.append(close);
  paneEl.append(head);
  const shell = createPaneShell({ paneEl, onClose: () => {}, restoreFocus: () => opener });

  shell.setOccupant("comments");
  close.focus();
  expect(document.activeElement).toBe(close);

  head.replaceChildren(); // renderPane, before setOccupant(null)
  expect(document.activeElement, "fixture: removing the focused node must strand focus on <body>").toBe(document.body);

  shell.setOccupant(null);
  expect(document.activeElement).toBe(opener);
});

// The other half of the same flag: a rebuild is not evidence that focus WAS in the pane. A
// reader typing in the record when a peer's arrival repaints the pane, or when the pane closes
// under them, keeps their caret -- the shell never yanks it back to the rail.
test("a close that rebuilt the pane does not steal focus from outside it", () => {
  const outside = document.createElement("button");
  document.body.append(outside);
  const { paneEl } = shellEls();
  const head = document.createElement("div");
  const close = document.createElement("button");
  head.append(close);
  paneEl.append(head);
  let restores = 0;
  const shell = createPaneShell({
    paneEl,
    onClose: () => {},
    restoreFocus: () => { restores += 1; return document.body.firstElementChild as HTMLElement; },
  });

  shell.setOccupant("comments");
  close.focus();
  outside.focus(); // the reader left the pane before it closed

  head.replaceChildren();
  shell.setOccupant(null);
  expect(restores).toBe(0);
  expect(document.activeElement).toBe(outside);
});

test("the non-modal pane does not trap Tab", () => {
  const { paneEl } = shellEls();
  const first = document.createElement("button");
  const last = document.createElement("button");
  paneEl.append(first, last);
  const shell = createPaneShell({ paneEl, onClose: () => {} });
  shell.setOccupant("comments");

  first.focus();
  const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  document.dispatchEvent(tab);
  expect(tab.defaultPrevented).toBe(false);
  shell.setOccupant(null);
});

test("a nested control can consume Escape without closing the pane", () => {
  const { paneEl } = shellEls();
  let closes = 0;
  const shell = createPaneShell({ paneEl, onClose: () => { closes += 1; } });
  shell.setOccupant("comments");

  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  escape.preventDefault(); // mention menu / link editor consumed it first
  document.dispatchEvent(escape);

  expect(closes).toBe(0);
  shell.setOccupant(null);
});

/**
 * The right pane's width as PERSISTED. It lives inside `newsprint:pane-metrics` now, with the
 * left pane's width and collapse state, because three keys is three chances for one of them to
 * survive a write the others did not -- a state no reader was ever in. The property these gates
 * pin is unchanged: a drag is remembered and a reload restores it.
 */
const savedRightWidth = (values: Map<string, string>): number | undefined => {
  const raw = values.get("newsprint:pane-metrics");
  return raw === undefined ? undefined : (JSON.parse(raw) as { rightWidth?: number }).rightWidth;
};

test("dragging the pane edge resizes it and remembers the width", () => {
  const { paneEl } = shellEls();
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
  createPaneShell({ paneEl, onClose: () => {}, storage });

  document.getElementById("pane-resize")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 740 }));
  document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 620 }));
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

  expect(document.body.style.getPropertyValue("--pane-width")).toBe("380px");
  expect(savedRightWidth(values)).toBe(380);

  const again = shellEls();
  createPaneShell({ paneEl: again.paneEl, onClose: () => {}, storage });
  expect(document.body.style.getPropertyValue("--pane-width")).toBe("380px");
});

test("the pane edge is a real keyboard separator with persisted Arrow and Home/End resizing", () => {
  const { paneEl } = shellEls();
  document.documentElement.style.fontSize = "16px";
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  let changes = 0;
  createPaneShell({ paneEl, onClose: () => {}, onLayoutChange: () => { changes += 1; }, storage });
  const resize = document.getElementById("pane-resize")!;

  expect(resize.tabIndex).toBe(0);
  expect(resize.getAttribute("role")).toBe("separator");
  expect(resize.getAttribute("aria-orientation")).toBe("vertical");
  expect(resize.getAttribute("aria-valuemin")).toBe("320");
  // Half of a 1200px window. The right pane's ceiling is a fraction now, not a rem band:
  // it holds a reading surface, and a fixed ceiling spends nothing on a wide desk.
  expect(resize.getAttribute("aria-valuemax")).toBe("600");
  expect(resize.getAttribute("aria-valuenow")).toBe("352");

  resize.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
  expect(document.body.style.getPropertyValue("--pane-width")).toBe("368px");
  expect(resize.getAttribute("aria-valuenow")).toBe("368");
  expect(savedRightWidth(values)).toBe(368);

  resize.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true, cancelable: true }));
  expect(document.body.style.getPropertyValue("--pane-width")).toBe("320px");
  resize.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
  expect(document.body.style.getPropertyValue("--pane-width")).toBe("600px");
  resize.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
  expect(document.body.style.getPropertyValue("--pane-width")).toBe("320px");
  expect(changes).toBe(4);
});

// THE LEGACY KEY IS CARRIED, ONCE. These two fixtures seed `newsprint:pane-width` -- the key this
// shell used to own alone -- and prove both that it is still honoured and that it is re-judged
// against the live window rather than trusted. Dropping it outright would silently reset the
// width of every reader who had ever dragged the pane.
test("an oversized saved width is clamped to the live window's half, not to a rem band", () => {
  const { paneEl } = shellEls();
  document.documentElement.style.fontSize = "16px";
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
  const values = new Map([["newsprint:pane-width", "920px"]]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };

  createPaneShell({ paneEl, onClose: () => {}, storage });

  // 920px saved, 1200px window: half of the window, not the old 448px rem ceiling.
  expect(document.body.style.getPropertyValue("--pane-width")).toBe("600px");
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

  // The rem band still sets the FLOOR and still scales with the root size; the ceiling is the
  // window's half (700px at 1400px), which beats 28rem-at-20px (560px) here.
  expect(document.body.style.getPropertyValue("--pane-width")).toBe("700px");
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

  shell.setOccupant("comments");
  shell.setOccupant("comments");
  expect(changes).toBe(1);

  document.getElementById("pane-resize")!
    .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 700 }));
  document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 620 }));
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  expect(changes).toBe(2);

  shell.setOccupant(null);
  expect(changes).toBe(3);
});

describe("one dock, two occupants", () => {
  const shellFixture = (over: Partial<Parameters<typeof createPaneShell>[0]> = {}) => {
    document.body.className = "";
    const paneEl = document.createElement("aside");
    paneEl.id = "pane";
    document.body.append(paneEl);
    const shell = createPaneShell({ paneEl, onClose: () => {}, storage: null, ...over });
    return { shell, paneEl };
  };

  // GATE 6. The dock's geometry is the most incident-prone code in the chrome (see the
  // rail/dock breakpoint band in newsprint.css). A second dock would double that surface;
  // instead there is one frame with one seat.
  test("opening Changes closes the Margin, and vice versa", () => {
    const { shell, paneEl } = shellFixture();

    shell.setOccupant("comments");
    expect(shell.occupant()).toBe("comments");
    expect(paneEl.dataset["occupant"]).toBe("comments");

    shell.setOccupant("changes");
    expect(shell.occupant()).toBe("changes");
    expect(paneEl.dataset["occupant"]).toBe("changes");
  });

  // The reservation is applied EXACTLY ONCE, whichever occupant holds the dock. `classList`
  // deduplicates, so counting the class is not the test -- the test is that the class is the
  // SAME class for both, so the 72rem padding rule can never be charged twice.
  test("the layout reservation is one class, applied for either occupant", () => {
    const { shell } = shellFixture();

    shell.setOccupant("comments");
    expect(document.body.classList.contains("is-dock-open")).toBe(true);
    const withMargin = [...document.body.classList].filter((c) => c.endsWith("-open"));

    shell.setOccupant("changes");
    expect(document.body.classList.contains("is-dock-open")).toBe(true);
    expect([...document.body.classList].filter((c) => c.endsWith("-open"))).toEqual(withMargin);
  });

  test("closing the dock removes the reservation and names no occupant", () => {
    const { shell, paneEl } = shellFixture();
    shell.setOccupant("changes");
    shell.setOccupant(null);

    expect(shell.occupant()).toBeNull();
    expect(document.body.classList.contains("is-dock-open")).toBe(false);
    expect(paneEl.dataset["occupant"]).toBeUndefined();
    expect(paneEl.getAttribute("aria-hidden")).toBe("true");
  });

  // The pane announces WHICH surface it is. Two occupants under one unchanged label is how a
  // reader ends up reading the record's history believing it is a conversation.
  test("the dock's accessible name names the root it is showing", () => {
    const { shell, paneEl } = shellFixture();

    // "thread" was this label when the Margin was an occupant in its own right. A thread is a
    // FRAME pushed onto the Comments root now, so the pane's name is the root's -- and the frame
    // the reader is actually looking at is named by the stack header inside it.
    shell.setOccupant("comments");
    expect(paneEl.getAttribute("aria-label")).toBe("comments");

    shell.setOccupant("changes");
    expect(paneEl.getAttribute("aria-label")).toBe("changes");

    shell.setOccupant("notifications");
    expect(paneEl.getAttribute("aria-label")).toBe("notifications");
  });

  // Switching occupant is not a close: the focus-restore path must not fire between the two,
  // or the caret lands back in the document every time the reader flips surfaces.
  test("switching occupants does not restore focus to the opener", () => {
    let restored = 0;
    const { shell } = shellFixture({ restoreFocus: () => { restored += 1; return null; } });

    shell.setOccupant("comments");
    shell.setOccupant("changes");
    expect(restored).toBe(0);
  });
});
