// The aperture: the real document closes around its passage, then opens on the climb.
import { type ConversationLevel, type Level, type PassageLevel } from "./levels.ts";
import { selectorFor } from "../../thread-class.ts";

/** The direction a level change travels in, or null when it is not a travel at all. */
export type Direction = "in" | "out";

// Passage direction only. Branch direction is decided by the actual shared turn below;
// a URL alone cannot establish that two branch pages share a visible turn.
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
  readonly arrivalHost: HTMLElement;
  readonly headerOf: () => HTMLElement | null;
  readonly duration: () => number;
  readonly easing: () => string;
  /** A record swap owns the page geometry until its independent drift lands. */
  readonly suspended?: () => boolean;
}

export interface Travel {
  render(next: Level, paint: (level: Level) => void): void;
  refresh(): void;
  destroy(): void;
}

// One rendered document, held at its original width. The sticky slot supplies the viewport
// position; the clip and transform carry the real mark there without reflowing its paragraph.
export const mountPassageTravel = (opts: TravelOptions): Travel => {
  const { win, editorHost: editor } = opts;
  let previous: Level | null = null;
  let running: Animation | null = null;
  let frame = 0;
  let aperture: { document: Box; passage: Box; crop: Box; scale: number } | null = null;
  // Only links escape the inert document: transparent native anchors over its visible ink.
  // Keep targets across remeasurement so a pinned link retains keyboard focus.
  const links = editor.ownerDocument.createElement("div");
  links.className = "zoom-passage-links";
  links.setAttribute("role", "group");
  links.setAttribute("aria-label", "Quoted passage links");
  links.hidden = true;
  editor.ownerDocument.body.append(links);
  let linkBoxes: { target: HTMLAnchorElement; box: Box }[] = [];
  const targets = new Map<HTMLAnchorElement, HTMLAnchorElement[]>();
  // THE WINDOW FOLLOWS THE COLUMN WHEN THE COLUMN MOVES, AND ONLY THEN. The window is
  // `position: fixed`, so nothing carries it when the sidebar pushes the frame over: the
  // conversation slid and the passage stayed behind (130px adrift after one toggle, measured live
  // on 0.109.0). The reference is `#zoom-page` -- the reading column itself -- by its LAYOUT
  // position (the offsetLeft chain), recorded at each measurement. Layout is immune to the
  // transforms a flight applies to the editor; every attempt that read the editor's or the slot's
  // box instead caught a flight or an arrival mid-way and put the window 15-32px off. When the
  // column has not moved the offset is exactly 0, which is the window's behaviour before this.
  let columnAtClose: number | null = null;
  // Set only by the frame's own transition (the sidebar's push) since the last measurement: the
  // window adds the column's shift ONLY then, so an arrival -- which never moves the frame -- pins
  // exactly as it did before any of this, whatever transient it measures mid-flight.
  let frameMoved = false;
  const columnLeft = (): number | null => {
    const column = editor.parentElement;
    if (column === null || column.offsetParent === null) return null;
    let x = 0;
    for (let el: HTMLElement | null = column; el !== null; el = el.offsetParent as HTMLElement | null) x += el.offsetLeft;
    return x;
  };
  const columnShift = (): number => {
    const now = columnLeft();
    return now === null || columnAtClose === null ? 0 : now - columnAtClose;
  };
  const wasInert = editor.inert;
  const still = (): boolean => win.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  let travellingTurn: HTMLElement | null = null;
  const clearArrival = (): void => {
    delete opts.arrivalHost.dataset["zoomArrival"];
    delete opts.arrivalHost.dataset["zoomBranchArrival"];
    if (travellingTurn !== null) {
      delete travellingTurn.dataset["branchSubject"];
      travellingTurn.style.removeProperty("transform");
      travellingTurn = null;
    }
  };
  const onArrivalEnd = (event: AnimationEvent): void => {
    // A branch arrival is ended by `settleBranchArrival`, never by one element's animation.
    if (opts.arrivalHost.hasAttribute("data-zoom-branch-arrival")) return;
    if (event.animationName === "zoom-rule-draw") clearArrival();
  };
  // A BRANCH ARRIVAL ENDS WHEN EVERYTHING IT STARTED HAS FINISHED -- not when one named element's
  // animation ends. It used to end on the crumb's `zoom-level-hold`; the per-segment crumb (0.104.0)
  // removed that animation, nothing ended the arrival any more, and the returning turn kept
  // `data-branch-subject` (z-index 22) for the life of the page: scrolled under the pinned passage
  // (z-index 20), its text painted OVER the passage. Finite animations only -- an infinite one
  // would never settle. A newer arrival supersedes the wait of an older one.
  let branchArrivals = 0;
  const settleBranchArrival = (): void => {
    const token = ++branchArrivals;
    // Two frames: the hold and travel animations this arrival triggers exist only once styles apply.
    win.requestAnimationFrame(() => win.requestAnimationFrame(() => {
      if (token !== branchArrivals) return;
      const running = typeof opts.arrivalHost.getAnimations === "function"
        ? opts.arrivalHost.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations !== Infinity)
        : [];
      void Promise.allSettled(running.map((a) => a.finished)).then(() => {
        if (token === branchArrivals && opts.arrivalHost.hasAttribute("data-zoom-branch-arrival")) clearArrival();
      });
    }));
  };
  opts.arrivalHost.addEventListener("animationend", onArrivalEnd);

  const cancel = (): void => {
    win.cancelAnimationFrame(frame);
    running?.cancel();
    running = null;
    clearArrival();
  };
  const subject = (level: ConversationLevel | PassageLevel): void => {
    for (const el of editor.querySelectorAll<HTMLElement>("[data-aperture-subject]")) delete el.dataset["apertureSubject"];
    for (const el of editor.querySelectorAll<HTMLElement>(selectorFor(level.handle))) el.dataset["apertureSubject"] = "";
  };
  const release = (): void => {
    for (const el of editor.querySelectorAll<HTMLElement>("[data-aperture-subject]")) delete el.dataset["apertureSubject"];
    aperture = null;
    links.hidden = true;
    links.replaceChildren();
    targets.clear();
    linkBoxes = [];
    delete editor.dataset["aperture"];
    for (const name of ["--aperture-left", "--aperture-top", "--aperture-width", "clip-path", "transform", "transform-origin", "--aperture-focus"]) {
      editor.style.removeProperty(name);
    }
    editor.inert = wasInert;
  };
  const animate = (from: Keyframe, to: Keyframe, duration: number, finish = (): void => {}, element = editor): void => {
    if (still() || duration === 0) { finish(); return; }
    const animation = element.animate([from, to], { duration, easing: opts.easing() });
    running = animation;
    links.hidden = true;
    animation.addEventListener("finish", () => {
      if (running !== animation) return;
      running = null;
      finish();
      pin();
    }, { once: true });
  };
  const pin = (): void => {
    const header = opts.headerOf();
    if (aperture === null || header === null) return;
    const { document: box, crop: p, scale } = aperture;
    const slot = header.getBoundingClientRect();
    // HORIZONTALLY THE WINDOW STAYS IN THE DOCUMENT'S OWN COLUMN; only its height is carried into
    // the slot. The crop is the full text column, which is 112px wider than the conversation's
    // slot, so mapping the crop onto the slot's left edge (as the first aperture did) shoved every
    // line 56px sideways. Anchoring the crop at its own document x means the text never moves
    // across the page at all -- the aperture closes around the paragraph's lines, and the block
    // slides straight up into the header. At scale 1 that horizontal term is exactly zero.
    const dx = frameMoved ? columnShift() : 0;
    editor.style.transform = `translate(${p.left * (1 - scale) + dx}px, ${slot.top - box.top - p.top * scale}px) scale(${scale})`;
    links.hidden = running !== null;
    for (const { target, box: rect } of linkBoxes) {
      target.style.left = `${box.left + p.left + dx + rect.left * scale}px`;
      target.style.top = `${slot.top + rect.top * scale}px`;
      target.style.width = `${rect.width * scale}px`;
      target.style.height = `${rect.height * scale}px`;
    }
  };
  const close = (level: ConversationLevel | PassageLevel): Box | null => {
    const header = opts.headerOf();
    if (header === null) { release(); editor.hidden = true; return null; }
    // Temporarily remove only the transform to measure live text in document coordinates.
    // Already pinned and the column has moved since: move the fixed box with it first, so what is
    // measured below is the column as it stands now.
    const shift = editor.hasAttribute("data-aperture") ? columnShift() : 0;
    const pinnedLeft = Number.parseFloat(editor.style.getPropertyValue("--aperture-left"));
    if (shift !== 0 && Number.isFinite(pinnedLeft)) editor.style.setProperty("--aperture-left", `${pinnedLeft + shift}px`);
    editor.style.transform = "none";
    const box = editor.getBoundingClientRect();
    const source = sourceBox(editor, level);
    if (source === null || source.width <= 0 || source.height <= 0 || box.width <= 0) {
      release(); editor.hidden = true; header.style.height = "0px"; return null;
    }
    const p = { ...source, left: source.left - box.left, top: source.top - box.top };
    const style = win.getComputedStyle(editor);
    const line = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5 || 24;
    // THE CONTEXT IS WHOLE LINES OF THE PASSAGE'S OWN BLOCK, and nothing from any other.
    //
    // The first version cropped to the passage's width plus 32px, so a short phrase got a window
    // about 225px wide and every context line was sliced mid-word at both edges -- and "one line
    // above" reached straight across the block boundary into the heading, leaving the bottom half
    // of "Overview" in the frame. Context sliced into fragments is not context. So horizontally the
    // crop is the containing block's full width (whole lines), and vertically it is one line either
    // side CLAMPED to that block, so a heading or a neighbouring paragraph can never leak in.
    const fragments = [...editor.querySelectorAll<HTMLElement>(selectorFor(level.handle))];
    const blocks = [...new Set(fragments.map((el) =>
      el.closest<HTMLElement>("p, li, blockquote, h1, h2, h3, h4, h5, h6, pre, td, figcaption") ?? el))];
    const blockBox = unionOf(blocks.map((el) => el.getBoundingClientRect()))
      ?? { left: box.left, top: source.top, width: box.width, height: source.height };
    const b = { left: blockBox.left - box.left, top: blockBox.top - box.top, width: blockBox.width, height: blockBox.height };
    const top = Math.max(b.top, p.top - line);
    const bottom = Math.min(b.top + b.height, p.top + p.height + line);
    const crop = { left: b.left, top, width: b.width, height: bottom - top };
    // NEVER SMALLER THAN THE DOCUMENT. The cap is the document's own column, not the slot: a
    // full-column crop fitted to the narrower slot would need a scale of about 0.83, which shrinks
    // the text as the reader zooms IN. Context exists to be read, and it was written to be read at
    // document size, so a full-width crop comes out at exactly 1.
    const scale = Math.min(
      Number.parseFloat(style.getPropertyValue("--aperture-scale")) || 1,
      box.width / crop.width,
    );
    linkBoxes = [];
    const visible = new Set<HTMLAnchorElement>();
    for (const source of new Set(blocks.flatMap(block => [...block.querySelectorAll<HTMLAnchorElement>("a[href]")]))) {
      const held = targets.get(source) ?? [];
      let count = 0;
      for (const rect of source.getClientRects()) {
        const left = Math.max(rect.left - box.left, crop.left);
        const right = Math.min(rect.right - box.left, crop.left + crop.width);
        const top = Math.max(rect.top - box.top, crop.top);
        const bottom = Math.min(rect.bottom - box.top, crop.top + crop.height);
        if (right <= left || bottom <= top) continue;
        const target = held[count] ?? editor.ownerDocument.createElement("a");
        target.href = source.href;
        target.target = "_blank";
        target.rel = "noopener noreferrer";
        target.setAttribute("aria-label", source.textContent || source.href);
        // Wrapped links get a hit target per line, but only one keyboard stop.
        target.tabIndex = count === 0 ? 0 : -1;
        if (!target.isConnected) links.append(target);
        held[count++] = target;
        visible.add(source);
        linkBoxes.push({ target, box: { left: left - crop.left, top: top - crop.top, width: right - left, height: bottom - top } });
      }
      held.splice(count).forEach(target => target.remove());
      targets.set(source, held);
    }
    for (const [source, held] of targets) if (!visible.has(source)) {
      held.forEach(target => target.remove());
      targets.delete(source);
    }
    aperture = { document: box, passage: p, crop, scale };
    subject(level);
    editor.style.setProperty("--aperture-focus", "1");
    for (const [name, value] of Object.entries({ left: box.left, top: box.top, width: box.width })) {
      editor.style.setProperty(`--aperture-${name}`, `${value}px`);
    }
    columnAtClose = columnLeft();
    frameMoved = false;
    editor.dataset["aperture"] = "";
    editor.hidden = false;
    editor.inert = true;
    header.style.height = `${crop.height * scale}px`;
    editor.style.clipPath = `inset(${crop.top}px ${box.width - crop.left - crop.width}px ${box.height - crop.top - crop.height}px ${crop.left}px)`;
    pin();
    return source;
  };
  const refresh = (): void => {
    if (opts.suspended?.()) return;
    if (previous?.kind !== "conversation" && previous?.kind !== "passage") return;
    if (running !== null) return; // Refresh once more at landing; do not replace a flight mid-frame.
    editor.hidden = false;
    close(previous);
  };
  // Font loading and sidebar width changes can move the mark or slot without a commit.
  const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(refresh);
  resize?.observe(editor);
  resize?.observe(opts.arrivalHost);
  win.addEventListener("scroll", pin, { passive: true });
  win.addEventListener("resize", refresh);
  // Through a slide, every frame: the frame's `margin-left` transition moves the slot without a
  // resize the observer would see until it lands. Re-measured once it ends.
  let following = 0;
  const follow = (): void => { pin(); following = win.requestAnimationFrame(follow); };
  const onFrameTransition = (event: TransitionEvent): void => {
    if (event.target !== opts.arrivalHost) return;
    win.cancelAnimationFrame(following);
    if (event.type === "transitionrun") { frameMoved = true; following = win.requestAnimationFrame(follow); }
    else refresh();
  };
  for (const type of ["transitionrun", "transitionend", "transitioncancel"] as const) {
    opts.arrivalHost.addEventListener(type, onFrameTransition);
  }

  return {
    render(next, paint) {
      const from = previous;
      const direction = from === null ? null : directionOf(from, next);
      // A branch shares a TURN, never the passage. Prefer the turn being opened; on a climb
      // the old head is the shared one. DOM identity after paint is the continuity gate.
      const turns = from?.kind === "conversation" || from?.kind === "turn"
        ? [...opts.arrivalHost.querySelectorAll<HTMLElement>(".zoom-turn[data-handle]")] : [];
      const shared = (next.kind === "turn" ? turns.find((el) => el.dataset["handle"] === next.handle) : undefined)
        ?? (from?.kind === "turn" ? turns.find((el) => el.dataset["handle"] === from.handle) : undefined);
      const turnBefore = shared === undefined
        || shared.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) === false ? null : {
        element: shared, box: shared.getBoundingClientRect(), head: shared.hasAttribute("data-head"),
      };
      // Capture the actual painted frame before cancelling, including an interrupted descent.
      const style = win.getComputedStyle(editor);
      const outgoing = aperture === null ? null : {
        focus: style.getPropertyValue("--aperture-focus"), box: editor.getBoundingClientRect(), clipPath: style.clipPath, document: aperture.document, passage: aperture.passage,
      };
      cancel();
      release();
      previous = next;
      // Measure Level 0 before paint hides it; direct links must also lay it out to find the mark.
      editor.hidden = false;
      const documentBox = editor.getBoundingClientRect();
      const before = next.kind === "conversation" || next.kind === "passage" ? sourceBox(editor, next) : null;
      paint(next);
      if (next.kind === "conversation" || next.kind === "passage") {
        editor.hidden = false;
        // Fix the document before the level's scroll reset can move it away from its source.
        for (const [name, value] of Object.entries({ left: documentBox.left, top: documentBox.top, width: documentBox.width })) {
          editor.style.setProperty(`--aperture-${name}`, `${value}px`);
        }
        editor.dataset["aperture"] = "";
        const fixedSource = close(next);
        if (fixedSource === null) return;
        // A fixed formatting context can absorb a first child's collapsed margin. Keep the
        // actual mark at its pre-paint position, rather than assuming the editor's box is enough.
        const opening = before === null ? "none"
          : `translate(${before.left - fixedSource.left}px, ${before.top - fixedSource.top}px)`;
        if (direction === "in" && !still()) opts.arrivalHost.dataset["zoomArrival"] = "";
        // Router.go/popstate restores scroll after render returns. Only geometry waits, never paint.
        frame = win.requestAnimationFrame(() => {
          pin();
          if (direction === "in") animate(
            { clipPath: "inset(0px 0px 0px 0px)", transform: opening, "--aperture-focus": "0" },
            { clipPath: editor.style.clipPath, transform: editor.style.transform, "--aperture-focus": "1" },
            opts.duration(), refresh,
          );
        });
      } else if (direction === "out" && outgoing !== null && !still()) {
        if (from?.kind === "conversation" || from?.kind === "passage") subject(from);
        // NOT INERT ON THE WAY BACK. `release()` at the top of this render already made the
        // document live again, and re-arming it here made every click in the climb's 200ms land on
        // nothing -- a reader who presses Escape and immediately clicks a mark had the click
        // swallowed. Inert exists to stop editing THROUGH the aperture while the window is up; the
        // climb is the document returning, and it should answer the pointer the whole way. Hit
        // testing follows the transform, so a click during the reverse lands where it looks.
        editor.style.transformOrigin = "left top";
        frame = win.requestAnimationFrame(() => {
          const target = editor.getBoundingClientRect();
          const scale = outgoing.box.width / outgoing.document.width;
          const source = from?.kind === "conversation" || from?.kind === "passage" ? sourceBox(editor, from) : null;
          const dx = source === null ? 0 : source.left - target.left - outgoing.passage.left;
          const dy = source === null ? 0 : source.top - target.top - outgoing.passage.top;
          const [t = 0, r = t, b = t, l = r] = outgoing.clipPath.match(/-?[\d.]+(?=px)/g)?.map(Number) ?? [];
          const clipPath = `inset(${t + dy}px ${r + target.width - outgoing.document.width - dx}px ${b + target.height - outgoing.document.height - dy}px ${l + dx}px)`;
          animate(
            { clipPath, "--aperture-focus": outgoing.focus, transform: `translate(${outgoing.box.left - target.left - dx * scale}px, ${outgoing.box.top - target.top - dy * scale}px) scale(${scale})` },
            { clipPath: "inset(0px 0px 0px 0px)", transform: "none", "--aperture-focus": "0" },
            opts.duration() * 5 / 6, release,
          );
        });
      }
      if (turnBefore !== null && turnBefore.box.width > 0 && turnBefore.box.height > 0
        && turnBefore.element.isConnected
        && opts.arrivalHost.contains(turnBefore.element)
        && turnBefore.head !== turnBefore.element.hasAttribute("data-head") && !still()) {
        const turn = turnBefore.element;
        travellingTurn = turn;
        turn.dataset["branchSubject"] = "";
        opts.arrivalHost.dataset["zoomBranchArrival"] = "";
        settleBranchArrival();
        const offset = (): string => {
          const target = turn.getBoundingClientRect();
          return `translate(${turnBefore.box.left - target.left}px, ${turnBefore.box.top - target.top}px)`;
        };
        // Hold the ORIGINAL at its old position until scroll restoration finishes. Never show
        // one frame of the destination first; that would read as a snap followed by a rewind.
        turn.style.transform = offset();
        win.cancelAnimationFrame(frame);
        frame = win.requestAnimationFrame(() => {
          pin();
          turn.style.removeProperty("transform");
          animate({ transform: offset() }, { transform: "none" },
            opts.duration() * (turnBefore.head ? 5 / 6 : 1), () => {}, turn);
        });
      }
    },
    refresh,
    destroy() {
      cancel();
      release();
      links.remove();
      resize?.disconnect();
      win.removeEventListener("scroll", pin);
      win.removeEventListener("resize", refresh);
      opts.arrivalHost.removeEventListener("animationend", onArrivalEnd);
      win.cancelAnimationFrame(following);
      for (const type of ["transitionrun", "transitionend", "transitioncancel"] as const) {
        opts.arrivalHost.removeEventListener(type, onFrameTransition);
      }
    },
  };
};
