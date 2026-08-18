import { h, render } from "preact";
import { PaneResizeView } from "./pane-resize-view.tsx";
import type { PaneRoot } from "./pane-stack.tsx";
import {
  boundsFor,
  clampWidth as clampToBounds,
  cssVariablesFor,
  loadMetrics,
  saveMetrics,
  updateMetrics,
  type PaneMetrics,
} from "./pane-reserve.ts";
import { matchShortcut } from "./shortcuts.ts";

/**
 * The key this shell used to own alone, kept for ONE reason: to seed the new one.
 *
 * `pane-reserve.ts` holds both panes' widths and the left one's collapse state under a single
 * `newsprint:pane-metrics`, because three keys is three chances for a reader's saved width to
 * survive while their collapse state does not -- a state that never existed. Dropping this one
 * outright would silently reset the width of every reader who had ever dragged the pane, which is
 * a small loss and an unnecessary one: the old value is a bare `"352px"`, and reading it once
 * costs four lines.
 */
const LEGACY_WIDTH_KEY = "newsprint:pane-width";

interface PaneStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * WHICH ROOT IS IN THE DOCK.
 *
 * One frame, and only the CONTENTS fork. That frame -- the fixed geometry, the
 * `--pane-effective-width`, the 72rem reservation and the rail displacement band -- is the most
 * incident-prone code in this chrome, and a second dock would double it.
 *
 * This was `DockOccupant = "margin" | "changes"`, two surfaces sharing a seat. It is the pane
 * stack's `PaneRoot` now, which is the same idea taken one step further: a THREAD is no longer an
 * occupant of its own but a frame pushed onto the Comments root, so "which surface is up" and
 * "how deep am I in it" stopped being two questions answered by two different pieces of state.
 */
export type DockOccupant = PaneRoot;

export interface PaneShell {
  /** Show one root, or none. The dock has ONE seat: setting one displaces the other. */
  setOccupant(next: DockOccupant | null): void;
  occupant(): DockOccupant | null;
}

const OCCUPANT_LABEL: Record<DockOccupant, string> = {
  changes: "changes",
  comments: "comments",
  notifications: "notifications",
};

const safeStorage = (): PaneStorage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const rootFontSize = (): number =>
  Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

/**
 * BOUNDS ARE NEVER CACHED. They depend on the window, so a width that was legal on a wide desk has
 * to be re-judged on a laptop -- which is the whole reason `pane-reserve` computes them and stores
 * only the widths.
 */
const widthBounds = () => boundsFor("right", window.innerWidth, rootFontSize());

const clampWidth = (width: number): number => clampToBounds(width, widthBounds());

const applyWidth = (width: number): number => {
  const next = clampWidth(width);
  document.body.style.setProperty("--pane-width", `${next}px`);
  return next;
};

/**
 * Publish every metric the sheet reads, from one object.
 *
 * `cssVariablesFor` names them; this writes them. The split is the module's own rule -- it
 * computes and stores, and touches no DOM -- and it is what lets the whole of GATE 6 be a
 * localStorage assertion rather than a hunt through style properties.
 */
const applyMetrics = (metrics: PaneMetrics): void => {
  for (const [name, value] of Object.entries(cssVariablesFor(metrics))) {
    document.body.style.setProperty(name, value);
  }
  document.body.classList.toggle("is-left-collapsed", metrics.leftCollapsed);
};

