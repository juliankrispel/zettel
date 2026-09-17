export type PassageHighlightTarget = HTMLElement | Range;

export interface PassageMarker {
  /** Replace the current arrival cue with a highlight over this element or exact DOM range. */
  mark(target: PassageHighlightTarget): void;
  /** Remove the current cue while keeping this marker ready for reuse. */
  clear(): void;
  /** Remove the current cue during owner teardown. */
  destroy(): void;
}

interface HighlightRegistryLike {
  set(name: string, highlight: object): void;
  delete(name: string): boolean;
}

type HighlightConstructor = new (...ranges: AbstractRange[]) => object;

const HIGHLIGHT_NAME = "passage-arrival";
const HIGHLIGHT_ALPHA = "--passage-highlight-alpha";
// The theme decides pigment and opacity. The animation is only a 0..1 envelope, which prevents a
// JavaScript opacity chosen for paper from becoming an opaque slab in the darkroom palette.
const HIGHLIGHT_STRENGTH = "1";

const prefersReducedMotion = (doc: Document): boolean =>
  doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

const isRange = (target: PassageHighlightTarget): target is Range =>
  typeof Range !== "undefined" && target instanceof Range;

const rangeFor = (target: PassageHighlightTarget): Range => {
  if (isRange(target)) return target.cloneRange();
  const range = target.ownerDocument.createRange();
  range.selectNodeContents(target);
  return range;
};

const hostFor = (target: PassageHighlightTarget, range: Range): HTMLElement => {
  if (!isRange(target)) return target;
  const common = range.commonAncestorContainer;
  if (common.nodeType === Node.ELEMENT_NODE) return common as HTMLElement;
  if (common.nodeType === Node.DOCUMENT_NODE) return (common as Document).documentElement;
  return common.parentElement ?? common.ownerDocument?.documentElement ?? document.documentElement;
};

export const highlightApi = (doc: Document): {
  readonly registry: HighlightRegistryLike;
  readonly Highlight: HighlightConstructor;
} | null => {
  const scope = doc.defaultView;
  if (scope === null) return null;
  const registry = (scope as unknown as { CSS?: { highlights?: HighlightRegistryLike } })
    .CSS?.highlights;
  const Highlight = (scope as unknown as { Highlight?: HighlightConstructor }).Highlight;
  return registry === undefined || Highlight === undefined ? null : { registry, Highlight };
};

const highlightKeyframes = (): Keyframe[] => [
  { [HIGHLIGHT_ALPHA]: "0", offset: 0 },
  { [HIGHLIGHT_ALPHA]: HIGHLIGHT_STRENGTH, offset: 0.1 },
  { [HIGHLIGHT_ALPHA]: HIGHLIGHT_STRENGTH, offset: 0.8 },
  { [HIGHLIGHT_ALPHA]: "0", offset: 1 },
];

const fallbackKeyframes = (): Keyframe[] => [
  { backgroundColor: "rgb(var(--passage-rgb) / 0)", offset: 0 },
  { backgroundColor: `rgb(var(--passage-rgb) / var(--passage-highlight-strength))`, offset: 0.1 },
  { backgroundColor: `rgb(var(--passage-rgb) / var(--passage-highlight-strength))`, offset: 0.8 },
  { backgroundColor: "rgb(var(--passage-rgb) / 0)", offset: 1 },
];

const animationOptions: KeyframeAnimationOptions = {
  duration: 2_600,
  easing: "linear",
  fill: "both",
};

/**
 * Source-neutral presentation for a deliberate passage arrival.
 *
 * The target itself owns the animation. CSS Custom Highlight paints an exact Range without
 * wrapping or otherwise mutating editor DOM; an element target becomes a range over its contents.
 * Navigation, focus, URL history, and transaction lifetime remain the caller's concern.
 */
export const createPassageMarker = (): PassageMarker => {
  let animation: Animation | null = null;
  let host: HTMLElement | null = null;
  let registry: HighlightRegistryLike | null = null;
  let generation = 0;

  const clear = (): void => {
    generation += 1;
    animation?.cancel();
    animation = null;
    host?.style.removeProperty(HIGHLIGHT_ALPHA);
    host = null;
    registry?.delete(HIGHLIGHT_NAME);
    registry = null;
  };

  const mark = (target: PassageHighlightTarget): void => {
    clear();
    const markGeneration = generation;
    const range = rangeFor(target);
    const targetHost = hostFor(target, range);
    const api = highlightApi(targetHost.ownerDocument);
    host = targetHost;

    // The Custom Highlight API is the only exact, DOM-preserving way to paint an arbitrary
    // Range. Older engines still get a direct element animation when the target is an element;
    // a range is left unpainted rather than lying by colouring its whole common ancestor.
    if (api === null) {
      if (isRange(target) || typeof targetHost.animate !== "function") return;
      animation = targetHost.animate(fallbackKeyframes(), animationOptions);
    } else {
      registry = api.registry;
      registry.set(HIGHLIGHT_NAME, new api.Highlight(range));
      if (prefersReducedMotion(targetHost.ownerDocument)) {
        targetHost.style.setProperty(HIGHLIGHT_ALPHA, HIGHLIGHT_STRENGTH);
        return;
      }
      if (typeof targetHost.animate !== "function") {
        targetHost.style.setProperty(HIGHLIGHT_ALPHA, HIGHLIGHT_STRENGTH);
        return;
      }
      animation = targetHost.animate(highlightKeyframes(), animationOptions);
    }

    animation.onfinish = () => {
      if (generation !== markGeneration) return;
      animation?.cancel();
      animation = null;
      targetHost.style.removeProperty(HIGHLIGHT_ALPHA);
      registry?.delete(HIGHLIGHT_NAME);
      registry = null;
      host = null;
    };
  };

  return { mark, clear, destroy: clear };
};
