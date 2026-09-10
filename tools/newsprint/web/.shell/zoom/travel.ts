// THE PASSAGE TRAVELS. Spec `2026-09-07-zoom-shell.md` §11, board `2DQ-0`.
//
// Zoom is the metaphor of this whole shell and it was the one thing that never animated: a level
// change was a repaint, so the document was there, and then it was not, and a conversation stood
// in its place. That is a cut, not a zoom -- and it is the reason the way back had to be
// signposted at all.
//
// THE PASSAGE IS THE CONSTANT BETWEEN THE TWO LEVELS. The same words are a phrase inside a
// paragraph at Level 0 and the header at Level 2. So the passage is the element that moves, and
// it is the only one: everything else falls away or arrives, and nothing else travels.
//
// WHY THE DESTINATION MOVES AND NOT A CLONE. The obvious implementation flies a fixed-position
// copy of the text from the old rect to the new one. It is also the one that looks wrong: a clone
// has to reproduce the destination's font, weight, colour and wrapping exactly or the landing
// visibly swaps one element for another, and `.zoom-convo-passage` is styled by rules a clone
// does not inherit. Animating the real destination with a transform cannot disagree with itself.
//
// NO FILL MODE, DELIBERATELY. `element.animate()` defaults to `fill: "none"`, so the transform is
// gone the instant the flight ends and the header computes `transform: none` like any other
// element. The motion slice found the alternative the hard way: a fill of `both` leaves an
// identity `matrix(1, 0, 0, 1, 0, 0)` standing forever, which is a permanent stacking context and
// containing block -- an end state that changed, dressed up as one that had not.
//
// ONLY THE WAY IN TRAVELS SO FAR. §11 asks for the climb to be "the same run backwards", and this
// module does not do that yet -- see the note on the climb in `render`. What ships here is the
// descent, from the document to either page that pins the passage.

import { type ConversationLevel, type Level, type PassageLevel } from "./levels.ts";
import { selectorFor } from "../../thread-class.ts";

/** The direction a level change travels in, or null when it is not a travel at all. */
export type Direction = "in" | "out";

/**
 * Which way the passage travels between two levels, or null if it does not.
 *
 * THE EDGE THAT TRAVELS IS "THE DOCUMENT TO A PAGE THAT PINS THE PASSAGE", which is Level 1 and
 * Level 2 both. An earlier version of this function excluded Level 1 on the stated grounds that it
 * "is a list of conversations ... there is no shared element to carry across". That was false about
 * this codebase, and a passing test locked it in: `mountPassageHeader` builds ONE
 * `.zoom-convo-passage`, and `main.ts` hands that same instance to `mountConversationPage` AND
 * `mountPassagePage`. The passage is pinned at Level 1 exactly as it is at Level 2.
 *
 * It cost a real defect. A passage carrying TWO conversations routes to Level 1 (`levelForPassage`),
 * so on the record this was first demonstrated on, the paragraph-level marks cut while the
 * phrase-level marks travelled -- the same gesture animating or not depending on a count the reader
 * cannot see.
 *
 * STILL EXCLUDED, now for reasons that are true:
 *   - Level 1 <-> Level 2. The header is the SAME ELEMENT, carrying the same words, and it does not
 *     move between those levels. There is nothing to travel; it stays, which is already right.
 *   - Level 3. A branch's head is a TURN -- a person and their words -- not the passage. The
 *     passage header is not what changes across that edge.
 */
export const directionOf = (from: Level, to: Level): Direction | null => {
  const pinsPassage = (level: Level): boolean =>
    level.kind === "conversation" || level.kind === "passage";
  if (from.kind === "document" && pinsPassage(to)) return "in";
  if (pinsPassage(from) && to.kind === "document") return "out";
  return null;
};

/** The subset of `DOMRect` this module reads. Kept structural so tests need no layout engine. */
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The transform that puts the destination where the source was. */
export interface Flight {
  readonly dx: number;
  readonly dy: number;
  readonly scale: number;
}

