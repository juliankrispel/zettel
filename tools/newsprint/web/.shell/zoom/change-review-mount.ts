// tools/newsprint/web/.shell/zoom/change-review-mount.ts
//
// The stepper's surface: ONE LINE in the slot the "new" pill uses, and a rule in the gutter beside
// the passage it is on. `change-review.ts` decides what to walk; this walks it.
//
// ACCEPTING IS THE ONLY WRITE. Accepting the walk marks its transaction files read in
// the attention ledger -- the same set `record-marks.ts` projects the shelf's marks from, which is
// why reaching the last passage clears the row. Nothing here writes to the record: no transaction,
// no receipt, no "seen" flag of its own (ONE LEDGER).
//
// AND ONLY WHAT WAS REACHED. `markRead` is called per passage on arrival rather than once for the
// whole record at the start: a reader who opens the walk and closes it after one passage has read
// one passage, and tomorrow's shelf should still say so.
import { stepperLabel, stepperPlace, stepperSentence, type ChangeStop } from "./change-review.ts";

export interface ChangeReviewOptions {
  readonly host: HTMLElement;
  readonly stops: readonly ChangeStop[];
  /** Acknowledge a passage's files in the attention ledger. Called once per passage reached. */
  /**
   * Write these files to the attention ledger. Called ONCE, when the reader accepts the walk --
   * never on arrival.
   *
   * REVIEWING IS NOT READING (owner's ruling, 2026-09-24). Walking used to mark each passage as it
   * was reached, which made stepping back and forth consume the very changes the reader was still
   * looking at, and made leaving halfway a silent decision. One deliberate act clears them.
   */
  readonly markRead: (files: readonly string[]) => void;
  /** The reader accepted the walk: the caller acknowledges anything the walk could not reach. */
  readonly onAccepted?: () => void;
  /** The editor host, dimmed while the walk holds one passage. Absent means no dimming. */
  readonly dim?: HTMLElement | null;
  /** Every stop has been reached: there is nothing further this record can show. */
  /**
   * What this passage said before these writes, and what it says now -- for a rewrite only.
   *
   * Absent (or equal strings) means there is nothing to compare: an added passage has no previous
   * wording, and showing "Before: (nothing)" would be a statement about a version that never was.
   */
  /**
   * Where passages are looked up, when the walk renders its own surface.
   *
   * The review surface takes the editor's place while a walk is up, and the parked editor still
   * holds a block for every `data-z` the walk names -- earlier in document order. A page-wide
   * query would find those: scrolling a hidden element, lighting a passage nobody can see.
   */
  readonly root?: HTMLElement;
  /** Called when the walk ends, however it ends: the caller puts the editor back. */
  readonly onEnd?: () => void;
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
  // ICONS, NOT SENTENCES (owner, 2026-09-24: "lets not spell things out use icons instead for next
  // and close"). Two controls, both of them ordinary gestures a reader already knows: down to the
  // next thing, a cross to stop. The words stay as the accessible NAME and the hover title, so
  // nothing is lost to a reader who cannot see a glyph or is not sure what one means.
  const back = page.createElement("button");
  back.type = "button";
  back.className = "zoom-change-back";
  back.textContent = "↑";
  back.title = "Previous change";
  back.setAttribute("aria-label", "Previous change");
  const next = page.createElement("button");
  next.type = "button";
  next.className = "zoom-change-next";
  next.textContent = "↓";
  next.title = "Next change";
  next.setAttribute("aria-label", "Next change");
  const accept = page.createElement("button");
  accept.type = "button";
  accept.className = "zoom-change-accept";
  accept.textContent = "✓";
  accept.title = "Mark all these changes as reviewed";
  accept.setAttribute("aria-label", "Mark all these changes as reviewed");
  const close = page.createElement("button");
  close.type = "button";
  close.className = "zoom-change-close";
  close.textContent = "✕";
  close.title = "Close without marking these as reviewed";
  close.setAttribute("aria-label", "Close without marking these as reviewed");
  // WHERE THE WALK IS BELONGS WITH THE NAVIGATION, not with the attribution: "2 of 9" answers
  // "how much further", which is the question the two controls beside it answer too. The kicker is
  // then one statement -- who changed this, and when -- rather than a line with three clauses.
  const progress = page.createElement("span");
  progress.className = "zoom-change-place";
  const controls = page.createElement("div");
  controls.className = "zoom-change-controls";
  controls.append(back, next, accept, close, progress);
  const tail = page.createElement("span");
  tail.className = "zoom-change-tail";
  tail.setAttribute("aria-hidden", "true");
  line.append(label, controls, tail);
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
    progress.textContent = stepperPlace(index, opts.stops.length);
    // WHAT HAPPENED IS ON THE PAGE, NOT IN THE WORDS -- unless the page is not what you are
    // reading. The printed label says who and where; the accessible name says what, for a reader
    // who cannot see a struck passage.
    label.setAttribute("aria-label", stepperSentence(stop, index, opts.stops.length));
    leave();
    here = (opts.root ?? page).querySelector(`[data-z="${stop.block}"]`);
    here?.classList.add(HERE);
    // NEAR THE TOP, NOT THE MIDDLE: the line sits just above the passage, so bringing the passage
    // to the middle would leave the line stranded over the text above it.
    here?.scrollIntoView({ block: "start", behavior: "smooth" });

    // THE DIFF IS IN THE RECORD (owner's ruling, 2026-09-23): the surface behind this bubble
    // renders the passage with its removals struck where they stood and its additions marked, so
    // the bubble says who and how far along, and nothing the reader can already see.
    place();
    // NOTHING IS MARKED BY ARRIVING. Walking is looking, and a reader who steps back over a
    // passage has not read it twice, nor consumed it by passing through. `accept` is the one act
    // that writes.
    back.disabled = index === 0;
    // A NEXT THAT GOES NOWHERE IS NOT OFFERED. At the last passage what remains is to accept the
    // walk, or to leave it.
    next.disabled = index === opts.stops.length - 1;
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

  // ONCE, HOWEVER IT IS REACHED. Three paths end a walk -- the Close button, the caller's own
  // `close()`, and the reply review claiming the slot -- and they overlap: a caller that closes
  // after the reader already did would otherwise put the editor back a second time, over whatever
  // the next walk had just set up.
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    opts.onEnd?.();
    opts.dim?.classList.remove("zoom-walking");
    leave();
    win.removeEventListener("scroll", place, true);
    win.removeEventListener("resize", place);
    frame.removeEventListener("transitionend", settle);
    watcher?.disconnect();
    line.remove();
  };

  back.addEventListener("click", () => arrive(at - 1));
  next.addEventListener("click", () => arrive(at + 1));
  // ONE DELIBERATE ACT, AND IT TAKES THE WHOLE WALK -- not the passages that happened to be
  // visited. "I have reviewed these" is a statement about the record's changes, and a reader who
  // read four of seven and judged the rest not worth visiting has still reviewed them.
  accept.addEventListener("click", () => {
    opts.markRead([...new Set(opts.stops.flatMap((stop) => stop.files))]);
    opts.onAccepted?.();
    end();
  });
  close.addEventListener("click", end);
  win.addEventListener("scroll", place, true);
  win.addEventListener("resize", place);
  arrive(0);

  return { close: end, yieldSlot: end };
};
