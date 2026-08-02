import { test, expect } from "vitest";
import { matchInputRule } from "./input-rules.js";

// --- the vocabulary's four triggers -------------------------------------------------

test("'- ' at a paragraph start becomes a list item", () => {
  expect(matchInputRule("-", "paragraph", " ", false)).toEqual({ kind: "block", blockType: "list-item", consume: 1 });
});

test("'* ' and '+ ' are the same rule", () => {
  const dash = { kind: "block", blockType: "list-item", consume: 1 };
  expect(matchInputRule("*", "paragraph", " ", false)).toEqual(dash);
  expect(matchInputRule("+", "paragraph", " ", false)).toEqual(dash);
});

test("'1. ' becomes an ordered list item; any digits work, and consume covers them all", () => {
  expect(matchInputRule("1.", "paragraph", " ", false)).toEqual({ kind: "block", blockType: "ordered-list-item", consume: 2 });
  expect(matchInputRule("42.", "paragraph", " ", false)).toEqual({ kind: "block", blockType: "ordered-list-item", consume: 3 });
  expect(matchInputRule("0.", "paragraph", " ", false)).toEqual({ kind: "block", blockType: "ordered-list-item", consume: 2 });
});

test("the typed START NUMBER is not carried — G-3 renumbers on export anyway", () => {
  // `3. 7. 9.` exits as `1. 2. 3.` (spec G-3), so a rule that preserved the typed
  // number would be storing something no reader ever sees. The digits are consumed
  // and discarded; the ONLY thing the rule reports is "this is an ordered item".
  const three = matchInputRule("3.", "paragraph", " ", false);
  expect(three).toEqual(matchInputRule("7.", "paragraph", " ", false)); // indistinguishable
  expect(JSON.stringify(three)).not.toContain("3");
});

test("'1)' is NOT a trigger — period form only", () => {
  expect(matchInputRule("1)", "paragraph", " ", false)).toBeNull();
});

test("'> ' becomes a blockquote", () => {
  expect(matchInputRule(">", "paragraph", " ", false)).toEqual({ kind: "block", blockType: "blockquote", consume: 1 });
});

test("'# ', '## ', and '### ' become h1, h2, and h3", () => {
  expect(matchInputRule("#", "paragraph", " ", false)).toEqual({ kind: "block", blockType: "heading", consume: 1 });
  expect(matchInputRule("##", "paragraph", " ", false)).toEqual({ kind: "block", blockType: "heading-2", consume: 2 });
  expect(matchInputRule("###", "paragraph", " ", false)).toEqual({ kind: "block", blockType: "heading-3", consume: 3 });
});

test("'#### ' is not a trigger — h4 stays prose", () => {
  expect(matchInputRule("####", "paragraph", " ", false)).toBeNull();
});

test("a closing backtick followed by space converts the preceding span to inline code", () => {
  expect(matchInputRule("`console.log('')`", "paragraph", " ", false))
    .toEqual({ kind: "inline-code", open: 0, close: 16 });
  expect(matchInputRule("see `x`", "paragraph", " ", false))
    .toEqual({ kind: "inline-code", open: 4, close: 6 });
});

test("inline code shortcut ignores empty, escaped, double-fenced, and unclosed runs", () => {
  expect(matchInputRule("``", "paragraph", " ", false)).toBeNull();
  expect(matchInputRule("\\`x`", "paragraph", " ", false)).toBeNull();
  expect(matchInputRule("`x\\`", "paragraph", " ", false)).toBeNull();
  expect(matchInputRule("``x``", "paragraph", " ", false)).toBeNull();
  expect(matchInputRule("`x", "paragraph", " ", false)).toBeNull();
});

