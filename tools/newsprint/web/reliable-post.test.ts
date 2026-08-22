import { expect, test } from "vitest";
import { createReliablePoster } from "./reliable-post.ts";

// The two unload-flush gates, moved here with their subject (row 74) — translated from
// node:test in tools/collab-proto/test; the claims are unchanged.

test("flushForUnload sends still-pending writes through sendBeacon", () => {
  const beacons: { url: string; data: BodyInit }[] = [];
  const poster = createReliablePoster({
    butler: "http://127.0.0.1:4321",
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
  const poster = createReliablePoster({
    butler: "http://127.0.0.1:4321",
    fetch: async () => new Promise<Response>(() => {}),
    sendBeacon: () => false,
  });

  poster.post({ name: "julian.1.json", json: "one" });
  poster.post({ name: "julian.2.json", json: "two" });

  poster.flushForUnload();

  expect(poster.pendingCount()).toBe(2);
});
