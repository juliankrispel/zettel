// @vitest-environment jsdom
import { test, expect } from "vitest";
import { agentColor } from "@zettel/marginalia";
import {
  attachMentionMenu,
  mentionableFrom,
  menuPlacement,
  type MentionMenu,
  type MentionableSeat,
} from "./mention-menu.ts";

const present = (...seats: string[]): MentionableSeat[] =>
  seats.map((seat) => ({ seat, present: true }));

const SEATS = present("julian", "cc/foo", "advisor/claude");

const typed = (
  value: string,
  seats: readonly MentionableSeat[] = SEATS,
): { field: HTMLTextAreaElement; host: HTMLElement; menu: MentionMenu } => {
  const host = document.createElement("div");
  const field = document.createElement("textarea");
  host.appendChild(field);
  document.body.appendChild(host);
  const menu = attachMentionMenu(field, host, () => seats);
  field.value = value;
  field.selectionStart = value.length;
  field.selectionEnd = value.length;
  field.dispatchEvent(new Event("input"));
  return { field, host, menu };
};

const items = (host: HTMLElement): string[] =>
  [...host.querySelectorAll(".mention-menu button .name")].map((b) => (b as HTMLElement).textContent ?? "");

const rows = (host: HTMLElement): HTMLElement[] =>
  [...host.querySelectorAll(".mention-menu button")] as HTMLElement[];

test("typing @ opens the menu with every seat", () => {
  const { host } = typed("hey @");
  expect(items(host)).toEqual([...SEATS.map((s) => s.seat)].sort());
});

test("the menu filters by what follows the @", () => {
  const { host } = typed("hey @cc/");
  expect(items(host)).toEqual(["cc/foo"]);
});

test("no @ means no menu", () => {
  const { host } = typed("hey there");
  expect(host.querySelector(".mention-menu")).toBeNull();
});

test("an @ inside a word does not open the menu", () => {
  const { host } = typed("julian@");
  expect(host.querySelector(".mention-menu")).toBeNull();
});

test("Enter picks the active seat, replaces the token, and consumes the key", () => {
  const { field, menu } = typed("hey @jul");
  const e = new KeyboardEvent("keydown", { key: "Enter" });
  expect(menu.handleKey(e)).toBe(true);
  expect(field.value).toBe("hey @julian ");
  expect(field.selectionStart).toBe(field.value.length);
});

test("ArrowDown moves the active item before Enter picks it", () => {
  const { field, menu } = typed("hey @");
  menu.handleKey(new KeyboardEvent("keydown", { key: "ArrowDown" }));
  menu.handleKey(new KeyboardEvent("keydown", { key: "Enter" }));
  expect(field.value).toBe("hey @cc/foo ");
});

test("Escape closes the menu; a later Enter is the composer's", () => {
  const { host, menu } = typed("hey @");
  expect(menu.handleKey(new KeyboardEvent("keydown", { key: "Escape" }))).toBe(true);
  expect(host.querySelector(".mention-menu")).toBeNull();
  expect(menu.handleKey(new KeyboardEvent("keydown", { key: "Enter" }))).toBe(false);
});

test("clicking an item picks it too", () => {
  const { field, host } = typed("hey @adv");
  (host.querySelector(".mention-menu button") as HTMLElement).click();
  expect(field.value).toBe("hey @advisor/claude ");
});

test("mentionableFrom lists only roster seats, alphabetically", () => {
  const got = mentionableFrom(["cc/zeta", "advisor/board"], [], "julian");
  expect(got.map((s) => s.seat)).toEqual(["advisor/board", "cc/zeta"]);
  expect(got.every((s) => s.present)).toBe(true);
});

test("mentionableFrom keeps a working seat reachable after its watcher disconnects", () => {
  const got = mentionableFrom(["cc/live"], ["cc/working"], "julian");
  expect(got).toEqual([
    { seat: "cc/live", present: true },
    { seat: "cc/working", present: false },
  ]);
});

test("mentionableFrom drops self", () => {
  const got = mentionableFrom(["julian", "cc/zeta"], [], "julian");
  expect(got.some((s) => s.seat === "julian")).toBe(false);
  expect(got.map((s) => s.seat)).toEqual(["cc/zeta"]);
});

test("mentionableFrom ignores record authorship — roster only", () => {
  const got = mentionableFrom(["cc/newcomer"], [], "julian");
  expect(got).toEqual([{ seat: "cc/newcomer", present: true }]);
});

test("mentionableFrom with an empty roster is empty", () => {
  expect(mentionableFrom([], [], "julian")).toEqual([]);
});

test("every row carries its monogram in agentColor", () => {
  const { host } = typed("hey @", [{ seat: "cc/zeta", present: true }]);
  const row = rows(host)[0]!;
  expect(row.classList.contains("present")).toBe(true);
  const probe = document.createElement("span");
  probe.style.color = agentColor("cc/zeta");
  expect((row.querySelector(".monogram") as HTMLElement).style.color).toBe(probe.style.color);
});

test("the menu shows every matching roster seat — no artificial cap", () => {
  const roster = present(...Array.from({ length: 12 }, (_, i) => `cc/agent-${i}`));
  const { host } = typed("hey @", roster);
  expect(items(host).length).toBe(12);
});

test("menuPlacement opens upward when there is room above the composer", () => {
  expect(menuPlacement(400, 420, 187, 800)).toBe("above");
});

test("menuPlacement flips below when the menu would clip off the top", () => {
  expect(menuPlacement(147, 167, 187, 800)).toBe("below");
  expect(menuPlacement(0, 20, 20, 800)).toBe("below");
});

test("menuPlacement picks the side with more room when neither fits the full height", () => {
  expect(menuPlacement(100, 120, 500, 600)).toBe("below");
  expect(menuPlacement(550, 570, 500, 600)).toBe("above");
});
