// @vitest-environment jsdom
import { expect, test } from "vitest";
import {
  NARROW, readSidebarOpen, SIDEBAR_KEY,
  writeSidebarOpen,
} from "./sidebar-state.ts";

/** A Storage that throws on every access, as a private window or blocked site data does. */
const hostile = (): Storage => new Proxy({} as Storage, {
  get() { throw new DOMException("denied", "SecurityError"); },
});

const fresh = (): Storage => {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
    clear: () => map.clear(),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  } as Storage;
};

test("a wide first visit opens; a narrow first visit does not", () => {
  const store = fresh();
  expect(readSidebarOpen(store, 1440)).toBe(true);
  expect(readSidebarOpen(store, NARROW)).toBe(true);
  expect(readSidebarOpen(store, NARROW - 1)).toBe(false);
});

// A default that overrode the reader's own choice would be a worse bug than the one it prevents.
test("a stored choice beats the narrow-window default, in both directions", () => {
  const store = fresh();
  writeSidebarOpen(store, true);
  expect(readSidebarOpen(store, 700)).toBe(true);
  writeSidebarOpen(store, false);
  expect(readSidebarOpen(store, 1600)).toBe(false);
});

test("a retired tab preference has no effect on collapse state", () => {
  const store = fresh();
  store.setItem("newsprint:sidebar-tab", "outline");
  expect(readSidebarOpen(store, 1440)).toBe(true);
  writeSidebarOpen(store, false);
  expect(readSidebarOpen(store, 1440)).toBe(false);
});

// Storage that THROWS, not storage that is empty: a private window, cleared site data, or a
// browser set to block it. The page must render, not fail.
test("a throwing storage yields the defaults and swallows writes", () => {
  const store = hostile();
  expect(readSidebarOpen(store, 1440)).toBe(true);
  expect(readSidebarOpen(store, 700)).toBe(false);
  expect(() => writeSidebarOpen(store, false)).not.toThrow();
});

test("a null storage behaves as an absent one", () => {
  expect(readSidebarOpen(null, 1440)).toBe(true);
  expect(() => writeSidebarOpen(null, true)).not.toThrow();
});

test("the collapse key sits beside the theme's, in the same namespace", () => {
  expect(SIDEBAR_KEY).toBe("newsprint:sidebar");
});
