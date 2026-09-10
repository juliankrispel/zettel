// The aperture: the real document closes around its passage, then opens on the climb.
import { type ConversationLevel, type Level, type PassageLevel } from "./levels.ts";
import { selectorFor } from "../../thread-class.ts";

/** The direction a level change travels in, or null when it is not a travel at all. */
export type Direction = "in" | "out";

// Only the document ↔ pinned-passage edge travels. Both levels share the same window;
// a branch instead has a turn at its head.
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
  let aperture: { document: Box; passage: Box; scale: number } | null = null;
  const wasInert = editor.inert;
  const still = (): boolean => win.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  const clearArrival = (): void => { delete opts.arrivalHost.dataset["zoomArrival"]; };
  const onArrivalEnd = (event: AnimationEvent): void => {
    if (event.animationName === "zoom-rule-draw") clearArrival();
  };
  opts.arrivalHost.addEventListener("animationend", onArrivalEnd);

  const cancel = (): void => {
    win.cancelAnimationFrame(frame);
    running?.cancel();
    running = null;
    clearArrival();
  };
  const release = (): void => {
    aperture = null;
    delete editor.dataset["aperture"];
    for (const name of ["--aperture-left", "--aperture-top", "--aperture-width", "clip-path", "transform", "transform-origin"]) {
      editor.style.removeProperty(name);
    }
    editor.inert = wasInert;
  };
  const animate = (from: Keyframe, to: Keyframe, duration: number, finish = (): void => {}): void => {
    if (still() || duration === 0) { finish(); return; }
    const animation = editor.animate([from, to], { duration, easing: opts.easing() });
    running = animation;
    animation.addEventListener("finish", () => {
      if (running !== animation) return;
      running = null;
      finish();
    }, { once: true });
  };
  const pin = (): void => {
    const header = opts.headerOf();
    if (aperture === null || header === null) return;
    const { document: box, passage: p, scale } = aperture;
    const slot = header.getBoundingClientRect();
    editor.style.transform = `translate(${slot.left - box.left - p.left * scale}px, ${slot.top - box.top - p.top * scale}px) scale(${scale})`;
  };
  const close = (level: ConversationLevel | PassageLevel): Box | null => {
    const header = opts.headerOf();
    if (header === null) { release(); editor.hidden = true; return null; }
    // Temporarily remove only the transform to measure live text in document coordinates.
    editor.style.transform = "none";
    const box = editor.getBoundingClientRect();
    const source = sourceBox(editor, level);
    if (source === null || source.width <= 0 || source.height <= 0 || box.width <= 0) {
      release(); editor.hidden = true; header.style.height = "0px"; return null;
    }
    const p = { ...source, left: source.left - box.left, top: source.top - box.top };
    const scale = Number.parseFloat(win.getComputedStyle(editor).getPropertyValue("--aperture-scale")) || 1;
    aperture = { document: box, passage: p, scale };
    for (const [name, value] of Object.entries({ left: box.left, top: box.top, width: box.width })) {
      editor.style.setProperty(`--aperture-${name}`, `${value}px`);
    }
    editor.dataset["aperture"] = "";
    editor.hidden = false;
    editor.inert = true;
    header.style.height = `${p.height * scale}px`;
    editor.style.clipPath = `inset(${p.top}px ${box.width - p.left - p.width}px ${box.height - p.top - p.height}px ${p.left}px)`;
    pin();
    return source;
  };
  const refresh = (): void => {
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

  return {
    render(next, paint) {
      const from = previous;
      const direction = from === null ? null : directionOf(from, next);
      // Capture the actual painted frame before cancelling, including an interrupted descent.
      const style = win.getComputedStyle(editor);
      const outgoing = aperture === null ? null : {
        box: editor.getBoundingClientRect(), clipPath: style.clipPath, document: aperture.document, passage: aperture.passage,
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
            { clipPath: "inset(0px 0px 0px 0px)", transform: opening },
            { clipPath: editor.style.clipPath, transform: editor.style.transform },
            opts.duration(), refresh,
          );
        });
      } else if (direction === "out" && outgoing !== null && !still()) {
        editor.inert = true;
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
            { clipPath, transform: `translate(${outgoing.box.left - target.left - dx * scale}px, ${outgoing.box.top - target.top - dy * scale}px) scale(${scale})` },
            { clipPath: "inset(0px 0px 0px 0px)", transform: "none" },
            opts.duration() * 5 / 6, release,
          );
        });
      }
    },
    refresh,
    destroy() {
      cancel();
      release();
      resize?.disconnect();
      win.removeEventListener("scroll", pin);
      win.removeEventListener("resize", refresh);
      opts.arrivalHost.removeEventListener("animationend", onArrivalEnd);
    },
  };
};
