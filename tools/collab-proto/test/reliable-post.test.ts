import { test } from "node:test";
import assert from "node:assert/strict";
import { createReliablePoster } from "../web/reliable-post.ts";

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
  assert.equal(poster.pendingCount(), 1, "an unresolved fetch must not be treated as delivered");

  poster.flushForUnload();

  assert.equal(poster.pendingCount(), 0);
  assert.deepEqual(beacons, [{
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

  assert.equal(poster.pendingCount(), 2);
});
