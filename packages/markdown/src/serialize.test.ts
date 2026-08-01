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

test("serialize REFUSES a block type outside the vocabulary rather than emitting something lossy", () => {
  // @ts-expect-error deliberately constructing an out-of-vocabulary block
  expect(() => serialize([{ kind: "table", rows: [] }])).toThrow(/unsupported block/i);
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
  expect(serialize(parse("# Title"))).not.toBe(undefined); // sanity: parse still succeeds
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
