// Deliberately NOT `// @vitest-environment jsdom`.
//
// This module is the one place newsprint's reader-local geometry lives, and its whole claim is
// that it touches localStorage and nothing else -- no `document`, no `window`, no network. Running
// it under the node environment makes that claim structural rather than aspirational: a `document`
// reference that crept in would not merely fail a spy, it would have nowhere to resolve. The
// tripwires below then catch the same class at call time with a name attached, so a regression
// reports WHICH sink was touched instead of "ReferenceError: document is not defined".
import { describe, expect, test } from "vitest";
import {
  boundsFor,
  clampWidth,
  cssVariablesFor,
  DEFAULT_METRICS,
  loadMetrics,
  saveMetrics,
  type PaneMetrics,
} from "./pane-reserve.ts";

const KEY = "newsprint:pane-metrics";

interface StorageCall {
  readonly method: string;
  readonly args: readonly unknown[];
}

/** Every Storage member records itself, so a gate can assert the exact traffic, not just the result. */
const recordingStorage = (seed: Readonly<Record<string, string>> = {}) => {
  const data = new Map<string, string>(Object.entries(seed));
  const calls: StorageCall[] = [];
  const storage = {
    get length(): number { calls.push({ method: "length", args: [] }); return data.size; },
    clear(): void { calls.push({ method: "clear", args: [] }); data.clear(); },
    getItem(key: string): string | null { calls.push({ method: "getItem", args: [key] }); return data.get(key) ?? null; },
    key(index: number): string | null { calls.push({ method: "key", args: [index] }); return [...data.keys()][index] ?? null; },
    removeItem(key: string): void { calls.push({ method: "removeItem", args: [key] }); data.delete(key); },
    setItem(key: string, value: string): void { calls.push({ method: "setItem", args: [key, value] }); data.set(key, value); },
  } as Storage;
  return { storage, calls, data };
};

const barredStorage = (): Storage => ({
  get length(): number { throw new DOMException("SecurityError"); },
  clear(): void { throw new DOMException("SecurityError"); },
  getItem(): string | null { throw new DOMException("SecurityError"); },
  key(): string | null { throw new DOMException("SecurityError"); },
  removeItem(): void { throw new DOMException("SecurityError"); },
  setItem(): void { throw new DOMException("SecurityError"); },
} as Storage);

const SINKS = ["document", "window", "localStorage", "sessionStorage", "indexedDB", "fetch"] as const;

/**
 * Runs `body` with every ambient sink replaced by a getter that names itself when read, and fails
 * if any of them was. Returns the names it managed to install so a gate can assert the tripwire
 * it cares about was actually armed -- a tripwire that silently failed to install is decorative.
 */
const withTripwires = (body: () => void): readonly string[] => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const restore: (() => void)[] = [];
  const armed: string[] = [];
  const touched: string[] = [];
  for (const name of SINKS) {
    const descriptor = Object.getOwnPropertyDescriptor(globals, name);
    if (descriptor !== undefined && descriptor.configurable !== true) continue;
    try {
      Object.defineProperty(globals, name, {
        configurable: true,
        get: () => { touched.push(name); return undefined; },
      });
    } catch { continue; }
    armed.push(name);
    restore.push(() => {
      if (descriptor === undefined) delete globals[name];
      else Object.defineProperty(globals, name, descriptor);
    });
  }
  try {
    body();
    expect(touched).toEqual([]);
    return armed;
  } finally {
    for (const undo of restore.reverse()) undo();
  }
};

