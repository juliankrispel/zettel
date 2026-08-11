import { test, expect } from "@playwright/test";
import { resolve } from "node:path";
import { startSession, waitUntilReady, zettel } from "./harness.ts";

test("optional figure captions collapse idle, reveal for intent, and persist when written", async ({ page }) => {
  await page.setContent(`
    <main id="editor">
      <figure tabindex="0">
        <div class="fig-media">Image</div>
        <figcaption contenteditable="true" tabindex="0" data-placeholder="Add caption"
          aria-label="Figure caption" aria-placeholder="Add caption"><p><br></p></figcaption>
      </figure>
    </main>
    <button type="button">After figure</button>
  `);
  await page.addStyleTag({ path: resolve(process.cwd(), "tools/newsprint/web/newsprint.css") });

  const figure = page.locator("figure");
  const caption = page.locator("figcaption");
  const after = page.getByRole("button", { name: "After figure" });

  await expect(caption).toBeHidden();

  await figure.hover();
  await expect(caption).toBeVisible();
  await expect(caption).toHaveAttribute("data-placeholder", "Add caption");

  await caption.click();
  await expect(caption).toBeFocused();
  await page.keyboard.type("A useful caption");
  await after.focus();
  await page.mouse.move(0, 0);

  await expect(caption).toHaveText("A useful caption");
  await expect(caption).toBeVisible();

  await caption.evaluate((el) => { el.innerHTML = "<p><br></p>"; });
  await after.focus();
  await expect(caption).toBeHidden();
});

test("persisted images open in a keyboard-accessible viewer with real magnification", async ({ page }) => {
  const s = await startSession({ prefix: "image-zoom-e2e-", seat: "agent" });
  try {
    const imagePath = resolve(process.cwd(), "docs/assets/margin-quote-anchor-states.png");
    const inserted = zettel(["--agent", s.seat, "image", s.rec, imagePath, "Margin anchor states"], s.home);
    expect(inserted.status, inserted.stderr || inserted.stdout).toBe(0);

    await page.goto(s.url);
    await waitUntilReady(page);
    const figure = page.locator("#editor figure");
    const image = figure.locator(".fig-media img");
    await expect(image).toBeVisible();
    await expect(image).toHaveAttribute("title", "Open image viewer");
    await image.click();

    const dialog = page.locator(".image-zoom-dialog");
    const canvas = dialog.locator(".image-zoom-canvas");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-label", "Margin anchor states image viewer");
    await expect(dialog.locator(".image-zoom-reset")).toHaveText("100%");
    const before = await canvas.boundingBox();
    await dialog.getByRole("button", { name: "Zoom in" }).click();
    await expect(dialog.locator(".image-zoom-reset")).toHaveText("150%");
    const after = await canvas.boundingBox();
    expect(after!.width).toBeGreaterThan(before!.width * 1.4);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(figure).toBeFocused();
  } finally {
    s.stop();
  }
});
