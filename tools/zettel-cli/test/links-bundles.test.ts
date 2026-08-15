import { test } from "node:test";
import assert from "node:assert/strict";
import { basename } from "node:path";

// The extracted candidatesFor drops node:path. This pins that the replacement for
// `basename(x, ".zettel")` is EXACTLY node's, including the edge nobody guesses right:
// basename(".zettel", ".zettel") === "" (node does NOT keep the dotfile).
const stripSuffix = (s: string): string =>
  s.endsWith(".zettel") ? s.slice(0, -".zettel".length) : s;

test("stripSuffix matches node's basename(x, '.zettel') on every shape the shelf can see", () => {
  for (const value of [
    ".zettel", "margin.zettel", "margin", "a.zettel.zettel", "",
    ".zettel.zettel", "x.ZETTEL", "zettel", "margin.zettel.md",
  ]) {
    assert.equal(stripSuffix(value), basename(value, ".zettel"), `mismatch for ${JSON.stringify(value)}`);
  }
});
