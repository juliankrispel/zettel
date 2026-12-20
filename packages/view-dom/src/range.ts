import { type Doc } from "@zettel/model";
import { domPointToOffset } from "./selection.js";
import { kindAt } from "./input.js";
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

// The island a node lies inside, the outermost one within this surface's block; null for the
// surface's own content (a nested surface's block is reached before its host island).
const islandOf = (map: OffsetMap, node: Node): Element | null => {
  let island: Element | null = null;
  for (let cur: Node | null = node; cur !== null && !(cur instanceof HTMLElement && map.blocks.has(cur)); cur = cur.parentNode)
    if (cur instanceof Element && cur.hasAttribute("data-z-island")) island = cur;
  return island;
};

// A point inside an island, with the other point outside it, stops at the island: it moves to the
// island's edge on the other point's side, then over the line breaks toward that point, so the
// island's line is kept (Julian 2026-12-20, 'Stop typing at the table'; Firefox and WebKit carry a
// mouse drag from text into a cell). A range with both points in one island (from cell to cell) is
// not this surface's to place.
const offsetOf = (doc: Doc, map: OffsetMap, node: Node, at: number, other: Node): number => {
  const island = islandOf(map, node);
  if (island === null) return domPointToOffset(doc, map, node, at);
  if (island.contains(other)) throw new Error("a range inside an island");
  const before = (island.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
  let o = domPointToOffset(doc, map, island.parentNode!, [...island.parentNode!.childNodes].indexOf(island) + (before ? 0 : 1));
  if (before) while (kindAt(doc, o - 1) === "marker") o--;
  else while (kindAt(doc, o) === "marker") o++;
  return o;
};

// Pure: maps a DOM-reported affected range to model offsets. Both endpoints
// go through the same domPointToOffset used for caret reads, then get
// normalized so lo <= hi regardless of the range's DOM direction (a
// StaticRange from getTargetRanges() is always start-before-end in tree
// order, but callers constructing one by hand -- e.g. from a reversed
// Selection -- should not have to pre-sort).
export const targetRangeToModel = (r: StaticRangeLike, doc: Doc, map: OffsetMap): { lo: number; hi: number } => {
  const a = offsetOf(doc, map, r.startContainer, r.startOffset, r.endContainer);
  const b = offsetOf(doc, map, r.endContainer, r.endOffset, r.startContainer);
  return a <= b ? { lo: a, hi: b } : { lo: b, hi: a };
};
