// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { mentionQueryIn, mountMentionMenu, type MentionMenu } from "./mentions.ts";
import { mentionableFrom } from "../../../mention-menu.ts";

// ---- the rule half: which `@` opens a menu ----

test("a token at the start of the draft opens a menu", () => {
  expect(mentionQueryIn("@ni")).toEqual({ at: 0, query: "ni" });
});

test("a token after a space opens a menu, and the query is what follows it", () => {
  expect(mentionQueryIn("over to @arch")).toEqual({ at: 8, query: "arch" });
});

test("a bare @ opens a menu with an empty query -- the whole roster, which is the point of the button", () => {
  expect(mentionQueryIn("say @")).toEqual({ at: 4, query: "" });
});

// THE ONE RULE THAT MUST AGREE WITH `parseMentions`, WORD FOR WORD. `@` only triggers at a word
// boundary. If the menu offered a completion here, the tokenizer would refuse to mint it at send
// time and the reply would go out with a literal address in it, having promised otherwise.
test("an @ inside a word is an email address, not a summons", () => {
  expect(mentionQueryIn("write to julian@ex")).toBeNull();
});

test("a space after the token closes the menu", () => {
  expect(mentionQueryIn("@nik said")).toBeNull();
});

test("no @ at all is no menu", () => {
  expect(mentionQueryIn("just some prose")).toBeNull();
});

// ---- the list half ----

let menu: MentionMenu | null = null;
let anchor: HTMLElement | null = null;
afterEach(() => {
  menu?.destroy();
  menu = null;
  anchor?.remove();
  anchor = null;
});

/**
 * A composer-shaped host: a box, a field inside it, and a caret placed after `typed`.
 *
 * The caret is real -- a Range over a real text node -- because `refresh()` reads it through
 * `headBeforeCaret`, and a fixture that stubbed that read would be testing its own stub.
 */
const scene = (typed: string, seats: readonly string[]) => {
  anchor = document.body.appendChild(document.createElement("div"));
  const field = anchor.appendChild(document.createElement("div"));
  field.contentEditable = "true";
  const node = field.appendChild(document.createTextNode(typed));
  const range = document.createRange();
  range.setStart(node, typed.length);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const pick = vi.fn();
  menu = mountMentionMenu({
    anchor,
    field,
    seats: () => mentionableFrom(seats, [], [], "julian"),
    pick,
  });
  return { menu: menu!, pick, list: anchor.querySelector<HTMLElement>(".zoom-mention-menu")! };
};

test("the menu lists the seats the record and the roster know, and says which are present", () => {
  const { menu: m, list } = scene("@", ["archivist", "nik"]);
  expect(m.refresh()).toBe(true);
  expect([...list.querySelectorAll(".zoom-mention-name")].map((el) => el.textContent))
    .toEqual(["@archivist", "@nik"]);
  expect(list.querySelectorAll(".zoom-mention-disc[data-present]")).toHaveLength(2);
});

// SELF IS NEVER OFFERED, and that is `mentionableFrom`'s rule rather than this menu's -- asserted
// here because this is the surface where a reader would notice it, and because it is the one
// property of the derivation that a wrong `self` argument would silently break.
test("this seat is not in its own menu", () => {
  const { menu: m, list } = scene("@", ["archivist", "julian"]);
  m.refresh();
  expect([...list.querySelectorAll(".zoom-mention-name")].map((el) => el.textContent))
    .toEqual(["@archivist"]);
});

test("typing narrows the list, and a query matching nothing closes the menu", () => {
  const { menu: m, list } = scene("@arch", ["archivist", "nik"]);
  expect(m.refresh()).toBe(true);
  expect([...list.querySelectorAll(".zoom-mention-name")].map((el) => el.textContent))
    .toEqual(["@archivist"]);

  const { menu: empty } = scene("@zzz", ["archivist", "nik"]);
  expect(empty.refresh(), "nothing matches, so nothing is offered").toBe(false);
  expect(empty.isOpen()).toBe(false);
});

test("ArrowDown moves the selection and wraps", () => {
  const { menu: m, list } = scene("@", ["archivist", "nik"]);
  m.refresh();
  const activeName = (): string | null =>
    list.querySelector(".zoom-mention-row[data-active] .zoom-mention-name")?.textContent ?? null;
  expect(activeName()).toBe("@archivist");
  m.handleKey(new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true }));
  expect(activeName()).toBe("@nik");
  m.handleKey(new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true }));
  expect(activeName(), "past the end is the top again").toBe("@archivist");
});

// ENTER PICKS WHILE THE MENU IS OPEN, AND CONSUMES THE KEY. This is the one place on the page where
// Enter does not send, and the consumption is what makes that true: the composer's own handler asks
// the menu first and returns when it says yes, so a reader choosing from a list cannot accidentally
// post a half-typed seat name.
test("Enter picks the active seat and consumes the key rather than sending", () => {
  const { menu: m, pick } = scene("over to @ni", ["nik"]);
  m.refresh();
  const event = new KeyboardEvent("keydown", { key: "Enter", cancelable: true });
  expect(m.handleKey(event)).toBe(true);
  expect(event.defaultPrevented).toBe(true);
  expect(pick).toHaveBeenCalledWith(8, "nik", false);
  expect(m.isOpen(), "and the menu is gone").toBe(false);
});

