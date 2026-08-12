import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

test("the arrival swish uses Newsprint's bright warm highlighter pigment", () => {
  expect(css).toMatch(
    /\.passage-marker-ribbon\s*\{[^}]*fill:\s*rgb\(var\(--passage-rgb\) \/ 0\.58\);/s,
  );
});
