import { expect, test } from "vitest";
import { tokenizeCode } from "./code-highlighting.ts";

test("tokenizeCode classifies comments, strings, numbers, punctuation, and keywords", () => {
  const source = "const n = 42;\n// hello\nreturn `x`;";
  const tokens = tokenizeCode(source);
  const ranges = tokens.map((t) => [source.slice(t.from, t.to), t.className]);

  expect(ranges).toContainEqual(["const", "zcode-keyword"]);
  expect(ranges).toContainEqual(["42", "zcode-number"]);
  expect(ranges).toContainEqual(["// hello", "zcode-comment"]);
  expect(ranges).toContainEqual(["return", "zcode-keyword"]);
  expect(ranges).toContainEqual(["`x`", "zcode-string"]);
  expect(ranges).toContainEqual([";", "zcode-punctuation"]);
});

test("tokenizeCode treats comment and string bodies as opaque", () => {
  const source = "// const fake\n'if'";
  const tokens = tokenizeCode(source);
  const classes = tokens.map((t) => t.className);

  expect(classes.filter((c) => c === "zcode-keyword")).toHaveLength(0);
  expect(tokens.map((t) => source.slice(t.from, t.to))).toEqual(["// const fake", "'if'"]);
});
