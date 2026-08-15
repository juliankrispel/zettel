// @vitest-environment jsdom
// tools/newsprint/web/backlinks-view.test.ts
//
// A `.test.ts` file is not parsed for JSX (that is what the `.tsx` extension is for), so this
// builds elements with `h()` directly rather than JSX literals — the same pattern
// comments-root.test.ts already uses to exercise a `.tsx` view module from a `.ts` test.
import { expect, test } from "vitest";
import { h, render } from "preact";
import { BacklinksFoot } from "./backlinks-view.tsx";

test("the foot lists citing records with their sentences", () => {
  const host = document.createElement("div");
  render(h(BacklinksFoot, { backlinks: [{ record: "source", handle: "h1", snippet: "points at [[target]] here" }] }), host);
  expect(host.textContent).toContain("Referenced by");
  expect(host.textContent).toContain("source");
  expect(host.textContent).toContain("points at [[target]] here");
});

test("no backlinks renders nothing at all — not an empty heading", () => {
  const host = document.createElement("div");
  render(h(BacklinksFoot, { backlinks: [] }), host);
  expect(host.textContent).toBe("");
});

test("THE THREE-PANE LAW: the foot is document furniture, not a pane root", () => {
  const host = document.createElement("div");
  render(h(BacklinksFoot, { backlinks: [{ record: "source", handle: "h1", snippet: "x" }] }), host);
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
    }),
    host,
  );
  expect(host.querySelectorAll("li").length).toBe(2);
});

test("the citing record is a link to its own document", () => {
  const host = document.createElement("div");
  render(h(BacklinksFoot, { backlinks: [{ record: "source", handle: "h1", snippet: "x" }] }), host);
  const link = host.querySelector("a");
  expect(link?.getAttribute("href")).toBe("/source/");
});
