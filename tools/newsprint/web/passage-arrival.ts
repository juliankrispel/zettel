export type PassageArrivalSource = "notification" | "hash" | "in-page-link";
export type PassageNavigationCause = PassageArrivalSource | "history-restore";

export interface LivePassage {
  readonly kind: "live";
  readonly handle: string;
  /** Internal render identity used by transaction footprints. */
  readonly blockKey: string;
  /** Stable element used for navigation and footprint ownership. */
  readonly element: HTMLElement;
  /** Exact presentation target when the arrival names less than the whole block. */
  readonly highlight?: HTMLElement | Range;
}

export interface RemovedPassage {
  readonly kind: "removed";
  readonly handle: string;
  readonly position: number;
}

export interface UnknownPassage {
  readonly kind: "unknown";
  readonly handle: string;
}

export type PassageResolution = LivePassage | RemovedPassage | UnknownPassage;
export type PassageArrivalOutcome = PassageResolution["kind"];

interface ArrivalMarker {
  mark(target: HTMLElement | Range): void;
  clear(): void;
}

type PassageNavigator = (
  target: LivePassage | RemovedPassage,
  cause: PassageNavigationCause,
  onArrived: () => void,
) => void;

export interface PassageArrivalController {
  arrive(handle: string, source: PassageArrivalSource): PassageArrivalOutcome;
  /** Arrive at an already-resolved element or exact range while retaining its owning block. */
  arriveAt(target: LivePassage, source: PassageArrivalSource): PassageArrivalOutcome;
  restore(handle: string): PassageArrivalOutcome;
  /** Clear the cue when a post-transaction block footprint contains its target. */
  clearIfAffected(blockKeys: readonly string[]): boolean;
}

/**
 * One arrival contract for every deliberate passage-navigation source.
 *
 * Navigation is source-aware; presentation deliberately is not. That boundary keeps the
 * marker identical whether a person followed a hash, an in-page link, or a notification.
 */
export const createPassageArrivalController = (opts: {
  readonly resolve: (handle: string) => PassageResolution;
  readonly navigate: PassageNavigator;
  readonly marker: ArrivalMarker;
}): PassageArrivalController => {
  let activeBlockKey: string | null = null;
  let activeHandle: string | null = null;
  let navigationGeneration = 0;

  const clearFor = (target: PassageResolution): void => {
    if (activeBlockKey === null) return;
    if (target.kind === "live" && target.blockKey === activeBlockKey) return;
    opts.marker.clear();
    activeBlockKey = null;
    activeHandle = null;
  };

  const arriveAt = (target: LivePassage, source: PassageArrivalSource): PassageArrivalOutcome => {
    const generation = ++navigationGeneration;
    clearFor(target);
    activeBlockKey = target.blockKey;
    activeHandle = target.handle;
    opts.navigate(target, source, () => {
      if (generation !== navigationGeneration) return;
      const current = opts.resolve(target.handle);
      if (current.kind !== "live" || current.blockKey !== target.blockKey) return;
      opts.marker.mark(target.highlight ?? current.element);
    });
    return target.kind;
  };

  return {
    arrive: (handle, source) => {
      const target = opts.resolve(handle);
      if (target.kind !== "live") {
        navigationGeneration += 1;
        clearFor(target);
        if (target.kind !== "unknown") opts.navigate(target, source, () => {});
        return target.kind;
      }
      return arriveAt(target, source);
    },
    arriveAt,
    restore: (handle) => {
      navigationGeneration += 1;
      const target = opts.resolve(handle);
      clearFor(target);
      if (target.kind === "unknown") return target.kind;
      opts.navigate(target, "history-restore", () => {});
      return target.kind;
    },
    clearIfAffected: (blockKeys) => {
      if (activeBlockKey === null || activeHandle === null) return false;
      const current = opts.resolve(activeHandle);
      const targetWasRemoved = current.kind !== "live" || current.blockKey !== activeBlockKey;
      if (!targetWasRemoved && !blockKeys.includes(activeBlockKey)) return false;
      navigationGeneration += 1;
      opts.marker.clear();
      activeBlockKey = null;
      activeHandle = null;
      return true;
    },
  };
};
