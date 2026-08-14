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

test("the shelf link is a sibling of the masthead grid, not a fourth cell inside it", () => {
  document.documentElement.innerHTML = html;
  const inner = document.querySelector(".masthead-inner")!;
  // `.masthead-inner` is a fixed three-track grid for its three registered tools, and its own
  // comment says a fourth child silently wraps onto an implicit second row. jsdom does no layout,
  // so nothing else in this suite could notice that happening.
  expect(inner.querySelector("#shelf-link"), "the link must not sit inside the three-track grid").toBeNull();
  expect(inner.children).toHaveLength(3);
  expect(document.querySelector("header#masthead")!.children.length).toBeGreaterThanOrEqual(3);
});

test("the shelf link has a visible focus ring, being first in the tab order on every page", () => {
  expect(css).toMatch(/#shelf-link:focus-visible\s*\{[^}]*outline:/);
});
