// THE DURATION RULE, WHERE CHROMIUM IS NOT REQUIRED TO READ IT.
//
// This lived in `motion.test.ts`, which launches a real browser twice because everything else §11
// rules is a fact about time. This one is not: it is a fact about the stylesheet's text, and it
// asserts that no rule in `zoom.css` spends a duration it did not get from a token. Keeping it
// next to the browser gates cost it their fate — on a machine or in a sandbox where Chromium
// cannot launch, the whole file fails at setup and this rule goes unchecked along with them,
// silently, exactly when nobody is watching.
//
// It is NOT the "reads back its own CSS variable" shape that `motion.test.ts` warns about. That
// warning is about proving a MOTION with a stylesheet; this proves a DISCIPLINE about where
// durations may come from, and the stylesheet is its whole subject. The end-state and
// reduced-motion gates stay in the browser file, where they belong.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const zoomCss = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/zoom.css"), "utf8");

test("nothing in zoom.css spends time it did not get from a token", () => {
  const code = zoomCss.replace(/\/\*[\s\S]*?\*\//g, "");
  const literals = [...code.matchAll(/(?:^|[\s,(])(\d+(?:\.\d+)?m?s)\b/g)].map((m) => m[1]);
  expect(literals, "durations come from --travel, --settle and --tint, or not at all").toEqual([]);

  for (const property of ["transition", "animation"]) {
    for (const [, value] of code.matchAll(new RegExp(`\\b${property}:\\s*([^;]+);`, "g"))) {
      // `none` is the one value that passes without a token, and it is not a loophole: it spends
      // no time at all, which is what this gate is really about. The aperture needs it -- while the
      // window is up, the mark's ground must NOT run its own --tint transition, or it fights the
      // aperture's fade of the same property and the ground lands somewhere neither chose.
      if (value?.trim() === "none") continue;
      expect(value, `every ${property} must name a duration token`)
        .toMatch(/var\(--(travel|settle|tint)\)/);
    }
  }
});
