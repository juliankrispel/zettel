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

// A point inside an island, with the other point outside it, stops at the island (Julian 2026-12-20,
// 'Stop typing at the table'; Firefox and WebKit carry a mouse drag from text into a cell): it is
// the island's edge on the other point's side (side -1 before it, 1 after it). A range with both
// points in one island (from cell to cell) is not this surface's to place.
const pointOf = (doc: Doc, map: OffsetMap, node: Node, at: number, other: Node): { o: number; side: -1 | 0 | 1 } => {
  const island = islandOf(map, node);
  if (island === null) return { o: domPointToOffset(doc, map, node, at), side: 0 };
  if (island.contains(other)) throw new Error("a range inside an island");
  const before = (island.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
  return { o: domPointToOffset(doc, map, island.parentNode!, [...island.parentNode!.childNodes].indexOf(island) + (before ? 0 : 1)), side: before ? -1 : 1 };
};

// Pure: maps a DOM-reported affected range to model offsets. Both endpoints
// go through the same domPointToOffset used for caret reads, then get
// normalized so lo <= hi regardless of the range's DOM direction (a
// StaticRange from getTargetRanges() is always start-before-end in tree
// order, but callers constructing one by hand -- e.g. from a reversed
// Selection -- should not have to pre-sort).
export const targetRangeToModel = (r: StaticRangeLike, doc: Doc, map: OffsetMap): { lo: number; hi: number } => {
  const s = pointOf(doc, map, r.startContainer, r.startOffset, r.endContainer);
  const e = pointOf(doc, map, r.endContainer, r.endOffset, r.startContainer);
  // A point stopped at an island steps over one line break toward the other point, never past it,
  // so the island keeps its line; a range left with nothing between two islands is refused.
  const step = (p: { o: number; side: -1 | 0 | 1 }, bound: number): number =>
    p.side < 0 && p.o > bound && kindAt(doc, p.o - 1) === "marker" ? p.o - 1 : p.side > 0 && p.o < bound && kindAt(doc, p.o) === "marker" ? p.o + 1 : p.o;
  const a = step(s, e.o);
  const b = step(e, a);
  if (s.side !== 0 && e.side !== 0 && a === b) throw new Error("a range between islands");
  return a <= b ? { lo: a, hi: b } : { lo: b, hi: a };
};
