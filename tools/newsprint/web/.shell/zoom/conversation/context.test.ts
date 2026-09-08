import { expect, test } from "vitest";
import { crumbLabelOf, sentenceAround } from "./context.ts";

test("a passage mid-sentence gets the rest of its sentence on both sides", () => {
  const full = "Glucose production by the liver is strongly inhibited in the blood. Insulin does that.";
  const from = full.indexOf("strongly inhibited");
  const to = from + "strongly inhibited".length;
  const context = sentenceAround(full, from, to);
  expect(context.passage).toBe("strongly inhibited");
  expect(context.before).toBe("Glucose production by the liver is ");
  expect(context.after).toBe(" in the blood.");
});

test("a passage at the very start of the text has no before", () => {
  const full = "Strongly inhibited glucose production happens in the liver.";
  const from = 0;
  const to = "Strongly inhibited".length;
  const context = sentenceAround(full, from, to);
  expect(context.before).toBe("");
  expect(context.after).toBe(" glucose production happens in the liver.");
});

test("a passage at the very end of the text has no after", () => {
  const full = "Glucose production in the liver is strongly inhibited";
  const to = full.length;
  const from = full.indexOf("strongly inhibited");
  const context = sentenceAround(full, from, to);
  expect(context.after).toBe("");
  expect(context.before).toBe("Glucose production in the liver is ");
});

test("a passage with no terminator anywhere runs to both ends of the text", () => {
  const full = "glucose production in the liver is strongly inhibited in the blood always";
  const from = full.indexOf("strongly inhibited");
  const to = from + "strongly inhibited".length;
  const context = sentenceAround(full, from, to);
  expect(context.before).toBe(full.slice(0, from));
  expect(context.after).toBe(full.slice(to));
});

test("the cap bites: an unpunctuated run longer than 200 chars is truncated to the 200 nearest the passage", () => {
  const filler = "x".repeat(300);
  const full = `${filler}strongly inhibited${filler}`;
  const from = full.indexOf("strongly inhibited");
  const to = from + "strongly inhibited".length;
  const context = sentenceAround(full, from, to);
  expect(context.before).toHaveLength(200);
  expect(context.before).toBe("x".repeat(200));
  expect(context.after).toHaveLength(200);
  expect(context.after).toBe("x".repeat(200));
});

// "Before" starts JUST AFTER the previous sentence's own terminator (not including it), and
// "after" runs to and INCLUDES this sentence's own terminator (not past it into the next
// sentence) -- the two halves of "the unit is the sentence", pinned precisely at the boundary.
test("before excludes the previous sentence's terminator; after stops at this sentence's own", () => {
  const full = "Short before. strongly inhibited. Short after.";
  const from = full.indexOf("strongly inhibited");
  const to = from + "strongly inhibited".length;
  const context = sentenceAround(full, from, to);
  expect(context.before).toBe(" ");
  expect(context.after).toBe(".");
});

// The crumb's own segment must be a NAME, not a whole paragraph. Threads anchored to a whole
// block (what `zettel comment <block-handle>` produces) carry the whole sentence as their
// passage -- measured live at 253 characters in a crumb's textContent. `crumbLabelOf` caps what
// the crumb is given, independent of the CSS ellipsis that only guards layout.

test("a label already within the cap passes through byte-identical", () => {
  const label = "strongly inhibited";
  expect(crumbLabelOf(label)).toBe(label);
  // Exactly at the cap: still untouched, no ellipsis.
  const exact = "x".repeat(60);
  expect(crumbLabelOf(exact)).toBe(exact);
});

test("a long label is cut at a word boundary, with an ellipsis appended", () => {
  const label = "Glucose production by the liver is strongly inhibited in the blood during periods of fasting.";
  const capped = crumbLabelOf(label);
  expect(capped.length).toBeLessThanOrEqual(61); // 60 chars of text + the ellipsis
  expect(capped.endsWith("…")).toBe(true);
  // No word split: strip the ellipsis and the remainder must be a PREFIX of the original label,
  // ending exactly at a space boundary (not mid-word).
  const withoutEllipsis = capped.slice(0, -1);
  expect(label.startsWith(withoutEllipsis)).toBe(true);
  expect(label[withoutEllipsis.length]).toBe(" ");
});

test("a label that is one enormous unbroken word is hard-cut at the cap, with an ellipsis", () => {
  const label = "x".repeat(300);
  const capped = crumbLabelOf(label);
  expect(capped).toBe(`${"x".repeat(60)}…`);
});

test("the cap is configurable, for gating without a 60-character fixture", () => {
  expect(crumbLabelOf("hello world", 5)).toBe("hello…");
  expect(crumbLabelOf("hello", 5)).toBe("hello");
});
