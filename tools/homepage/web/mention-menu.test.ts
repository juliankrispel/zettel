import { test, before } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { agentColor } from "./attribution.ts";
import { attachMentionMenu, mentionableFrom, menuPlacement, type MentionMenu, type MentionableSeat } from "./mention-menu.ts";

before(() => {
  const dom = new JSDOM("<!doctype html><body></body>");
  (globalThis as unknown as { document: Document }).document = dom.window.document;
  (globalThis as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent = dom.window.KeyboardEvent;
  (globalThis as unknown as { Event: typeof Event }).Event = dom.window.Event;
});

const absent = (...seats: string[]): MentionableSeat[] => seats.map((seat) => ({ seat, present: false }));
const SEATS: MentionableSeat[] = absent("julian", "cc/foo", "advisor/claude");

// Type `value` into a fresh field with the caret at the end, and open the menu the way the
// composer does — on `input`.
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

// The seat NAME only — the row also carries a monogram square, which the presence tests below
// assert separately.
const items = (host: HTMLElement): string[] =>
  [...host.querySelectorAll(".mention-menu button .name")].map((b) => (b as HTMLElement).textContent ?? "");

const rows = (host: HTMLElement): HTMLElement[] =>
  [...host.querySelectorAll(".mention-menu button")] as HTMLElement[];

test("typing @ opens the menu with every seat", () => {
  const { host } = typed("hey @");
  assert.deepEqual(items(host), SEATS.map((s) => s.seat));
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

// --- presence: which seat is obviously the one to mention ------------------------------------
//
// The menu used to be `seatsInDoc` sorted alphabetically, so a seat that last wrote months ago
// (`import/html`) sat in the list looking exactly like the one agent connected right now. The
// surface already held the butler's roster — `mentionableFrom` is where the two facts meet.
//
// Every decision lives in this pure function rather than at main.ts's call site, which cannot be
// tested headless: the same trap row 9 hit, where a pin guarded an extracted function while the
// wiring quietly reintroduced the bug.

test("mentionableFrom sorts connected seats above seats that have only written here", () => {
  const got = mentionableFrom(["cc/zeta"], ["advisor/claude", "cc/zeta", "import/html"], "julian");
  assert.deepEqual(got.map((s) => s.seat), ["cc/zeta", "advisor/claude", "import/html"]);
  assert.deepEqual(got.map((s) => s.present), [true, false, false]);
});

test("mentionableFrom sorts alphabetically WITHIN each group", () => {
  const got = mentionableFrom(["cc/zeta", "advisor/board"], ["import/html", "claude-cowork"], "julian");
  assert.deepEqual(got.map((s) => s.seat), ["advisor/board", "cc/zeta", "claude-cowork", "import/html"]);
});

test("mentionableFrom drops self — you are always present, so you would head every menu", () => {
  const got = mentionableFrom(["julian", "cc/zeta"], ["julian", "import/html"], "julian");
  assert.equal(got.some((s) => s.seat === "julian"), false);
  assert.deepEqual(got.map((s) => s.seat), ["cc/zeta", "import/html"]);
});

test("mentionableFrom lists a seat that is both connected and in the record exactly once", () => {
  const got = mentionableFrom(["cc/zeta"], ["cc/zeta"], "julian");
  assert.deepEqual(got, [{ seat: "cc/zeta", present: true }]);
});

test("mentionableFrom keeps a connected seat that has never written here", () => {
  const got = mentionableFrom(["cc/newcomer"], ["import/html"], "julian");
  assert.deepEqual(got, [{ seat: "cc/newcomer", present: true }, { seat: "import/html", present: false }]);
});

// Butler down (or still connecting): rosterSeats is empty. The menu must degrade to exactly the
// old behaviour — every seat listed, plain alphabetical — not to an empty menu.
test("mentionableFrom with an empty roster is the old flat alphabetical list", () => {
  const got = mentionableFrom([], ["import/html", "advisor/claude", "claude-cowork"], "julian");
  assert.deepEqual(got.map((s) => s.seat), ["advisor/claude", "claude-cowork", "import/html"]);
  assert.equal(got.every((s) => !s.present), true);
});

test("a present seat's row carries its monogram in agentColor; an absent row carries neither", () => {
  const { host } = typed("hey @", [{ seat: "cc/zeta", present: true }, { seat: "import/html", present: false }]);
  const [here, gone] = rows(host);
  assert.equal(here!.classList.contains("present"), true);
  assert.equal(here!.querySelector(".monogram")!.textContent, "Z", "same initial rule as the collaborator row");
  const probe = document.createElement("span");
  probe.style.color = agentColor("cc/zeta");           // jsdom normalises to rgb(); compare like with like
  assert.equal((here!.querySelector(".monogram") as HTMLElement).style.color, probe.style.color);
  assert.equal(gone!.classList.contains("present"), false);
  assert.equal((gone!.querySelector(".monogram") as HTMLElement).style.color, "", "no colour for a seat that is not here");
});

// The square is rendered for absent seats too, so names stay aligned in the column.
test("every row has a monogram slot, so the names line up whether or not a seat is present", () => {
  const { host } = typed("hey @", [{ seat: "cc/zeta", present: true }, { seat: "import/html", present: false }]);
  assert.equal(rows(host).every((r) => r.querySelector(".monogram") !== null), true);
});

// The menu caps matches at 8 and renders in the order it is GIVEN — so this is a property of the
// composition, not of the menu alone: it holds exactly because main.ts feeds it `mentionableFrom`,
// whose present-first order puts the seat that would actually answer above nine silent ones.
// Written against that pipeline, because the menu on its own does not guarantee it.
test("fed mentionableFrom's order, the 8-item cap can never displace a present seat", () => {
  const history = ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9"];
  const { host } = typed("hey @", mentionableFrom(["zz/live"], history, "julian"));
  assert.equal(items(host).length, 8, "the cap still applies");
  assert.equal(items(host)[0], "zz/live", "the connected seat heads the list");
});

// --- placement (the browser-only defect, pinned at its decision point) -----------------------
//
// Found in a real browser against a copy of the record: with 7 mentionable seats the menu was
// 187px tall, opened upward from a composer near the top of the viewport, and landed at y = -40 —
// entirely off-screen. jsdom reports every rect as zero, so it could never have caught this; what
// IS testable is the decision, which is why `menuPlacement` exists as a pure function.
test("menuPlacement opens upward when there is room above the composer", () => {
  assert.equal(menuPlacement(400, 187), "above");
});

test("menuPlacement flips below when the menu would clip off the top", () => {
  assert.equal(menuPlacement(147, 187), "below", "the exact geometry seen in the browser");
  assert.equal(menuPlacement(0, 20), "below");
});

test("menuPlacement treats an exact fit as room, and respects the margin", () => {
  assert.equal(menuPlacement(191, 187), "above");   // 191 - 187 = 4 = margin
  assert.equal(menuPlacement(190, 187), "below");   // one pixel short
});
