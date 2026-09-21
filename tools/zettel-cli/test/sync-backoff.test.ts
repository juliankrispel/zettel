import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKOFF_BASE_MS, BACKOFF_CAP_MS, backoffMs } from "../src/sync-backoff.ts";

test("the first retry waits the base delay, and each further failure doubles it", () => {
  assert.equal(BACKOFF_BASE_MS, 2_000);
  assert.equal(backoffMs(1), 2_000);
  assert.equal(backoffMs(2), 4_000);
  assert.equal(backoffMs(3), 8_000);
  assert.equal(backoffMs(4), 16_000);
});

test("the delay stops doubling at the cap, so a dead relay is polled, not hammered", () => {
  assert.equal(BACKOFF_CAP_MS, 5 * 60_000);
  // 2s doubling reaches the 5m cap on the 9th consecutive failure and stays there.
  assert.equal(backoffMs(8), 256_000);
  assert.equal(backoffMs(9), BACKOFF_CAP_MS);
  for (const failures of [10, 50, 1_000, Number.MAX_SAFE_INTEGER]) {
    assert.equal(backoffMs(failures), BACKOFF_CAP_MS, `failures=${failures} must not exceed the cap`);
  }
});

/**
 * The bug this whole module exists for: a flat 2s retry against a relay that will never answer
 * cost 324,981 attempts in one session. The cap is only worth having if it bounds the RATE, so
 * assert the bound as a count over a window rather than trusting the formula by eye.
 */
test("an hour against a dead relay costs ~19 attempts, not ~1,800", () => {
  const attemptsWithin = (windowMs: number): number => {
    let elapsed = 0;
    let failures = 0;
    while (elapsed < windowMs) {
      failures += 1;
      elapsed += backoffMs(failures);
    }
    return failures;
  };
  const hour = attemptsWithin(60 * 60_000);
  // 8 attempts climb the ramp (2+4+...+256s ≈ 8.5min), then ~10 more at the 5m cap.
  assert.ok(hour <= 20, `an hour should cost at most 20 attempts, got ${hour}`);
  assert.ok(hour >= 15, `an hour should still poll often enough to reconnect, got ${hour}`);
  // The flat 2s loop this replaces made 1,800 an hour.
  assert.ok(hour * 90 < 1_800, `must be ~2 orders of magnitude below the flat 2s loop, got ${hour}`);
});

test("a reconnect resets the schedule, so a brief blip does not leave a record on a 5m poll", () => {
  // Modelled as the caller does it: success sets the counter back to zero.
  let failures = 4;
  assert.equal(backoffMs(failures), 16_000);
  failures = 0; // onConnect
  assert.equal(backoffMs(failures + 1), BACKOFF_BASE_MS);
});
