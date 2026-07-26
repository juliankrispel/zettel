import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { guard } from "./guard.ts";

test("guard: a rejecting work fn is caught, onError fires, no throw escapes", async () => {
  let seen: unknown = null;
  let resolved = false;
  const done = new Promise<void>((r) => {
    guard(async () => { throw new Error("boom"); }, (e) => { seen = e; r(); });
  });
  await done;
  resolved = true;
  assert.equal(resolved, true);
  assert.ok(seen instanceof Error && (seen as Error).message === "boom");
});

test("guard: a synchronous throw in work is caught too", async () => {
  let seen: unknown = null;
  const done = new Promise<void>((r) => {
    guard(() => { throw new Error("sync"); }, (e) => { seen = e; r(); });
  });
  await done;
  assert.ok(seen instanceof Error && (seen as Error).message === "sync");
});

test("guard: a resolving work fn never calls onError", async () => {
  let called = false;
  await new Promise<void>((r) => { guard(async () => { r(); }, () => { called = true; }); });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(called, false);
});

test("injection: a throwing handler leaves the surface mounted and shows the banner", () => {
  const dom = new JSDOM(`<!doctype html><body><div id="guardBanner"></div><main id="page">alive</main></body>`);
  const doc = dom.window.document;
  const surface = (e: unknown): void => {
    const b = doc.getElementById("guardBanner")!;
    b.textContent = "err: " + String(e);
    b.classList.add("show");
  };
  // Simulate a handler whose post throws mid-way (the demolished-crime-scene failure class).
  guard(async () => { throw new Error("post failed"); }, surface);
  return new Promise<void>((r) => setTimeout(() => {
    assert.equal(doc.getElementById("page")!.textContent, "alive", "surface still mounted");
    assert.ok(doc.getElementById("guardBanner")!.classList.contains("show"), "banner shown");
    r();
  }, 0));
});
