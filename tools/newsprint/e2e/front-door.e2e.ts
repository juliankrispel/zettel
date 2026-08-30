import { utimesSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { startSession, txnNames, waitUntilReady, zettel } from "./harness.ts";

/**
 * Birth a second record on the SAME server, strictly newer than "r".
 *
 * Every gate below needs this: with only "r" on the server, the door's own fallback
 * (`byActive[0]` in front-door.ts's redirect script) IS "r" -- so a round trip that lands back on
 * "/r/..." would say nothing about the `newsprint:last-record` write, or about the door's `last`
 * lookup, since the fallback path lands there too. A second record whose activity is unambiguously
 * newer makes the two paths diverge: landing on "r" can only mean the remembered-record path fired,
 * and landing on the sibling can only mean the fallback did.
 *
 * BACKDATED FORWARD, NOT LEFT TO WALL-CLOCK LUCK. `newestActivity` (butler/src/serve.ts) reads
 * mtimes off `txns/`, and two `zettel init`s a few milliseconds apart can land in the same
 * filesystem-mtime bucket -- which ties, and the tie-break is alphabetical NAME order ("r" sorts
 * before "second"), silently picking the wrong record and making this fixture flaky rather than
 * simply wrong. An hour out is unambiguous under any filesystem's mtime resolution.
 */
const addNewerSibling = (home: string, seat: string, name: string): void => {
  const dir = join(home, `${name}.zettel`);
  const born = zettel(["init", dir, "--agent", seat], home);
  expect(born.status, born.stderr || born.stdout).toBe(0);
  const future = new Date(Date.now() + 60 * 60 * 1000);
  for (const rel of txnNames(dir)) utimesSync(join(dir, "txns", rel), future, future);
};

// THE DOCK LAUNCH, ROUND TRIP. Reading a record teaches the browser which book is open
// (newsprint:last-record); launching at / — what the installed Colophon app does, start_url "/"
// — must reopen that book, seated, without the CLI in the loop. One test carries both halves:
// the write on boot and the read on launch.
test("visiting / after reading a record reopens that record, seated", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);           // read the record once: boot writes last-record
    await waitUntilReady(page);

    // See addNewerSibling's doc comment: without this, the assertions below would pass even if
    // the last-record write (or the door's read of it) were deleted outright.
    addNewerSibling(s.home, s.seat, "second");

    // PORTED FROM shelf.e2e.ts (retired): the shelf PAGE's fallback list is gone (the menu opens a
    // pane instead — guarded by keyboard-navigation.e2e.ts / quick-find.e2e.ts / shelf-link.test.ts,
    // none of which retire with the page), but "/" still hands out every record as a real, seated
    // link — `a.doc` became `a.record`. Fetched directly rather than navigated: navigating to "/"
    // here fires the door's own redirect script before a click could ever land, and that redirect
    // IS the round trip this test's second half proves, so a click-through would just race it.
    const html = await (await page.request.get(`${s.origin}/`, { headers: { accept: "text/html" } })).text();
    expect(html, "the front door renders the record as a seated a.record anchor").toContain(
      `<a class="record" href="/r/?as=${encodeURIComponent(s.seat)}">r</a>`,
    );

    await page.goto(`${s.origin}/`);  // the dock launch
    // Lands on "r", the record just read -- NOT "second", which is both newer and the door's own
    // fallback pick. Only the remembered-record path explains that.
    await page.waitForURL(`${s.origin}/r/?as=${encodeURIComponent(s.seat)}`);
    await waitUntilReady(page);       // and the page it landed on actually boots
  } finally { await s.stop(); }
});

test("a cold launch at / lands on the most recently active record", async ({ page }) => {
  const s = await startSession();
  try {
    // No browser visit at all before the launch -- this test is entirely about the fallback path,
    // never touching localStorage. "second" is born strictly newer than "r" (addNewerSibling), so
    // landing here rather than on "r" positively proves the most-recently-active fallback, not just
    // "landed somewhere with a seat".
    addNewerSibling(s.home, s.seat, "second");

    await page.goto(`${s.origin}/`);  // no last-record in this fresh context
    await page.waitForURL(`${s.origin}/second/?as=${encodeURIComponent(s.seat)}`);
  } finally { await s.stop(); }
});
