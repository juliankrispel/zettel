// The margin-rail layout algorithm (docs/sneakernet-collab.md § 6): a PURE
// function projecting comment-card anchors into non-overlapping y-positions.
// No DOM, no dependencies — the caller measures `anchorY`/`height` from the
// reading's DOM range rects and re-invokes this on every edit/scroll/resize.

export interface Card {
  readonly id: string;
  /** Desired top, from the anchor range's rect. Input MUST be sorted ascending by anchorY. */
  readonly anchorY: number;
  readonly height: number;
  /** At most one card is active (focused); it pins to its exact anchorY. */
  readonly active?: boolean;
}

export interface Placed {
  readonly id: string;
  readonly y: number;
}

// Greedy downward pass over the half-open index range [from, to): each card
// wants its anchorY but is pushed to clear the card above it by `gap`. `seedBottom`
// is the bottom edge (y + height) that card `from` must clear (−∞ when nothing
// precedes it). Returns the placed y for each index in range.
const packDown = (cards: readonly Card[], gap: number, from: number, to: number, seedBottom: number, y: number[]): void => {
  let prevBottom = seedBottom;
  for (let i = from; i < to; i++) {
    const c = cards[i]!;
    const top = Math.max(c.anchorY, prevBottom + gap);
    y[i] = top;
    prevBottom = top + c.height;
  }
};

// Reverse greedy upward pass over [0, to): each card wants its anchorY but is
// pushed UP so its bottom clears the card below it by `gap`. Walks from `to-1`
// down to 0; `belowTop` is the top of the card just below index `to-1`.
const packUp = (cards: readonly Card[], gap: number, to: number, belowTop: number, y: number[]): void => {
  let nextTop = belowTop;
  for (let i = to - 1; i >= 0; i--) {
    const c = cards[i]!;
    const top = Math.min(c.anchorY, nextTop - gap - c.height);
    y[i] = top;
    nextTop = top;
  }
};

export const layoutRail = (cards: readonly Card[], gap: number): Placed[] => {
  const n = cards.length;
  const y = new Array<number>(n);
  const active = cards.findIndex((c) => c.active); // first active card is the pin; -1 = none

  if (active === -1) {
    packDown(cards, gap, 0, n, -Infinity, y);
  } else {
    y[active] = cards[active]!.anchorY; // pinned EXACTLY at its anchor
    packDown(cards, gap, active + 1, n, y[active]! + cards[active]!.height, y); // below relaxes down
    packUp(cards, gap, active, y[active]!, y); // above relaxes up
  }

  return cards.map((c, i) => ({ id: c.id, y: y[i]! }));
};