describe("pane bounds", () => {
  test("each side has its own rem band, and the band scales with the root font size", () => {
    expect(boundsFor("left", 2000, 16)).toEqual({ min: 192, max: 384 });
    expect(boundsFor("right", 2000, 16)).toEqual({ min: 320, max: 448 });
    expect(boundsFor("left", 2000, 20)).toEqual({ min: 240, max: 480 });
    expect(boundsFor("right", 2000, 20)).toEqual({ min: 400, max: 560 });
  });

  test("a pane can never be wider than the window it sits in", () => {
    // The reason bounds are computed and never stored: the window is the only authority on how
    // much room there is, and it changes under a saved number without telling anyone.
    expect(boundsFor("right", 320, 16)).toEqual({ min: 320, max: 320 });
    expect(boundsFor("left", 300, 16)).toEqual({ min: 192, max: 300 });
    expect(boundsFor("left", 100, 16)).toEqual({ min: 100, max: 100 });
  });

  test("bounds are whole pixels even when the root font size is fractional", () => {
    expect(boundsFor("left", 2000, 16.5)).toEqual({ min: 198, max: 396 });
    expect(boundsFor("right", 2000, 17.3)).toEqual({ min: 346, max: 484 });
  });

  test("an unusable root font size falls back to 16 rather than producing a zero-width pane", () => {
    expect(boundsFor("left", 2000, 0)).toEqual({ min: 192, max: 384 });
    expect(boundsFor("left", 2000, Number.NaN)).toEqual({ min: 192, max: 384 });
    expect(boundsFor("right", 2000, -16)).toEqual({ min: 320, max: 448 });
  });

  test("clampWidth pins into the band and rounds to whole pixels", () => {
    const bounds = { min: 192, max: 384 };
    expect(clampWidth(10, bounds)).toBe(192);
    expect(clampWidth(1000, bounds)).toBe(384);
    expect(clampWidth(240.4, bounds)).toBe(240);
    expect(clampWidth(Number.NaN, bounds)).toBe(192);
  });
});

describe("loading reader-local metrics", () => {
  test("no storage at all still yields usable geometry", () => {
    expect(loadMetrics(null, 2000, 16)).toEqual(DEFAULT_METRICS);
  });

  test("nothing saved yields the defaults", () => {
    const { storage } = recordingStorage();
    expect(loadMetrics(storage, 2000, 16)).toEqual(DEFAULT_METRICS);
  });

  test("what saveMetrics wrote is what loadMetrics reads back", () => {
    const { storage } = recordingStorage();
    const metrics: PaneMetrics = { leftWidth: 260, rightWidth: 400, leftCollapsed: true };
    saveMetrics(storage, metrics);
    expect(loadMetrics(storage, 2000, 16)).toEqual(metrics);
  });

  test("all three fields live under ONE key", () => {
    // Three keys would allow a reader whose left width saved and whose collapse state did not --
    // a combination that never existed on anyone's screen. One key makes it unrepresentable.
    const { storage, calls, data } = recordingStorage();
    saveMetrics(storage, { leftWidth: 260, rightWidth: 400, leftCollapsed: true });
    expect([...data.keys()]).toEqual([KEY]);
    expect(calls.filter((call) => call.method === "setItem")).toHaveLength(1);
    loadMetrics(storage, 2000, 16);
    expect(new Set(calls.map((call) => call.args[0]))).toEqual(new Set([KEY]));
  });

  test("a saved width from a wider desk clamps to the window in front of the reader", () => {
    const { storage } = recordingStorage({
      [KEY]: JSON.stringify({ leftWidth: 380, rightWidth: 440, leftCollapsed: false }),
    });
    expect(loadMetrics(storage, 320, 16)).toEqual({ leftWidth: 320, rightWidth: 320, leftCollapsed: false });
    expect(loadMetrics(storage, 2000, 16)).toEqual({ leftWidth: 380, rightWidth: 440, leftCollapsed: false });
  });

  test("unparseable storage yields the defaults instead of throwing", () => {
    const { storage } = recordingStorage({ [KEY]: "352px" });
    expect(loadMetrics(storage, 2000, 16)).toEqual(DEFAULT_METRICS);
    const { storage: nullish } = recordingStorage({ [KEY]: "null" });
    expect(loadMetrics(nullish, 2000, 16)).toEqual(DEFAULT_METRICS);
    const { storage: array } = recordingStorage({ [KEY]: "[240,352,false]" });
    expect(loadMetrics(array, 2000, 16)).toEqual(DEFAULT_METRICS);
  });

  test("one rotten field does not poison the others", () => {
    // The value in storage was written by a PREVIOUS VERSION of this app, and one day it will
    // have been: the shape here has already changed once (a bare `NNNpx` string under
    // `newsprint:pane-width`). Falling back per FIELD is what keeps that reader's right pane
    // where they left it while only the field that no longer makes sense resets.
    const { storage } = recordingStorage({
      [KEY]: JSON.stringify({ leftWidth: "wide", rightWidth: 400, leftCollapsed: "yes" }),
    });
    expect(loadMetrics(storage, 2000, 16)).toEqual({
      leftWidth: DEFAULT_METRICS.leftWidth,
      rightWidth: 400,
      leftCollapsed: false,
    });
  });

  test("NaN, Infinity and missing fields each fall back alone", () => {
    const { storage } = recordingStorage({
      [KEY]: '{"leftWidth":null,"rightWidth":1e999,"leftCollapsed":true}',
    });
    expect(loadMetrics(storage, 2000, 16)).toEqual({
      leftWidth: DEFAULT_METRICS.leftWidth,
      rightWidth: DEFAULT_METRICS.rightWidth,
      leftCollapsed: true,
    });
    const { storage: sparse } = recordingStorage({ [KEY]: '{"leftCollapsed":true}' });
    expect(loadMetrics(sparse, 2000, 16)).toEqual({ ...DEFAULT_METRICS, leftCollapsed: true });
  });

  test("fields this version does not know are not carried into the returned metrics", () => {
    const { storage } = recordingStorage({
      [KEY]: JSON.stringify({ leftWidth: 240, rightWidth: 352, leftCollapsed: false, rightCollapsed: true, theme: "dark" }),
    });
    const metrics = loadMetrics(storage, 2000, 16);
    expect(Object.keys(metrics).sort()).toEqual(["leftCollapsed", "leftWidth", "rightWidth"]);
  });

  test("barred storage (Safari private mode) loads defaults and saves silently", () => {
    const storage = barredStorage();
    expect(() => loadMetrics(storage, 2000, 16)).not.toThrow();
    expect(loadMetrics(storage, 2000, 16)).toEqual(DEFAULT_METRICS);
    expect(() => saveMetrics(storage, DEFAULT_METRICS)).not.toThrow();
  });

  test("saving with no storage is a no-op, not a throw", () => {
    expect(() => saveMetrics(null, DEFAULT_METRICS)).not.toThrow();
  });
});

