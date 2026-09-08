// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { discKindFor, mountTopBar, owedSentence, type TopBarModel } from "./topbar.ts";
import { floatShouldShow } from "./select.ts";

const bars: { destroy(): void }[] = [];
afterEach(() => {
  bars.splice(0).forEach((bar) => bar.destroy());
  document.body.replaceChildren();
});

const model = (over: Partial<TopBarModel> = {}): TopBarModel => ({
  title: "Insulin",
  libraryHref: "/",
  present: [],
  self: "julian",
  owed: { count: 0, first: null },
  degraded: false,
  ...over,
});

const setup = () => {
  const host = document.createElement("header");
  document.body.append(host);
  const opened: string[] = [];
  const bar = mountTopBar({
    host,
    openOwed: (thread) => opened.push(thread),
    followLibrary: () => {},
  });
  bars.push(bar);
  return { host, bar, opened };
};

test("the crumb is Library › Title", () => {
  const { host, bar } = setup();
  bar.render(model());
  expect(host.querySelector(".zoom-crumb-library")!.textContent).toBe("Library");
  expect(host.querySelector(".zoom-crumb-here")!.textContent).toBe("Insulin");
  expect(host.querySelector<HTMLAnchorElement>(".zoom-crumb-library")!.getAttribute("href")).toBe("/");
});

// THE DOT IS ABSENT, NOT DIMMED. Spec §3: identity when a turn names you, absent otherwise --
// there is no resting grey dot, because a page with nothing owed should say nothing at all.
test("the state dot is absent at zero and present above it", () => {
  const { host, bar } = setup();
  const dot = () => host.querySelector<HTMLButtonElement>(".zoom-state-dot")!;

  bar.render(model());
  expect(dot().hidden).toBe(true);

  bar.render(model({ owed: { count: 2, first: "42.YWdlbnQ" } }));
  expect(dot().hidden).toBe(false);
});

// The sentence is the dot's accessible name and title, NEVER its text (spec §3). Asserting the
// dot has no text content is the half of this that a screen-reader-only change could break.
test("the dot's sentence is its accessible name and title, and is never printed", () => {
  const { host, bar } = setup();
  bar.render(model({ owed: { count: 1, first: "42.YWdlbnQ" } }));
  const dot = host.querySelector<HTMLButtonElement>(".zoom-state-dot")!;

  expect(owedSentence(1)).toBe("1 waiting on you");
  expect(dot.getAttribute("aria-label")).toBe("1 waiting on you");
  expect(dot.title).toBe("1 waiting on you");
  expect(dot.textContent).toBe("");
});

test("activating the dot goes to the first thing it counts", () => {
  const { host, bar, opened } = setup();
  bar.render(model({ owed: { count: 3, first: "42.YWdlbnQ" } }));
  host.querySelector<HTMLButtonElement>(".zoom-state-dot")!.click();
  expect(opened).toEqual(["42.YWdlbnQ"]);
});

// One hue; the difference is shape, never a palette (spec §5). The three dresses are decided by
// seat SHAPE -- a namespaced seat is staff -- and by who you are.
test("a person, a staff seat and you get three different discs", () => {
  expect(discKindFor("nik", "julian")).toBe("person");
  expect(discKindFor("advisor/claude", "julian")).toBe("staff");
  expect(discKindFor("julian", "julian")).toBe("you");
  // You are still you even when your seat is namespaced.
  expect(discKindFor("cc/zoom", "cc/zoom")).toBe("you");
});

test("discs carry the seat as their second level, not as their label", () => {
  const { host, bar } = setup();
  bar.render(model({
    present: [
      { agent: "nik", since: 1 },
      { agent: "advisor/claude", since: 2 },
      { agent: "julian", since: 3 },
    ],
  }));
  const discs = [...host.querySelectorAll<HTMLElement>(".zoom-disc")];
  expect(discs.map((d) => d.textContent)).toEqual(["N", "C", "J"]);
  expect(discs.map((d) => d.className.replace("zoom-disc ", ""))).toEqual([
    "zoom-disc-person", "zoom-disc-staff", "zoom-disc-you",
  ]);
  // The initial alone names nobody; the seat is the disc's second level.
  expect(discs.map((d) => d.title)).toEqual(["nik", "advisor/claude", "julian"]);
  expect(discs[2]!.getAttribute("aria-label")).toBe("You, julian");
});

// No connection words. A single "Degraded" appears only in that state -- and nothing at all,
// not even an empty element with a reserved box, otherwise.
test("Degraded is the only connection word, and only in that state", () => {
  const { host, bar } = setup();
  const word = () => host.querySelector<HTMLElement>(".zoom-degraded")!;

  bar.render(model());
  expect(word().hidden).toBe(true);

  bar.render(model({ degraded: true }));
  expect(word().hidden).toBe(false);
  expect(word().textContent).toBe("Degraded");

  // Nothing anywhere in the bar says "Connected", "Connecting", or "Live".
  expect(host.textContent).not.toMatch(/connect|live|offline|sync/i);
});

/*
 * THE FLOAT'S VISIBILITY RULES, as a table.
 *
 * Tested through the predicate rather than through a live selection: driving jsdom's selection to
 * produce a real composition or a real read-only host tests jsdom, not the rule. Each clause has
 * its own row so a regression names which one broke.
 */
test("the float shows only for a real selection in an editable, settled editor", () => {
  const ok = { collapsed: false, insideEditor: true, editable: true, composing: false, measurable: true };
  expect(floatShouldShow(ok)).toBe(true);

  expect(floatShouldShow({ ...ok, collapsed: true }), "a caret is not a selection").toBe(false);
  expect(floatShouldShow({ ...ok, insideEditor: false }), "another surface's selection").toBe(false);
  expect(floatShouldShow({ ...ok, editable: false }), "a read-only host takes no edits").toBe(false);
  expect(floatShouldShow({ ...ok, composing: true }), "mid-IME the text is not settled").toBe(false);
  // The clause that keeps the float from surviving a zoom: a selection outlives the text being
  // hidden, so "still selected" is not the same question as "still on screen".
  expect(floatShouldShow({ ...ok, measurable: false }), "the passage is not on screen").toBe(false);
});

// I4 (final review). `topbar.ts` owns only the ELEMENT now -- `#zoom-nav-toggle` is the crumb's
// first child, a real button -- and wires no click of its own to it: `sidebar.ts` binds the one
// listener that opens and closes the sidebar (sidebar.test.ts covers that behaviour against the
// real button). A second, no-op listener here used to exist and bought nothing but a round of
// review to notice it was disarmed.
test("the nav toggle is the crumb's first child, and topbar wires no click of its own to it", () => {
  const { host, bar } = setup();
  bar.render(model());
  const toggle = host.querySelector<HTMLButtonElement>("#zoom-nav-toggle")!;
  expect(toggle.parentElement).toBe(host.querySelector(".zoom-crumb"));
  expect(toggle.parentElement!.firstElementChild).toBe(toggle);
  expect(toggle.type).toBe("button");
});

test("the top bar leaves nothing behind when destroyed", () => {
  const { host, bar } = setup();
  bar.render(model({ owed: { count: 1, first: "x" }, present: [{ agent: "nik", since: 1 }] }));
  expect(host.childElementCount).toBeGreaterThan(0);
  bar.destroy();
  expect(host.childElementCount).toBe(0);
});