/**
 * The FLIP arithmetic: what transform lands the destination on top of the source.
 *
 * Returns null when either box has no area. A zero-area source is not a passage the reader can
 * see -- a mark scrolled out of view, a header measured before layout -- and travelling from it
 * would fling the header in from a corner. Null means "render, do not animate", which is exactly
 * what should happen when there is nothing to travel from.
 *
 * SCALE COMES FROM WIDTH ALONE. Using height would fight wrapping: the same words occupy two
 * lines mid-paragraph and one line as a header, so the height ratio describes the reflow rather
 * than the type-size change the reader actually perceives.
 */
export const flightBetween = (from: Box, to: Box): Flight | null => {
  if (from.width <= 0 || from.height <= 0 || to.width <= 0 || to.height <= 0) return null;
  return { dx: from.left - to.left, dy: from.top - to.top, scale: from.width / to.width };
};

/** The transform string for a flight's opening frame. `transform-origin` must be `left top`. */
export const openingFrame = (flight: Flight): string =>
  `translate(${flight.dx}px, ${flight.dy}px) scale(${flight.scale})`;

/**
 * The union of every fragment of one conversation's mark.
 *
 * A conversation's mark is not one box. `marks.ts` paints a fragment per run the anchor crosses,
 * so a passage spanning a line break is two elements, and a passage overlapped by a second
 * conversation is three. The reader sees one passage, so the travel starts from the union of what
 * they see, not from `fragments[0]` -- which on a wrapped passage is the tail end of a line.
 */
export const unionOf = (boxes: readonly Box[]): Box | null => {
  if (boxes.length === 0) return null;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const b of boxes) {
    left = Math.min(left, b.left);
    top = Math.min(top, b.top);
    right = Math.max(right, b.left + b.width);
    bottom = Math.max(bottom, b.top + b.height);
  }
  return { left, top, width: right - left, height: bottom - top };
};

/**
 * The mark fragments the level names, measured and unioned.
 *
 * ONE SELECTOR SERVES BOTH LEVELS. A conversation level's handle is a thread's and a passage
 * level's is a passage's, but `selectorFor` is the same mechanism for either -- `passage.ts`'s
 * `conversationsOnPassage` already resolves a passage handle through it, which is what makes this
 * widening a type change rather than a second lookup.
 */
export const sourceBox = (
  editorHost: HTMLElement,
  level: ConversationLevel | PassageLevel,
): Box | null => {
  const fragments = [...editorHost.querySelectorAll<HTMLElement>(selectorFor(level.handle))];
  return unionOf(fragments.map((el) => el.getBoundingClientRect()));
};

export interface TravelOptions {
  readonly win: Window;
  readonly editorHost: HTMLElement;
  /** Permanent wrapper of the pinned header and conversation body. */
  readonly arrivalHost: HTMLElement;
  /** Where the passage stands once the conversation is painted. */
  readonly headerOf: () => HTMLElement | null;
  /** Duration in ms. Read at each flight so this cannot drift from the `--travel` token. */
  readonly duration: () => number;
  readonly easing: () => string;
}

export interface Travel {
  /** Run `paint`, travelling the passage across it when the two levels share one. */
  render(next: Level, paint: (level: Level) => void): void;
  destroy(): void;
}

