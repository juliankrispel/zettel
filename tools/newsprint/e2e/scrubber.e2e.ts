import { test, expect, type Page } from "@playwright/test";
import { startSession as start, txnNames, waitUntilReady, zettel, type Session } from "./harness.ts";

// THE TIME MACHINE, IN A REAL BROWSER (task 9, spec § 6 gate 7).
//
// The strip and the fade are geometry, and jsdom has been wrong about geometry five slices
// running (spec's own board row 17 citation) -- but the non-negotiable claim here is narrower
// and sharper than geometry: that the past is UNCONSTRUCTIBLE, not merely undisplayed, and that
// scrubbing the record never teaches the record anything. Both are about real input reaching a
// real DOM, which is exactly what jsdom cannot stand in for.
//
// `seat: "agent"` on purpose, matching vocabulary.e2e.ts: the seat prompt is surface.e2e.ts's
// gate, not this file's.
const startSession = (): Promise<Session> => start({ prefix: "newsprint-scrub-", seat: "agent" });

/** Append `n` real transactions to the record BEFORE the surface ever opens, so the strip has
 * more than the lone `init` transaction to draw ticks for. Returns the total txn count. */
const seedTxns = (s: Session, lines: readonly string[]): number => {
  for (const line of lines) {
    const r = zettel(["--agent", s.seat, "append", s.rec, line], s.home);
    expect(r.status, r.stderr).toBe(0);
  }
  return txnNames(s.rec).length;
};

const open = async (page: Page, s: Session): Promise<void> => {
  await page.goto(s.url);
  await waitUntilReady(page);
};

test("the strip renders one tick per transaction, and scrubbing changes the reading", async ({ page }) => {
  const s = await startSession();
  try {
    const total = seedTxns(s, ["first paragraph", "second paragraph", "third paragraph"]);
    await open(page, s);

    await page.click("[data-scrub-open]");
    // CARDINALITY, not "at least one": the log is canonically ordered and the strip's own doc
    // comment says tick order IS replay order, re-derived from nothing -- one tick per
    // transaction is the whole claim.
    const ticks = page.locator("[data-tick]");
    await expect(ticks).toHaveCount(total);

    const atHead = await page.locator("#editor").textContent();
    // Tick 0 scrubs to "only the first transaction applied" (scrub-strip.ts: `onScrubTo(t.index
    // + 1)`) -- the record's `init`, well short of the three appended paragraphs at head.
    await ticks.first().click();
    await expect(page.locator("#editor")).not.toHaveText(atHead ?? "");
  } finally { s.stop(); }
});

test("the past is not editable in a real browser", async ({ page }) => {
  const s = await startSession();
  try {
    seedTxns(s, ["alpha paragraph"]);
    await open(page, s);

    await page.click("[data-scrub-open]");

    // Unconstructibility (spec gate 3): no editable node anywhere in the rendered past, and the
    // reused `#editor` host itself no longer carries the attribute that made it a promise. The
    // brief's plan sketched a SEPARATE `#scrub-surface` element; main.ts reuses `#editor` instead
    // (dozens of `#editor …` typography rules in newsprint.css would otherwise not apply to the
    // past), so THIS is the element the past is rendered into and the one that must prove it.
    await expect(page.locator("#editor [contenteditable]")).toHaveCount(0);
    await expect(page.locator("#editor")).not.toHaveAttribute("contenteditable", "true");

    await page.locator("#editor").click();
    await page.keyboard.type("this must go nowhere", { delay: 30 });
    await expect(page.locator("#editor")).not.toContainText("this must go nowhere");
  } finally { s.stop(); }
});

test("scrubbing writes nothing to the record", async ({ page }) => {
  const s = await startSession();
  try {
    seedTxns(s, ["alpha paragraph", "bravo paragraph"]);
    const before = txnNames(s.rec);
    await open(page, s);

    await page.click("[data-scrub-open]");
    for (const _ of [0, 1, 2]) await page.keyboard.press("ArrowLeft");
    await page.click("[data-scrub-exit]");

    // The record never learns what you looked at: same file SET, not just the same count (a
    // count match alone would miss "one file written, one file quarantined elsewhere").
    expect(txnNames(s.rec)).toEqual(before);
  } finally { s.stop(); }
});

test("exiting scrub remounts a genuinely editable, working surface", async ({ page }) => {
  const s = await startSession();
  try {
    await open(page, s);
    await page.locator("#editor").click();
    await page.keyboard.type("before scrub", { delay: 30 });
    await expect(page.locator("#editor")).toContainText("before scrub");

    await page.click("[data-scrub-open]");
    await expect(page.locator("#editor [contenteditable]")).toHaveCount(0);
    await page.click("[data-scrub-exit]");

    // Real remount, not a cached DOM: `contenteditable` is back, and the rail's dimming lifted.
    await expect.poll(() => page.locator("#editor").evaluate((el) => el.isContentEditable)).toBe(true);
    await expect(page.locator("#rail")).not.toHaveAttribute("data-scrubbing", "");

    await page.locator("#editor").click();
    await page.keyboard.type("after scrub", { delay: 30 });
    await expect(page.locator("#editor")).toContainText("after scrub");
  } finally { s.stop(); }
});
