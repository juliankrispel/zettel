const STORAGE_KEY = "newsprint:pane-width";
const MIN_WIDTH_REM = 20;
const MAX_WIDTH_REM = 24;

interface PaneStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PaneShell {
  setOpen(open: boolean): void;
}

const safeStorage = (): PaneStorage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const clampWidth = (width: number): number => {
  const rootSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const max = Math.min(window.innerWidth, rootSize * MAX_WIDTH_REM);
  const min = Math.min(max, rootSize * MIN_WIDTH_REM);
  return Math.round(Math.min(max, Math.max(min, width)));
};

const applyWidth = (width: number): number => {
  const next = clampWidth(width);
  document.body.style.setProperty("--pane-width", `${next}px`);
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
  readonly onClose: () => void;
  readonly onLayoutChange?: () => void;
  readonly restoreFocus?: () => HTMLElement | null;
  readonly storage?: PaneStorage | null;
}): PaneShell => {
  const { paneEl } = opts;
  const storage = opts.storage === undefined ? safeStorage() : opts.storage;
  const saved = readSavedWidth(storage);
  if (saved !== undefined && saved !== null && /^\d+px$/.test(saved)) {
    applyWidth(Number.parseInt(saved, 10));
  }

  paneEl.hidden = false;
  paneEl.setAttribute("aria-hidden", "true");
  paneEl.removeAttribute("role");
  paneEl.removeAttribute("aria-modal");

  let open = false;
  let returnFocus: HTMLElement | null = null;

  // The pane is a non-modal study surface. The masthead deliberately remains visible above
  // its scrim, the record may still hold the keyboard caret, and the write alarm must remain
  // exposed to assistive technology. Treating the pane as modal would make all three claims
  // false, so Escape is the only document-level behavior this shell owns.
  const handleKeyDown = (event: KeyboardEvent): void => {
    if (!open) return;
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    opts.onClose();
  };

  const handle = paneEl.querySelector<HTMLElement>("#pane-resize");
  handle?.addEventListener("mousedown", (down) => {
    down.preventDefault();
    document.body.classList.add("is-resizing-pane");

    const move = (e: MouseEvent): void => {
      const width = applyWidth(window.innerWidth - e.clientX);
      rememberWidth(storage, width);
      opts.onLayoutChange?.();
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
      document.body.classList.toggle("is-margin-open", nextOpen);
      paneEl.setAttribute("aria-hidden", nextOpen ? "false" : "true");
      if (nextOpen === open) return;
      open = nextOpen;
      opts.onLayoutChange?.();
      if (open) {
        returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        document.addEventListener("keydown", handleKeyDown);
      } else {
        document.removeEventListener("keydown", handleKeyDown);
        const focusWasInside = document.activeElement instanceof Node && paneEl.contains(document.activeElement);
        const target = focusWasInside ? opts.restoreFocus?.() ?? returnFocus : null;
        returnFocus = null;
        if (target?.isConnected) target.focus();
      }
    },
  };
};
