import { test, expect } from "vitest";
import { serialize } from "./serialize.ts";
import { parseMarkdown as parse } from "./parse.ts";

test("headings, paragraphs and bullets get their canonical spellings", () => {
  expect(serialize(parse("# Title\n\ntext\n\n- one\n- two\n"))).toBe(
    "# Title\n\ntext\n\n- one\n- two\n",
  );
});

// G-3: renumbering is a READING. Source numbering is not carried.
test("G-3: ordered lists renumber from source 3. 7. 9. to 1. 2. 3.", () => {
  expect(serialize(parse("3. a\n7. b\n9. c\n"))).toBe("1. a\n2. b\n3. c\n");
});

test("nested bullets indent by two spaces", () => {
  expect(serialize(parse("- one\n  - deep\n- two\n"))).toBe("- one\n  - deep\n- two\n");
});

test("a fenced block keeps its lang and its interior newlines", () => {
  expect(serialize(parse("```ts\nconst x = 1\nreturn x\n```\n"))).toBe(
    "```ts\nconst x = 1\nreturn x\n```\n",
  );
});

// G-1's serializer half: a code span's interior is LITERAL.
test("G-1: a code span containing **bold** keeps the asterisks as text", () => {
  const blocks = parse("a `**bold**` b\n");
  expect(serialize(blocks)).toBe("a `**bold**` b\n");
  const span = blocks[0]!.kind === "paragraph" ? blocks[0]!.inline.spans[0]! : undefined;
  expect(span?.type).toBe("code");
});

test("a code span containing a backtick is fenced with two", () => {
  expect(serialize(parse("a ``x ` y`` b\n"))).toBe("a ``x ` y`` b\n");
});

test("blockquote and links", () => {
  expect(serialize(parse("> quoted\n"))).toBe("> quoted\n");
  expect(serialize(parse("see [docs](https://x.dev)\n"))).toBe("see [docs](https://x.dev)\n");
});

test("underline and strikethrough use canonical, round-trippable inline spellings", () => {
  const blocks: import("./blocks.ts").Block[] = [{
    kind: "paragraph",
    inline: {
      text: "under struck",
      spans: [
        { type: "underline", from: 0, to: 5 },
        { type: "strikethrough", from: 6, to: 12 },
      ],
    },
  }];
  expect(serialize(blocks)).toBe("<u>under</u> ~~struck~~\n");
  expect(parse(serialize(blocks))).toEqual(blocks);
});

test("literal underline tags and strike delimiters stay literal on export", () => {
  const blocks: import("./blocks.ts").Block[] = [{
    kind: "paragraph",
    inline: { text: "<u>plain</u> ~~plain~~", spans: [] },
  }];
  expect(parse(serialize(blocks))).toEqual(blocks);
});

test("serialize REFUSES a block type outside the vocabulary rather than emitting something lossy", () => {
  // @ts-expect-error deliberately constructing an out-of-vocabulary block
  expect(() => serialize([{ kind: "widget", rows: [] }])).toThrow(/unsupported block/i);
});

// ---- round-trip findings (G-2) -------------------------------------------
//
// These document REAL asymmetries the round-trip property found, resolved by deciding what
// "the vocabulary" actually covers (spec § 6) rather than by chasing the parser into becoming
// something it isn't. Each is asserted here on purpose, as CURRENT, ACCEPTED behavior — not
// silently narrowed out of round-trip.test.ts's generator without a trace.

test("FINDING: a fenced code block's text is verbatim, whitespace included at any position", () => {
  // Unlike block-level inline text (below), a fenced block's body lines are joined without
  // trimming, so leading/trailing/whitespace-only bodies round-trip exactly.
  expect(serialize(parse("```ts\n x \n```\n"))).toBe("```ts\n x \n```\n");
  expect(serialize(parse("```\n \n```\n"))).toBe("```\n \n```\n");
});

test("FINDING: block-level inline text (heading/paragraph/blockquote) has its leading/trailing whitespace trimmed on reparse", () => {
  // parse() trims each line for these three kinds (paragraph gathering, HEADING_RE's \s*
  // anchors, blockquote's trailing .trim()). This is standard for line-oriented markdown —
  // the same fact-class as G-3's renumbering, not a defect — so round-trip.test.ts's arbInline
  // generator is constrained to text that starts and ends on a non-space character.
  const leading: import("./blocks.ts").Block[] = [{ kind: "paragraph", inline: { text: " one", spans: [] } }];
  expect(parse(serialize(leading))).toEqual([{ kind: "paragraph", inline: { text: "one", spans: [] } }]);
  const trailing: import("./blocks.ts").Block[] = [{ kind: "heading", level: 1, inline: { text: "one ", spans: [] } }];
  expect(parse(serialize(trailing))).toEqual([{ kind: "heading", level: 1, inline: { text: "one", spans: [] } }]);
});

