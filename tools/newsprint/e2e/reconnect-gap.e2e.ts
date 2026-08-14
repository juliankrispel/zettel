import { test, expect } from "@playwright/test";
import { startSession, waitUntilReady, type Session } from "./harness.ts";

// PIN 4's OWED MEASUREMENT, kept as a gate rather than thrown away after one reading.
//
// Butler idle-exit kills a butler that has no connected SSE client for N seconds. The one way
// that can be wrong is a live reader whose client is briefly gone: a page reload drops the
// EventSource and re-opens it after the bundle parses. If that gap ever approaches N, a butler
// dies under a reader who never left. So the gap is measured HERE, against the real surface with
// a real bundle, and asserted to stay far below N.
//
// The butler is UNMODIFIED in this file. What is measured is the browser's behaviour.
//
// Method: poll /roster. `/roster` returns `{ agent, since }[]` for seated SSE clients — `since`
// is set at connect and deleted at disconnect (server.ts:325,342). Polling is an ordinary GET
// and never joins the client set, so the observer cannot perturb what it observes.
//
// PROOF, NOT A GUESS: a reconnect is proved by the seat's `since` INCREASING, which cannot be
// missed between polls — it is a level, not an edge. The roster going empty in between is a
// courtesy reading, present only when a poll happens to land inside the gap; a gap shorter than
// one poll interval is real and unremarkable, not a broken observation, so it must not throw.
// The `gapMs` this file reports is therefore always an UPPER BOUND, not a resolved physical
// reading: each edge is detected on the next poll after the true event, so the method's noise
// floor is ~POLL_MS regardless of which case fires. See the report for the honest phrasing.
const POLL_MS = 10;

type RosterEntry = { agent: string; since: number };

const rosterEntry = async (butlerUrl: string, seat: string): Promise<RosterEntry | undefined> => {
  const res = await fetch(`${butlerUrl}/roster`);
  const seats = (await res.json()) as RosterEntry[];
  return seats.find((s) => s.agent === seat);
};

/** Poll until the seat first appears in the roster, returning the wall-clock ms at which it did. */
const untilSeated = async (butlerUrl: string, seat: string, timeoutMs: number): Promise<number> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await rosterEntry(butlerUrl, seat)) !== undefined) return Date.now();
    if (Date.now() >= deadline) throw new Error(`seat ${JSON.stringify(seat)} never reached the roster within ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
};

interface ReloadGap {
  /** Upper bound on the true disconnect-to-reconnect gap, in ms (see the file header). */
  readonly gapMs: number;
  /** Whether a poll actually caught the roster empty, vs. the zero edge falling between polls. */
  readonly zeroObserved: boolean;
}

/**
 * Watch one reload through `/roster`, keyed on `since` rather than on catching the roster at
 * size 0. `since` for a given seat can only increase by a fresh connect (server.ts sets it once
 * per connection and clears it on close), so "since > prevSince" is proof a new connection
 * replaced the old one — true whether or not any poll observed the roster empty in between.
 *
 * Two distinct failures stay red, because they are real regressions rather than a fast reload:
 * the seat never leaving the roster at all is impossible to distinguish from "no disconnect
 * happened" without an oracle, so this only distinguishes reconnect - vs - no-reconnect; the
 * caller separately proves initial seating via `untilSeated`.
 */
const watchReload = async (butlerUrl: string, seat: string, prevSince: number, timeoutMs: number): Promise<ReloadGap> => {
  const deadline = Date.now() + timeoutMs;
  let goneAt: number | null = null;
  for (;;) {
    const now = Date.now();
    const entry = await rosterEntry(butlerUrl, seat);
    if (entry !== undefined && entry.since > prevSince) {
      // The reconnect is proved. If no poll ever caught the seat absent, the true gap is real
      // but shorter than one poll interval -- report the bound, not a timeout.
      return goneAt === null ? { gapMs: POLL_MS, zeroObserved: false } : { gapMs: now - goneAt, zeroObserved: true };
    }
    if (entry === undefined && goneAt === null) goneAt = now;
    if (now >= deadline) {
      throw new Error(
        goneAt === null
          ? `seat ${JSON.stringify(seat)} never left the roster within ${timeoutMs}ms (no disconnect observed)`
          : `seat ${JSON.stringify(seat)} left the roster but never rejoined within ${timeoutMs}ms (no reconnect observed)`,
      );
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
};

test("a page reload's disconnect-to-reconnect gap stays far below the idle-exit budget", async ({ page }) => {
  test.setTimeout(180_000);
  let session: Session | undefined;
  try {
    session = await startSession({ prefix: "reconnect-gap-" });
    await page.goto(session.url);
    await waitUntilReady(page);
    await untilSeated(session.butlerUrl, session.seat, 30_000);

    const gaps: ReloadGap[] = [];
    let prevSince = (await rosterEntry(session.butlerUrl, session.seat))!.since;
    for (let i = 0; i < 5; i++) {
      const reload = page.reload();
      const result = await watchReload(session.butlerUrl, session.seat, prevSince, 60_000);
      gaps.push(result);
      prevSince = (await rosterEntry(session.butlerUrl, session.seat))!.since;
      await reload;
      await waitUntilReady(page);
    }

    const worst = Math.max(...gaps.map((g) => g.gapMs));
    const rendered = gaps.map((g) => (g.zeroObserved ? `${g.gapMs}` : `<=${g.gapMs}`));
    console.log(`reconnect gap ms: ${rendered.join(", ")} | worst ${worst}`);

    // The ceiling, not the reading. If a future change makes reconnection an order of magnitude
    // slower, this fails while there is still an enormous margin to N -- which is the point.
    expect(worst).toBeLessThan(15_000);
  } finally {
    await session?.stop();
  }
});
