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
  paneEl.tabIndex = -1;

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
        document.addEventListener("keydown", handleKeyDown);
        (paneEl.querySelector<HTMLElement>(".pane-close") ?? paneEl).focus();
      } else {
        document.removeEventListener("keydown", handleKeyDown);
        const target = opts.restoreFocus?.() ?? returnFocus;
        returnFocus = null;
        if (target?.isConnected) target.focus();
      }
    },
  };
};
