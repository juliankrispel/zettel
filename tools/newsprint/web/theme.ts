export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "newsprint:theme";
export const THEME_MEDIA_QUERY = "(prefers-color-scheme: dark)";

export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface ThemeMedia {
  readonly matches: boolean;
  addEventListener?(type: "change", listener: () => void): void;
  removeEventListener?(type: "change", listener: () => void): void;
  addListener?(listener: () => void): void;
  removeListener?(listener: () => void): void;
}

export interface ThemeController {
  preference(): ThemePreference;
  resolved(): ResolvedTheme;
  set(preference: ThemePreference): void;
  destroy(): void;
}

const PREFERENCES: readonly ThemePreference[] = ["system", "light", "dark"];
const GLYPHS: Readonly<Record<ThemePreference, string>> = {
  system: "◐",
  light: "☼",
  dark: "☾",
};

const isThemePreference = (value: string | null): value is ThemePreference =>
  value !== null && PREFERENCES.includes(value as ThemePreference);

const safeStorage = (win: Window): ThemeStorage | null => {
  try {
    return win.localStorage;
  } catch {
    return null;
  }
};

export const readThemePreference = (storage: ThemeStorage | null): ThemePreference => {
  try {
    const value = storage?.getItem(THEME_STORAGE_KEY) ?? null;
    return isThemePreference(value) ? value : "system";
  } catch {
    return "system";
  }
};

export const resolveTheme = (preference: ThemePreference, systemDark: boolean): ResolvedTheme =>
  preference === "system" ? (systemDark ? "dark" : "light") : preference;

export const nextThemePreference = (preference: ThemePreference): ThemePreference =>
  PREFERENCES[(PREFERENCES.indexOf(preference) + 1) % PREFERENCES.length]!;

const rememberTheme = (storage: ThemeStorage | null, preference: ThemePreference): void => {
  try {
    storage?.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // A theme remains useful for this tab when browser storage is unavailable.
  }
};

/**
 * Reader-local theme chrome. It only annotates the root element and never enters editor DOM,
 * transactions, or record state. The inline head preflight applies the same attributes before
 * CSS loads; this controller takes over for user and operating-system changes after boot.
 */
export const installThemeControl = (
  button: HTMLButtonElement,
  opts: {
    readonly win?: Window;
    readonly storage?: ThemeStorage | null;
    readonly media?: ThemeMedia;
  } = {},
): ThemeController => {
  const win = opts.win ?? button.ownerDocument.defaultView ?? window;
  const doc = button.ownerDocument;
  const storage = opts.storage === undefined ? safeStorage(win) : opts.storage;
  const media = opts.media ?? win.matchMedia(THEME_MEDIA_QUERY);
  let preference = readThemePreference(storage);
  let current = resolveTheme(preference, media.matches);

  const paint = (): void => {
    current = resolveTheme(preference, media.matches);
    const next = nextThemePreference(preference);
    const label = `Theme: ${preference}${preference === "system" ? ` (${current})` : ""}. Activate for ${next} theme`;
    doc.documentElement.dataset["theme"] = preference;
    doc.documentElement.dataset["colorScheme"] = current;
    button.dataset["themePreference"] = preference;
    button.setAttribute("aria-label", label);
    button.setAttribute("title", label);
    const glyph = button.querySelector<HTMLElement>("[data-theme-glyph]");
    if (glyph !== null) glyph.textContent = GLYPHS[preference];
  };

  const set = (next: ThemePreference): void => {
    preference = next;
    rememberTheme(storage, preference);
    paint();
  };
  const onClick = (): void => set(nextThemePreference(preference));
  const onSystemChange = (): void => paint();

  button.addEventListener("click", onClick);
  if (media.addEventListener !== undefined) media.addEventListener("change", onSystemChange);
  else media.addListener?.(onSystemChange);
  paint();

  return {
    preference: () => preference,
    resolved: () => current,
    set,
    destroy: () => {
      button.removeEventListener("click", onClick);
      if (media.removeEventListener !== undefined) media.removeEventListener("change", onSystemChange);
      else media.removeListener?.(onSystemChange);
    },
  };
};
