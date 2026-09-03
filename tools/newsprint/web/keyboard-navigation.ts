import { matchShortcut } from "./shortcuts.ts";
import { surfaceAt } from "./surfaces.ts";

const FOCUSABLE = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "[contenteditable='true']",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

const isRendered = (el: HTMLElement): boolean => {
  for (let current: HTMLElement | null = el; current !== null; current = current.parentElement) {
    if (current.hidden || current.getAttribute("aria-hidden") === "true") return false;
    const style = current.ownerDocument.defaultView?.getComputedStyle(current);
    if (style?.display === "none" || style?.visibility === "hidden") return false;
  }
  return true;
};

const isFocusable = (el: HTMLElement): boolean =>
  isRendered(el)
  && !el.matches(":disabled")
  && (el.matches(FOCUSABLE) || el.isContentEditable);

const firstFocusable = (root: HTMLElement): HTMLElement | null => {
  if (isFocusable(root)) return root;
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].find(isFocusable) ?? null;
};

interface KeyboardRegion {
  readonly root: HTMLElement;
  readonly target: HTMLElement;
}

/**
 * The page's keyboard stops, in reading order.
 *
 * Plain Tab cannot be this mechanism: the document editor owns it for list depth. F6 is the
 * established browser/application convention for moving between panes while Tab stays local to
 * the active pane. Selection tools join the cycle only while they exist, and hidden comments or
 * a closed thread pane make no empty stop.
 */
export const keyboardRegions = (doc: Document): readonly KeyboardRegion[] => {
  const regions: KeyboardRegion[] = [];
  const add = (root: HTMLElement | null, target: HTMLElement | null = null): void => {
    if (root === null || !isRendered(root)) return;
    const resolved = target ?? firstFocusable(root);
    if (resolved !== null && (isFocusable(resolved)
      || (target !== null && resolved.hasAttribute("tabindex") && isRendered(resolved)))) {
      regions.push({ root, target: resolved });
    }
  };

  add(doc.getElementById("masthead"));
  const notices = doc.getElementById("loud-chrome");
  if (notices !== null && [...notices.children].some((child) => child instanceof HTMLElement && isRendered(child))) {
    add(notices, notices);
  }
  const minimap = doc.getElementById("minimap");
  add(minimap, minimap);
  const margin = doc.getElementById("margin");
  add(margin, margin);
  const editor = doc.getElementById("editor");
  add(editor);
  if (editor !== null) {
    // These controls live INSIDE the contenteditable, whose plain Tab is intentionally an edit
    // gesture. Without explicit stops they are valid DOM controls that a keyboard can never
    // reach. DOM order makes repeated F6 predictable even in a document with several islands.
    const tableRegions = new Set<HTMLElement>();
    for (const embedded of editor.querySelectorAll<HTMLElement>([
      "input[data-z-task-checkbox='true']",
      "figure[tabindex]",
      "[data-z-slot][contenteditable]",
      "a[href]",
    ].join(","))) {
      const table = embedded.matches("[data-z-slot][contenteditable]")
        ? embedded.closest<HTMLElement>("table[data-z-island]")
        : null;
      // A table may have hundreds of cells, but it is one major region. F6 enters its first
      // cell and treats any focused cell as owning that same stop; Alt+F10 reaches its tools.
      if (table !== null) {
        if (!tableRegions.has(table)) { tableRegions.add(table); add(table, embedded); }
      } else add(embedded);
    }
  }
  for (const toolbar of doc.querySelectorAll<HTMLElement>(".floating-toolbar.is-open")) add(toolbar);
  // The slash/plus menu and structural controls live outside #editor so reconcile never
  // mistakes presentation furniture for record content. They still join the region cycle while
  // visible; Tab inside the document remains an editing gesture.
  for (const toolbar of doc.querySelectorAll<HTMLElement>(".block-menu.is-open, .table-tools.is-open, .question-tools.is-open")) add(toolbar);

  // THE RAIL WAS A REGION AND IS NOT ONE ANY MORE. Its cards are rows in the Comments root now,
  // which lives INSIDE `#pane` -- so they are reached by the pane's own stop below rather than by
  // a stop of their own. One column fewer in the cycle, and the special case that came with it
  // (a collapsed resolved group whose one-pixel summary had to be skipped) goes with it.

  const pane = doc.getElementById("pane");
  if (pane?.classList.contains("is-open") && pane.getAttribute("aria-hidden") !== "true") {
    add(pane);
    // Newer pane chrome keeps the full-height resize edge outside the pane's scrolling box.
    // It therefore needs its own regional door instead of relying on the pane's local Tab order.
    add(doc.getElementById("pane-resize"));
  }
  return regions;
};

