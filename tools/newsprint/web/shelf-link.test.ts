// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");
const html = readFileSync(resolve(process.cwd(), "tools/newsprint/web/index.html"), "utf8");

// THE WAY BACK OUT.
//
// One server serves every document at `/<name>/`, and the shelf that lists them is at the origin
// root. Without this link a reader who opened one document can only reach another by editing the
// address bar — the navigation loop is open at exactly the point a person notices it.

test("the masthead carries the menu that opens the documents pane", () => {
  document.documentElement.innerHTML = html;
  const trigger = document.querySelector<HTMLElement>("#shelf-link");
  expect(trigger, "index.html must carry #shelf-link").not.toBeNull();
  expect(trigger!.closest("header#masthead"), "it belongs to the masthead").not.toBeNull();

  // IT STOPPED BEING AN ANCHOR, and that is a trade rather than a regression, so it is written
  // down here rather than quietly rewritten. It was `<a href="/">` precisely so the way out
  // survived a page whose bundle 404'd -- "a navigation affordance that stops working when the
  // bundle fails to load is the one you needed most at that moment". It opens a pane and renders
  // a fetched list now, which cannot happen without the bundle at all, and a link promising
  // navigation while doing something else is worse than a control that is honestly inert.
  expect(trigger!.tagName).toBe("BUTTON");
  expect(trigger!.getAttribute("aria-controls")).toBe("left-pane");
  expect(trigger!.getAttribute("aria-expanded"), "it says whether the pane is open").toBe("false");

  // WHAT SURVIVED THE TRADE, and the reason it is acceptable: `/` is now the front door, and the
  // rows the pane renders are still real anchors a browser can follow, middle-click and open in
  // a new tab. The bundle-free escape route is the URL, not this control.
  expect(document.getElementById("left-pane"), "the pane it controls must exist").not.toBeNull();
});

test("the way out is a glyph that keeps the word's accessible name", () => {
  document.documentElement.innerHTML = html;
  const link = document.querySelector<HTMLAnchorElement>("#shelf-link")!;

  // AN ICON LOSES ITS NAME SILENTLY. Replacing the word "documents" with a picture removes the
  // only thing a screen reader had to read, and nothing about the page looks wrong afterwards --
  // it is the swap's whole failure mode, and it is why the spec's instruction is "becomes an
  // icon, KEEPING its accessible name" rather than just "becomes an icon".
  expect(link.getAttribute("aria-label")).toBe("documents");
  expect(link.textContent?.trim(), "an icon, not a word").toBe("");

  // THE ICON IS INLINE, and that is the same argument as the anchor's real `href`. Every other
  // glyph in this masthead is a lucide component the bundle renders; this one cannot be, because
  // a picture drawn by the script that failed to load leaves an empty box exactly where the only
  // escape route was. Asserted against the shipped MARKUP, because that is what makes it true on
  // a page that booted nothing.
  const icon = link.querySelector("svg");
  expect(icon, "the glyph must be in the markup, not rendered by the bundle").not.toBeNull();
  expect(icon!.getAttribute("aria-hidden"), "the svg must not compete with the label").toBe("true");
  expect(html).toContain("<svg class=\"shelf-link-icon\"");
});

test("the shelf link is a sibling of the masthead grid, not a cell inside it", () => {
  document.documentElement.innerHTML = html;
  const inner = document.querySelector(".masthead-inner")!;
  expect(inner.querySelector("#shelf-link"), "the link must not sit inside the grid").toBeNull();
  expect(document.querySelector("header#masthead")!.children.length).toBeGreaterThanOrEqual(3);
});

// THE BAR'S FIRST WORD IS WHICH DOCUMENT YOU ARE IN. `#new-document` stood between the menu and
// the record's name, so the header opened with a VERB -- and it is not even about this record: it
// makes a different one on this server, which is the scope of the theme control and the documents
// menu, not of the record toolbar.
//
// Asserted as an ORDER, not just as a parent, because "inside the local controls" and "after the
// record's name" are two different claims and only the second is the one that was wrong.
test("the create door does not stand in front of the record it is not about", () => {
  document.documentElement.innerHTML = html;
  const create = document.querySelector("#new-document");
  const inner = document.querySelector(".masthead-inner");
  expect(create, "the create door still exists").not.toBeNull();
  expect(create!.closest(".masthead-local-controls"), "it is a reader-local control").not.toBeNull();
  expect(
    inner!.compareDocumentPosition(create!) & Node.DOCUMENT_POSITION_FOLLOWING,
    "it comes after the record's name, not before it",
  ).toBeTruthy();
});

/**
 * GATE 9. The masthead grid has as many tracks as it has children.
 *
 * THE TRAP THIS EXISTS FOR, which the CSS carries in capitals because it has bitten: adding a
 * child to `.masthead-inner` without widening `grid-template-columns` does not overflow and does
 * not error -- it silently wraps that child onto an implicit second row. jsdom does no layout, so
 * every other test in this suite is structurally blind to it, and it has happened before (the
 * attention bell, which pushed `#comment-controls` onto a second row).
 *
 * The count has changed three times now: two children, then three when the bell arrived, then two
 * again now that `#comment-controls` has retired with the rail and the bell has become one of the
 * pane buttons. A hardcoded number is exactly the thing that goes stale across a change like
 * that, so this reads BOTH sides -- the children from the shipped page, the tracks from the
 * shipped stylesheet -- and compares them.
 *
 * It still is not a substitute for looking at the page. It cannot be: it proves the template and
 * the markup agree, not that the result is right.
 */
test("GATE 9: .masthead-inner has as many grid tracks as it has children", () => {
  document.documentElement.innerHTML = html;
  const children = [...document.querySelector(".masthead-inner")!.children];
  expect(children.length, "a grid with no children is not evidence of anything").toBeGreaterThan(0);

  const declaration = /\.masthead-inner\s*\{[^}]*?grid-template-columns:\s*([^;]+);/s.exec(css)?.[1];
  expect(declaration, "grid-template-columns must be findable on .masthead-inner").toBeDefined();

  // `minmax(0, 1fr) auto` is two tracks, not three: the comma inside `minmax()` is an argument
  // separator. Collapsing every parenthesised group to a placeholder first is what keeps this
  // counting TRACKS rather than commas.
  const tracks = declaration!.replace(/\([^)]*\)/g, "X").trim().split(/\s+/).filter((t) => t !== "");
  expect(
    tracks.length,
    `${children.length} children (${children.map((c) => c.id || c.className).join(", ")}) ` +
    `but template "${declaration!.trim()}" declares ${tracks.length} tracks`,
  ).toBe(children.length);
});

test("the shelf link has a visible focus ring, being first in the tab order on every page", () => {
  expect(css).toMatch(/#shelf-link:focus-visible\s*\{[^}]*outline:/);
});

test("the documents drawer starts inert rather than display-none, so opening and closing can transition", () => {
  document.documentElement.innerHTML = html;
  const pane = document.getElementById("left-pane")!;
  expect(pane.hasAttribute("hidden")).toBe(false);
  expect(pane.getAttribute("aria-hidden")).toBe("true");
  expect(pane.hasAttribute("inert")).toBe(true);
});

test("the left separator controls whichever navigation occupant is visible", () => {
  document.documentElement.innerHTML = html;
  expect(document.getElementById("contents-resize")?.getAttribute("aria-controls")?.split(/\s+/))
    .toEqual(["contents", "left-pane"]);
});
