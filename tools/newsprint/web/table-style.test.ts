import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

test("merged source documents read as one continuous cell rather than nested mini-cells", () => {
  const adjacentSlots = /#editor table\[data-z-island\] \.z-table-merged-slot \+ \.z-table-merged-slot\s*\{([^}]*)\}/s.exec(css)?.[1] ?? "";

  expect(css).toMatch(/#editor table\[data-z-island\] \.z-table-merged-slot\s*\{/);
  expect(adjacentSlots).not.toMatch(/border(?:-top)?:/);
  expect(adjacentSlots).not.toMatch(/padding(?:-top)?:/);
  expect(adjacentSlots).not.toMatch(/margin(?:-top)?:/);
});

test("selected-cell mode hides the dormant editing caret", () => {
  expect(css).toMatch(/td\.is-cell-selected[^}]*caret-color:\s*transparent/s);
});
