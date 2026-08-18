import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

test("the arrival cue is one animatable native text highlight", () => {
  expect(css).toMatch(
    /@property\s+--passage-highlight-alpha\s*\{[^}]*syntax:\s*"<number>";[^}]*inherits:\s*true;[^}]*initial-value:\s*0;/s,
  );
  expect(css).toMatch(
    /::highlight\(passage-arrival\)\s*\{[^}]*background-color:\s*rgb\(var\(--passage-rgb\) \/ calc\(var\(--passage-highlight-alpha\) \* var\(--passage-highlight-strength\)\)\);/s,
  );
  expect(css).not.toMatch(/\.passage-marker-(?:layer|line|svg|ribbon)\b/);
});

test("dark mode keeps the arrival cue inside the warm Newsprint palette at a quieter strength", () => {
  expect(css).toMatch(
    /:root\[data-color-scheme="dark"\]\s*\{[^}]*--passage-rgb:\s*213 160 107;[^}]*--passage-highlight-strength:\s*0\.3;/s,
  );
  expect(css).toMatch(
    /::highlight\(passage-arrival\)\s*\{[^}]*background-color:\s*rgb\(var\(--passage-rgb\) \/ calc\(var\(--passage-highlight-alpha\) \* var\(--passage-highlight-strength\)\)\);/s,
  );
});
