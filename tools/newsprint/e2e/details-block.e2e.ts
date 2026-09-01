import { expect, test } from "@playwright/test";
import { startSession, waitUntilReady } from "./harness.ts";

test("an author inserts, edits, closes, and reopens an explicit Details block", async ({ page }) => {
  const session = await startSession({ prefix: "newsprint-details-", seat: "agent" });
  try {
    await page.goto(session.url);
    await waitUntilReady(page);
    await page.locator("#editor").focus();
    await page.keyboard.press("/");
    await page.getByLabel("Search blocks").fill("details");
    await page.keyboard.press("Enter");

    const disclosure = page.locator("#editor details");
    const summary = disclosure.locator(":scope > summary");
    const body = disclosure.locator(":scope > p");
    await expect(summary).toHaveText("Details");
    await expect(body).toBeHidden();

    await page.keyboard.type("Why this matters");
    await expect(summary).toHaveText("Why this matters");
    await summary.click();
    await expect(body).toBeVisible();
    await body.click();
    await page.keyboard.type("Only this body collapses.");
    await summary.click();
    await expect(body).toBeHidden();
    await summary.click();
    await expect(body).toHaveText("Only this body collapses.");
  } finally {
    await session.stop();
  }
});