test("FINDING: whitespace-only block-level inline text disappears entirely — parse() reads an all-whitespace line as blank", () => {
  const blocks: import("./blocks.ts").Block[] = [{ kind: "paragraph", inline: { text: " ", spans: [] } }];
  expect(serialize(blocks)).toBe(" \n");
  expect(parse(serialize(blocks))).toEqual([]); // the block is gone, not just its text
});

test("FINDING: a list item's LEADING whitespace is swallowed by the marker/content separator (same fact, list shape)", () => {
  const blocks: import("./blocks.ts").Block[] = [
    { kind: "list", ordered: false, items: [{ inline: { text: " one", spans: [] }, children: [] }] },
  ];
  expect(parse(serialize(blocks))).toEqual([
    { kind: "list", ordered: false, items: [{ inline: { text: "one", spans: [] }, children: [] }] },
  ]);
});

test("VERIFIED SAFE: a heading whose text itself starts with '#' round-trips, because the mandatory space after the marker disambiguates it", () => {
  const blocks: import("./blocks.ts").Block[] = [{ kind: "heading", level: 1, inline: { text: "#foo", spans: [] } }];
  expect(serialize(blocks)).toBe("# #foo\n");
  expect(parse(serialize(blocks))).toEqual(blocks);
});

test("FINDING: two adjacent marks of the IDENTICAL type, touching with no text between them, are read back as ONE merged mark", () => {
  // "**a****b**" is indistinguishable, by any simple (or CommonMark) reader, from a single
  // bold span that happens to contain a literal "**" in its middle — the parser has no way to
  // see the writer's original two-span intent, because the rendered/semantic result of two
  // touching same-type spans and one merged span is identical. This is the mark-level
  // counterpart of G-3's renumbering: real information the writer had, that markdown's own
  // grammar cannot carry. Out of scope to "fix" here — Task 1's parser is deliberately a
  // CommonMark SUBSET, and full delimiter-run resolution is a different-sized project.
  const touching: import("./blocks.ts").Block[] = [
    {
      kind: "paragraph",
      inline: { text: "ab", spans: [{ type: "bold", from: 0, to: 1 }, { type: "bold", from: 1, to: 2 }] },
    },
  ];
  const md = serialize(touching);
  expect(md).toBe("**a****b**\n");
  expect(parse(md)).not.toEqual(touching); // documented loss, not a silent one
});

// ---- FIX ROUND 1 (review) --------------------------------------------------

// Critical 1: a span that opens or closes at EXACTLY the offset where a code span starts was
// silently dropped. inlineText's per-offset loop `continue`d into the code-fence branch before
// ever running the closes/opens loops for that same offset `i` — so a bold/link boundary sharing
// a code span's `from` never got emitted at all.
test("FIX ROUND 1, Critical 1: bold wrapping an ENTIRE code span keeps its opening delimiter", () => {
  const boldWrapsCode: import("./blocks.ts").Block[] = [
    { kind: "paragraph", inline: { text: "x", spans: [{ type: "bold", from: 0, to: 1 }, { type: "code", from: 0, to: 1 }] } },
  ];
  expect(serialize(boldWrapsCode)).toBe("**`x`**\n");
});

test("FIX ROUND 1, Critical 1: a link wrapping an ENTIRE code span keeps its opening bracket", () => {
  const linkWrapsCode: import("./blocks.ts").Block[] = [
    { kind: "paragraph", inline: { text: "a", spans: [{ type: "link", from: 0, to: 1, value: "u" }, { type: "code", from: 0, to: 1 }] } },
  ];
  expect(serialize(linkWrapsCode)).toBe("[`a`](u)\n");
});

// Important 4: codeFence pads a code span's body with a single space whenever the body starts
// or ends with a backtick (so the fence's own delimiter doesn't collide with the content) — but
// CommonMark's reader-side counterpart to that pad (strip exactly one leading+trailing space
// when both edges are space and the content isn't all-space) wasn't implemented in parse.ts, so
// the pad was never undone on reparse.
test("FIX ROUND 1, Important 4: a code span whose body itself starts AND ends with a backtick round-trips through the pad", () => {
  const blocks: import("./blocks.ts").Block[] = [
    { kind: "paragraph", inline: { text: "`x`", spans: [{ type: "code", from: 0, to: 3 }] } },
  ];
  expect(serialize(blocks)).toBe("`` `x` ``\n");
  expect(parse(serialize(blocks))).toEqual(blocks);
});

