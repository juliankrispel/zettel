import { expect, test } from "@playwright/test";
import { startSession, waitUntilReady } from "./harness.ts";

test("details titles edit separately from disclosure content, which stays structurally nested", async ({ page }) => {
  const session = await startSession({ prefix: "newsprint-details-", seat: "agent" });
  try {
    await page.goto(session.url);
    await waitUntilReady(page);
    await page.locator("#editor").focus();
    await page.keyboard.press("Enter");
    await page.locator("#editor > p").first().click();
    await page.keyboard.press("/");
    await page.getByLabel("Search blocks").fill("details");
    await page.keyboard.press("Enter");

    const disclosure = page.locator("#editor details");
    const summary = disclosure.locator(":scope > summary");
    await expect(summary).toHaveText("Details");
    await page.keyboard.type("Why this matters");
    await expect(summary).toHaveText("Why this matters");
    await summary.click();
    await expect(disclosure).not.toHaveAttribute("open", "");
    await page.keyboard.press("End");
    await page.keyboard.type("!");
    await expect(summary).toHaveText("Why this matters!");

    await summary.getByRole("button", { name: "Expand details" }).click();
    await expect(disclosure).toHaveAttribute("open", "");

    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate(() => navigator.clipboard.writeText("One\nTwo"));
    const body = disclosure.locator(":scope > p");
    await body.first().click();
    await page.keyboard.press("ControlOrMeta+v");
    await expect(body).toHaveCount(2);
    await expect(body.nth(0)).toHaveText("One");
    await expect(body.nth(1)).toHaveText("Two");

    await body.nth(1).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Three");
    await expect(body).toHaveCount(3);
    await expect(body.nth(2)).toHaveText("Three");
    await expect(page.locator("#editor > p")).toHaveCount(2);

    await page.locator("#editor > p").last().click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Backspace");
    await expect(page.locator("#editor > p")).toHaveCount(1);
    await expect(body.nth(2)).toHaveText("Three");
    expect(await page.evaluate(() => (window.getSelection()?.anchorNode?.parentElement?.closest("details") ?? null) !== null)).toBe(true);

    await page.keyboard.press("Enter");
    await page.keyboard.press("/");
    await page.getByLabel("Search blocks").fill("details");
    await page.keyboard.press("Enter");
    await expect(disclosure.locator(":scope > details")).toHaveCount(1);
  } finally {
    await session.stop();
  }
});
