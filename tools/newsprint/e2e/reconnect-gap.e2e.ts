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
// Method: poll /roster. The page connects with `?as=<seat>&doc=<rec>`, so it appears in the
// roster (server.ts's `rosterJson` lists seated clients); no other client exists in this scene,
// so roster length goes 1 -> 0 -> 1 across a reload. Polling is an ordinary GET and never joins
// the client set, so the observer cannot perturb what it observes.
const POLL_MS = 10;

const rosterSize = async (butlerUrl: string): Promise<number> => {
  const res = await fetch(`${butlerUrl}/roster`);
  const seats = (await res.json()) as unknown[];
  return seats.length;
};

/** Poll until `pred(size)`, returning the wall-clock ms at which it first held. */
const until = async (butlerUrl: string, pred: (n: number) => boolean, timeoutMs: number): Promise<number> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred(await rosterSize(butlerUrl))) return Date.now();
    if (Date.now() >= deadline) throw new Error(`roster never satisfied predicate within ${timeoutMs}ms`);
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
    await until(session.butlerUrl, (n) => n === 1, 30_000);

    const gaps: number[] = [];
    for (let i = 0; i < 5; i++) {
      const reload = page.reload();
      const gone = await until(session.butlerUrl, (n) => n === 0, 30_000);
      const back = await until(session.butlerUrl, (n) => n === 1, 60_000);
      gaps.push(back - gone);
      await reload;
      await waitUntilReady(page);
    }

    const worst = Math.max(...gaps);
    console.log(`reconnect gap ms: ${gaps.join(", ")} | worst ${worst}`);

    // The ceiling, not the reading. If a future change makes reconnection an order of magnitude
    // slower, this fails while there is still an enormous margin to N -- which is the point.
    expect(worst).toBeLessThan(15_000);
  } finally {
    session?.stop();
  }
});
