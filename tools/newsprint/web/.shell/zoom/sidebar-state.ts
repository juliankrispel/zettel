// Per-device sidebar state, in the same namespace as the theme preference.
//
// EVERY ACCESS IS GUARDED. A private window, cleared site data, or a browser set to block site
// data does not return null from localStorage -- it THROWS on the property access itself. The
// theme preflight in zoom/index.html already wraps its read for this reason; so does this.

export const SIDEBAR_KEY = "newsprint:sidebar";

/**
 * Below this the sidebar defaults closed on a FIRST visit, because at this width an open
 * sidebar and the document measure cannot both fit and the text is what the page is for.
 * A stored choice still wins -- see `readSidebarOpen`.
 */
export const NARROW = 1100;

const read = (storage: Storage | null, key: string): string | null => {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
};

const write = (storage: Storage | null, key: string, value: string): void => {
  try {
    storage?.setItem(key, value);
  } catch { /* a reader who cannot store a preference still gets a page */ }
};

export const readSidebarOpen = (storage: Storage | null, width: number): boolean => {
  const stored = read(storage, SIDEBAR_KEY);
  if (stored === "open") return true;
  if (stored === "closed") return false;
  return width >= NARROW;
};

export const writeSidebarOpen = (storage: Storage | null, open: boolean): void =>
  write(storage, SIDEBAR_KEY, open ? "open" : "closed");

const ARCHIVED_KEY = "newsprint:archived-open";

/**
 * Is the archived group open?
 *
 * REMEMBERED, LIKE THE PANE ITSELF. Closed is the default, because a list of what you have
 * finished should not be the first thing in a pane about what you are working on — but
 * re-collapsing a group somebody deliberately opened is the sort of small rudeness that adds up,
 * so the choice survives a reload. Unreadable storage answers the default rather than throwing:
 * a private window must still draw a sidebar.
 */
export const readArchivedOpen = (storage: Storage | null): boolean => {
  try { return storage?.getItem(ARCHIVED_KEY) === "open"; } catch { return false; }
};

export const writeArchivedOpen = (storage: Storage | null, open: boolean): void => {
  try { storage?.setItem(ARCHIVED_KEY, open ? "open" : "closed"); } catch { /* a reader with no storage still reads */ }
};