// Important 5 (RULED IN SCOPE BY JULIAN): plain text that looks like markup must not silently
// become markup on reparse. The dial is CONTEXTUAL, not maximal (Pin 1) — escape only where the
// character would actually parse as a construct in that position; a lone special character with
// no partner needs no armour, or these exports (committed to docs/, read by humans) would read
// as backslash soup.
test("FIX ROUND 1, Important 5: a paragraph that merely LOOKS like a list/heading/quote/ordered-list at its start round-trips as a paragraph, not that other block", () => {
  const cases: readonly string[] = ["- one", "* one", "+ one", "# one", "> one", "1. one", "1) one"];
  for (const text of cases) {
    const blocks: import("./blocks.ts").Block[] = [{ kind: "paragraph", inline: { text, spans: [] } }];
    const md = serialize(blocks);
    expect(parse(md), `escaping "${text}" -> ${JSON.stringify(md)}`).toEqual(blocks);
  }
});

test("FIX ROUND 1, Important 5: literal emphasis-shaped text in a paragraph does not become a real span on reparse", () => {
  const blocks: import("./blocks.ts").Block[] = [
    { kind: "paragraph", inline: { text: "a **b** c", spans: [] } },
  ];
  expect(parse(serialize(blocks))).toEqual(blocks);
});

test("FIX ROUND 1, Important 5 / Pin 1: a lone asterisk with no partner is NOT escaped — contextual, not maximal", () => {
  const blocks: import("./blocks.ts").Block[] = [
    { kind: "paragraph", inline: { text: "great job* keep going", spans: [] } },
  ];
  expect(serialize(blocks)).toBe("great job* keep going\n"); // no backslash: this * has no closer
  expect(parse(serialize(blocks))).toEqual(blocks);
});

test("FIX ROUND 1, Important 5: an intra-word underscore (identifier) is NOT escaped, matching the parser's own intra-word exemption", () => {
  const blocks: import("./blocks.ts").Block[] = [
    { kind: "paragraph", inline: { text: "a_b_c", spans: [] } },
  ];
  expect(serialize(blocks)).toBe("a_b_c\n"); // no backslashes needed at all
  expect(parse(serialize(blocks))).toEqual(blocks);
});

test("FIX ROUND 1, Important 5: a literal backtick or bracket in prose does not open code/a link on reparse", () => {
  const blocks: import("./blocks.ts").Block[] = [
    { kind: "paragraph", inline: { text: "see the ` char and a [bracket] here, and [label](href) later", spans: [] } },
  ];
  expect(parse(serialize(blocks))).toEqual(blocks);
});

// ---- FIX ROUND 2 (review) --------------------------------------------------

// A paragraph whose LITERAL text (no spans at all) merely LOOKS like a fence marker must not
// become a fenced code BLOCK on reparse — the same corruption class as "- one" becoming a list,
// which fix round 1 already escapes correctly. escapeBlockStart never checked for a leading
// "```" at all; this is the gap the round-2 review found with a direct round-trip.
test("FIX ROUND 2: a paragraph whose literal text starts with a fence marker round-trips as a paragraph, not a code block", () => {
  const blocks: import("./blocks.ts").Block[] = [{ kind: "paragraph", inline: { text: "```ts", spans: [] } }];
  const md = serialize(blocks);
  expect(parse(md), `escaping "\`\`\`ts" -> ${JSON.stringify(md)}`).toEqual(blocks);
});

test("FIX ROUND 2: a paragraph whose literal text is JUST three backticks (no trailing content) still round-trips", () => {
  const blocks: import("./blocks.ts").Block[] = [{ kind: "paragraph", inline: { text: "```", spans: [] } }];
  expect(parse(serialize(blocks))).toEqual(blocks);
});

// The REAL-code-span counterpart, from fix round 1's Critical 2 item 10: a paragraph beginning
// with an inline code span whose OWN fence needs 3+ backticks (because its body has 2+
// consecutive backticks) collides with FENCE_RE the same way — but here escaping is not
// available (a backslash before the span's own delimiter breaks the span's recognition instead
// of preserving it, verified by hand in the round-1 report). serialize now REFUSES this case
// outright instead of silently emitting output that corrupts on reparse (spec § 10: refusal
// over mangling) — upgraded this round from "documented + excluded from the generator" to an
// active, tested refusal, per the review's instruction to record a genuine boundary precisely.
test("a paragraph starting with a code span whose own fence needs 3+ backticks round-trips cleanly (CommonMark §4.5)", () => {
  const blocks: import("./blocks.ts").Block[] = [
    { kind: "paragraph", inline: { text: "``aa", spans: [{ type: "code", from: 0, to: 3 }] } },
  ];
  const md = serialize(blocks);
  expect(parse(md)).toEqual(blocks);
});

