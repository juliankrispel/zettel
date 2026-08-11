import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "@zettel/markdown";
import { splitBeats } from "../src/beats.ts";

test("markdown with no separator is one beat, unchanged", () => {
  const markdown = "Short answer: they don't.\n\nLWW resolves it, last write wins.";
  assert.deepEqual(splitBeats(markdown), [markdown]);
});

test("separators mint one beat per turn", () => {
  assert.deepEqual(
    splitBeats("Short answer: they don't.\n\n---\n\nThat's fine for bold.\n\n---\n\n@julian — right?"),
    ["Short answer: they don't.", "That's fine for bold.", "@julian — right?"],
  );
});

// THE GUARD. A `---` inside a fence is content; splitting there files two broken beats, and the
// parser agrees it is content — which is the whole reason the fence test is borrowed from it
// rather than re-spelled here.
test("a separator inside a fenced code block is content, not a separator", () => {
  const markdown = "before\n\n```js\ncode\n---\nmore code\n```\n\nafter";
  assert.deepEqual(splitBeats(markdown), [markdown]);
  assert.deepEqual(
    parse(markdown).map((b) => b.kind),
    ["paragraph", "code", "paragraph"],
    "the parser must agree the fence swallowed the line, or the borrowed guard has drifted",
  );
});

test("a fence is still one beat when separators surround it", () => {
  assert.deepEqual(
    splitBeats("look:\n\n---\n\n```\n---\n```\n\n---\n\ndone"),
    ["look:", "```\n---\n```", "done"],
  );
});

// No blockquote guard exists, and none is needed: every line inside a blockquote carries `>`,
// so it can never equal `---`. This test is what keeps that reasoning honest.
test("a separator inside a blockquote never matches", () => {
  const markdown = "> a\n> ---\n> b";
  assert.deepEqual(splitBeats(markdown), [markdown]);
  assert.deepEqual(parse(markdown).map((b) => b.kind), ["blockquote"]);
});

test("empty beats are dropped rather than written as blank replies", () => {
  assert.deepEqual(splitBeats("---\n\nfirst\n\n---\n---\n\nsecond\n\n---"), ["first", "second"]);
});

test("markdown that is nothing but separators yields no beats", () => {
  assert.deepEqual(splitBeats("---\n\n---\n"), []);
});

test("trailing whitespace is forgiven; leading whitespace is not a separator", () => {
  assert.deepEqual(splitBeats("a\n\n---  \n\nb"), ["a", "b"]);
  assert.deepEqual(splitBeats("a\n\n  ---\n\nb"), ["a\n\n  ---\n\nb"]);
});

test("longer hyphen runs are not separators", () => {
  const markdown = "a\n\n----\n\nb";
  assert.deepEqual(splitBeats(markdown), [markdown]);
});
