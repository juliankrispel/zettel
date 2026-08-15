import { test } from "node:test";
import assert from "node:assert/strict";
import { basename } from "node:path";
import { candidatesFor } from "../src/shelf-names.ts";

// candidatesFor drops node:path, replacing `basename(x, ".zettel")` with an inline strip of the
// final path segment. This pins that replacement against the REAL shipped code rather than a
// hand-copied stand-in: candidatesFor(x)[0] is always exactly the stripped final segment (the
// `for (let from = segments.length - 1; ...)` loop starts at the last index, so its first
// pushed entry is that segment alone, joined with nothing else) -- so reading candidatesFor's
// own output is a legitimate way to observe what it did to the segment, and a wrong slice length
// in shelf-names.ts shows up here instead of only in a copy of the same mistake.
test("candidatesFor's final-segment strip matches node's basename(x, '.zettel') on every shape the shelf can see", () => {
  for (const value of [
    ".zettel", "margin.zettel", "margin", "a.zettel.zettel",
    ".zettel.zettel", "x.ZETTEL", "zettel", "margin.zettel.md",
  ]) {
    const [observed] = candidatesFor(value);
    assert.equal(observed, basename(value, ".zettel"), `mismatch for ${JSON.stringify(value)}`);
  }
});

// The empty path is the one shape candidatesFor cannot cleanly expose a stripped segment for:
// "".split("/") is [""], which the segment !== "" filter empties out entirely, so candidatesFor
// returns [] before it ever reaches the strip -- there is no candidatesFor(...)[0] to compare
// against basename("", ".zettel") (which node gives as ""). Asserting the two against each other
// would contort the test around a case the shipped function documents as "no candidates", not
// "stripped to empty string" -- so this is a smaller, separate, honest assertion instead.
test("candidatesFor(\"\") has no segments to strip, so it returns no candidates at all", () => {
  assert.deepEqual(candidatesFor(""), []);
});
