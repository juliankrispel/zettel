// The carve is the museum's permanent guard, in its pure form. A view that hides a whole
// top-level block (mount's `showBlock`) makes the MODEL's offset space larger than the space
// the reader can see or address, and two blocks that touch on screen can be several positions
// apart in the model. A selection spanning that seam resolves to ONE contiguous [lo, hi) with
// no DOM boundary at which it could stop, so an unguarded delete tombstones whatever is hidden
// in between -- which is how five comment threads in weird-machines-thesis.zettel came to
// report themselves retracted by a reader who never ran retract.
//
// `carveDeleteSpans` is the answer: delete every position the reader could SEE inside their
// selection, and no position they could not. Kept DOM-free and Doc-free (the same discipline
// invert.ts and range.ts hold) so the rule can be examined without a jsdom fixture.
import { test, expect } from "vitest";
import { carveDeleteSpans, type Span } from "./hidden-span.js";

// No block markers anywhere: isolates the subtraction from the marker-preservation rule below.
const noMarkers = () => false;

test("a range touching no hole is returned unchanged", () => {
  expect(carveDeleteSpans(3, 12, [], noMarkers)).toEqual([{ lo: 3, hi: 12 }]);
  expect(carveDeleteSpans(3, 12, [{ lo: 20, hi: 25 }], noMarkers)).toEqual([{ lo: 3, hi: 12 }]);
});

test("a hole inside the range splits it into the two visible pieces", () => {
  expect(carveDeleteSpans(3, 12, [{ lo: 6, hi: 8 }], noMarkers)).toEqual([
    { lo: 3, hi: 6 },
    { lo: 8, hi: 12 },
  ]);
});

// THE FIXTURE FROM THE INCIDENT, in offsets: " hello ￼ world" is 14 positions -- marker(0),
// "hello"(1-5), marginalia marker(6), thread island(7), marker(8), "world"(9-13). A drag from
// inside "hello" to inside "world" is [3, 12). The hole is the comment region, [6, 8).
test("the piece after a hole keeps the block marker that opens it", () => {
  // Without this rule the second piece starts at 8 -- the paragraph marker -- and deleting it
  // would leave "ld" with no marker of its own, so it would be adopted by the HIDDEN block and
  // vanish from the reader's screen. A delete that makes visible text invisible is the same
  // class of loss as the sweep this whole guard exists to prevent.
  const opensBlock = (off: number): boolean => off === 0 || off === 6 || off === 8;
  expect(carveDeleteSpans(3, 12, [{ lo: 6, hi: 8 }], opensBlock)).toEqual([
    { lo: 3, hi: 6 },
    { lo: 9, hi: 12 },
  ]);
});

test("a piece is dropped when preserving its marker empties it", () => {
  // The reader selected up to exactly the marker and no further: after the marker is preserved
  // there is nothing left in that piece to delete, and an empty splice is not an edit.
  const opensBlock = (off: number): boolean => off === 8;
  expect(carveDeleteSpans(3, 9, [{ lo: 6, hi: 8 }], opensBlock)).toEqual([{ lo: 3, hi: 6 }]);
});

test("a leading piece that the hole leaves empty does not suppress the marker rule", () => {
  // `lo` lands exactly at the hole's start (the caret sat at the end of the last visible block,
  // whose content-end IS the hidden marker's offset). The first surviving piece still ABUTS a
  // hole, so it must still keep its marker -- keying the rule on "is this the first piece"
  // rather than "does this piece abut a hole" would drop the guard on exactly this shape.
  const opensBlock = (off: number): boolean => off === 8;
  expect(carveDeleteSpans(6, 12, [{ lo: 6, hi: 8 }], opensBlock)).toEqual([{ lo: 9, hi: 12 }]);
});

test("a range swallowed whole by a hole carves to nothing", () => {
  expect(carveDeleteSpans(6, 8, [{ lo: 6, hi: 8 }], noMarkers)).toEqual([]);
});

test("several holes carve several pieces", () => {
  const holes: Span[] = [{ lo: 4, hi: 6 }, { lo: 10, hi: 13 }];
  expect(carveDeleteSpans(2, 16, holes, noMarkers)).toEqual([
    { lo: 2, hi: 4 },
    { lo: 6, hi: 10 },
    { lo: 13, hi: 16 },
  ]);
});

test("holes are honoured whatever order they arrive in", () => {
  const holes: Span[] = [{ lo: 10, hi: 13 }, { lo: 4, hi: 6 }];
  expect(carveDeleteSpans(2, 16, holes, noMarkers)).toEqual([
    { lo: 2, hi: 4 },
    { lo: 6, hi: 10 },
    { lo: 13, hi: 16 },
  ]);
});

test("a hole overlapping only the range's tail truncates it", () => {
  expect(carveDeleteSpans(3, 12, [{ lo: 10, hi: 20 }], noMarkers)).toEqual([{ lo: 3, hi: 10 }]);
});

test("an empty range carves to nothing", () => {
  expect(carveDeleteSpans(5, 5, [], noMarkers)).toEqual([]);
});
