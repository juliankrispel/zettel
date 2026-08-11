import { LAYOUT_CHANGE_EVENT } from "./layout-refresh.ts";

const MIN_EXPANDED_REM = 8;
const MAX_EXPANDED_REM = 22;
const MAX_PANE_SHARE = 0.58;
const CARET_GUTTER_PX = 10;
const SAME_SCROLL_TARGET_PX = 4;

interface HeightBounds {
  readonly min: number;
  readonly max: number;
  readonly initial: number;
}

export interface ComposerLayout {
  readonly separator: HTMLElement;
  destroy(): void;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** The resize range leaves at least 42% of the Margin available for reading. */
export const composerHeightBounds = (paneHeight: number, rootSize: number): HeightBounds => {
  const available = paneHeight > 0 ? paneHeight : rootSize * MAX_EXPANDED_REM;
  const max = Math.max(
    Math.min(rootSize * MIN_EXPANDED_REM, available),
    Math.min(rootSize * MAX_EXPANDED_REM, available * MAX_PANE_SHARE),
  );
  const min = Math.min(rootSize * MIN_EXPANDED_REM, max);
  return {
    min,
    max,
    initial: min,
  };
};

/**
 * Return a scroll target only when the caret is outside the visible comfort zone. Keeping this
 * calculation pure makes the "do nothing while already visible" half of the behavior testable.
 */
export const caretScrollTarget = (opts: {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly caretTop: number;
  readonly caretBottom: number;
  readonly visibleTop: number;
  readonly visibleBottom: number;
  readonly gutter?: number;
}): number | null => {
  if (opts.clientHeight <= 0 || opts.scrollHeight <= opts.clientHeight) return null;
  const gutter = opts.gutter ?? CARET_GUTTER_PX;
  const top = opts.visibleTop + gutter;
  const bottom = opts.visibleBottom - gutter;
  if (bottom <= top) return null;

  let delta = 0;
  if (opts.caretTop < top) delta = opts.caretTop - top;
  else if (opts.caretBottom > bottom) delta = opts.caretBottom - bottom;
  if (Math.abs(delta) < 1) return null;

  const target = clamp(opts.scrollTop + delta, 0, opts.scrollHeight - opts.clientHeight);
  return Math.abs(target - opts.scrollTop) < 1 ? null : target;
};

const rootSize = (doc: Document): number => {
  const win = doc.defaultView;
  return Number.parseFloat(win?.getComputedStyle(doc.documentElement).fontSize ?? "") || 16;
};

const paneHeight = (el: HTMLElement): number => {
  const pane = el.closest<HTMLElement>("#pane") ?? el.parentElement;
  const measured = pane?.getBoundingClientRect().height ?? 0;
  return measured > 0 ? measured : el.ownerDocument.defaultView?.innerHeight ?? 0;
};

const selectionCaretRect = (host: HTMLElement): DOMRect | null => {
  const selection = host.ownerDocument.defaultView?.getSelection();
  if (!selection || !selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!host.contains(range.startContainer)) return null;
  if (typeof range.getBoundingClientRect !== "function") return null;
  const rect = range.getBoundingClientRect();
  return rect.width === 0 && rect.height === 0 ? null : rect;
};

const reducedMotion = (win: Window): boolean =>
  typeof win.matchMedia === "function" && win.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Keep a live composer caret visible without using scrollIntoView. Events are coalesced to one
 * measurement per frame; geometry is checked before scrolling; an in-flight smooth target is
 * not requested again unless the caret has moved meaningfully beyond it.
 */
const attachCaretVisibility = (host: HTMLElement): (() => void) => {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  if (!win) return () => {};

  let frame: number | null = null;
  let lastTarget: number | null = null;

  const measure = (): void => {
    frame = null;
    if (!host.isConnected || !host.contains(doc.activeElement)) return;
    const caret = selectionCaretRect(host);
    if (caret === null) return;

    const hostRect = host.getBoundingClientRect();
    const viewport = win.visualViewport;
    const viewportTop = viewport?.offsetTop ?? 0;
    const viewportBottom = viewportTop + (viewport?.height ?? win.innerHeight);
    const target = caretScrollTarget({
      scrollTop: host.scrollTop,
      scrollHeight: host.scrollHeight,
      clientHeight: host.clientHeight,
      caretTop: caret.top,
      caretBottom: caret.bottom,
      visibleTop: Math.max(hostRect.top, viewportTop),
      visibleBottom: Math.min(hostRect.bottom, viewportBottom),
    });
    if (target === null) {
      if (lastTarget !== null && Math.abs(host.scrollTop - lastTarget) <= 1) lastTarget = null;
      return;
    }
    if (lastTarget !== null && Math.abs(target - lastTarget) < SAME_SCROLL_TARGET_PX) return;

    lastTarget = target;
    host.scrollTo({ top: target, behavior: reducedMotion(win) ? "auto" : "smooth" });
  };

  const schedule = (): void => {
    if (frame !== null) return;
    frame = win.requestAnimationFrame(measure);
  };
  const onSelectionChange = (): void => {
    const selection = win.getSelection();
    if (selection?.rangeCount && host.contains(selection.anchorNode)) schedule();
  };
  const onScroll = (): void => {
    if (lastTarget !== null && Math.abs(host.scrollTop - lastTarget) <= 1) lastTarget = null;
  };

  host.addEventListener("focusin", schedule);
  host.addEventListener("input", schedule);
  host.addEventListener("keyup", schedule);
  host.addEventListener("pointerup", schedule);
  host.addEventListener("scroll", onScroll, { passive: true });
  doc.addEventListener("selectionchange", onSelectionChange);

  return () => {
    if (frame !== null) win.cancelAnimationFrame(frame);
    host.removeEventListener("focusin", schedule);
    host.removeEventListener("input", schedule);
    host.removeEventListener("keyup", schedule);
    host.removeEventListener("pointerup", schedule);
    host.removeEventListener("scroll", onScroll);
    doc.removeEventListener("selectionchange", onSelectionChange);
  };
};

export const attachComposerLayout = (el: HTMLElement, editorHost: HTMLElement): ComposerLayout => {
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  const separator = doc.createElement("div");
  separator.className = "composer-resize";
  separator.tabIndex = 0;
  separator.setAttribute("role", "separator");
  separator.setAttribute("aria-orientation", "horizontal");
  separator.setAttribute("aria-label", "Resize reply editor");
  separator.setAttribute("aria-controls", editorHost.id || "pane-reply-input");
  if (!editorHost.id) editorHost.id = "pane-reply-input";
  el.prepend(separator);

  let expandedHeight = 0;
  let layoutFrame: number | null = null;
  let fitFrame: number | null = null;
  let manuallySized = false;
  const bounds = (): HeightBounds => composerHeightBounds(paneHeight(el), rootSize(doc));
  const announceLayout = (): void => {
    if (!win || layoutFrame !== null) return;
    layoutFrame = win.requestAnimationFrame(() => {
      layoutFrame = null;
      win.dispatchEvent(new Event(LAYOUT_CHANGE_EVENT));
    });
  };
  const applyHeight = (height: number, announce = true): number => {
    const range = bounds();
    expandedHeight = clamp(height || range.initial, range.min, range.max);
    el.style.setProperty("--composer-expanded-height", `${Math.round(expandedHeight)}px`);
    separator.setAttribute("aria-valuemin", String(Math.round(range.min)));
    separator.setAttribute("aria-valuemax", String(Math.round(range.max)));
    separator.setAttribute("aria-valuenow", String(Math.round(expandedHeight)));
    if (announce) announceLayout();
    return expandedHeight;
  };
  applyHeight(bounds().initial, false);

  // Measure the editor at its natural content height, then return to an explicit pixel height
  // before the browser paints. That lets the shell transition between real heights, while the
  // contenteditable grows until the same cap the separator uses. Once the reader explicitly
  // resizes, their chosen height wins and the editor scrolls internally instead.
  const fitContent = (): void => {
    fitFrame = null;
    if (!win || manuallySized || !el.classList.contains("is-expanded")) return;
    const range = bounds();
    const current = el.getBoundingClientRect().height || expandedHeight;
    const previousTransition = el.style.transition;
    const previousHeight = el.style.height;
    const previousMinHeight = el.style.minHeight;
    const previousMaxHeight = el.style.maxHeight;
    const previousHostFlex = editorHost.style.flex;
    const previousHostHeight = editorHost.style.height;
    const previousHostOverflow = editorHost.style.overflowY;

    el.style.transition = "none";
    el.style.height = "auto";
    el.style.minHeight = `${range.min}px`;
    el.style.maxHeight = "none";
    editorHost.style.flex = "0 0 auto";
    editorHost.style.height = "auto";
    editorHost.style.overflowY = "visible";
    const natural = clamp(el.getBoundingClientRect().height, range.min, range.max);

    editorHost.style.flex = previousHostFlex;
    editorHost.style.height = previousHostHeight;
    editorHost.style.overflowY = previousHostOverflow;
    el.style.minHeight = previousMinHeight;
    el.style.maxHeight = previousMaxHeight;
    if (Math.abs(natural - expandedHeight) < 1) {
      el.style.height = previousHeight;
      el.style.transition = previousTransition;
      return;
    }
    el.style.height = `${current}px`;
    el.getBoundingClientRect(); // establish the explicit transition start before restoring CSS
    applyHeight(natural, false);
    el.style.transition = previousTransition;
    el.style.height = previousHeight;
    announceLayout();
  };
  const scheduleFit = (): void => {
    if (!win || fitFrame !== null || manuallySized) return;
    fitFrame = win.requestAnimationFrame(fitContent);
  };

  const expand = (): void => {
    el.classList.add("is-expanded");
    applyHeight(expandedHeight);
  };
  const beginEditing = (): void => {
    el.classList.add("is-editing");
    scheduleFit();
  };
  const maybeContract = (): void => {
    queueMicrotask(() => {
      if (!el.contains(doc.activeElement) && !el.classList.contains("is-resizing")) {
        el.classList.remove("is-expanded");
        el.classList.remove("is-editing");
        announceLayout();
      }
    });
  };
  el.addEventListener("focusin", expand);
  el.addEventListener("focusout", maybeContract);
  editorHost.addEventListener("focusin", beginEditing);
  editorHost.addEventListener("input", scheduleFit);
  const contentObserver = new MutationObserver(scheduleFit);
  contentObserver.observe(editorHost, { childList: true, characterData: true, subtree: true });

  let stopDrag: (() => void) | null = null;
  const onMouseDown = (down: MouseEvent): void => {
    if (down.button !== 0 || !win) return;
    down.preventDefault();
    manuallySized = true;
    expand();
    editorHost.focus({ preventScroll: true });
    el.classList.add("is-resizing");
    doc.body.classList.add("is-resizing-composer");
    const startY = down.clientY;
    const startHeight = applyHeight(el.getBoundingClientRect().height || expandedHeight, false);

    const move = (event: MouseEvent): void => {
      applyHeight(startHeight + startY - event.clientY);
    };
    const up = (): void => {
      el.classList.remove("is-resizing");
      doc.body.classList.remove("is-resizing-composer");
      doc.removeEventListener("mousemove", move);
      doc.removeEventListener("mouseup", up);
      stopDrag = null;
      announceLayout();
    };
    stopDrag = up;
    doc.addEventListener("mousemove", move);
    doc.addEventListener("mouseup", up);
  };
  separator.addEventListener("mousedown", onMouseDown);

  const onSeparatorKeyDown = (event: KeyboardEvent): void => {
    const range = bounds();
    const step = rootSize(doc) * (event.shiftKey ? 2 : 0.5);
    let next: number | null = null;
    if (event.key === "ArrowUp") next = expandedHeight + step;
    else if (event.key === "ArrowDown") next = expandedHeight - step;
    else if (event.key === "Home") next = range.min;
    else if (event.key === "End") next = range.max;
    if (next === null) return;
    event.preventDefault();
    manuallySized = true;
    expand();
    applyHeight(next);
  };
  separator.addEventListener("keydown", onSeparatorKeyDown);

  const detachCaretVisibility = attachCaretVisibility(editorHost);

  return {
    separator,
    destroy() {
      stopDrag?.();
      if (layoutFrame !== null && win) win.cancelAnimationFrame(layoutFrame);
      if (fitFrame !== null && win) win.cancelAnimationFrame(fitFrame);
      contentObserver.disconnect();
      detachCaretVisibility();
      el.removeEventListener("focusin", expand);
      el.removeEventListener("focusout", maybeContract);
      editorHost.removeEventListener("focusin", beginEditing);
      editorHost.removeEventListener("input", scheduleFit);
      separator.removeEventListener("mousedown", onMouseDown);
      separator.removeEventListener("keydown", onSeparatorKeyDown);
      separator.remove();
    },
  };
};
