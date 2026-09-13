// @vitest-environment jsdom
// The acts that belong to the open record, and the two promises the disclosure makes: it says
// nothing until asked, and the Escape it spends is its own.
import { beforeEach, expect, test } from "vitest";
import { mountRecordMenu } from "./record-menu.ts";

let host: HTMLElement;
beforeEach(() => {
  document.body.replaceChildren();
  host = document.createElement("div");
  document.body.append(host);
});

const mount = (asked: boolean[] = []) =>
  mountRecordMenu({ host, win: window, setArchived: (next) => asked.push(next) });

const trigger = () => host.querySelector<HTMLButtonElement>(".zoom-record-menu-trigger")!;
const sheet = () => host.querySelector<HTMLElement>(".zoom-record-menu")!;
const item = () => host.querySelector<HTMLButtonElement>(".zoom-record-menu-item")!;

test("at rest it is one glyph with a name, and says nothing about what it can do", () => {
  const menu = mount();
  menu.render({ archived: false, hidden: false });
  expect(sheet().hidden).toBe(true);
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(trigger().getAttribute("aria-label")).toBe("Acts for this record");
  expect(trigger().getAttribute("aria-haspopup")).toBe("menu");
  menu.destroy();
});

test("the one act is named for the state the record is NOT in", () => {
  const menu = mount();
  menu.render({ archived: false, hidden: false });
  expect(item().textContent).toBe("Archive this record");
  menu.render({ archived: true, hidden: false });
  expect(item().textContent).toBe("Restore this record");
  menu.destroy();
});

test("pressing it opens the menu, focuses the act, and the act asks for the other state", () => {
  const asked: boolean[] = [];
  const menu = mount(asked);
  menu.render({ archived: false, hidden: false });
  trigger().click();
  expect(sheet().hidden).toBe(false);
  expect(document.activeElement).toBe(item());
  item().click();
  expect(asked).toEqual([true]);
  // Closed again, and the focus is back where the reader left it.
  expect(sheet().hidden).toBe(true);
  expect(document.activeElement).toBe(trigger());

  menu.render({ archived: true, hidden: false });
  trigger().click();
  item().click();
  expect(asked).toEqual([true, false]);
  menu.destroy();
});

// THE MERGE GATE. This page has a two-party Escape handshake -- main.ts's level router and
// select.ts's float both bail on defaultPrevented -- so a third listener that consumed Escape
// unconditionally would silently cost a level change on every press.
test("Escape closes it and is spent; closed, the key passes straight through", () => {
  const menu = mount();
  menu.render({ archived: false, hidden: false });
  trigger().click();
  const spent = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.dispatchEvent(spent);
  expect(spent.defaultPrevented).toBe(true);
  expect(menu.isOpen()).toBe(false);
  expect(document.activeElement).toBe(trigger());

  const passed = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.dispatchEvent(passed);
  expect(passed.defaultPrevented).toBe(false);
  menu.destroy();
});

test("a press anywhere else dismisses it", () => {
  const menu = mount();
  menu.render({ archived: false, hidden: false });
  trigger().click();
  // A plain Event, not a PointerEvent: jsdom implements the listener but not the constructor, and
  // what is under test is the dismissal, not the browser's event class.
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(menu.isOpen()).toBe(false);
  menu.destroy();
});

test("away from a record there is nothing to put away, and an open menu goes with it", () => {
  const menu = mount();
  menu.render({ archived: false, hidden: false });
  trigger().click();
  menu.render({ archived: false, hidden: true });
  expect(host.querySelector<HTMLElement>(".zoom-record-menu-wrap")!.hidden).toBe(true);
  expect(menu.isOpen()).toBe(false);
  menu.destroy();
});

test("destroy leaves no listener and no node behind", () => {
  const menu = mount();
  menu.render({ archived: false, hidden: false });
  menu.destroy();
  expect(host.querySelector(".zoom-record-menu-wrap")).toBeNull();
  const after = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
});
