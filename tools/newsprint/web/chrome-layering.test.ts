// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
});

const zIndexOf = (element: Element): number => Number(getComputedStyle(element).zIndex);

test("masthead flyouts paint above the open study pane", () => {
  const style = document.createElement("style");
  style.textContent = css;
  const masthead = document.createElement("header");
  masthead.id = "masthead";
  const scrim = document.createElement("div");
  scrim.id = "pane-scrim";
  const pane = document.createElement("aside");
  pane.id = "pane";
  document.head.append(style);
  document.body.append(masthead, scrim, pane);

  expect(zIndexOf(masthead)).toBeGreaterThan(zIndexOf(scrim));
  expect(zIndexOf(masthead)).toBeGreaterThan(zIndexOf(pane));
});
