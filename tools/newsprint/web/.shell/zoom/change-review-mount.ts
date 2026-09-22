// tools/newsprint/web/.shell/zoom/change-review-mount.ts
//
// The stepper's surface: ONE LINE in the slot the "new" pill uses, and a rule in the gutter beside
// the passage it is on. `change-review.ts` decides what to walk; this walks it.
//
// READING IS THE ONLY WRITE. Arriving at a passage marks that passage's transaction files read in
// the attention ledger -- the same set `record-marks.ts` projects the shelf's marks from, which is
// why reaching the last passage clears the row. Nothing here writes to the record: no transaction,
// no receipt, no "seen" flag of its own (ONE LEDGER).
//
// AND ONLY WHAT WAS REACHED. `markRead` is called per passage on arrival rather than once for the
// whole record at the start: a reader who opens the walk and closes it after one passage has read
// one passage, and tomorrow's shelf should still say so.
import { stepperLabel, type ChangeStop } from "./change-review.ts";

export interface ChangeReviewOptions {
  readonly host: HTMLElement;
  readonly stops: readonly ChangeStop[];
  /** Acknowledge a passage's files in the attention ledger. Called once per passage reached. */
  readonly markRead: (files: readonly string[]) => void;
}

export interface ChangeReview {
  /** End the walk: the line goes, the gutter rule goes, nothing is written. */
  close(): void;
  /** The reply review is claiming the slot; stand down (spec: only one review owns Next). */
  yieldSlot(): void;
}

const HERE = "zoom-change-here";

export const mountChangeReview = (opts: ChangeReviewOptions): ChangeReview => {
  const page = opts.host.ownerDocument;
  // NOTHING TO SHOW IS NOT AN EMPTY WALK. A record whose changes this reader has already read
  // mounts no line rather than a line saying "0 of 0", which would be a control with no subject.
  if (opts.stops.length === 0) return { close: () => {}, yieldSlot: () => {} };

  const line = page.createElement("nav");
  line.className = "zoom-change-navigation";
  line.setAttribute("aria-label", "Changes in this record");
  const label = page.createElement("span");
  label.className = "zoom-change-label";
  // The line replaces itself as the walk moves, so a screen reader hears each passage announced
  // rather than only the first.
  label.setAttribute("aria-live", "polite");
  const next = page.createElement("button");
  next.type = "button";
  next.className = "zoom-change-next";
  next.textContent = "Next change ↓";
  const close = page.createElement("button");
  close.type = "button";
  close.className = "zoom-change-close";
  close.textContent = "Close changes";
  line.append(label, next, close);
  opts.host.append(line);

  let at = -1;
  let here: Element | null = null;

  const leave = (): void => {
    here?.classList.remove(HERE);
    here = null;
  };

  const arrive = (index: number): void => {
    const stop = opts.stops[index];
    if (stop === undefined) return;
    at = index;
    label.textContent = stepperLabel(stop, index, opts.stops.length);
    leave();
    here = page.querySelector(`[data-z="${stop.block}"]`);
    here?.classList.add(HERE);
    here?.scrollIntoView({ block: "center", behavior: "smooth" });
    // REACHED IS READ. The passage is on screen and named in the line; the ledger records exactly
    // that, for every file that touched it -- a passage half-acknowledged comes back tomorrow
    // saying the same thing.
    opts.markRead(stop.files);
    // A NEXT THAT GOES NOWHERE IS NOT OFFERED. At the last passage the walk is done; what remains
    // is a way out, which `close` already is.
    if (index === opts.stops.length - 1) next.remove();
  };

  const end = (): void => {
    leave();
    line.remove();
  };

  next.addEventListener("click", () => arrive(at + 1));
  close.addEventListener("click", end);
  arrive(0);

  return { close: end, yieldSlot: end };
};
