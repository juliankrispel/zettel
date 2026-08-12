import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

const rule = (selector: string): string => {
  const start = css.indexOf(selector);
  expect(start, `missing ${selector}`).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("}", start) + 1);
};

test("the image viewer is themed as Newsprint paper rather than a permanent darkroom", () => {
  const dialog = rule(".image-zoom-dialog {");
  const header = rule(".image-zoom-header {");
  const title = rule(".image-zoom-title {");
  const controls = rule(".image-zoom-control, .image-zoom-reset {");
  const caption = rule(".image-zoom-caption {");

  expect(dialog).toMatch(/background:\s*var\(--paper\)/);
  expect(dialog).toMatch(/color:\s*var\(--ink\)/);
  expect(dialog).not.toMatch(/darkroom|paper-soft/);
  expect(header).toMatch(/background:\s*rgb\(var\(--paper-chrome-rgb\)/);
  expect(title).toMatch(/color:\s*var\(--ink-soft\)/);
  expect(controls).toMatch(/color:\s*var\(--accent\)/);
  expect(caption).toMatch(/color:\s*var\(--ink-caption\)/);
});

test("figure media selects by default and advertises a separate viewer door", () => {
  expect(rule("#editor .fig-media {")).toMatch(/cursor:\s*default/);
  expect(css).not.toMatch(/\.fig-media img\[data-image-zoom="available"\][^{]*\{[^}]*cursor:\s*zoom-in/s);
  expect(rule("#editor .image-zoom-door {")).toMatch(/position:\s*absolute/);
  expect(css).toMatch(/#editor figure:(?:hover|focus)[^{]*\.image-zoom-door/);
});
