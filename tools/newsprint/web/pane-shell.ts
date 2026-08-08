const STORAGE_KEY = "newsprint:pane-width";
const MIN_WIDTH = 280;
const MAX_VIEWPORT_RATIO = 0.92;

interface PaneStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PaneShell {
  setOpen(open: boolean): void;
}

const focusableSelector = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled])",
  "textarea:not([disabled])",
  "select:not([disabled])",
  "[contenteditable='true']",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

const safeStorage = (): PaneStorage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const clampWidth = (width: number): number => {
  const max = Math.max(MIN_WIDTH, Math.floor(window.innerWidth * MAX_VIEWPORT_RATIO));
  return Math.min(max, Math.max(MIN_WIDTH, Math.round(width)));
};

const applyWidth = (paneEl: HTMLElement, width: number): number => {
  const next = clampWidth(width);
  paneEl.style.setProperty("--pane-width", `${next}px`);
  return next;
};

const readSavedWidth = (storage: PaneStorage | null): string | null => {
  try {
    return storage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
};

const rememberWidth = (storage: PaneStorage | null, width: number): void => {
  try {
    storage?.setItem(STORAGE_KEY, `${width}px`);
  } catch {
    // Resizing is still useful when storage is unavailable; only persistence is best-effort.
  }
};

export const createPaneShell = (opts: {
  readonly paneEl: HTMLElement;
  readonly scrimEl: HTMLElement;
  readonly onClose: () => void;
  readonly restoreFocus?: () => HTMLElement | null;
  readonly storage?: PaneStorage | null;
}): PaneShell => {
  const { paneEl, scrimEl } = opts;
  const storage = opts.storage === undefined ? safeStorage() : opts.storage;
  const saved = readSavedWidth(storage);
  if (saved !== undefined && saved !== null && /^\d+px$/.test(saved)) {
    applyWidth(paneEl, Number.parseInt(saved, 10));
  }

  paneEl.hidden = false;
  scrimEl.hidden = false;
  paneEl.setAttribute("aria-hidden", "true");
  paneEl.setAttribute("role", "dialog");
  paneEl.setAttribute("aria-modal", "true");
  paneEl.tabIndex = -1;

  let open = false;
  let returnFocus: HTMLElement | null = null;
  const inerted = new Set<HTMLElement>();

  const focusable = (): HTMLElement[] =>
    [...paneEl.querySelectorAll<HTMLElement>(focusableSelector)]
      .filter((el) => !el.hidden && el.getAttribute("aria-hidden") !== "true");

  const containFocus = (event: KeyboardEvent): void => {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      opts.onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const stops = focusable();
    if (stops.length === 0) {
      event.preventDefault();
      paneEl.focus();
      return;
    }
    const first = stops[0]!;
    const last = stops[stops.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const setBackgroundInert = (inert: boolean): void => {
    const parent = paneEl.parentElement;
    if (!parent) return;
    if (inert) {
      for (const child of parent.children) {
        if (!(child instanceof HTMLElement) || child === paneEl || child === scrimEl || child.hasAttribute("inert")) continue;
        child.setAttribute("inert", "");
        inerted.add(child);
      }
      return;
    }
    for (const child of inerted) child.removeAttribute("inert");
    inerted.clear();
  };

  scrimEl.addEventListener("click", opts.onClose);

  const handle = paneEl.querySelector<HTMLElement>("#pane-resize");
  handle?.addEventListener("mousedown", (down) => {
    down.preventDefault();
    document.body.classList.add("is-resizing-pane");

    const move = (e: MouseEvent): void => {
      const width = applyWidth(paneEl, window.innerWidth - e.clientX);
      rememberWidth(storage, width);
    };
    const up = (): void => {
      document.body.classList.remove("is-resizing-pane");
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
    };

    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  });

  return {
    setOpen(nextOpen) {
      paneEl.classList.toggle("is-open", nextOpen);
      scrimEl.classList.toggle("is-open", nextOpen);
      paneEl.setAttribute("aria-hidden", nextOpen ? "false" : "true");
      if (nextOpen === open) return;
      open = nextOpen;
      if (open) {
        returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setBackgroundInert(true);
        document.addEventListener("keydown", containFocus);
        (paneEl.querySelector<HTMLElement>(".pane-close") ?? focusable()[0] ?? paneEl).focus();
      } else {
        document.removeEventListener("keydown", containFocus);
        setBackgroundInert(false);
        const target = opts.restoreFocus?.() ?? returnFocus;
        returnFocus = null;
        if (target?.isConnected) target.focus();
      }
    },
  };
};
