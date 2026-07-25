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
