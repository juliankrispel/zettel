import { describe, test, expect } from "vitest";
import { doc, marker, text, pid, materialize, tx, apply, type Doc, type Allocator } from "@zettel/model";
import { invertBlockText } from "./invert.js";

// A counting allocator under a distinct agent, so inserted ids are unique and
// tombstone-safe -- the same shape mount's own allocator provides.
const allocFor = (agent: string): Allocator => {
  let n = 100;
  return {
    agent,
    alloc: (count: number) => { const out = []; for (let i = 0; i < count; i++) out.push(pid(agent, n++)); return out; },
    observe: () => {},
  };
};

// One paragraph holding `body`. The marker occupies offset 0, so contentStart is 1.
const oneBlock = (body: string): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), body));

const applyOps = (d: Doc, ops: ReturnType<typeof invertBlockText>): Doc =>
  ops === null ? d : apply(d, tx({ origin: "user", agent: "ime" }, ...ops));

describe("invertBlockText", () => {
  test("identical text is a no-op (null), not an empty transaction", () => {
    const d = oneBlock("Say help");
    expect(invertBlockText(d, allocFor("ime"), 1, "Say help", "Say help")).toBeNull();
  });

  test("the Gboard acid test's NET effect: 'Say ' -> 'Say help' in one inversion", () => {
    const d = oneBlock("Say ");
    const ops = invertBlockText(d, allocFor("ime"), 1, "Say ", "Say help");
    expect(ops).not.toBeNull();
    expect(materialize(applyOps(d, ops))).toBe(" Say help");
  });

  // The case the shipped e.data path corrupts: the composition SPANS text the
  // model already holds, so the net effect is a replacement, not an insertion.
  test("a composition that REPLACES existing text does not duplicate it", () => {
    const d = oneBlock("Say helo");
    const ops = invertBlockText(d, allocFor("ime"), 1, "Say helo", "Say hello");
    expect(materialize(applyOps(d, ops))).toBe(" Say hello");
  });

  test("a mid-composition backspace's net effect is a deletion", () => {
    const d = oneBlock("Say hello");
    const ops = invertBlockText(d, allocFor("ime"), 1, "Say hello", "Say hell");
    expect(materialize(applyOps(d, ops))).toBe(" Say hell");
  });

  test("offsets are relative to contentStart, not to the document", () => {
    // Two blocks; the second block's content starts at offset 5.
    const d = doc(
      marker(pid("a", 0), "paragraph"), text(pid("a", 1), "one"),
      marker(pid("a", 4), "paragraph"), text(pid("a", 5), "two"),
    );
    const ops = invertBlockText(d, allocFor("ime"), 5, "two", "twoX");
    expect(materialize(applyOps(d, ops))).toBe(" one twoX");
  });

  // THE HINT SEAM. No producer exists today; this proves the field is wired,
  // and documents that absence means "diff the whole block text".
  test("absent hint diffs the whole block text", () => {
    const d = oneBlock("abcabc");
    const ops = invertBlockText(d, allocFor("ime"), 1, "abcabc", "abcXabc");
    expect(materialize(applyOps(d, ops))).toBe(" abcXabc");
  });

  test("a present hint narrows the diff to its range", () => {
    // Four identical characters make the whole-text diff genuinely ambiguous about
    // WHERE the fifth one landed: textDiffHunks's prefix/suffix trim greedily
    // consumes the entire old text as a matching prefix, so the unhinted diff
    // always attributes the insertion to the very END (oldStart 4). The hint
    // narrows the window to just the first character, forcing the SAME net text
    // to be produced by an insertion right after it (oldStart 1) instead --
    // a different splice location for an identical materialized result. (The
    // brief's original "abcabc"/"abcXabc" pair is NOT actually hint-sensitive:
    // the whole-text diff's prefix/suffix trim already isolates the change at
    // the same offset the hint names, so hinted and unhinted ops were byte-
    // identical -- verified empirically against the real textDiffHunks before
    // swapping in this pair.)
    const d = oneBlock("aaaa");
    const ops = invertBlockText(d, allocFor("ime"), 1, "aaaa", "aaaaa", { rangeStart: 0, rangeEnd: 1 });
    expect(ops).not.toBeNull();
    expect(ops![0]!).toBeDefined();
    expect(materialize(applyOps(d, ops))).toBe(" aaaaa");
    // The narrowing is observable in WHERE the splice lands, not in the text.
    const unhinted = invertBlockText(d, allocFor("ime"), 1, "aaaa", "aaaaa");
    expect(JSON.stringify(ops)).not.toBe(JSON.stringify(unhinted));
  });
});
