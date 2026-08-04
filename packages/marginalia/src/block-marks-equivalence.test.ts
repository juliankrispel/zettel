import { describe, expect, test, vi } from "vitest";
import fc from "fast-check";
import { addMark, apply, doc, marker, pid, removeMark, text, tx, type Doc } from "@zettel/model";
import * as model from "@zettel/model";
import { __debugBlockMarks } from "./comments.js";

const meta = { origin: "t", agent: "a" } as const;

// A body with several overlapping marks over known offsets. Overlap matters: the winner rule
// (highest pidCompare per type) only has anything to decide where ranges overlap.
// NOTE: addMark's real signature is (doc, from, to, type, id, value?) -- brief had id/type
// swapped; adapted here to match packages/model/src/marks.ts:76.
const markedBody = (marks: readonly { from: number; to: number; type: string; value?: string }[]): Doc => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefghijklmnop"));
  marks.forEach((m, i) => {
    d = apply(d, tx(meta, addMark(d, m.from, m.to, m.type, pid("m", i), m.value)));
  });
  return d;
};

// THE EQUIVALENCE. The optimisation is only allowed if it is invisible: same spans, same order,
// same values, for every arrangement of overlapping marks.
describe("blockMarks per-run equals blockMarks per-offset", () => {
  test("overlapping marks of the same type resolve to the same winner", () => {
    const d = markedBody([
      { from: 1, to: 9, type: "bold" },
      { from: 5, to: 13, type: "bold" },
      { from: 3, to: 7, type: "link", value: "https://example.com" },
    ]);
    expect(__debugBlockMarks.perRun(d, 1, 17)).toEqual(__debugBlockMarks.perOffset(d, 1, 17));
  });

  test("a mark covering the whole range, and one covering nothing", () => {
    const d = markedBody([{ from: 1, to: 17, type: "bold" }, { from: 4, to: 4, type: "italic" }]);
    expect(__debugBlockMarks.perRun(d, 1, 17)).toEqual(__debugBlockMarks.perOffset(d, 1, 17));
  });

  // Review round 2 (escalated to Important): the round-1 version of this test gave the two
  // overlapping marks DIFFERENT `from` offsets ([1,13) and [5,17)). Traced by the reviewer to
  // comments.ts's span-coalescing loop: a span's `value` is captured only at the offset where it
  // OPENS, and the close condition never fires just because the winning op changed mid-span. With
  // those ranges the union [1,17) is gap-free, so the span opens once at offset 1 -- where only
  // ONE mark is live and no comparison happens -- and never closes. Whichever op the winner map
  // picked during the later overlap was therefore never observable; the test could not fail under
  // a winner-rule inversion. Confirmed empirically (see git history / task-1-report.md): inverting
  // the comparator did not turn it red.
  //
  // Fixed by giving both marks the SAME `from`: the head-to-head is now decided at the opening
  // offset itself, so the captured value IS whichever op the winner rule picked.
  test("overlapping same-type marks with different values force a winner choice at the opening offset", () => {
    const d = markedBody([
      { from: 1, to: 17, type: "link", value: "https://a.example" },
      { from: 1, to: 17, type: "link", value: "https://b.example" },
    ]);
    const perRun = __debugBlockMarks.perRun(d, 1, 17);
    expect(perRun).toEqual(__debugBlockMarks.perOffset(d, 1, 17));
    // A genuine choice was made, and it is directly hand-checkable: pid("m",1) outranks
    // pid("m",0) by pidCompare (same agent, higher counter), so "b" -- the later mark -- wins the
    // whole range and is the only value published.
    expect(perRun).toEqual([{ type: "link", from: 0, to: 16, value: "https://b.example" }]);
  });

  test("random overlapping arrangements agree", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            from: fc.integer({ min: 1, max: 16 }),
            len: fc.integer({ min: 0, max: 8 }),
            type: fc.constantFrom("bold", "italic", "code"),
          }),
          { minLength: 0, maxLength: 6 },
        ),
        (raw) => {
          // Review round 1, Important 1: give every generated op a distinct value (indexed by
          // its position in the array) so that WHICHEVER op wins the (type, offset) slot is
          // visible in the resulting span's `value`, not just its presence. Without this, a
          // wrong winner rule (e.g. lowest pidCompare, or first/last-seen) would still produce
          // identical perRun/perOffset output for these three boolean-ish types, and 500 runs
          // would pass for the wrong reason.
          const d = markedBody(raw.map((r, i) => ({ from: r.from, to: Math.min(17, r.from + r.len), type: r.type, value: `v${i}` })));
          expect(__debugBlockMarks.perRun(d, 1, 17)).toEqual(__debugBlockMarks.perOffset(d, 1, 17));
        },
      ),
      { numRuns: 500 },
    );
  });

  // Review round 1, Important 2: `w === undefined || w.action !== "add"` in blockMarks is the
  // SUPPRESSION branch -- a live non-add op doesn't just fail to publish, it actively closes an
  // already-open span from a lower-ranked add. No `addMark`-only body can reach it. `removeMark`
  // (no `target`) constructs the legacy key-form remove that marks.ts documents as a live LWW
  // competitor within the (type, start, end) key (see marks.ts:20-24, isLiveClaim) -- distinct
  // from `retireMark`'s ADR-019 retirement-by-name, which would remove the op from contention
  // entirely rather than winning against it.
  test("a legacy-form remove (no target) suppresses rather than fails to publish", () => {
    let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefghijklmnop"));
    d = apply(d, tx(meta, addMark(d, 1, 17, "bold", pid("m", 0))));       // whole-range add, lower pidCompare
    d = apply(d, tx(meta, removeMark(d, 5, 10, "bold", pid("m", 1))));    // higher pidCompare, wins [5,10) and suppresses
    const perRun = __debugBlockMarks.perRun(d, 1, 17);
    expect(perRun).toEqual(__debugBlockMarks.perOffset(d, 1, 17));
    // The suppression must actually have happened: one continuous bold span would mean the
    // remove's win was never observed by the sweep.
    expect(perRun.filter((s) => s.type === "bold").length).toBeGreaterThanOrEqual(2);
  });
});

// THE POINT OF THE CHANGE, as a call count rather than a stopwatch (ADR 022): anchor resolution
// happens per mark op, not per offset. Wall time would pass on a fast machine with the bug intact.
test("resolveAnchor is called per mark op, not per offset", () => {
  const spy = vi.spyOn(model, "resolveAnchor");
  const d = markedBody([{ from: 1, to: 9, type: "bold" }, { from: 5, to: 13, type: "italic" }]);
  spy.mockClear();

  __debugBlockMarks.perRun(d, 1, 17);

  // 2 live mark ops x 2 anchors = 4. Sweeping 16 offsets must not multiply that.
  expect(spy.mock.calls.length, "anchor resolution must be hoisted out of the offset loop").toBeLessThanOrEqual(4);
  spy.mockRestore();
});
