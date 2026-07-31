// tools/newsprint/web/rail.ts
import { layoutRail, type Card, type Placed } from "@zettel/marginalia";
import { selectorFor } from "./thread-class.ts";

export interface Box { readonly top: number; readonly bottom: number }

// MEASURE A SPAN, NEVER A COLLAPSED RANGE (row 16), and measure ALL of them (F1): 19 of 26
// anchors on the real record paint as adjacent siblings because other marks split the run --
// max 11 fragments for one anchor. A zero-height fragment is a whitespace-only span, which
// paints no box in Blink; it is dropped rather than allowed to drag the union to the top.
export const unionBox = (rects: readonly { top: number; bottom: number; height: number }[]): Box | null => {
  const real = rects.filter((r) => r.height > 0);
  if (real.length === 0) return null;
  return { top: Math.min(...real.map((r) => r.top)), bottom: Math.max(...real.map((r) => r.bottom)) };
};

export const measureAnchors = (host: HTMLElement, handles: readonly string[], scrollY: number): Map<string, Box> => {
  const out = new Map<string, Box>();
  for (const h of handles) {
    const els = [...host.querySelectorAll<HTMLElement>(selectorFor(h))];
    const box = unionBox(els.map((e) => e.getBoundingClientRect()));
    if (box) out.set(h, { top: box.top + scrollY, bottom: box.bottom + scrollY });
  }
  return out;
};

// `layoutRail` (packages/marginalia) is the packing pass, already pure and already tested. Its
// contract: input MUST be sorted ascending by anchorY, and at most one card is `active`.
export const placeCards = (
  boxes: Map<string, Box>, order: readonly string[], heights: Map<string, number>,
  active: string | null, gap: number,
): Placed[] => {
  const cards: Card[] = order
    .flatMap((id) => { const b = boxes.get(id); return b ? [{ id, anchorY: b.top, height: heights.get(id) ?? 0, ...(id === active ? { active: true } : {}) }] : []; })
    .sort((a, b) => a.anchorY - b.anchorY);
  return layoutRail(cards, gap);
};
