// `blockInfoForMarker` is now `Reading.blockInfo` under this file's old name, so what is left to
// pin here is the CALLER-VISIBLE contract view-dom depends on: the marker you name is the marker
// you get, mark space beats the run's own field, a dead marker is `null` -- and none of it costs a
// record scan.
//
// MULTI-MARKER, DELIBERATELY. The version this replaces counted an injected `readAttrs` on a
// ONE-marker fixture (`expect(reads).toBe(1)`), which the keypress-fallback audit called out: at
// N=1 a scan and a bounded lookup are indistinguishable, and "the right marker" is the only marker
// there is. Every assertion below is about a marker with neighbours on both sides.
import { expect, test } from "vitest";
import {
  doc, marker, text, pid, applyOp, turnInto, indent, readingOf, spliceAt,
  type Doc, type Run, type RunStore, type PositionId, type Chunk,
} from "@zettel/model";
import { blockInfoForMarker } from "./mount.js";

const M = (i: number): PositionId => pid("b", i * 10);
const T = (i: number): PositionId => pid("b", i * 10 + 1);

// Four root-level paragraphs, "zero".."three". Marks are then applied so that mark space and run
// space DISAGREE on the middle two -- which is the only condition under which reading the wrong
// one is detectable at all.
const fourBlocks = (): Doc => doc(
  marker(M(0), "paragraph"), text(T(0), "zero"),
  marker(M(1), "paragraph"), text(T(1), "one"),
  marker(M(2), "paragraph"), text(T(2), "two"),
  marker(M(3), "paragraph"), text(T(3), "three"),
);

// Block 1 becomes a `list`; block 2 becomes a `list-item` parented under block 1. Both facts live
// ONLY in mark space -- every marker RUN still says `paragraph` / no parent.
const withMarks = (): Doc => {
  let d = fourBlocks();
  d = applyOp(d, turnInto(d, M(1), "list", pid("mk", 1)));
  d = applyOp(d, turnInto(d, M(2), "list-item", pid("mk", 2)));
  d = applyOp(d, indent(d, M(2), M(1), pid("mk", 3)));
  return d;
};

test("blockInfoForMarker answers about the marker it was given, not its neighbour", () => {
  const d = withMarks();
  const reading = readingOf(d);
  // The off-by-one-block trap `blockAt(offsetOf(markerId))` walks into: it is STRICTLY preceding,
  // so composing it by hand answers with block 1 when asked about block 2. Each of these is the
  // marker's OWN block.
  expect(blockInfoForMarker(reading, M(0))).toEqual({ markerId: M(0), off: 0, type: "paragraph", parent: "root" });
  expect(blockInfoForMarker(reading, M(1))).toEqual({ markerId: M(1), off: 5, type: "list", parent: "root" });
  expect(blockInfoForMarker(reading, M(2))).toEqual({ markerId: M(2), off: 9, type: "list-item", parent: M(1) });
  expect(blockInfoForMarker(reading, M(3))).toEqual({ markerId: M(3), off: 13, type: "paragraph", parent: "root" });
});

test("an id the store never saw is null", () => {
  expect(blockInfoForMarker(readingOf(withMarks()), pid("nobody", 7))).toBeNull();
});

// THE ONE BEHAVIOUR CHANGE THIS MIGRATION MAKES, PINNED. The hand-rolled version returned a
// FABRICATED non-null info for a deleted marker: its `find` skipped deleted runs, so `type` fell
// back to `"paragraph"` and `parent` to `"root"` -- a block description for a marker that has no
// block. `offsetOf` could not have caught it; it returns a live COLLAPSE POINT for a dead id
// rather than null (store.ts:22).
test("a DELETED marker is null, not a fabricated paragraph-at-root", () => {
  const base = withMarks();
  // Retire block 2's marker (and its text) -- the middle of the record, with live blocks either side.
  const d = applyOp(base, spliceAt(base, 9, 4, undefined, undefined, undefined, pid("del", 0)));
  expect(d.store.isDeleted(M(2))).toBe(true);
  expect(d.store.offsetOf(M(2))).not.toBeNull(); // the collapse point -- why `offsetOf` is not the gate
  expect(blockInfoForMarker(readingOf(d), M(2))).toBeNull();
  // Its live neighbours are unaffected.
  expect(blockInfoForMarker(readingOf(d), M(1))?.type).toBe("list");
  expect(blockInfoForMarker(readingOf(d), M(3))?.type).toBe("paragraph");
});

// The boundedness half, on a fixture where a scan and a lookup give different counts. The Reading
// is built BEFORE the counters are read, so the index recompute behind a cold memo is not charged
// here -- what is being counted is what answering the QUESTION costs.
test("answering costs no record scan, at any of four markers", () => {
  const bare = withMarks();
  let runsCalls = 0;
  let runsVisited = 0;
  function* tally(it: Iterable<Run>): Generator<Run> {
    for (const r of it) { runsVisited++; yield r; }
  }
  const store: RunStore = {
    ...bare.store,
    chunks: (): Iterable<Chunk> => bare.store.chunks(),
    runs: (): Iterable<Run> => { runsCalls++; return tally(bare.store.runs()); },
  };
  const d: Doc = { ...bare, store };
  const reading = readingOf(d); // the memo consultation, deliberately outside the count

  runsCalls = 0;
  runsVisited = 0;
  for (const m of [M(0), M(1), M(2), M(3)]) expect(blockInfoForMarker(reading, m)).not.toBeNull();
  expect(runsCalls, "blockInfoForMarker materialised the record").toBe(0);
  expect(runsVisited, "blockInfoForMarker iterated the record").toBe(0);
});