test("bold over abc with italic on a spells bold with __ and round-trips cleanly", () => {
  const blocks: import("./blocks.ts").Block[] = [
    { kind: "paragraph", inline: { text: "abc", spans: [{ type: "bold", from: 0, to: 3 }, { type: "italic", from: 0, to: 1 }] } },
  ];
  const md = serialize(blocks);
  expect(md).toBe("__*a*bc__\n");
  expect(parse(md)).toEqual(blocks);
});

test("hard line breaks (trailing backslash or two trailing spaces) parse into newlines", () => {
  expect(parse("line one\\\nline two")).toEqual([{ kind: "paragraph", inline: { text: "line one\nline two", spans: [] } }]);
  expect(parse("line one  \nline two")).toEqual([{ kind: "paragraph", inline: { text: "line one\nline two", spans: [] } }]);
});

test("GFM tables parse and serialize cleanly", () => {
  const md = "| Name | Role |\n| --- | --- |\n| **Alice** | Dev |\n| Bob | Ops |\n";
  const blocks = parse(md);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]!.kind).toBe("table");
  expect(serialize(blocks)).toBe(md);
});

// ---- FIX ROUND 3 (found by G-2 at a random seed) ---------------------------

// The same corruption class as escapeBlockStart's paragraphs, one level down: a list item's
// CONTENT is captured opaquely by LIST_RE, so it is safe from block dispatch — but parse.ts runs
// one further, list-item-specific reading over it (`taskItemOf`, GFM task markers) that nothing
// on the write side was watching for. An item with no `checked` state whose text merely BEGINS
// "[ ] " / "[x] " serialized bare, and came back a task item with that prefix eaten:
//   { inline: { text: "[ ] aa" } }  ->  "- [ ] aa\n"  ->  { checked: false, inline: { text: "aa" } }
// This is invisible to inlineText's reparse self-check, which only ever asks the INLINE parser
// (parseInline) whether a draft survives — the task marker is read at the BLOCK level, before
// inline parsing ever starts, exactly as a paragraph's block-start danger is.
test("FIX ROUND 3: a list item whose content merely LOOKS like a GFM task marker round-trips as plain content, not a task item", () => {
  const cases: readonly string[] = ["[ ] aa", "[x] done", "[X] done", "[ ]", "[x]", "[ ]\tafter a tab"];
  for (const text of cases) {
    const blocks: import("./blocks.ts").Block[] = [
      { kind: "list", ordered: false, items: [{ inline: { text, spans: [] }, children: [] }] },
    ];
    const md = serialize(blocks);
    expect(parse(md), `escaping ${JSON.stringify(text)} -> ${JSON.stringify(md)}`).toEqual(blocks);
  }
});

// The counterexample verbatim, as G-2 shrank it (seed 311327256): the marker-shaped prefix is
// literal text, and a real bold span sits over content AFTER it — so the fix cannot just be
// "refuse items starting with a bracket", it has to preserve the spans across the escape.
test("FIX ROUND 3: the G-2 counterexample — marker-shaped literal prefix carrying a real span after it", () => {
  const blocks: import("./blocks.ts").Block[] = [
    {
      kind: "list",
      ordered: false,
      items: [{ inline: { text: "[ ] aa", spans: [{ type: "bold", from: 5, to: 6 }] }, children: [] }],
    },
  ];
  expect(parse(serialize(blocks))).toEqual(blocks);
});

// The other side of the dial (Pin 1: contextual, not maximal). A REAL task item already spends
// the marker, so `taskItemOf` is done by the time its content is read — content that looks like a
// second marker needs no armour, and a leading LINK is not marker-shaped at all (`](` can never
// match the whitespace `taskItemOf` requires after the bracket). Neither may gain a backslash.
test("FIX ROUND 3: a real task item, and a leading link, are NOT escaped — contextual, not maximal", () => {
  const blocks: import("./blocks.ts").Block[] = [
    {
      kind: "list",
      ordered: false,
      items: [
        { checked: false, inline: { text: "open", spans: [] }, children: [] },
        { checked: true, inline: { text: "[ ] not a marker", spans: [] }, children: [] },
        { inline: { text: "x later", spans: [{ type: "link", from: 0, to: 1, value: "u" }] }, children: [] },
      ],
    },
  ];
  expect(serialize(blocks)).toBe("- [ ] open\n- [x] [ ] not a marker\n- [x](u) later\n");
  expect(parse(serialize(blocks))).toEqual(blocks);
});
