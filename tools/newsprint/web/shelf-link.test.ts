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

test("the masthead carries a plain anchor to the shelf at the server root", () => {
  document.documentElement.innerHTML = html;
  const link = document.querySelector<HTMLAnchorElement>("#shelf-link");
  expect(link, "index.html must carry #shelf-link").not.toBeNull();
  // A REAL HREF, not a scripted control. The shelf is at the origin whatever document this is, so
  // the link needs no knowledge and no bundle: a navigation affordance that stops working when the
  // bundle fails to load is the one you needed most at that moment.
  expect(link!.getAttribute("href")).toBe("/");
  expect(link!.closest("header#masthead"), "it belongs to the masthead").not.toBeNull();
});

test("the shelf link is a sibling of the masthead grid, not a cell inside it", () => {
  document.documentElement.innerHTML = html;
  const inner = document.querySelector(".masthead-inner")!;
  expect(inner.querySelector("#shelf-link"), "the link must not sit inside the grid").toBeNull();
  expect(document.querySelector("header#masthead")!.children.length).toBeGreaterThanOrEqual(3);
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