// THE FIFTH ESCAPE PARTY'S ONE NEW CLAUSE. An open menu is the innermost dismissible thing on the
// page; it dies first, and the composer's own Escape (blur) is untouched behind it.
test("Escape closes the menu and consumes the key, so the field keeps its focus and its draft", () => {
  const { menu: m } = scene("@ni", ["nik"]);
  m.refresh();
  const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
  expect(m.handleKey(event)).toBe(true);
  expect(event.defaultPrevented).toBe(true);
  expect(m.isOpen()).toBe(false);
});

// A CLOSED MENU CONSUMES NOTHING. Without this the composer would never send: `onKeyDown` asks the
// menu first, and a menu that claimed every Enter would swallow the one gesture the page is built
// around.
test("a closed menu consumes no key at all", () => {
  const { menu: m } = scene("plain prose", ["nik"]);
  expect(m.refresh()).toBe(false);
  for (const key of ["Enter", "Escape", "ArrowDown", "Tab"]) {
    expect(m.handleKey(new KeyboardEvent("keydown", { key, cancelable: true })), key).toBe(false);
  }
});

// A PICK IS A `mousedown`, NOT A `click`. A click fires after the field has already lost focus to
// the row, and the caret `pick` splices against is gone by then -- so the completion would land
// nowhere, or on whatever the caret fell back to.
test("clicking a row picks it on mousedown, before the field loses its caret", () => {
  const { menu: m, pick, list } = scene("@ni", ["nik"]);
  m.refresh();
  const row = list.querySelector<HTMLElement>(".zoom-mention-row")!;
  row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(pick, "a click alone is too late").not.toHaveBeenCalled();
  row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(pick).toHaveBeenCalledWith(0, "nik", false);
});

test("walk 7: menu row prints the whole seat, and the title carries it too", () => {
  scene("@arch", ["archivist/claude"]);
  menu!.refresh();
  const name = anchor!.querySelector<HTMLElement>(".zoom-mention-name")!;
  expect(name.textContent).toBe("@archivist/claude");
  expect(name.title).toBe("archivist/claude");
});

// ---- ROW 139: the last row ----------------------------------------------------------------------

/** A scene whose vocabulary carries grant rows and, for names nobody knows, a stranger line. */
const sceneWithOffers = (typed: string) => {
  anchor = document.body.appendChild(document.createElement("div"));
  const field = anchor.appendChild(document.createElement("div"));
  field.contentEditable = "true";
  const node = field.appendChild(document.createTextNode(typed));
  const range = document.createRange();
  range.setStart(node, typed.length);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const pick = vi.fn();
  menu = mountMentionMenu({
    anchor,
    field,
    seats: () => [
      ...mentionableFrom(["cc/perf"], [], [], "julian"),
      { seat: "cc/rafyo-payments", present: false, grant: "the VAT briefing" },
    ],
    pick,
  });
  return { menu: menu!, pick, list: anchor.querySelector<HTMLElement>(".zoom-mention-menu")! };
};

test("a grant row is offered LAST, labelled 'grant and mention' with the seat's purpose, and picking it says so", () => {
  const { menu: m, pick, list } = sceneWithOffers("@cc");
  expect(m.refresh()).toBe(true);
  const rows = [...list.querySelectorAll<HTMLElement>(".zoom-mention-row")];
  expect(rows.map((row) => row.querySelector(".zoom-mention-name")!.textContent))
    .toEqual(["@cc/perf", "grant and mention cc/rafyo-payments"]);
  expect(rows[1]!.dataset["grant"]).toBe("");
  expect(rows[1]!.querySelector(".zoom-mention-purpose")!.textContent).toBe("— the VAT briefing");
  rows[1]!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(pick).toHaveBeenCalledWith(0, "cc/rafyo-payments", true);
});

test("a namespaced name the host has never met gets one non-selectable line, not a grant", () => {
  const { menu: m, pick, list } = sceneWithOffers("@cc/foo");
  expect(m.refresh(), "the line keeps the menu open so the person can read it").toBe(true);
  expect(list.querySelectorAll(".zoom-mention-row")).toHaveLength(0);
  const stranger = list.querySelector<HTMLElement>(".zoom-mention-stranger")!;
  expect(stranger.textContent).toBe("cc/foo has not met this host — it introduces itself first");
  stranger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(pick).not.toHaveBeenCalled();
  // Enter with nothing to pick is not consumed: the field keeps its ordinary keys.
  expect(m.handleKey(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }))).toBe(false);
});

test("a bare name nobody knows still closes the menu: people are never strangers", () => {
  const { menu: m } = sceneWithOffers("@zzz");
  expect(m.refresh()).toBe(false);
});
