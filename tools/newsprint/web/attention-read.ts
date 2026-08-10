export type ObserveVisibility = (
  element: Element,
  onVisibility: (readablyVisible: boolean) => void,
) => () => void;

export interface VisibleReadTracker {
  /** Begin watching a target. Calling this again for the same target is idempotent. */
  watch(element: Element, files: readonly string[]): void;
}

/** The butler echoes a writer's own file; keep it in history without notifying its author. */
export const markOwnArrivalRead = (
  file: string,
  mintingSeat: string,
  reader: string,
  markRead: (files: readonly string[]) => boolean,
): boolean => {
  if (mintingSeat !== reader) return false;
  return markRead([file]);
};

/**
 * Browser visibility source. “Visible” means more than a one-pixel intersection: enough of the
 * target to read must be in the viewport. Long replies need 96px; short targets need their full
 * height. This is evidence of an opportunity to read, not a claim about comprehension.
 */
export const observeReadableVisibility: ObserveVisibility = (element, onVisibility) => {
  if (!("IntersectionObserver" in globalThis)) {
    const rect = element.getBoundingClientRect();
    const viewport = element.ownerDocument.defaultView?.innerHeight ?? 0;
    onVisibility(rect.bottom > 0 && rect.top < viewport);
    return () => {};
  }
  const observer = new IntersectionObserver((entries) => {
    const entry = entries[0];
    if (entry === undefined) return;
    const enough = Math.min(
      entry.boundingClientRect.height,
      Math.max(16, Math.min(96, entry.boundingClientRect.height * 0.35)),
    );
    onVisibility(entry.isIntersecting && entry.intersectionRect.height >= enough);
  }, { threshold: [0, 0.15, 0.35, 0.6, 1] });
  observer.observe(element);
  return () => observer.disconnect();
};

/**
 * Convert visibility into reader-local acknowledgement after a dwell. Merely opening a panel,
 * clicking a row, or flashing a target through the viewport cannot acknowledge it.
 */
export const createVisibleReadTracker = (opts: {
  readonly observe: ObserveVisibility;
  readonly onRead: (files: readonly string[]) => void;
  readonly dwellMs?: number;
}): VisibleReadTracker => {
  const watched = new WeakMap<Element, { readonly key: string; readonly stop: () => void }>();
  // A reconciler can replace the DOM node for the same durable target while its dwell is in
  // flight. Keying only by Element strands that read on the detached node. The file-set key
  // lets a new node take ownership and cancels the obsolete observation.
  const watchedByFiles = new Map<string, { readonly element: Element; readonly stop: () => void }>();
  const dwellMs = opts.dwellMs ?? 900;

  return {
    watch(element, files) {
      const unique = [...new Set(files)].sort();
      if (unique.length === 0) return;
      const key = unique.join("\0");
      const previous = watched.get(element);
      if (previous?.key === key) return;
      const previousTarget = watchedByFiles.get(key);
      if (previousTarget?.element === element) return;
      previousTarget?.stop();
      previous?.stop();

      let timer: ReturnType<typeof setTimeout> | null = null;
      let done = false;
      let stop = () => {};
      const cancel = (): void => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
      };
      const registration = {
        element,
        stop: () => {
          if (done) return;
          done = true;
          cancel();
          stop();
          if (watchedByFiles.get(key) === registration) watchedByFiles.delete(key);
        },
      };
      stop = opts.observe(element, (visible) => {
        if (done) return;
        if (!visible) { cancel(); return; }
        if (timer !== null) return;
        timer = setTimeout(() => {
          timer = null;
          done = true;
          stop();
          if (watchedByFiles.get(key) === registration) watchedByFiles.delete(key);
          opts.onRead(unique);
        }, dwellMs);
      });
      watched.set(element, { key, stop: registration.stop });
      watchedByFiles.set(key, registration);
    },
  };
};