test("a fence fires on ENTER or space, and carries its lang", () => {
  expect(matchInputRule("```ts", "paragraph", " ", false)).toEqual({ kind: "code", lang: "ts", consume: 5 });
  expect(matchInputRule("```", "paragraph", " ", false)).toEqual({ kind: "code", lang: undefined, consume: 3 });
  expect(matchInputRule("```ts", "paragraph", "Enter", false)).toEqual({ kind: "code", lang: "ts", consume: 5 });
  expect(matchInputRule("```", "paragraph", "Enter", false)).toEqual({ kind: "code", lang: undefined, consume: 3 });
});

// --- agreement with the parser -------------------------------------------------------

test("the lang is extracted exactly as the PARSER extracts it, quirks included", () => {
  // Source of truth: packages/markdown/src/parse.ts:211 (`FENCE_RE = /^```(.*)$/`) and
  // :292 (`lang = fence[1].trim()`, empty => undefined). This rule must agree with it,
  // because the same document is written through one and read back through the other.
  // Pinned by literal expectation rather than by importing the parser: @zettel/editor does
  // not depend on @zettel/markdown, and adding that edge for a test is a coupling decision
  // this task was not given. The drift risk is real and is named in the task report.
  expect(matchInputRule("```  ts  ", "paragraph", "Enter", false)).toEqual({ kind: "code", lang: "ts", consume: 9 }); // trimmed
  expect(matchInputRule("```TS", "paragraph", "Enter", false)).toEqual({ kind: "code", lang: "TS", consume: 5 }); // case kept verbatim
  expect(matchInputRule("```   ", "paragraph", "Enter", false)).toEqual({ kind: "code", lang: undefined, consume: 6 }); // all-space => none
  // Four backticks: the parser reads the 4th as the first character of the lang, so the
  // rule does too. Agreeing on a quirk beats diverging on one.
  expect(matchInputRule("````", "paragraph", "Enter", false)).toEqual({ kind: "code", lang: "`", consume: 4 });
});

test("fewer than three backticks is not a fence", () => {
  expect(matchInputRule("``", "paragraph", "Enter", false)).toBeNull();
  expect(matchInputRule("`", "paragraph", "Enter", false)).toBeNull();
});

test("Enter on ordinary text is not a rule — only a fence fires on Enter", () => {
  expect(matchInputRule("some prose", "paragraph", "Enter", false)).toBeNull();
  expect(matchInputRule("-", "paragraph", "Enter", false)).toBeNull();
  expect(matchInputRule("", "paragraph", "Enter", false)).toBeNull();
});

test("a character that is neither ' ' nor Enter never fires a rule", () => {
  expect(matchInputRule("-", "paragraph", "x", false)).toBeNull();
  expect(matchInputRule("```ts", "paragraph", "x", false)).toBeNull();
});

// --- G-4: the three conditions -------------------------------------------------------

// Condition 1: block start only.
test("G-4: a rule does NOT fire mid-block", () => {
  expect(matchInputRule("some text -", "paragraph", " ", false)).toBeNull();
  expect(matchInputRule("a 1.", "paragraph", " ", false)).toBeNull();
  expect(matchInputRule("see ```ts", "paragraph", "Enter", false)).toBeNull();
});

// Condition 2: inert inside code — this is how a literal "- " is typed in code.
test("G-4: no rule fires inside a code block", () => {
  expect(matchInputRule("-", "code", " ", false)).toBeNull();
  expect(matchInputRule("1.", "code", " ", false)).toBeNull();
  expect(matchInputRule(">", "code", " ", false)).toBeNull();
  expect(matchInputRule("#", "code", " ", false)).toBeNull();
  expect(matchInputRule("##", "code", " ", false)).toBeNull();
  expect(matchInputRule("###", "code", " ", false)).toBeNull();
  expect(matchInputRule("`x`", "code", " ", false)).toBeNull();
  expect(matchInputRule("```", "code", "Enter", false)).toBeNull();
});

// Condition 3: inert mid-composition.
test("G-4: no rule fires while an IME composition is in flight", () => {
  expect(matchInputRule("-", "paragraph", " ", true)).toBeNull();
  expect(matchInputRule("```ts", "paragraph", "Enter", true)).toBeNull();
});
