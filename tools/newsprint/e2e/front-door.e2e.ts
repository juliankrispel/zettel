import { test, expect } from "@playwright/test";
import { startSession, waitUntilReady } from "./harness.ts";

// THE DOCK LAUNCH, ROUND TRIP. Reading a record teaches the browser which book is open
// (newsprint:last-record); launching at / — what the installed Colophon app does, start_url "/"
// — must reopen that book, seated, without the CLI in the loop. One test carries both halves:
// the write on boot and the read on launch.
test("visiting / after reading a record reopens that record, seated", async ({ page }) => {
  const s = await startSession();
  try {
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

    await page.goto(s.url);           // read the record once: boot writes last-record
    await waitUntilReady(page);
    await page.goto(`${s.origin}/`);  // the dock launch
    await page.waitForURL(`${s.origin}/r/?as=${encodeURIComponent(s.seat)}`);
    await waitUntilReady(page);       // and the page it landed on actually boots
  } finally { await s.stop(); }
});

test("a cold launch at / lands on the most recently active record", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(`${s.origin}/`);  // no last-record in this fresh context
    await page.waitForURL(new RegExp(`/r/\\?as=`));
  } finally { await s.stop(); }
});