const focusRegion = (region: KeyboardRegion): void => {
  try { region.target.focus({ preventScroll: true }); }
  catch { region.target.focus(); }
  if (region.target.matches("figure[data-z-island]")) {
    // Figure media is an atomic model position. Pointer selection normally establishes its
    // native range; an F6 focus must establish the same range so Delete/Backspace are honest
    // keyboard equivalents rather than focus painted over a stale text caret.
    const selection = region.target.ownerDocument.defaultView?.getSelection();
    if (selection !== undefined && selection !== null) {
      const range = region.target.ownerDocument.createRange();
      range.selectNode(region.target);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }
  region.target.scrollIntoView?.({ block: "nearest" });
};

const toolbarForActiveSurface = (doc: Document): HTMLElement | null => {
  const active = doc.activeElement;
  if (active instanceof Element && active.closest("td[data-z-table-cell]") !== null) {
    const tableTools = doc.querySelector<HTMLElement>(".table-tools.is-open");
    if (tableTools !== null) return tableTools;
  }
  const activeSurface = surfaceAt(doc.activeElement);
  if (activeSurface === null) return null;
  for (const toolbar of doc.querySelectorAll<HTMLElement>(".floating-toolbar.is-open")) {
    // The toolbar itself sits below the stamped shell. surfaceAt walks through that shell and
    // returns the same registry object as the editor host it serves.
    if (surfaceAt(toolbar) === activeSurface) return toolbar;
  }
  return null;
};

export const isCommentSelectionShortcut = (event: KeyboardEvent): boolean =>
  matchShortcut("comment", event);

/** Install the page-level keyboard doors. Returns their teardown for tests and future remounts. */
export const installKeyboardNavigation = (doc: Document = document): (() => void) => {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return;

    // Alt+F10 is the ARIA authoring convention for moving from an editor to its toolbar.
    if (matchShortcut("selection-tools", event)) {
      const toolbar = toolbarForActiveSurface(doc);
      if (toolbar === null) return;
      const target = firstFocusable(toolbar);
      if (target === null) return;
      event.preventDefault();
      focusRegion({ root: toolbar, target });
      return;
    }

    // F6 and Shift+F6 are ONE registered shortcut with two directions (`shiftEither`), so the
    // match ignores Shift and the direction is read off the same event.
    if (!matchShortcut("region-next", event)) return;
    event.preventDefault();
    focusNextRegion(doc, event.shiftKey);
  };

  doc.addEventListener("keydown", onKeyDown);
  return () => doc.removeEventListener("keydown", onKeyDown);
};

/**
 * Move focus to the next region, or the previous one.
 *
 * EXPORTED because F6 has a control now (`#region-skip`), and a control that performs "the same
 * thing the key does" has to call the same function -- not a second implementation that drifts.
 * See `shortcuts.ts` on why that control exists at all.
 */
export const focusNextRegion = (doc: Document, backwards = false): void => {
  const regions = keyboardRegions(doc);
  if (regions.length === 0) return;

  const active = doc.activeElement;
  // Prefer the explicit destination first: a focused figure contains its caption region, but
  // is itself the current stop. Fall back to the deepest/latest owner for focus moved locally
  // with Tab (for example from Resolve to Close inside the thread pane).
  let current = regions.findIndex(({ target }) => target === active);
  if (current < 0 && active instanceof Node) regions.forEach(({ root }, index) => {
    if (root.contains(active)) current = index;
  });
  const next = current < 0
    ? (backwards ? regions.length - 1 : 0)
    : (current + (backwards ? -1 : 1) + regions.length) % regions.length;
  focusRegion(regions[next]!);
};
