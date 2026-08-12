import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");
const html = readFileSync(resolve(process.cwd(), "tools/newsprint/web/index.html"), "utf8");

test("the complete Newsprint surface reads from a light and dark semantic palette", () => {
  expect(css).toMatch(/:root\s*\{[^}]*color-scheme:\s*light;[^}]*--paper-rgb:\s*239 235 224;[^}]*--ink-rgb:\s*26 23 18;/s);
  expect(css).toMatch(/:root\[data-color-scheme="dark"\]\s*\{[^}]*color-scheme:\s*dark;[^}]*--paper-rgb:\s*24 22 19;[^}]*--ink-rgb:\s*238 232 220;/s);
  expect(css).toMatch(/body\s*\{[^}]*background:\s*var\(--paper\);[^}]*color:\s*var\(--ink\);/s);
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  expect(css).not.toMatch(/rgba?\(\s*\d/);
});

test("the saved preference is resolved before the stylesheet and controlled from the masthead", () => {
  const preflight = html.indexOf('localStorage.getItem("newsprint:theme")');
  const stylesheet = html.indexOf('<link rel="stylesheet"');
  expect(preflight).toBeGreaterThan(-1);
  expect(preflight).toBeLessThan(stylesheet);
  expect(html).toMatch(/id="theme-toggle"[^>]*data-theme-toggle[^>]*>[^<]*<span[^>]*data-theme-glyph/s);
});
