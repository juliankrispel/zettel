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

/** The declaration body of the FIRST rule whose selector matches `selector` exactly. */
const ruleBody = (source: string, selector: string): string => {
  const at = source.indexOf(`${selector} {`);
  expect(at, `${selector} exists`).toBeGreaterThan(-1);
  const open = source.indexOf("{", at);
  const close = source.indexOf("}", open);
  return source.slice(open + 1, close);
};

// GATE 5. These are the retired avatar's geometry claims, asserted against the AMBER STATE --
// which is now the only state there is. Both are real bug fixes, not decoration: the blockquote
// offset is where a pill sits beside an indented block, and the sub-760px fallback is where the
// mark goes when the lane collapses. Rewriting an assertion is fine; letting it go vacuous
// because its subject changed shape is the counted-red lesson in reverse -- so each one below
// names `[data-lane-lit]` explicitly rather than matching whatever `::after` rule exists.
test("GATE 5 -- a blockquote's lane mark clears the indent, in both the pill and the amber rule", () => {
  expect(css).toMatch(
    /#editor blockquote\[data-lane-mark\]::before\s*\{[^}]*right:\s*calc\(100% \+ var\(--zattrib-gap\) \+ 0\.65rem\);/s,
  );
  expect(css).toMatch(
    /#editor blockquote\[data-lane-mark\]\[data-lane-lit\]::after\s*\{[^}]*right:\s*calc\(100% \+ var\(--zattrib-gap\) \+ 0\.65rem\);/s,
  );
});

test("GATE 5 -- below 760px the lane collapses and the mark moves above the block", () => {
  expect(narrow()).toMatch(/#editor \[data-lane-mark\]::before\s*\{[^}]*left:\s*0;/s);
  expect(narrow()).toMatch(/#editor \[data-lane-mark\]\[data-lane-lit\]::after\s*\{[^}]*left:\s*0;/s);
});

// The narrow band is the ONE place the rule may carry a height, and it MUST carry one. The wide
// rule spans its block by `top: 0; bottom: 0`; up here `top` is negative, so that inherited
// bottom edge would run the box down through the prose. A pinned height resolves the
// over-constraint in the height's favour and is therefore what holds the mark above the block --
// and what keeps it from collapsing to nothing. Its rendered half is in changes-pane.e2e.ts,
// which measures both ends of that: visible, and not reaching into the block.
test("GATE 5 -- above the block, the rule pins its own height instead of spanning", () => {
  const band = ruleBody(narrow(), "#editor [data-lane-mark][data-lane-lit]::after");
  expect(band).toMatch(/height:\s*2px;/);
  expect(band).toMatch(/top:\s*-0\.55em;/);
});

// GATE 2, in the sheet. The rendered form of this gate is the e2e height measurement
// (changes-pane.e2e.ts); this is the cheaper half, and it is what a reviewer reinstating a dash
// would trip first. The wide rule spans its block by TOP AND BOTTOM, never by a height.
test("GATE 2 -- the gutter rule spans its block by top and bottom, and pins no height", () => {
  const rule = ruleBody(css, "#editor [data-lane-mark][data-lane-lit]::after");
  expect(rule).toMatch(/top:\s*0;/);
  expect(rule).toMatch(/bottom:\s*0;/);
  expect(rule, "a fixed height here is the dash coming back").not.toMatch(/height:/);
  // Vertical, not horizontal: a hairline WIDE enough to read as a dash is the shape the
  // amendment retired, because in a document full of lists it is confusable with a bullet.
  expect(rule).toMatch(/width:\s*2px;/);
});

// THE RESTING STATE IS RETIRED, not restyled. An unconditional `[data-lane-mark]::after` would
// paint a mark beside every block that has a recorded hand -- which is every block -- regardless
// of what `applyBlockCaptions` decides to emit. `.zattrib-hover::after` is exempt: it only sets
// `opacity` on a rule that must already exist to be hidden.
test("no unconditional ::after paints the lane: the resting hairline is gone from the sheet", () => {
  const painters = [...css.matchAll(/^\s*(#editor [^{\n]*::after)\s*\{/gm)].map((m) => m[1]!.trim());
  expect(painters.length, "the sheet still has lane ::after rules to check").toBeGreaterThan(0);
  for (const selector of painters) {
    if (selector.includes(".zattrib-hover")) continue;
    expect(selector, `${selector} paints the lane without asking whether the block changed`)
      .toContain("[data-lane-lit]");
  }
});
