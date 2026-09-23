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
import type { DiffPiece } from "@zettel/projection";

export interface ChangeReviewOptions {
  readonly host: HTMLElement;
  readonly stops: readonly ChangeStop[];
  /** Acknowledge a passage's files in the attention ledger. Called once per passage reached. */
  readonly markRead: (files: readonly string[]) => void;
  /** The editor host, dimmed while the walk holds one passage. Absent means no dimming. */
  readonly dim?: HTMLElement | null;
  /** Every stop has been reached: there is nothing further this record can show. */
  readonly onWalked?: () => void;
  /**
   * What this passage said before these writes, and what it says now -- for a rewrite only.
   *
   * Absent (or equal strings) means there is nothing to compare: an added passage has no previous
   * wording, and showing "Before: (nothing)" would be a statement about a version that never was.
   */
  /**
   * WHAT THIS PASSAGE SAID BEFORE THE WRITES THIS READER HAS NOT SEEN — as the diff reading's own
   * pieces, never a reconstruction.
   *
   * Absent for a stop that only ADDED text: there is no previous wording, and "was (nothing)"
   * would be a statement about a version that never existed.
   */
  readonly wording?: (stop: ChangeStop) => readonly DiffPiece[] | null;
}

export interface ChangeReview {
  /** End the walk: the line goes, the gutter rule goes, nothing is written. */
  close(): void;
  /** The reply review is claiming the slot; stand down (spec: only one review owns Next). */
  yieldSlot(): void;
}

const HERE = "zoom-change-here";

/** Back up to a word boundary, at most `words` words, so a fragment starts where a word does. */
const backTo = (text: string, at: number, words: number): number => {
  let cursor = at;
  for (let taken = 0; taken < words && cursor > 0; taken += 1) {
    const space = text.lastIndexOf(" ", Math.max(0, cursor - 2));
    if (space < 0) return 0;
    cursor = space + 1;
  }
  return cursor;
};

/** Forward to a word boundary, at most `words` words. */
const onTo = (text: string, at: number, words: number): number => {
  let cursor = at;
  for (let taken = 0; taken < words && cursor < text.length; taken += 1) {
    const space = text.indexOf(" ", cursor + 1);
    if (space < 0) return text.length;
    cursor = space;
  }
  return cursor;
};

/**
 * WHAT WENT, WITH JUST ENOUGH OF WHAT IT SAT IN.
 *
 * Three versions of this were wrong on screen before this one. The whole old passage with changed
 * words struck read as confetti; the whole old passage plain asked the reader to read the same
 * paragraph twice; the removals ALONE came out as "was on day one … are asked to" -- true, and
 * meaningless, because the words a sentence loses are often the ones that only mean anything in
 * place (owner, 2026-09-23).
 *
 * So: each removal shown struck, inside a few words of its own context, fragments joined by an
 * ellipsis. Enough to recognise where in the sentence it was; not so much that the sentence is
 * republished. A passage whose whole text went has no context to show, so it is shown plain --
 * there, repeating it IS the information.
 */
const CONTEXT_WORDS = 3;

/** The last `words` words of a run of unchanged text, with a leading ellipsis if it was cut. */
const tailOf = (text: string, words: number): string => {
  const from = backTo(text, text.length, words);
  return from > 0 ? `… ${text.slice(from)}` : text;
};

/** The first `words` words, with a trailing ellipsis if there is more after them. */
const headOf = (text: string, words: number): string => {
  const to = onTo(text, 0, words);
  return to < text.length ? `${text.slice(0, to)} …` : text;
};

const previousWording = (page: Document, pieces: readonly DiffPiece[]): HTMLElement | null => {
  const changed = pieces.filter((piece) => piece.kind === "changed");
  if (changed.length === 0 || changed.every((piece) => piece.kind === "changed" && piece.old === "")) return null;
  const quote = page.createElement("p");
  quote.className = "zoom-change-diff";
  const said = page.createElement("span");
  said.className = "zoom-change-was";
  said.textContent = "was";
  quote.append(said);

  // A FEW WORDS EITHER SIDE, NEVER THE PARAGRAPH. Printing every unchanged piece would republish
  // the passage sitting directly beneath the bubble -- "asking the user to read two things twice"
  // (owner, on screen, 2026-09-22). Printing the removals alone read as nonsense ("was the"), for
  // the opposite reason: the words a sentence loses often mean nothing out of place.
  pieces.forEach((piece, at) => {
    if (piece.kind === "changed") {
      if (piece.old === "") return;   // a pure addition has no previous wording to quote
      const gone = page.createElement("del");
      gone.textContent = piece.old;
      quote.append(gone);
      return;
    }
    const after = pieces[at + 1];
    const before = pieces[at - 1];
    if (before?.kind === "changed" && after?.kind === "changed") {
      // Between two changes: keep it whole rather than eliding its middle, which would cut the
      // one stretch of text that shows how the two changes relate.
      quote.append(piece.text);
    } else if (before?.kind === "changed") {
      quote.append(headOf(piece.text, CONTEXT_WORDS));
    } else if (after?.kind === "changed") {
      quote.append(tailOf(piece.text, CONTEXT_WORDS));
    }
  });
  return quote;
};

