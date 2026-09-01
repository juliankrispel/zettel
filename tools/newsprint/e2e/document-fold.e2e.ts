import { expect, test } from "@playwright/test";
import { startSession, txnNames, waitUntilReady, zettel } from "./harness.ts";

test("condense is reader-local, section-expandable, persistent, and exact across edits", async ({ page }) => {
  const session = await startSession({ prefix: "newsprint-fold-", seat: "agent" });
  try {
    const seeded = zettel([
      "--agent", session.seat, "append", session.rec,
      "# First\n\nFirst lede.\n\nFirst detail.\n\nFirst appendix.\n\n## Second\n\nSecond lede.\n\nSecond detail.",
    ], session.home);
    expect(seeded.status, seeded.stderr || seeded.stdout).toBe(0);
    const recordBeforeFold = txnNames(session.rec);

    await page.goto(session.url);
    await waitUntilReady(page);
    const toggle = page.locator("#document-fold-toggle");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(toggle).toHaveText("Expand · Find: visible only");
    await expect(page.locator("#editor")).toContainText("First lede.");
    await expect(page.locator("#editor")).toContainText("Second lede.");
    await expect(page.locator("#editor")).not.toContainText("First detail.");
    await expect(page.locator("#editor")).not.toContainText("Second detail.");
    await expect(page.locator(".document-fold-line")).toHaveCount(2);
    expect(txnNames(session.rec)).toEqual(recordBeforeFold);

    const lede = page.locator("#editor > p").filter({ hasText: "First lede." });
    await lede.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" edited");
    await expect(lede).toContainText("First lede. edited");
    await expect(page.locator("#editor")).not.toContainText("First detail.");

    await page.getByRole("button", { name: /Expand First:/ }).click();
    await expect(page.locator("#editor")).toContainText("First detail.");
    // The first section restored exactly; the second section remains condensed.
    await expect(page.locator("#editor > p").filter({ hasText: "Second detail." })).toHaveCount(0);

    await toggle.click();
    await expect(page.locator("#editor")).toContainText("First detail.");
    await expect(page.locator("#editor")).toContainText("Second detail.");
    await expect(lede).toContainText("First lede. edited");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await page.reload();
    await waitUntilReady(page);
    await expect(page.locator("#document-fold-toggle")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#editor")).not.toContainText("First detail.");
  } finally {
    await session.stop();
  }
});
