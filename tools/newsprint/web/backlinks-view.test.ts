// @vitest-environment jsdom
// tools/newsprint/web/backlinks-view.test.ts
//
// A `.test.ts` file is not parsed for JSX (that is what the `.tsx` extension is for), so this
// builds elements with `h()` directly rather than JSX literals — the same pattern
// comments-root.test.ts already uses to exercise a `.tsx` view module from a `.ts` test.
import { expect, test } from "vitest";
import { h, render } from "preact";
import { BacklinksFoot } from "./backlinks-view.tsx";

// What this page is always opened with. Every row's href has to carry it back out again.
const SEAT = "?as=julian";

test("the foot lists citing records with their sentences", () => {
  const host = document.createElement("div");
  render(h(BacklinksFoot, { backlinks: [{ record: "source", handle: "h1", snippet: "points at [[target]] here" }], search: SEAT }), host);
  expect(host.textContent).toContain("Referenced by");
  expect(host.textContent).toContain("source");
  expect(host.textContent).toContain("points at [[target]] here");
});

test("no backlinks renders nothing at all — not an empty heading", () => {
  const host = document.createElement("div");
  render(h(BacklinksFoot, { backlinks: [], search: SEAT }), host);
  expect(host.textContent).toBe("");
});

test("THE THREE-PANE LAW: the foot is document furniture, not a pane root", () => {
  const host = document.createElement("div");
  render(h(BacklinksFoot, { backlinks: [{ record: "source", handle: "h1", snippet: "x" }], search: SEAT }), host);
  expect(host.querySelector('[class*="pane"]')).toBeNull();
  expect(host.querySelector('[role="complementary"]')).toBeNull();
});

test("multiple citing records each get their own row", () => {
  const host = document.createElement("div");
  render(
    h(BacklinksFoot, {
      backlinks: [
        { record: "a", handle: "h1", snippet: "first" },
        { record: "b", handle: "h2", snippet: "second" },
      ],
      search: SEAT,
    }),
    host,
  );
  expect(host.querySelectorAll("li").length).toBe(2);
});

test("the citing record is a link to its own document, and the seat travels with it", () => {
  const host = document.createElement("div");
  render(h(BacklinksFoot, { backlinks: [{ record: "source", handle: "h1", snippet: "x" }], search: SEAT }), host);
  const link = host.querySelector("a");
  // This asserted `/source/` before, which is the one thing `hrefFor`'s doc comment forbids: this
  // page throws at boot without `?as=`, so every backlink landed on "newsprint: missing ?as=
  // parameter". A link to a refusal is not a link.
  expect(link?.getAttribute("href")).toBe(`/source/${SEAT}`);
});

test("a name that is an absolute path does not become a link to another HOST", () => {
  // `candidatesFor`'s last-resort candidate is the absolute path, so a name can start with "/".
  // The obvious template makes `//Users/j/margin/` out of it -- a protocol-relative URL naming
  // `Users` as the host, i.e. a "Referenced by" row pointing off this machine.
  const host = document.createElement("div");
  render(h(BacklinksFoot, { backlinks: [{ record: "/Users/j/x/margin", handle: "h1", snippet: "x" }], search: SEAT }), host);
  const href = host.querySelector("a")?.getAttribute("href");
  expect(href?.startsWith("//")).toBe(false);
  expect(href).toBe(`/Users/j/x/margin/${SEAT}`);
});

test("a name with characters a URL must escape is escaped, per segment", () => {
  const host = document.createElement("div");
  render(h(BacklinksFoot, { backlinks: [{ record: "notes/a b&c", handle: "h1", snippet: "x" }], search: SEAT }), host);
  // Real slashes are path structure and survive; everything else is escaped.
  expect(host.querySelector("a")?.getAttribute("href")).toBe(`/notes/a%20b%26c/${SEAT}`);
});
