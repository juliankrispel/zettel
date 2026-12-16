// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, pid, text } from "@zettel/model";
import { mount } from "@zettel/test-islands/bound";
import type { MountHandle } from "./mount.js";
import { probe } from "./testing.js";

// The handle a host holds carries no counter and no debug hook: those are the probe's, reached
// through `@zettel/view-dom/testing`.

const MOVED = [
  "escapes", "composedMutations", "crossBlockDeclines", "staleMapDeclines", "bailed", "fallbacks",
  "flushedEnters", "multiRange", "states", "placeVisits", "touched", "removed",
  "debugResolveDomPoint", "debugCell", "debugSnapshotCaretAsAnchor", "debugRestoreCaretFromAnchor",
  "debugWriteSelection", "compositionState", "selectionHandlers",
] as const;

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const start = () => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));

test("a mounted handle has no debug member and none of the probe's members", () => {
  handle = mount(root, start());
  const keys = Reflect.ownKeys(handle).map(String);
  expect(keys.length).toBeGreaterThan(0);
  expect(keys.filter((k) => k.startsWith("debug"))).toEqual([]);
  expect(keys.filter((k) => (MOVED as readonly string[]).includes(k))).toEqual([]);
  expect(keys).toContain("divergence");
});

test("the probe answers every moved member", () => {
  handle = mount(root, start());
  expect(Object.keys(probe(handle)).sort()).toEqual([...MOVED].sort());
});

test("probe refuses an object mount did not make", () => {
  handle = mount(root, start());
  const copy = { ...handle };
  expect(() => probe(copy)).toThrow(/not a handle mount made/);
});

test("after destroy the probe still answers, with the counters' last values", () => {
  const h = mount(root, start());
  probe(h).debugWriteSelection({ lo: 2, hi: 2 });
  expect(h.state()).not.toBeNull();
  const states = probe(h).states();
  expect(states).toBeGreaterThan(0);
  h.destroy();
  expect(probe(h).states()).toBe(states);
  expect(probe(h).escapes()).toBe(0);
});
