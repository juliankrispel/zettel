import { test, before } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { attachMentionMenu, type MentionMenu } from "./mention-menu.ts";

before(() => {
  const dom = new JSDOM("<!doctype html><body></body>");
  (globalThis as unknown as { document: Document }).document = dom.window.document;
  (globalThis as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent = dom.window.KeyboardEvent;
  (globalThis as unknown as { Event: typeof Event }).Event = dom.window.Event;
});

const SEATS = ["julian", "cc/foo", "advisor/claude"];

// Type `value` into a fresh field with the caret at the end, and open the menu the way the
// composer does — on `input`.
const typed = (value: string): { field: HTMLTextAreaElement; host: HTMLElement; menu: MentionMenu } => {
  const host = document.createElement("div");
  const field = document.createElement("textarea");
  host.appendChild(field);
  document.body.appendChild(host);
  const menu = attachMentionMenu(field, host, () => SEATS);
  field.value = value;
  field.selectionStart = value.length;
  field.selectionEnd = value.length;
  field.dispatchEvent(new Event("input"));
  return { field, host, menu };
};

const items = (host: HTMLElement): string[] =>
  [...host.querySelectorAll(".mention-menu button")].map((b) => (b as HTMLElement).textContent ?? "");

test("typing @ opens the menu with every seat", () => {
  const { host } = typed("hey @");
  assert.deepEqual(items(host), SEATS);
});

test("the menu filters by what follows the @", () => {
  const { host } = typed("hey @cc/");
  assert.deepEqual(items(host), ["cc/foo"]);
});

test("no @ means no menu", () => {
  const { host } = typed("hey there");
  assert.equal(host.querySelector(".mention-menu"), null);
});

test("an @ inside a word does not open the menu", () => {
  const { host } = typed("julian@");
  assert.equal(host.querySelector(".mention-menu"), null);
});

test("Enter picks the active seat, replaces the token, and CONSUMES the key", () => {
  const { field, menu } = typed("hey @jul");
  const e = new KeyboardEvent("keydown", { key: "Enter" });
  assert.equal(menu.handleKey(e), true, "the composer must not also send this Enter");
  assert.equal(field.value, "hey @julian ");
  assert.equal(field.selectionStart, field.value.length);
});

test("ArrowDown moves the active item before Enter picks it", () => {
  const { field, menu } = typed("hey @");
  menu.handleKey(new KeyboardEvent("keydown", { key: "ArrowDown" }));
  menu.handleKey(new KeyboardEvent("keydown", { key: "Enter" }));
  assert.equal(field.value, "hey @cc/foo ");
});

test("Escape closes the menu and consumes the key; a later Enter is the composer's", () => {
  const { host, menu } = typed("hey @");
  assert.equal(menu.handleKey(new KeyboardEvent("keydown", { key: "Escape" })), true);
  assert.equal(host.querySelector(".mention-menu"), null);
  assert.equal(menu.handleKey(new KeyboardEvent("keydown", { key: "Enter" })), false);
});

test("with the menu closed, handleKey never consumes anything", () => {
  const { menu } = typed("plain text");
  for (const key of ["Enter", "ArrowDown", "Escape"])
    assert.equal(menu.handleKey(new KeyboardEvent("keydown", { key })), false);
});

test("clicking an item picks it too", () => {
  const { field, host } = typed("hey @adv");
  (host.querySelector(".mention-menu button") as HTMLElement).click();
  assert.equal(field.value, "hey @advisor/claude ");
});
