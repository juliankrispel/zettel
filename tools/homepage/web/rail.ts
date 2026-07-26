import type { Annotation, Reply } from "@zettel/marginalia";

// Pulled out of main.ts (mirrors mark-decorations.ts/gloss-command.ts/region-doc.ts) so the
// rail's slip-building is a pure, DOM-only function main.ts can wire up to its own client/post/
// renderPage state via callbacks -- and a test file can exercise it headless without dragging in
// main.ts's top-level side effects (fetch to the butler, `$("runhead")` lookups, etc).
//
// Task 2.3 (the panel, panel.ts) makes the PANEL the full actionable surface -- reply input,
// reaction row, resolve, retract all live there now. So the slip here RECEDES to a compact
// OPENER: a preview of the annotation + a click that opens the panel (main.ts's `onSelect`
// sets both `activeHandle`, for the in-text highlight, and `panelHandle`, to open the drawer).
// Neither slip shape carries an input or an action button any more.

export interface SlipHandlers {
  readonly onSelect: (handle: string) => void;
}

/** A resolved DOM point (main.ts's `recordOffsetToDomPoint` output): a node + a character index. */
export interface DomPoint {
  readonly node: Node;
  readonly k: number;
}

// Viewport-relative top of an annotation's anchored text -- the `anchorY` layoutRail packs
// against.
//
// MUST measure the anchor's SPAN (from -> to), never a caret at its start. A COLLAPSED Range
// is only sometimes measurable in Blink, and the difference is invisible from here: it has a
// client rect when it sits in normally-rendered text, and NONE when its text node paints no box
// -- e.g. a node holding a single collapsed space, where `getBoundingClientRect()` is `{0,0,0,0}`
// at every offset. Anchors land on exactly that node whenever the anchored phrase begins just
// after a mark boundary, because the space before it is then a text node of its own.
//
// So the rail, which collapsed its range from the day it was written (6045462), reported
// anchorY 0 for those anchors and 0 packs to the top of the page -- while its neighbours in
// ordinary text measured correctly. Partly-right output is why this survived: it never looked
// like a measurement bug, only like a card in the wrong place.
//
// Measuring the span sidesteps the boundary entirely -- it covers real text by construction.
// That is also why the highlight path (main.ts's paintComments) was always right: its range is
// the same span, never collapsed.
//
// jsdom cannot see any of this -- it has no layout, so every rect is zero for both the broken
// and the fixed form. See rail.test.ts, which fakes the one asymmetry, and the Chromium
// measurements quoted there.
export const anchorTop = (from: DomPoint, to: DomPoint | null): number | null => {
  const r = document.createRange();
  const end = to ?? from;
  try {
    r.setStart(from.node, from.k);
    r.setEnd(end.node, end.k);
  } catch {
    return null;
  }
  if ((r.getClientRects?.().length ?? 0) > 0) return r.getBoundingClientRect().top;
  // Degenerate anchor (from === to, an empty text node, or `to` that failed to resolve): there
  // is no text to measure, so fall back to the element that contains the point. Its top is the
  // line/paragraph the anchor lives on -- imprecise, but on the right screenful, which 0 is not.
  const el = from.node.nodeType === 1 ? (from.node as Element) : from.node.parentElement;
  return el ? el.getBoundingClientRect().top : null;
};

// Build one rail slip, styled by annotation type (`.slip.comment` / `.slip.gloss`) -- the
// affordance matrix (@zettel/marginalia) is the single source of truth for what each type can
// do; this reads it for the preview shape rather than sniffing which fields are present.
//
// COMMENT: snip(anchorText) + a small replies preview ("N replies", or the first reply's text
// when there's exactly one).
// GLOSS: snip + the gloss's `bodyText` preview.
export const buildSlip = (a: Annotation, active: boolean, handlers: SlipHandlers): HTMLElement => {
  const slip = document.createElement("div");
  slip.className = `slip ${a.type}${active ? " active" : ""}`;
  slip.onclick = () => handlers.onSelect(a.handle);
  if (a.anchorText) {
    const s = document.createElement("div");
    s.className = "snip";
    s.textContent = a.anchorText;
    slip.appendChild(s);
  }

  const preview = document.createElement("div");
  preview.className = "preview";
  preview.textContent = a.type === "gloss" ? a.bodyText : repliesPreview(a.replies);
  slip.appendChild(preview);
  return slip;
};

// "N replies", or the sole reply's own text when there's exactly one -- a click always opens
// the full panel (replies + reactions + reply input) for anything richer than that.
const repliesPreview = (replies: readonly Reply[]): string =>
  replies.length === 0 ? "no replies" : replies.length === 1 ? replies[0]!.text : `${replies.length} replies`;
