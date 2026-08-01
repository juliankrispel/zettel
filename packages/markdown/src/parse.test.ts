import { expect, test } from "vitest";
import { parseInline, parseMarkdown } from "./parse.ts";

// ---- inline parser --------------------------------------------------------

test("parseInline: bold, italic, bold-italic, link, and inline code", () => {
  expect(parseInline("**b**")).toEqual({ text: "b", spans: [{ type: "bold", from: 0, to: 1 }] });
  expect(parseInline("*i*")).toEqual({ text: "i", spans: [{ type: "italic", from: 0, to: 1 }] });
  expect(parseInline("***x***")).toEqual({
    text: "x",
    spans: [{ type: "bold", from: 0, to: 1 }, { type: "italic", from: 0, to: 1 }],
  });
  expect(parseInline("`c`")).toEqual({ text: "c", spans: [{ type: "code", from: 0, to: 1 }] });
  expect(parseInline("[t](u)")).toEqual({ text: "t", spans: [{ type: "link", from: 0, to: 1, value: "u" }] });
});

test("parseInline: intra-word underscores are NOT emphasis (identifier safety)", () => {
  expect(parseInline("a_b_c")).toEqual({ text: "a_b_c", spans: [] });
});

test("parseInline: an unterminated delimiter is treated as a literal", () => {
  expect(parseInline("a * b")).toEqual({ text: "a * b", spans: [] });
  expect(parseInline("`unclosed")).toEqual({ text: "`unclosed", spans: [] });
});

test("parseMarkdown: a fenced code block is captured verbatim with its language", () => {
  const [block] = parseMarkdown("```js\nlet a = 1;\nlet b = 2;\n```");
  expect(block).toEqual({ kind: "code", lang: "js", text: "let a = 1;\nlet b = 2;" });
});

// FIX ROUND 1, Important 6: canonical span order. "**_a_**" is a REAL nesting (bold, parsed
// first, recursively parses "_a_" and finds italic inside) — the outer span must come first in
// the array so serialize's opens-loop (array order) emits it as the outer delimiter. Before this
// fix, the recursive construction pushed the shifted INNER span before the outer one, giving
// [italic, bold] here — the opposite of "***x***"'s [bold, italic] above for what is, once
// rendered, the identical nesting (bold-wraps-italic-wraps-"a").
test("parseInline: canonical span order — a REAL nested pair (bold wrapping italic) puts the OUTER span first, same as the simultaneous triple-star form above", () => {
  expect(parseInline("**_a_**")).toEqual({
    text: "a",
    spans: [{ type: "bold", from: 0, to: 1 }, { type: "italic", from: 0, to: 1 }],
  });
});

// The link/emphasis nesting direction is preserved both ways — this is the case a fixed
// type-priority tie-break could never get right for BOTH directions at once (Important 6): the
// array order must reflect which delimiter was actually outer in the SOURCE, not a global rule
// like "link always before bold".
test("parseInline: canonical span order — bold-wraps-link and link-wraps-bold are DISTINGUISHABLE, not forced to one fixed order", () => {
  expect(parseInline("**[t](u)**")).toEqual({
    text: "t",
    spans: [{ type: "bold", from: 0, to: 1 }, { type: "link", from: 0, to: 1, value: "u" }],
  });
  expect(parseInline("[**t**](u)")).toEqual({
    text: "t",
    spans: [{ type: "link", from: 0, to: 1, value: "u" }, { type: "bold", from: 0, to: 1 }],
  });
});
