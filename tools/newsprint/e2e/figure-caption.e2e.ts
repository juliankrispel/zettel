import { test, expect } from "@playwright/test";
import { resolve } from "node:path";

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
