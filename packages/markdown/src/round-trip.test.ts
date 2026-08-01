import { test, expect } from "vitest";
import fc from "fast-check";
import { parseMarkdown as parse } from "./parse.ts";
import { serialize } from "./serialize.ts";
import type { Block } from "./blocks.ts";

// A generator that never generates the case is WORSE than none, because the suite then reads
// like coverage (the ADR 019 lesson). So the generator is fixture-checked FIRST: this test
// fails if the arbitrary stops producing any member of the vocabulary.
//
// FINDING (round-trip asymmetry, not narrowed to dodge a bug): block-level inline text
// (heading/paragraph/blockquote/list-item) lives on a single markdown LINE, and parse()
// trims that line — leading/trailing whitespace is never preserved (heading/paragraph/
// blockquote via an explicit .trim(), list items via the marker/content separator's greedy
// \s+, which also swallows leading content-whitespace). Text that trims to the empty string
// disappears entirely: parse() treats an all-whitespace line as blank. This is the same
// category of fact as G-3's renumbering — markdown's line orientation just does not carry
// it, in any parser, not a defect in this one — so `arbInline`'s text is constrained to
// start and end on a non-space char (interior spaces, multi-word text, are still generated
// freely). See serialize.test.ts's "block-level inline text: leading/trailing whitespace"
// tests for the documented, asserted-on-purpose current behavior. `code`'s text is exempt:
// a fenced block's body is captured verbatim (no trim), and separately round-trips whitespace
// at any position, edges included (also asserted in serialize.test.ts).
const arbText = fc.stringMatching(/^[a-z]([a-z ]{0,18}[a-z])?$/);
const arbInline = fc.record({ text: arbText, spans: fc.constant([]) });
const arbBlock: fc.Arbitrary<Block> = fc.oneof(
  fc.record({ kind: fc.constant("paragraph" as const), inline: arbInline }),
  fc.record({ kind: fc.constant("heading" as const), level: fc.integer({ min: 1, max: 2 }), inline: arbInline }),
  fc.record({ kind: fc.constant("blockquote" as const), inline: arbInline }),
  fc.record({ kind: fc.constant("code" as const), lang: fc.constantFrom(undefined, "ts"), text: fc.stringMatching(/^[a-z ]{1,20}$/) }),
  fc.record({
    kind: fc.constant("list" as const),
    ordered: fc.boolean(),
    items: fc.array(fc.record({ inline: arbInline, children: fc.constant([]) }), { minLength: 1, maxLength: 3 }),
  }),
);

test("GENERATOR FIXTURE CHECK: 200 samples cover every block kind in the vocabulary", () => {
  const seen = new Set(fc.sample(arbBlock, 200).map((b) => b.kind));
  expect([...seen].sort()).toEqual(["blockquote", "code", "heading", "list", "paragraph"]);
});

test("G-2: parse(serialize(b)) is b, for every block in the vocabulary", () => {
  fc.assert(fc.property(fc.array(arbBlock, { minLength: 1, maxLength: 6 }), (blocks) => {
    expect(parse(serialize(blocks))).toEqual(blocks);
  }), { numRuns: 500 });
});
