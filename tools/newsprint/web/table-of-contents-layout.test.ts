import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

test("a wide page promotes contents into the document's left gutter", () => {
  expect(css).toMatch(/@media \(min-width: 72rem\)[\s\S]*body:not\(\.is-margin-open\) #contents\s*\{[\s\S]*transform: translateX\(calc\(-100%/);
  expect(css).toMatch(/body:not\(\.is-margin-open\) \.contents-summary\s*\{ display: none; \}/);
  expect(css).toMatch(/\.contents-disclosure:not\(\[open\]\) > \.contents-list\s*\{[\s\S]*display: block;/);
});

test("compact contents remains the base layout when width or gutter space is unavailable", () => {
  const wideStart = css.indexOf("@media (min-width: 72rem)");
  const compactRules = css.slice(0, wideStart);
  expect(compactRules).toMatch(/#contents\s*\{[\s\S]*position: sticky;/);
  expect(compactRules).toMatch(/\.contents-summary\s*\{[\s\S]*display: flex;/);
  expect(compactRules).toMatch(/\.contents-list\s*\{[\s\S]*position: absolute;/);
});
