// THE MUSEUM'S PERMANENT GUARD, in pure form: DOM-free, Doc-free, event-free -- the same
// discipline invert.ts and range.ts hold, so the rule can be read and tested without a jsdom
// fixture.
//
// WHY THIS EXISTS. mount's `showBlock` view filter leaves whole top-level blocks out of the
// rendered tree, which makes the MODEL's offset space strictly larger than the space this view
// can see or address. Two blocks that touch on screen can be several positions apart in the
// model, with something invisible in between -- the comment region is exactly that: a
// `marginalia` marker plus one opaque `comment-thread` island per thread.
//
// A DOM selection spanning that seam resolves (range.ts's targetRangeToModel) to ONE contiguous
// [lo, hi). There is no boundary in the DOM at which it could stop, because the hidden region
// has no DOM. An unguarded delete therefore tombstones the islands along with the prose, and the
// reading downstream reports the threads as gone. That is not hypothetical: it happened to five
// threads in weird-machines-thesis.zettel on 2026-08-18, attributed to a reader who never ran
// retract. The record was honest throughout; the edit range was the thing that lied.
//
// THIS GUARD IS NOT SCAFFOLDING FOR A LATER STORAGE CHANGE. Island-shaped records exist forever
// and keep being written in their shape, so a view that hides a region must never sweep it, in
// any year. Nothing about moving comments out of the body's position space later would retire
// this: it protects every record already written, and every hidden block type added after.
export interface Span { readonly lo: number; readonly hi: number }

// Clip `holes` to [lo, hi), sort, and merge any that touch or overlap, so the walk below sees a
// disjoint ascending list whatever order (or shape) the caller supplied.
const normalize = (lo: number, hi: number, holes: readonly Span[]): Span[] => {
  const clipped = holes
    .map((h) => ({ lo: Math.max(h.lo, lo), hi: Math.min(h.hi, hi) }))
    .filter((h) => h.hi > h.lo)
    .sort((a, b) => a.lo - b.lo);
  const merged: Span[] = [];
  for (const h of clipped) {
    const last = merged[merged.length - 1];
    if (last !== undefined && h.lo <= last.hi) merged[merged.length - 1] = { lo: last.lo, hi: Math.max(last.hi, h.hi) };
    else merged.push(h);
  }
  return merged;
};

/**
 * The pieces of [lo, hi) a delete may actually touch: everything the reader could SEE inside
 * their selection, and nothing they could not.
 *
 * `holes` are the model spans this view does not render (mount derives them from the blocks its
 * `showBlock` predicate dropped). They may arrive in any order and may extend beyond the range.
 *
 * `opensBlock(offset)` answers whether a LIVE block marker sits at `offset`. It is injected
 * rather than read from a Doc so this module stays pure.
 *
 * THE MARKER RULE. A piece that begins immediately after a hole always begins at a block
 * marker -- a hole runs from its own block's marker up to the next block's marker, so whatever
 * follows it opens a block. That marker must survive. Deleting it would leave the text after it
 * with no marker of its own, and a block's content is exactly the positions between its marker
 * and the next one: the surviving text would be adopted by the HIDDEN block and disappear from
 * the reader's screen. A delete that turns visible text invisible is the same class of loss as
 * the sweep this guard exists to prevent, so the piece starts one position later instead.
 *
 * The consequence is worth stating plainly, because it is a real and deliberate behaviour
 * change: two visible blocks separated by a hidden region DO NOT MERGE when a selection spanning
 * them is deleted. They cannot -- something sits between them. The reader loses exactly the
 * characters they selected and keeps two blocks instead of one.
 */
export const carveDeleteSpans = (
  lo: number,
  hi: number,
  holes: readonly Span[],
  opensBlock: (offset: number) => boolean,
): Span[] => {
  if (hi <= lo) return [];
  const blocked = normalize(lo, hi, holes);
  if (blocked.length === 0) return [{ lo, hi }];

  const out: Span[] = [];
  // `abuts` tracks whether the piece being emitted starts where a hole ended, which is the
  // exact condition the marker rule keys on -- NOT "is this the first piece". A selection whose
  // `lo` lands on the hole's own start (the caret sat at the visible content-end immediately
  // before the region) produces an empty leading piece, so the first SURVIVING piece is also
  // the first one after a hole, and keying on index would drop the guard on that shape.
  let cursor = lo;
  let abuts = false;
  const emit = (from: number, to: number, afterHole: boolean): void => {
    const start = afterHole && opensBlock(from) ? from + 1 : from;
    if (to > start) out.push({ lo: start, hi: to });
  };
  for (const hole of blocked) {
    if (hole.lo > cursor) emit(cursor, hole.lo, abuts);
    cursor = hole.hi;
    abuts = true;
  }
  if (cursor < hi) emit(cursor, hi, abuts);
  return out;
};
