// M3 SCOUT — throwaway prototype. NOT product code.
//
// Minimal ID-keyed "contenteditable" surface. A real Driver-1 renderer would
// emit actual DOM nodes; here we model exactly the two things the DOM→splice
// inversion actually consumes:
//   1. block elements keyed by their model marker id (data-block-id)
//   2. each block's text content + a mapping to the model's LIVE offset space
// plus a Selection expressed as (blockId, charOffsetWithinBlock) — which is what
// window.getSelection() gives you once you know which block element the anchor
// node lives under.
//
// The point of the probe is the INVERSION, which is backend-agnostic: it needs
// (blockId, oldText, newText, caret). Using a faithful shim instead of jsdom
// isolates the inversion logic from contenteditable's rendering quirks, which is
// what a feasibility spike wants to measure.

import { type Doc, type PositionId, materialize } from "@zettel/model";
import { project } from "@zettel/projection";

export const IMPLICIT_BLOCK = "$implicit:0";
export const bkey = (p: PositionId | typeof IMPLICIT_BLOCK): string =>
  typeof p === "string" ? p : `${p.agent}:${p.counter}`;

// One rendered block: its model marker id (or IMPLICIT), the LIVE offset at which
// its *text* begins, and the text itself.
export interface BlockLayout {
  readonly blockId: string;      // data-block-id
  readonly markerOffset: number; // LIVE offset of the marker delimiter, or -1 for the implicit leading block
  readonly textStart: number;    // LIVE offset of first text char in this block
  readonly text: string;
}

// Derive the ID-keyed layout by walking the doc's LIVE runs, mirroring exactly
// how project() segments blocks: text accumulates into the current block; a
// marker closes the current block and opens a new one named by the marker id.
// (project() itself drops per-char ids, so we walk the doc to keep the id anchor.)
export const layoutOf = (doc: Doc): BlockLayout[] => {
  const blocks: BlockLayout[] = [];
  let live = 0;
  let cur = { blockId: IMPLICIT_BLOCK, markerOffset: -1, textStart: 0, text: "" };
  for (const r of doc.runs) {
    if (r.deleted) continue; // tombstone: no live width, invisible to the surface
    if (r.kind === "text") { cur.text += r.text; live += r.text.length; continue; }
    if (r.kind === "marker") {
      blocks.push(cur);
      live += 1;
      cur = { blockId: bkey(r.id), markerOffset: live - 1, textStart: live, text: "" };
      continue;
    }
    // island / inline-object: opaque atom (out of scope for this prose probe)
    cur.text += "￼"; live += 1;
  }
  blocks.push(cur);
  return blocks;
};

// The "rendered DOM": a mutable mirror of the surface that IME events mutate
// directly (as Gboard does — it writes into the text node, bypassing our model).
export interface Surface {
  blocks: { blockId: string; text: string }[];
  // caret/selection in DOM terms: which block, char offset, and (for ranges) an end.
  sel: { blockId: string; start: number; end: number };
}

export const render = (doc: Doc): Surface => {
  const layout = layoutOf(doc);
  return {
    blocks: layout.map((b) => ({ blockId: b.blockId, text: b.text })),
    sel: { blockId: layout[layout.length - 1]!.blockId, start: 0, end: 0 },
  };
};

// Sanity: the surface text (blocks joined by the marker delimiter) must equal
// the model's materialize (which renders markers as a single space).
export const surfaceText = (s: Surface): string => s.blocks.map((b) => b.text).join(" ");
export const modelText = (doc: Doc): string => materialize(doc);

// Convenience: which block a live offset falls in, and its layout.
export const blockById = (doc: Doc, blockId: string): BlockLayout | undefined =>
  layoutOf(doc).find((b) => b.blockId === blockId);

// Debug dump of the projection tree's block ids + text.
export const projSummary = (doc: Doc): string =>
  project(doc)
    .children.map((b) => `${bkey(b.id)}:"${b.inline.map((i) => (i.kind === "text" ? i.text : "￼")).join("")}"`)
    .join(" | ");
