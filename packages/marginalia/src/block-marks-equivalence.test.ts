import { describe, expect, test, vi } from "vitest";
import fc from "fast-check";
import { addMark, apply, doc, marker, pid, spliceAt, text, tx, type Doc } from "@zettel/model";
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
          const d = markedBody(raw.map((r) => ({ from: r.from, to: Math.min(17, r.from + r.len), type: r.type })));
          expect(__debugBlockMarks.perRun(d, 1, 17)).toEqual(__debugBlockMarks.perOffset(d, 1, 17));
        },
      ),
      { numRuns: 500 },
    );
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
