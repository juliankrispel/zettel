import { expect, test } from "vitest";
import { createReliablePoster } from "./reliable-post.ts";

// The two unload-flush gates, moved here with their subject (row 74) — translated from
// node:test in tools/collab-proto/test; the claims are unchanged.

test("flushForUnload sends still-pending writes through sendBeacon", () => {
  const beacons: { url: string; data: BodyInit }[] = [];
  const poster = createReliablePoster({
    butler: () => "http://127.0.0.1:4321",
    fetch: async () => new Promise<Response>(() => {}),
    sendBeacon: (url, data) => {
      beacons.push({ url, data });
      return true;
    },
  });

  poster.post({ name: "julian.1.json", json: "{\"ok\":true}" });
  expect(poster.pendingCount(), "an unresolved fetch must not be treated as delivered").toBe(1);

  poster.flushForUnload();

  expect(poster.pendingCount()).toBe(0);
  expect(beacons).toEqual([{
    url: "http://127.0.0.1:4321/txn?name=julian.1.json",
    data: "{\"ok\":true}",
  }]);
});

test("flushForUnload stops at the first rejected beacon and keeps that write queued", () => {
  // The rejecting mock COUNTS its calls and throws past a bound: a flush that ignores the
  // rejection without dequeuing is a SYNCHRONOUS infinite loop, which no test-runner timeout
  // can interrupt — measured 2026-08-23 when exactly that mutation hung the run instead of
  // reddening this gate. The bound converts the hang into a fast, named failure.
  let rejections = 0;
  const poster = createReliablePoster({
    butler: () => "http://127.0.0.1:4321",
    fetch: async () => new Promise<Response>(() => {}),
    sendBeacon: () => {
      if (++rejections > 10) throw new Error("flushForUnload kept beaconing past a rejection — it must stop at the first");
      return false;
    },
  });

  poster.post({ name: "julian.1.json", json: "one" });
  poster.post({ name: "julian.2.json", json: "two" });

  poster.flushForUnload();

  expect(poster.pendingCount()).toBe(2);
});

test("412 reports stale once and stops queued, future, retry and unload writes", async () => {
  const sent: string[] = [];
  const stale: string[] = [];
  const timers: (() => void)[] = [];
  const beacons: string[] = [];
  const poster = createReliablePoster({
    butler: () => "https://example.test/record",
    fetch: async (url) => { sent.push(String(url)); return new Response("fell behind", { status: 412 }); },
    onStale: (reason) => stale.push(reason),
    setTimer: (fn) => timers.push(fn),
    sendBeacon: (url) => { beacons.push(url); return true; },
  });
  poster.post({ name: "julian.1-4.json", json: "one" });
  poster.post({ name: "julian.5-8.json", json: "two" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(stale).toHaveLength(1);
  expect(stale[0]).toContain("fell behind");
  poster.post({ name: "julian.9-12.json", json: "three" });
  timers.forEach((fn) => fn());
  poster.flushForUnload();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sent).toHaveLength(1);
  expect(stale).toHaveLength(1);
  expect(timers).toHaveLength(0);
  expect(beacons).toHaveLength(0);
});

test("409 remains delivered and drains the following file", async () => {
  const sent: string[] = [];
  const poster = createReliablePoster({
    butler: () => "https://example.test/record",
    fetch: async (url) => { sent.push(String(url)); return new Response("", { status: 409 }); },
  });
  poster.post({ name: "julian.1.json", json: "one" });
  poster.post({ name: "julian.2.json", json: "two" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sent).toHaveLength(2);
  expect(poster.pendingCount()).toBe(0);
});
