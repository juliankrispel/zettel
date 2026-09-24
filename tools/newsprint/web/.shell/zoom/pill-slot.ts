// tools/newsprint/web/.shell/zoom/pill-slot.ts
//
// ONE FLOATING LINE, AND WHO HOLDS IT.
//
// The zoom shell permits exactly one floating element over the page (§3), and three things want
// it: the save-failure line (`line.ts`), a review being walked (replies, or the change stepper
// from slice 2), and "↓ N new replies" arriving in this record. Written as a priority rather than
// as three modules each deciding when to mount, because three such decisions are how two lines end
// up on screen at once -- and the one that loses is always the one nobody was watching for.
//
// THERE IS NO FOURTH LEVEL. Activity in OTHER records never takes this slot (change-awareness
// spec, decision 10): the pill speaks for the page you are on, and a notice about a record you are
// not in is an interruption Colophon refuses. The shelf says what moved, per row, where a reader
// chooses when to look.

export type PillHolder = "failure" | "review" | "arrivals";

export interface PillState {
  /** A write was refused or lost. Never yields the slot -- see below. */
  readonly failure: boolean;
  /** A review in progress, if any: the reply queue, or the change stepper. */
  readonly review: "replies" | "changes" | null;
  /** Replies that landed in THIS record since the reader last looked. */
  readonly arrivals: number;
}

/**
 * Who speaks, given everything that wants to.
 *
 * A FAILURE OUTRANKS A REVIEW because the reader's own words are at stake: a review can be resumed
 * from where it paused, and an unsaved edit cannot be recovered from a line nobody saw. A review
 * outranks arrivals for the same reason in miniature -- somebody is mid-sequence, and new news can
 * wait for the end of it without being lost, since the count stays on the state dot either way.
 */
export const pillFor = (state: PillState): PillHolder | null =>
  state.failure ? "failure"
    : state.review !== null ? "review"
      : state.arrivals > 0 ? "arrivals"
        : null;