export const mountPassageTravel = (opts: TravelOptions): Travel => {
  const { win } = opts;
  let previous: Level | null = null;
  let running: Animation | null = null;
  let releaseDocument = (): void => {};

  const clearArrival = (): void => { delete opts.arrivalHost.dataset["zoomArrival"]; };
  const onArrivalEnd = (event: AnimationEvent): void => {
    if (event.animationName === "zoom-rule-draw") clearArrival();
  };
  opts.arrivalHost.addEventListener("animationend", onArrivalEnd);

  const clear = (): void => {
    running?.cancel();
    running = null;
    releaseDocument();
    clearArrival();
  };

  // Keep the real editor: a clone would lose its inherited dress or duplicate its IDs.
  // Fixed viewport bounds preserve the outgoing scroll position without deferring the paint.
  const fallAway = (box: Box, handle: string): void => {
    const editor = opts.editorHost;
    const lifted = [...editor.querySelectorAll<HTMLElement>(selectorFor(handle))];
    for (const mark of lifted) mark.dataset["lifted"] = "";
    const wasInert = editor.inert;
    editor.inert = true;
    for (const [name, value] of Object.entries({ left: box.left, top: box.top, width: box.width })) {
      editor.style.setProperty(`--fall-${name}`, `${value}px`);
    }
    editor.dataset["falling"] = "";
    const end = (event: AnimationEvent): void => {
      if (event.target === editor && event.animationName === "zoom-document-away") releaseDocument();
    };
    editor.addEventListener("animationend", end);
    releaseDocument = () => {
      editor.removeEventListener("animationend", end);
      delete editor.dataset["falling"];
      for (const mark of lifted) delete mark.dataset["lifted"];
      for (const name of ["left", "top", "width"]) editor.style.removeProperty(`--fall-${name}`);
      editor.inert = wasInert;
      releaseDocument = () => {};
    };
  };

  // REDUCED MOTION IS ASKED AT EVERY FLIGHT, NOT CACHED AT MOUNT. The preference can change while
  // the page is open -- macOS flips it live from System Settings -- and a reader who turns it on
  // mid-session is asking for it to take effect now, not at the next reload.
  const still = (): boolean =>
    win.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

  const fly = (from: Box, target: HTMLElement): void => {
    const flight = flightBetween(from, target.getBoundingClientRect());
    if (flight === null) return;
    running?.cancel();
    const animation = target.animate(
      [
        { transform: openingFrame(flight), transformOrigin: "left top" },
        { transform: "none", transformOrigin: "left top" },
      ],
      { duration: opts.duration(), easing: opts.easing() },
    );
    running = animation;
    animation.addEventListener("finish", () => {
      if (running === animation) running = null;
    }, { once: true });
  };

  return {
    render(next, paint) {
      clear();
      const from = previous;
      previous = next;

      // THE FIRST RENDER NEVER TRAVELS. `createLevelRouter` paints synchronously from inside its
      // own constructor, and a page opened directly on `#c/<handle>` has no Level 0 behind it to
      // have come from -- there is no source rect, and flying from nothing is worse than a cut.
      const direction = from === null ? null : directionOf(from, next);
      if (direction === null || still()) { paint(next); return; }

      // THE CLIMB IS NOT IMPLEMENTED, and this is a scope cut rather than a design decision.
      // Reversing the run needs the paint DEFERRED until the header has travelled back down --
      // otherwise there is nothing left on screen to animate, because `paint` has already removed
      // it. Deferring collides with `createLevelRouter`, which restores the scroll offset
      // immediately after `render` returns on `popstate`; a late paint would land after that
      // restore and scroll the reader to the wrong place. Doing it properly means teaching the
      // router to wait, which is a change to a file another branch is rewriting. Until then the
      // climb is a cut, exactly as it was before this module existed.
      if (direction === "out") { paint(next); return; }

      // MEASURE BEFORE THE PAINT, because the paint is what destroys the thing being measured.
      const before = sourceBox(opts.editorHost, next as ConversationLevel | PassageLevel);
      const documentBox = opts.editorHost.getBoundingClientRect();
      paint(next);
      if (before === null) return;

      const header = opts.headerOf();
      if (header === null || flightBetween(before, header.getBoundingClientRect()) === null) return;
      fallAway(documentBox, (next as ConversationLevel | PassageLevel).handle);
      // Page arrival belongs to the permanent host, not to markArrivals' new-reply stamps.
      // A refresh replaces its children, so this rises once even if a commit lands in flight.
      opts.arrivalHost.dataset["zoomArrival"] = "";
      fly(before, header);
    },
    destroy() {
      clear();
      opts.arrivalHost.removeEventListener("animationend", onArrivalEnd);
    },
  };
};
