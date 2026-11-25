import { expect, test } from "vitest";
import { parseInline, parseMarkdown, BLOCK_START_CONSTRUCTS } from "./parse.ts";

// ---- inline parser --------------------------------------------------------

test("parseInline: bold, italic, underline, strikethrough, bold-italic, link, and inline code", () => {
  expect(parseInline("**b**")).toEqual({ text: "b", spans: [{ type: "bold", from: 0, to: 1 }] });
  expect(parseInline("*i*")).toEqual({ text: "i", spans: [{ type: "italic", from: 0, to: 1 }] });
  expect(parseInline("***x***")).toEqual({
    text: "x",
    spans: [{ type: "bold", from: 0, to: 1 }, { type: "italic", from: 0, to: 1 }],
  });
  expect(parseInline("`c`")).toEqual({ text: "c", spans: [{ type: "code", from: 0, to: 1 }] });
  expect(parseInline("<u>u</u>")).toEqual({ text: "u", spans: [{ type: "underline", from: 0, to: 1 }] });
  expect(parseInline("~~s~~")).toEqual({ text: "s", spans: [{ type: "strikethrough", from: 0, to: 1 }] });
  expect(parseInline("[t](u)")).toEqual({ text: "t", spans: [{ type: "link", from: 0, to: 1, value: "u" }] });
});

test("parseInline: underline and strikethrough compose with other marks and escaped lookalikes stay literal", () => {
  expect(parseInline("<u>~~gone~~</u>")).toEqual({
    text: "gone",
    spans: [
      { type: "underline", from: 0, to: 4 },
      { type: "strikethrough", from: 0, to: 4 },
    ],
  });
  expect(parseInline("\\<u>plain\\</u> and \\~\\~plain\\~\\~")).toEqual({
    text: "<u>plain</u> and ~~plain~~",
    spans: [],
  });
  expect(parseInline("<u><u>x</u></u>")).toEqual({
    text: "x",
    spans: [
      { type: "underline", from: 0, to: 1 },
      { type: "underline", from: 0, to: 1 },
    ],
  });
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

test("parseMarkdown: GFM task-list markers become list item checked state, not literal text", () => {
  const [block] = parseMarkdown("- [ ] open\n- [x] done\n- [X] also done\n- [ ]");
  expect(block).toEqual({
    kind: "list",
    ordered: false,
    items: [
      { checked: false, inline: { text: "open", spans: [] }, children: [] },
      { checked: true, inline: { text: "done", spans: [] }, children: [] },
      { checked: true, inline: { text: "also done", spans: [] }, children: [] },
      { checked: false, inline: { text: "", spans: [] }, children: [] },
    ],
  });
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

// ---- FIX ROUND 2 (review amendment): BLOCK_START_CONSTRUCTS -----------------------------
//
// Julian's sentence, verbatim, is the rule this section exists to enforce: "a coverage
// self-assertion asserts the territory you thought of." Fix round 1's coverage self-assertion
// proved the generator emits spans and special characters; it never proved the generator emits
// text that would parse as a BLOCK-level construct at line start, and the review found a real
// corruption (a paragraph reading "```ts" silently becoming a code block) sitting in exactly
// that unswept territory. BLOCK_START_CONSTRUCTS (parse.ts) is the fix: the parser's own
// line-start dispatch table, exported as data, so the generator's sweep is DERIVED FROM THE
// GRAMMAR rather than hand-copied from it — the two cannot drift apart the way a hand-written
// list and the real regexes could.

test("BLOCK_START_CONSTRUCTS: every construct's own probe actually trips its test (sanity — the exported data is honest about what it claims)", () => {
  for (const c of BLOCK_START_CONSTRUCTS) {
    expect(c.test(c.probe), `${c.name}'s probe ${JSON.stringify(c.probe)} should trip its own test`).toBe(true);
  }
});

test("BLOCK_START_CONSTRUCTS: a plain safe line trips none of them (negative control)", () => {
  for (const c of BLOCK_START_CONSTRUCTS) {
    expect(c.test("just plain text"), `${c.name} should not fire on ordinary prose`).toBe(false);
  }
});

// The load-bearing proof, not just documentation: BLOCK_START_CONSTRUCTS actually DRIVES the
// paragraph-gathering stop condition in parseMarkdown (fix round 2 replaced that loop's own
// hand-written copy of the four regex checks with `startsNewBlock`, which walks this array). If
// a future construct were added to the top dispatch without a matching entry here, a paragraph
// immediately followed by that construct's line would silently SWALLOW it instead of stopping —
// this test proves the CURRENT table does terminate a preceding paragraph for every construct it
// claims to recognize, which is exactly the property that would break first.
test("BLOCK_START_CONSTRUCTS: every construct terminates a preceding paragraph instead of being swallowed into it", () => {
  for (const c of BLOCK_START_CONSTRUCTS) {
    const blocks = parseMarkdown(`plain paragraph text\n${c.probe}`);
    expect(blocks.length, `${c.name}: "plain paragraph text" + ${JSON.stringify(c.probe)} should be TWO blocks, not one merged paragraph`).toBe(2);
    expect(blocks[0]!.kind, `${c.name} should not have been swallowed into the paragraph`).toBe("paragraph");
    expect(blocks[1]!.kind, `${c.name}'s probe should have started its own, different-kind block`).not.toBe("paragraph");
  }
});
