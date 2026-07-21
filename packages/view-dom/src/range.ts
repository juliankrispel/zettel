import { type Doc } from "@zettel/model";
import { domPointToOffset } from "./selection.js";
import type { OffsetMap } from "./render.js";

// A structural stand-in for the DOM's StaticRange (what getTargetRanges()
// returns): just the four fields targetRangeToModel needs. Kept separate
// from the real StaticRange type so tests can inject plain objects in jsdom
// without constructing a real Range/StaticRange.
export interface StaticRangeLike {
  startContainer: Node;
  startOffset: number;
  endContainer: Node;
  endOffset: number;
}

// Pure: maps a DOM-reported affected range to model offsets. Both endpoints
// go through the same domPointToOffset used for caret reads, then get
// normalized so lo <= hi regardless of the range's DOM direction (a
// StaticRange from getTargetRanges() is always start-before-end in tree
// order, but callers constructing one by hand -- e.g. from a reversed
// Selection -- should not have to pre-sort).
export const targetRangeToModel = (r: StaticRangeLike, doc: Doc, map: OffsetMap): { lo: number; hi: number } => {
  const a = domPointToOffset(doc, map, r.startContainer, r.startOffset);
  const b = domPointToOffset(doc, map, r.endContainer, r.endOffset);
  return a <= b ? { lo: a, hi: b } : { lo: b, hi: a };
};
