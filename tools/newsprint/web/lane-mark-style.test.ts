import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

// The @media (max-width: 759px) body -- the band where the lane has collapsed. Sliced out so a
// rule matching somewhere ELSE in the sheet cannot satisfy a narrow-viewport assertion.
const narrow = (): string => {
  const at = css.indexOf("@media (max-width: 759px)");
  expect(at, "the narrow-viewport band exists").toBeGreaterThan(-1);
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open, i);
  }
  throw new Error("unbalanced @media block");
};

// GATE 7. These are the retired avatar's geometry claims, asserted against the MERGED mark. Both
// are real bug fixes, not decoration: the blockquote offset is where a pill sits beside an
// indented block, and the sub-760px fallback is where the mark goes when the lane collapses.
// Rewriting an assertion is fine; letting it go vacuous because its subject was renamed is the
// counted-red lesson in reverse.
test("a blockquote's lane mark clears the indent, in both the pill and the rule", () => {
  expect(css).toMatch(
    /#editor blockquote\[data-lane-mark\]::before\s*\{[^}]*right:\s*calc\(100% \+ var\(--zattrib-gap\) \+ 0\.65rem\);/s,
  );
  expect(css).toMatch(
    /#editor blockquote\[data-lane-mark\]::after\s*\{[^}]*right:\s*calc\(100% \+ var\(--zattrib-gap\) \+ 0\.65rem\);/s,
  );
});

test("below 760px the lane collapses and the mark moves above the block", () => {
  expect(narrow()).toMatch(/#editor \[data-lane-mark\]::before\s*\{[^}]*left:\s*0;/s);
  expect(narrow()).toMatch(/#editor \[data-lane-mark\]::after\s*\{[^}]*left:\s*0;/s);
});

// The lit state needs the narrow-viewport answer as much as the pill does. That is exactly why
// the geometry had to travel with the merge rather than lapse: today's tick has no such answer.
test("the lit state has its own narrow-viewport placement, not only the resting one", () => {
  expect(narrow()).toMatch(/#editor \[data-lane-mark\]\[data-lane-lit\]::after\s*\{[^}]*left:\s*0;/s);
});