export const mountChangeReview = (opts: ChangeReviewOptions): ChangeReview => {
  const page = opts.host.ownerDocument;
  const win = page.defaultView!;
  // NOTHING TO SHOW IS NOT AN EMPTY WALK. A record whose changes this reader has already read
  // mounts no line rather than a line saying "0 of 0", which would be a control with no subject.
  if (opts.stops.length === 0) return { close: () => {}, yieldSlot: () => {} };

  opts.dim?.classList.add("zoom-walking");
  const line = page.createElement("nav");
  line.className = "zoom-change-navigation";
  line.setAttribute("aria-label", "Changes in this record");
  // THE BUBBLE'S THREE PARTS, in the order the component board rules (Colophon quiet, Components
  // — change awareness): who changed it (context, small and muted), what it said before (the
  // content, in the document's own face), then the acts. A tail points at the passage's tick.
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
  const controls = page.createElement("div");
  controls.className = "zoom-change-controls";
  controls.append(next, close);
  const tail = page.createElement("span");
  tail.className = "zoom-change-tail";
  tail.setAttribute("aria-hidden", "true");
  line.append(label, controls, tail);
  opts.host.append(line);

  let at = -1;
  let here: Element | null = null;
  let diff: Element | null = null;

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
    // NEAR THE TOP, NOT THE MIDDLE: the line sits just above the passage, so bringing the passage
    // to the middle would leave the line stranded over the text above it.
    here?.scrollIntoView({ block: "start", behavior: "smooth" });

    // ONLY WHAT IT SAID BEFORE. The first version of this showed Before AND After, which meant
    // reading the same paragraph twice -- the After was the passage sitting directly beneath the
    // card, in the document, where it already was. "It is terrible" (owner, on screen,
    // 2026-09-22), and rightly: the new wording is not news to somebody looking straight at it.
    diff?.remove();
    diff = null;
    const wording = stop.kind === "rewrote" ? opts.wording?.(stop) ?? null : null;
    const was = wording === null ? null : previousWording(page, wording);
    if (was !== null) {
      diff = was;
      line.insertBefore(was, controls);
    }
    // The hairline over the acts belongs to the quote: an addition has neither.
    controls.classList.toggle("has-quote", was !== null);
    place();
    // REACHED IS READ. The passage is on screen and named in the line; the ledger records exactly
    // that, for every file that touched it -- a passage half-acknowledged comes back tomorrow
    // saying the same thing.
    opts.markRead(stop.files);
    // A NEXT THAT GOES NOWHERE IS NOT OFFERED. At the last passage the walk is done; what remains
    // is a way out, which `close` already is.
    if (index === opts.stops.length - 1) {
      next.remove();
      opts.onWalked?.();
    }
  };

  /**
   * The line follows the passage it is about (owner, 2026-09-22: "closer to where the change is").
   *
   * ANCHORED, BUT ONLY WHILE WALKING. The zoom shell retired anchored positioning with the margin
   * lane, and this does not bring it back: nothing here outlives `Close changes`, and there is at
   * most one of them on the page. Falls back to the slot at the top when the passage is off screen
   * or missing, so the walk is never speaking from somewhere the reader cannot see.
   */
  const place = (): void => {
    const rect = here?.getBoundingClientRect();
    if (rect === undefined || rect.bottom < 0 || rect.top > win.innerHeight) {
      line.classList.remove("is-anchored");
      line.style.removeProperty("top");
      line.style.removeProperty("left");
      return;
    }
    line.classList.add("is-anchored");
    // BELOW THE TOP BAR, NOT MERELY INSIDE THE WINDOW. Clamping to the viewport put a tall card
    // under the bar, where its first line -- the one naming who changed what -- was cut off, and
    // over the record's title (seen on screen, 2026-09-22).
    const bar = page.getElementById("zoom-topbar")?.getBoundingClientRect().bottom ?? 0;
    const ceiling = bar + 8;
    const height = line.offsetHeight;
    // ONE STROKE, NOT TWO THINGS (owner, 2026-09-22: "what if popover and mark were really one
    // visual element"). The card's left edge carries the same 2px rule the passage does, at the
    // same x, and the two meet flush -- so what the reader sees is a single line running down the
    // margin, widening into the sentence that says who changed what. The gutter offset is the
    // rule's own (`.zoom-change-here::before`, -16px), read from CSS so the two cannot drift.
    const gutter = Number.parseFloat(
      win.getComputedStyle(line).getPropertyValue("--change-gutter") || "16",
    );

    // IN THE MARGIN, BESIDE THE PASSAGE -- never over the text, and RIGHT-ALIGNED to the reading
    // column so it sits close to the words it speaks for rather than out at the window's edge.
    // The tail points at the tick beside the passage's first line: bubble and mark are one thing
    // (owner, 2026-09-22; component board "Change bubble").
    // ANCHORED BY ITS RIGHT EDGE, NOT BY A LEFT EDGE PLUS A WIDTH. Computing `left + width` meant
    // any disagreement about padding or max-width pushed the bubble INTO the reading column, which
    // is exactly what it exists to avoid (seen on screen, 2026-09-23). Pinning the right edge makes
    // the overlap unconstructible: the tail's own overhang is subtracted too, so the point stops
    // short of the text rather than touching it.
    // The tail juts ~8.5px past the bubble's right edge; this is that plus daylight, so the point
    // stops well short of the text rather than grazing it (owner: "the bubble seems to overlap").
    const TAIL = 22;
    const rightEdge = rect.left - gutter - TAIL;
    const room = rightEdge - 24;
    const wide = room >= 280;
    line.classList.toggle("is-margin", wide);
    if (wide) {
      line.style.removeProperty("width");
      line.style.left = "auto";
      line.style.right = `${Math.max(8, win.innerWidth - rightEdge)}px`;
      // LEVEL WITH THE TICK, not with the passage's top. The tail's point sits 14px + half its
      // turned height (~8.5px) below the bubble's top, and the tick's own middle is ~12px below
      // the passage's top -- so the bubble rides 10px higher than the text it speaks for.
      const top = Math.max(ceiling, Math.min(rect.top - 10, win.innerHeight - height - 8));
      line.style.top = `${top}px`;
      // THE TAIL FOLLOWS THE PASSAGE, NOT THE BUBBLE. Near the foot of a record the bubble has to
      // ride up to stay on screen, and a tail fixed 14px from its top then points at blank paper
      // (owner, on screen, 2026-09-23). It is placed against the passage's own first line, and
      // kept inside the bubble so it never floats off an edge.
      const wanted = rect.top + 4 - top;
      tail.style.top = `${Math.min(Math.max(10, wanted), Math.max(10, height - 22))}px`;
      return;
    }
    line.style.removeProperty("right");
    tail.style.removeProperty("top");
    // NO MARGIN TO HANG IN (a narrow window): above the passage when there is room, below it when
    // there is not -- flush either way, so the stroke stays unbroken.
    line.style.removeProperty("width");
    const above = rect.top - height;
    const below = Math.min(rect.bottom, win.innerHeight - height - 8);
    line.style.top = `${Math.max(ceiling, above >= ceiling ? above : below)}px`;
    line.style.left = `${rect.left - gutter}px`;
  };

  // THE PAGE MOVES WITHOUT THE WINDOW RESIZING. "Show changes" closes the shelf and starts the
  // walk in the same breath, and that close animates `#zoom-frame`'s margin over `--travel`: the
  // passage travels the whole way while `scroll` and `resize` stay silent, so the bubble kept the
  // position the page had BEFORE it moved -- over the text (owner, on screen, 2026-09-23).
  //
  // Watched by geometry rather than by knowing about the shelf: anything that moves the reading
  // column -- a pane opening, a font arriving late, the window's own chrome -- is the same event
  // to a bubble anchored beside a passage, and a list of causes is a list to keep up to date.
  const frame = page.getElementById("zoom-frame") ?? page.body;
  const settle = (): void => place();
  frame.addEventListener("transitionend", settle);
  const watcher = typeof win.ResizeObserver === "function" ? new win.ResizeObserver(settle) : null;
  watcher?.observe(frame);

  const end = (): void => {
    opts.dim?.classList.remove("zoom-walking");
    leave();
    diff?.remove();
    win.removeEventListener("scroll", place, true);
    win.removeEventListener("resize", place);
    frame.removeEventListener("transitionend", settle);
    watcher?.disconnect();
    line.remove();
  };

  next.addEventListener("click", () => arrive(at + 1));
  close.addEventListener("click", end);
  win.addEventListener("scroll", place, true);
  win.addEventListener("resize", place);
  arrive(0);

  return { close: end, yieldSlot: end };
};
