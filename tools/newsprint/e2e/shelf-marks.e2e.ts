import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { startSession, zettel } from "./harness.ts";

// WHAT THE SHELF SAYS ABOUT RECORDS YOU ARE NOT IN (change awareness, slice 1).
//
// MARKS ARE ASSERTED BY NAME, NEVER BY COLOUR. Every one of them carries an `aria-label` or sits
// in the row's own sentence, because a mark is a claim about somebody's work and a reader who
// cannot see a 8px dot is owed the same claim in words.
//
// THE LEDGER IS THE BROWSER'S, so these scenes are the only place the projection meets the real
// store: unit tests inject a fake IndexedDB, and a fake cannot tell you that a fresh profile is
// quiet or that a second record's ring appears where nobody has been.

// A ROW IS FOUND BY WHAT IT SHOWS -- its TITLE, which is the record's first heading, falling back
// to its shelf name when it has none. Looking it up by directory name finds nothing the moment a
// record acquires a heading, which is the state every real record is in.
const shelfRow = (page: import("@playwright/test").Page, shown: string) =>
  page.locator(".zoom-doc-entry", { has: page.locator(`.zoom-doc-row:has-text("${shown}")`) });

test("a record that arrives after you got here shows a ring, and says who made it", async ({ page }) => {
  const s = await startSession({ prefix: "shelf-marks-" });

  // ARRIVE FIRST. A profile that has never been here baselines the shelf as seen (a wall of rings
  // on a first run says nothing), so "new" is only meaningful for a record that appears AFTER
  // this device knows the shelf -- which is exactly the case the ring is for.
  await page.goto(`${s.origin}/r/zoom/?as=${encodeURIComponent(s.seat)}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });

  // `alex` never opens the browser, so everything the shelf says about this record is the
  // projection's answer, not a side effect of the visit.
  const other = join(s.home, "release-notes.zettel");
  expect(zettel(["init", other], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);
  expect(zettel(["append", other, "# Release notes"], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);

  await page.reload();
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await page.locator("#zoom-nav-toggle").click();

  const row = shelfRow(page, "Release notes");
  await expect(row.locator(".zoom-doc-mark")).toHaveAttribute("aria-label", "New");
  // The row's sentence is its accessible description at all times, hover or no hover.
  await expect(row.locator(".zoom-doc-row")).toHaveAccessibleDescription(/created this/);
  await s.stop();
});

test("the record you are reading is not marked, and a fresh profile is quiet about the rest", async ({ browser }) => {
  const s = await startSession({ prefix: "shelf-marks-quiet-" });
  const other = join(s.home, "release-notes.zettel");
  expect(zettel(["init", other], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);

  // A PROFILE THAT HAS SEEN NOTHING STARTS QUIET, not ringing on every row: the baseline records
  // what is already there as seen, the same act the in-record ledger takes on its first use.
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${s.origin}/r/zoom/?as=${encodeURIComponent(s.seat)}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await page.locator("#zoom-nav-toggle").click();
  // BY EXACT NAME: "r" is a substring of half the titles on any shelf, including "Release notes".
  await expect(page.getByRole("button", { name: "r", exact: true })).toBeVisible();

  await expect.poll(async () => page.locator("#zoom-sidebar .zoom-doc-mark").count()).toBe(0);
  await expect(page.locator("#zoom-sidebar .zoom-doc-changer")).toHaveCount(0);

  await context.close();
  await s.stop();
});

test("a change that lands while you read shows the changer, and reading it clears the mark", async ({ page }) => {
  const s = await startSession({ prefix: "shelf-marks-changed-" });
  const other = join(s.home, "release-notes.zettel");
  expect(zettel(["init", other], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);
  expect(zettel(["append", other, "# Release notes"], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);

  await page.goto(`${s.origin}/r/zoom/?as=${encodeURIComponent(s.seat)}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await page.locator("#zoom-nav-toggle").click();
  const row = shelfRow(page, "Release notes");
  await expect(row.locator(".zoom-doc-row")).toBeVisible();

  // Seen it once: from here on, only what ALEX writes next is news.
  await row.locator(".zoom-doc-row").click();
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await page.goto(`${s.origin}/r/zoom/?as=${encodeURIComponent(s.seat)}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await page.locator("#zoom-nav-toggle").click();
  await expect(shelfRow(page, "Release notes").locator(".zoom-doc-mark")).toHaveCount(0);

  expect(zettel(["append", other, "A line alex wrote while julian read"], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);
  await page.reload();
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await page.locator("#zoom-nav-toggle").click();

  const changed = shelfRow(page, "Release notes");
  await expect(changed.locator(".zoom-doc-changer")).toBeVisible();
  await expect(changed.locator(".zoom-doc-row")).toHaveAccessibleDescription(/alex changed this/);
  await s.stop();
});
