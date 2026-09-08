import { expect, test } from "vitest";
import { sentenceAround } from "./context.ts";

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
