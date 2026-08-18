// tools/newsprint/web/left-pane-shell.ts
//
// THE LEFT PANE'S EDGE AND ITS COLLAPSE, the mirror of what `pane-shell.ts` does on the right.
//
// It is a separate module rather than a second `createPaneShell` because the two panes are not
// the same shape and pretending otherwise would cost more than it saves. The right pane's
// collapsed state is BEING ABSENT -- close it and there is nothing there. The left pane has a
// tenant that never goes away (the contents outline), so its collapsed state is a real one: the
// compact rule-per-heading form that already existed, which is why "collapsed" and "expanded" are
// two states of one component here and a presence question there.
//
// WHAT IS SHARED IS THE ARITHMETIC, not the chrome: both sides clamp through
// `pane-reserve.ts`'s bands, both persist through its one key, and neither stores a bound --
// bounds are re-derived from the live window, so a width that was legal on a wide desk is
// re-judged on a laptop.
//
// READING NEVER WRITES. Nothing here reaches the record; the only sink is localStorage, and
// GATE 6 is the assertion that a full resize/collapse/reload cycle leaves the transaction
// directory byte-identical.
import {
  boundsFor,
  clampWidth,
  cssVariablesFor,
  loadMetrics,
  updateMetrics,
  type PaneMetrics,
} from "./pane-reserve.ts";

export interface LeftPaneShell {
  /** Fold the outline into its compact form, or unfold it. Reader-local, never recorded. */
  setCollapsed(next: boolean): void;
  collapsed(): boolean;
  metrics(): PaneMetrics;
}

interface PaneStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const safeStorage = (): PaneStorage | null => {
  try {
    return window.localStorage;
  } catch {
    // Storage can be barred outright (Safari private browsing throws on ACCESS, not on write).
    // Resizing still has to work; only remembering it is best-effort.
    return null;
  }
};

const rootFontSize = (doc: Document): number =>
  Number.parseFloat(getComputedStyle(doc.documentElement).fontSize) || 16;

export const createLeftPaneShell = (opts: {
  readonly paneEl: HTMLElement;
  readonly handleEl: HTMLElement;
  readonly toggleEl?: HTMLElement | null;
  readonly onLayoutChange?: () => void;
  readonly storage?: PaneStorage | null;
}): LeftPaneShell => {
  const doc = opts.paneEl.ownerDocument;
  const win = doc.defaultView ?? window;
  const storage = opts.storage === undefined ? safeStorage() : opts.storage;
  let metrics = loadMetrics(storage as Storage | null, win.innerWidth, rootFontSize(doc));

  const bounds = () => boundsFor("left", win.innerWidth, rootFontSize(doc));

  const publish = (): void => {
    for (const [name, value] of Object.entries(cssVariablesFor(metrics))) {
      doc.body.style.setProperty(name, value);
    }
    doc.body.classList.toggle("is-left-collapsed", metrics.leftCollapsed);
    describe();
    opts.onLayoutChange?.();
  };

  const describe = (): void => {
    const { min, max } = bounds();
    opts.handleEl.tabIndex = 0;
    opts.handleEl.setAttribute("role", "separator");
    opts.handleEl.setAttribute("aria-orientation", "vertical");
    if (!opts.handleEl.hasAttribute("aria-label")) {
      opts.handleEl.setAttribute("aria-label", "Resize the navigation pane");
    }
    opts.handleEl.setAttribute("aria-valuemin", String(min));
    opts.handleEl.setAttribute("aria-valuemax", String(max));
    opts.handleEl.setAttribute("aria-valuenow", String(metrics.leftWidth));
    opts.handleEl.setAttribute("aria-valuetext", `${metrics.leftWidth} pixels wide`);
    opts.toggleEl?.setAttribute("aria-expanded", metrics.leftCollapsed ? "false" : "true");
    const action = metrics.leftCollapsed ? "Expand contents" : "Collapse contents";
    opts.toggleEl?.setAttribute("aria-label", action);
    if (opts.toggleEl !== undefined && opts.toggleEl !== null) opts.toggleEl.title = action;
  };

  const commit = (next: PaneMetrics): void => {
    // The right shell owns `rightWidth` and may have changed it since this shell started. Merge
    // the two left-owned fields into the latest stored snapshot rather than writing our stale
    // startup copy over its newer width.
    metrics = updateMetrics(
      storage as Storage | null,
      metrics,
      win.innerWidth,
      rootFontSize(doc),
      (latest) => ({
        ...latest,
        leftWidth: next.leftWidth,
        leftCollapsed: next.leftCollapsed,
      }),
    );
    publish();
  };

  const setWidth = (width: number): void => {
    // WIDENING UNFOLDS. Dragging a collapsed pane wider is a request to see it, and leaving it
    // folded while its stored width grew would be a drag with no visible effect -- the reader
    // would conclude the handle was broken.
    commit({ ...metrics, leftWidth: clampWidth(width, bounds()), leftCollapsed: false });
  };

  opts.handleEl.addEventListener("mousedown", (down) => {
    down.preventDefault();
    doc.body.classList.add("is-resizing-left-pane");
    const move = (event: MouseEvent): void => setWidth(event.clientX);
    const up = (): void => {
      doc.body.classList.remove("is-resizing-left-pane");
      doc.removeEventListener("mousemove", move);
      doc.removeEventListener("mouseup", up);
    };
    doc.addEventListener("mousemove", move);
    doc.addEventListener("mouseup", up);
  });

  opts.handleEl.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { min, max } = bounds();
    const step = event.shiftKey ? 64 : 16;
    // The separator is the pane's RIGHT edge, so the Arrow names describe the edge's motion --
    // right widens, left narrows. The mirror of the right pane's, and stated because getting it
    // backwards produces a control that works and feels wrong.
    let next: number | null = null;
    if (event.key === "ArrowRight") next = metrics.leftWidth + step;
    else if (event.key === "ArrowLeft") next = metrics.leftWidth - step;
    else if (event.key === "Home") next = min;
    else if (event.key === "End") next = max;
    if (next === null) return;
    event.preventDefault();
    setWidth(next);
  });

  opts.toggleEl?.addEventListener("click", () => {
    commit({ ...metrics, leftCollapsed: !metrics.leftCollapsed });
  });

  // Bounds move with the window, so a width that was legal stops being so. Re-clamping on resize
  // is what keeps a stored width honest without ever storing a bound.
  win.addEventListener("resize", () => {
    const clamped = clampWidth(metrics.leftWidth, bounds());
    if (clamped === metrics.leftWidth) return;
    commit({ ...metrics, leftWidth: clamped });
  });

  publish();

  return {
    collapsed: () => metrics.leftCollapsed,
    metrics: () => metrics,
    setCollapsed: (next) => commit({ ...metrics, leftCollapsed: next }),
  };
};
