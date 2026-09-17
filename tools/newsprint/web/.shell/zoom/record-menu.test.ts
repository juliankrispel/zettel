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

const mount = (asked: boolean[] = [], rename: (() => void) | null = () => renamed++) =>
  mountRecordMenu({ host, win: window, rename, setArchived: (next) => asked.push(next) });
let renamed = 0;
beforeEach(() => { renamed = 0; });

const trigger = () => host.querySelector<HTMLButtonElement>(".zoom-record-menu-trigger")!;
const sheet = () => host.querySelector<HTMLElement>(".zoom-record-menu")!;
const item = () => host.querySelector<HTMLButtonElement>("[data-shortcut-home='archive-record']")!;
/** The act's own words, without the key hint printed beside them. */
const label = (button: HTMLButtonElement): string => button.firstElementChild!.textContent ?? "";
const renameItem = () => host.querySelector<HTMLButtonElement>("[data-shortcut-home='rename-record']")!;
const press = (key: string): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { key, metaKey: true, shiftKey: true, bubbles: true, cancelable: true });
  document.dispatchEvent(event);
  return event;
};

test("at rest it is one glyph with a name, and says nothing about what it can do", () => {
  const menu = mount();
  menu.render({ archived: false, hidden: false });
  expect(sheet().hidden).toBe(true);
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(trigger().getAttribute("aria-label")).toBe("Acts for this record");
  expect(trigger().getAttribute("aria-haspopup")).toBe("menu");
  menu.destroy();
});

test("the archive act is named for the state the record is NOT in", () => {
  const menu = mount();
  menu.render({ archived: false, hidden: false });
  expect(label(item())).toBe("Archive this record");
  menu.render({ archived: true, hidden: false });
  expect(label(item())).toBe("Restore this record");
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

// GATE 8's RULE, HERE: a tooltip that names a key is a promise. These acts name their keys on the
// controls that perform them, and the keys perform the acts rather than merely opening the menu —
// a shortcut that advertised "archive this record" and delivered "show me a list" is the defect
// board row 122 was filed for.
test("both acts name their keys, and the keys perform them without opening anything", () => {
  const asked: boolean[] = [];
  const menu = mount(asked);
  menu.render({ archived: false, hidden: false });
  expect(item().getAttribute("aria-keyshortcuts")).toBe("Meta+Shift+A Control+Shift+A");
  expect(renameItem().getAttribute("aria-keyshortcuts")).toBe("Meta+Shift+R Control+Shift+R");

  const archived = press("a");
  expect(archived.defaultPrevented).toBe(true);
  expect(asked).toEqual([true]);
  expect(menu.isOpen()).toBe(false);

  const renaming = press("r");
  expect(renaming.defaultPrevented).toBe(true);
  expect(renamed).toBe(1);
  expect(menu.isOpen()).toBe(false);
  menu.destroy();
});

test("with no app to ask, rename says why instead of pretending, and its key shows it saying so", () => {
  const menu = mount([], null);
  menu.render({ archived: false, hidden: false });
  expect(renameItem().getAttribute("aria-disabled")).toBe("true");
  expect(renameItem().title).toContain("desktop app");
  renameItem().click();
  expect(renamed).toBe(0);
  // The key still has somewhere to go: it opens the menu on the act that explains itself.
  press("r");
  expect(menu.isOpen()).toBe(true);
  expect(document.activeElement).toBe(renameItem());
  menu.destroy();
});

test("away from a record the keys do nothing at all", () => {
  const asked: boolean[] = [];
  const menu = mount(asked);
  menu.render({ archived: false, hidden: true });
  const event = press("a");
  expect(event.defaultPrevented).toBe(false);
  expect(asked).toEqual([]);
  expect(renamed).toBe(0);
  menu.destroy();
});

 test("Trash asks the native door only after the menu action, and closes the menu", () => {
  let requested = 0;
  const menu = mountRecordMenu({ host, win: window, rename: null, setArchived: () => {}, trash: () => requested++ });
  menu.render({ archived: false, hidden: false });
  trigger().click();
  expect(requested).toBe(0);
  const trash = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "Move to Trash…")!;
  trash.click();
  expect(requested).toBe(1);
  expect(menu.isOpen()).toBe(false);
  menu.destroy();
});
