// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");
const html = readFileSync(resolve(process.cwd(), "tools/newsprint/web/index.html"), "utf8");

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
  const pane = document.createElement("aside");
  pane.id = "pane";
  document.head.append(style);
  document.body.append(masthead, pane);

  expect(zIndexOf(masthead)).toBeGreaterThan(zIndexOf(pane));
});

test("the shipped pane markup has no pointer-blocking scrim or modal role", () => {
  expect(html).not.toContain('id="pane-scrim"');
  expect(html).not.toContain('role="dialog"');
  expect(html).not.toContain("aria-modal");
});

test("the leftmost record-path tooltip opens inward from the viewport edge", () => {
  const style = document.createElement("style");
  style.textContent = css;
  const summary = document.createElement("div");
  summary.className = "record-summary";
  const root = document.createElement("span");
  root.className = "ui-tooltip-root is-visible";
  const tooltip = document.createElement("span");
  tooltip.className = "ui-tooltip";
  root.append(tooltip);
  summary.append(root);
  document.head.append(style);
  document.body.append(summary);

  expect(getComputedStyle(tooltip).left).toBe("0px");
  expect(getComputedStyle(tooltip).transform).toBe("translate(0, 0)");
});
