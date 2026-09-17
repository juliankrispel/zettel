// Per-device sidebar state, in the same namespace as the theme preference.
//
// EVERY ACCESS IS GUARDED. A private window, cleared site data, or a browser set to block site
// data does not return null from localStorage -- it THROWS on the property access itself. The
// theme preflight in zoom/index.html already wraps its read for this reason; so does this.

export const SIDEBAR_KEY = "newsprint:sidebar";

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

export const readSidebarOpen = (storage: Storage | null): boolean =>
  read(storage, SIDEBAR_KEY) === "open";

export const writeSidebarOpen = (storage: Storage | null, open: boolean): void =>
  write(storage, SIDEBAR_KEY, open ? "open" : "closed");
