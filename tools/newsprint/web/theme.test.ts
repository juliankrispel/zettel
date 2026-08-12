// @vitest-environment jsdom
import { beforeEach, describe, expect, test } from "vitest";
import {
  installThemeControl,
  nextThemePreference,
  readThemePreference,
  resolveTheme,
  THEME_STORAGE_KEY,
  type ThemeStorage,
} from "./theme.ts";

class MemoryStorage implements ThemeStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
}

const themeButton = (): HTMLButtonElement => {
  const button = document.createElement("button");
  button.innerHTML = '<span data-theme-glyph aria-hidden="true">◐</span>';
  document.body.append(button);
  return button;
};

describe("newsprint theme", () => {
  beforeEach(() => {
    document.body.replaceChildren();
    delete document.documentElement.dataset["theme"];
    delete document.documentElement.dataset["colorScheme"];
  });

  test("validates, resolves, and cycles preferences", () => {
    const storage = new MemoryStorage();
    storage.values.set(THEME_STORAGE_KEY, "sepia");
    expect(readThemePreference(storage)).toBe("system");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("light", true)).toBe("light");
    expect(nextThemePreference("system")).toBe("light");
    expect(nextThemePreference("light")).toBe("dark");
    expect(nextThemePreference("dark")).toBe("system");
  });

  test("applies and persists all three states from one accessible control", () => {
    const storage = new MemoryStorage();
    const button = themeButton();
    const media = { matches: true };
    const controller = installThemeControl(button, { storage, media });

    expect(controller.preference()).toBe("system");
    expect(controller.resolved()).toBe("dark");
    expect(document.documentElement.dataset["theme"]).toBe("system");
    expect(document.documentElement.dataset["colorScheme"]).toBe("dark");
    expect(button.getAttribute("aria-label")).toBe("Theme: system (dark). Activate for light theme");
    expect(button.textContent).toBe("◐");

    button.click();
    expect(controller.preference()).toBe("light");
    expect(controller.resolved()).toBe("light");
    expect(storage.values.get(THEME_STORAGE_KEY)).toBe("light");
    expect(button.textContent).toBe("☼");

    button.click();
    expect(controller.preference()).toBe("dark");
    expect(controller.resolved()).toBe("dark");
    expect(button.textContent).toBe("☾");

    button.click();
    expect(controller.preference()).toBe("system");
    expect(controller.resolved()).toBe("dark");
    expect(button.textContent).toBe("◐");
    controller.destroy();
  });

  test("tracks operating-system changes only through the system preference", () => {
    let listener: (() => void) | undefined;
    const media = {
      matches: false,
      addEventListener: (_type: "change", next: () => void) => { listener = next; },
      removeEventListener: () => { listener = undefined; },
    };
    const button = themeButton();
    const controller = installThemeControl(button, { storage: new MemoryStorage(), media });

    expect(controller.resolved()).toBe("light");
    media.matches = true;
    listener?.();
    expect(controller.resolved()).toBe("dark");
    expect(document.documentElement.dataset["colorScheme"]).toBe("dark");

    controller.set("light");
    media.matches = false;
    listener?.();
    expect(controller.resolved()).toBe("light");
    controller.destroy();
    expect(listener).toBeUndefined();
  });
});