describe("collapse belongs to the left pane alone", () => {
  test("the metrics shape carries exactly one collapsed flag", () => {
    // The right pane's collapsed state IS its absence -- the dock holds one root or none. A
    // `rightCollapsed` here would be a second, silently divergent answer to "is it showing".
    expect(Object.keys(DEFAULT_METRICS).sort()).toEqual(["leftCollapsed", "leftWidth", "rightWidth"]);
  });

  test("a collapsed left pane still reports the width it will return to", () => {
    // Collapsed is a rendering state (the compact outline), not a width of zero. Zeroing the
    // custom property here would lose the reader's chosen width the moment they collapsed.
    const collapsed: PaneMetrics = { leftWidth: 300, rightWidth: 352, leftCollapsed: true };
    expect(cssVariablesFor(collapsed)).toEqual({ "--left-pane-width": "300px", "--pane-width": "352px" });
  });
});

describe("custom properties", () => {
  test("exactly the two properties the sheet reads, as px strings", () => {
    expect(cssVariablesFor({ leftWidth: 240, rightWidth: 352, leftCollapsed: false })).toEqual({
      "--left-pane-width": "240px",
      "--pane-width": "352px",
    });
  });

  test("fractional widths are emitted as whole pixels", () => {
    expect(cssVariablesFor({ leftWidth: 240.6, rightWidth: 352.2, leftCollapsed: false }))
      .toEqual({ "--left-pane-width": "241px", "--pane-width": "352px" });
  });
});

describe("this module writes to localStorage and nothing else", () => {
  test("a full load/save/render cycle touches no ambient sink", () => {
    const { storage, calls } = recordingStorage();
    const armed = withTripwires(() => {
      const loaded = loadMetrics(storage, 1440, 16);
      saveMetrics(storage, { ...loaded, leftWidth: 260, leftCollapsed: true });
      cssVariablesFor(loadMetrics(storage, 1440, 16));
      boundsFor("left", 1440, 16);
    });
    expect(armed).toContain("document");
    expect(armed).toContain("localStorage");
    expect(calls.map((call) => call.method)).toEqual(["getItem", "setItem", "getItem"]);
  });

  test("the tripwire itself fires when a sink IS touched", () => {
    // Proving the gate can fail. Without this, a tripwire that stopped arming would report
    // "nothing touched" forever, which is exactly what a broken alarm looks like.
    expect(() => withTripwires(() => {
      void (globalThis as unknown as Record<string, unknown>)["document"];
    })).toThrow();
  });
});