/** The one-time seed from the retired key. `null` when there was nothing usable to carry. */
const legacyWidth = (storage: PaneStorage | null): number | null => {
  try {
    const raw = storage?.getItem(LEGACY_WIDTH_KEY) ?? null;
    if (raw === null || !/^\d+px$/.test(raw)) return null;
    const value = Number.parseInt(raw, 10);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
};

export const createPaneShell = (opts: {
  readonly paneEl: HTMLElement;
  readonly onClose: () => void;
  readonly onLayoutChange?: () => void;
  readonly restoreFocus?: () => HTMLElement | null;
  readonly storage?: PaneStorage | null;
}): PaneShell => {
  const { paneEl } = opts;
  const storage = opts.storage === undefined ? safeStorage() : opts.storage;
  // BOTH PANES' STATE IN ONE OBJECT, re-clamped against the CURRENT window. A width saved on a
  // wide desk is not a width on a laptop, and `loadMetrics` is where that judgement lives.
  let metrics: PaneMetrics = loadMetrics(storage as Storage | null, window.innerWidth, rootFontSize());
  const carried = legacyWidth(storage);
  if (carried !== null) {
    metrics = { ...metrics, rightWidth: clampWidth(carried) };
    // Written through immediately, so the carry happens exactly once: the next boot reads the new
    // key and finds it populated. Leaving the legacy value to be re-read every time would make a
    // reader's later resize silently revert on reload.
    saveMetrics(storage as Storage | null, metrics);
  }
  applyMetrics(metrics);

  paneEl.hidden = false;
  paneEl.setAttribute("aria-hidden", "true");
  paneEl.removeAttribute("role");
  paneEl.removeAttribute("aria-modal");

  let open = false;
  let returnFocus: HTMLElement | null = null;

  // The handle is viewport chrome rather than pane content: keeping it outside the pane's
  // scrolling box lets the drag and keyboard target reach the full viewport at every offset.
  let handle = paneEl.ownerDocument.getElementById("pane-resize");
  if (handle === null) {
    const host = paneEl.ownerDocument.getElementById("pane-resize-host");
    if (host !== null) {
      render(h(PaneResizeView, {}), host);
      handle = host.querySelector("#pane-resize");
    }
  }
  const currentWidth = (): number => {
    const set = Number.parseFloat(document.body.style.getPropertyValue("--pane-width"));
    if (Number.isFinite(set)) return clampWidth(set);
    const rendered = paneEl.getBoundingClientRect().width;
    if (rendered > 0) return clampWidth(rendered);
    const rootSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    return clampWidth(rootSize * 22);
  };
  const describeWidth = (width: number): void => {
    if (handle === null) return;
    const { min, max } = widthBounds();
    handle.tabIndex = 0;
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "vertical");
    if (!handle.hasAttribute("aria-label")) handle.setAttribute("aria-label", "Resize pane");
    handle.setAttribute("aria-valuemin", String(min));
    handle.setAttribute("aria-valuemax", String(max));
    handle.setAttribute("aria-valuenow", String(width));
    handle.setAttribute("aria-valuetext", `${width} pixels wide`);
  };
  const setWidth = (width: number): number => {
    const next = applyWidth(width);
    // The left shell is a separate live controller. It may have changed its width or collapse
    // state since this shell booted, so write the right-owned field into the latest snapshot.
    metrics = updateMetrics(
      storage as Storage | null,
      metrics,
      window.innerWidth,
      rootFontSize(),
      (latest) => ({ ...latest, rightWidth: next }),
    );
    describeWidth(next);
    opts.onLayoutChange?.();
    return next;
  };
  describeWidth(currentWidth());

  // Whether the caret is inside the pane, tracked as focus MOVES rather than read at close time.
  // Reading `document.activeElement` inside `setOpen(false)` is too late to be true: `paintPane`
  // renders the pane and only then flips this shell, so `renderPane`'s
  // `head.replaceChildren(...)` has already detached the `.pane-close` the reader pressed and
  // focus has fallen to `<body>`. The check then reported "focus was outside" on the ONE path
  // the restore exists for -- close by button, by Escape while the button holds focus, or with
  // an in-turn editor open -- and nothing was focused. Removing a focused node fires no
  // `focusin`, so this flag survives the very rebuild that defeated the old reading.
  let focusInside = false;
  const handleFocusIn = (event: FocusEvent): void => {
    focusInside = event.target instanceof Node && paneEl.contains(event.target);
  };

  // The pane is a non-modal study surface. The masthead deliberately remains visible above
  // its scrim, the record may still hold the keyboard caret, and the write alarm must remain
  // exposed to assistive technology. Treating the pane as modal would make all three claims
  // false, so Escape is the only document-level behavior this shell owns.
  const handleKeyDown = (event: KeyboardEvent): void => {
    if (!open) return;
    if (event.defaultPrevented || !matchShortcut("close", event)) return;
    event.preventDefault();
    opts.onClose();
  };

  handle?.addEventListener("mousedown", (down) => {
    down.preventDefault();
    document.body.classList.add("is-resizing-pane");

    const move = (e: MouseEvent): void => {
      setWidth(window.innerWidth - e.clientX);
    };
    const up = (): void => {
      document.body.classList.remove("is-resizing-pane");
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
    };

    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  });

  handle?.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { min, max } = widthBounds();
    const step = event.shiftKey ? 64 : 16;
    let next: number | null = null;
    // The separator is the pane's LEFT edge: moving it left widens the pane, and moving it
    // right narrows it. The Arrow names therefore describe the edge's motion, not a number.
    if (event.key === "ArrowLeft") next = currentWidth() + step;
    else if (event.key === "ArrowRight") next = currentWidth() - step;
    else if (event.key === "Home") next = min;
    else if (event.key === "End") next = max;
    if (next === null) return;
    event.preventDefault();
    setWidth(next);
  });

  let occupant: DockOccupant | null = null;

  return {
    occupant: () => occupant,
    setOccupant(next) {
      const wasOpen = occupant !== null;
      const nowOpen = next !== null;
      occupant = next;

      paneEl.classList.toggle("is-open", nowOpen);
      // ONE class for the reservation, named after the DOCK and not after either occupant.
      // The 72rem padding rule keys off this and nothing else, so it cannot be charged twice.
      document.body.classList.toggle("is-dock-open", nowOpen);
      paneEl.setAttribute("aria-hidden", nowOpen ? "false" : "true");
      if (next === null) delete paneEl.dataset["occupant"];
      else {
        paneEl.dataset["occupant"] = next;
        paneEl.setAttribute("aria-label", OCCUPANT_LABEL[next]);
      }

      // Swapping occupants is NOT a close. The focus-restore path exists for the reader who
      // dismissed the dock; firing it mid-swap would throw the caret back into the document
      // every time they flipped surfaces.
      if (nowOpen === wasOpen) return;
      open = nowOpen;
      opts.onLayoutChange?.();
      if (open) {
        returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        focusInside = false;
        document.addEventListener("keydown", handleKeyDown);
        document.addEventListener("focusin", handleFocusIn);
      } else {
        document.removeEventListener("keydown", handleKeyDown);
        document.removeEventListener("focusin", handleFocusIn);
        const target = focusInside ? opts.restoreFocus?.() ?? returnFocus : null;
        focusInside = false;
        returnFocus = null;
        if (target?.isConnected) target.focus();
      }
    },
  };
};
