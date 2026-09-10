import { expect, test } from "@playwright/test";
import { startSession, waitUntilReady } from "./harness.ts";

test("a record becomes editable before the one shared shelf index answers", async ({ page }) => {
  const session = await startSession({ prefix: "serve-snappy-e2e-", seat: "agent" });
  let releaseIndex = (): void => {};
  const held = new Promise<void>((resolve) => { releaseIndex = resolve; });
  let indexFetches = 0;
  try {
    await page.route("**/*", async (route) => {
      const request = route.request();
      if (request.method() === "GET" && new URL(request.url()).pathname === "/") {
        indexFetches++;
        await held;
      }
      await route.continue();
    });

    await page.goto(session.url);
    await waitUntilReady(page);
    await expect.poll(() => indexFetches, { message: "the post-paint shelf warmer starts" }).toBe(1);
    expect(indexFetches, "the editor is live while the shelf response is still held").toBe(1);

    releaseIndex();
    await page.locator("#shelf-link").click();
    await expect(page.locator(".documents-row")).toHaveCount(1);
    expect(indexFetches, "boot and the opened shelf share one index fetch").toBe(1);
  } finally {
    releaseIndex();
    await session.stop();
  }
});
