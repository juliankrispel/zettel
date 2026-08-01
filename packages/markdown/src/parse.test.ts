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
