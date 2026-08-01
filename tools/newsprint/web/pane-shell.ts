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
    setOpen(open) {
      paneEl.classList.toggle("is-open", open);
      scrimEl.classList.toggle("is-open", open);
      paneEl.setAttribute("aria-hidden", open ? "false" : "true");
    },
  };
};
