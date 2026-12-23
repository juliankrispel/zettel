import { expect } from "@playwright/test";
import { clipboardTest as test, home } from "../../view-dom/e2e/harness.js";

// A paragraph triple-clicked on a page and pasted mid-line lands in the line as text (Julian
// 2026-12-23, 'Join one paragraph', 'Join it too'). Chromium and WebKit copy it as
// <div><p>…</p></div><br class="Apple-interchange-newline">; it split the line and added an empty one.
test("a paragraph triple-clicked outside the editor, pasted mid-line, joins the line", async ({ page, browserName }) => {
  test.skip(browserName === "firefox", "Playwright's Firefox sends a triple click as single clicks, so it selects nothing");
  await page.goto("/");
  await expect(page.locator("#sync")).toHaveText("in sync");
  await page.evaluate(() => {
    const div = document.createElement("div");
    div.id = "outside";
    div.innerHTML = "<p>Outside <b>bold</b> words.</p>";
    document.body.prepend(div);
  });
  await page.locator("#outside p").click({ clickCount: 3 });
  await page.keyboard.press("ControlOrMeta+c");

  const a = page.locator("#a .editor");
  await a.locator("p", { hasText: "The end." }).click();
  await page.keyboard.press(home);
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ControlOrMeta+v");

  const line = a.locator("p", { hasText: "Outside" });
  await expect(line).toHaveText("TheOutside bold words. end.");
  await expect(line.locator("strong")).toHaveText("bold");
  await expect(a.locator("p", { hasText: "The end." })).toHaveCount(0);
});
