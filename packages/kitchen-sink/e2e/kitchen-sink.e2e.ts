import { test, expect } from "@playwright/test";

test("kitchen sink: the starting document shows, edits cross over, and an offline side catches up", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");

  const a = page.locator("#a .editor"), b = page.locator("#b .editor");
  for (const sel of ["table", "aside.callout[data-tone=warn]", "mark", "strong", "figure", "details", "li[data-z-checked=true]"]) await expect(a.locator(sel)).toHaveCount(1);
  await expect(page.locator("#sync")).toHaveText("in sync");

  await a.locator("p", { hasText: "The end." }).click();
  await page.keyboard.type(" From A.");
  await expect(b.locator("p", { hasText: "The end. From A." })).toHaveCount(1);

  await page.locator("#b .online").uncheck();
  await a.locator("p", { hasText: "The end." }).click();
  await page.keyboard.type(" Again A.");
  await b.locator("blockquote").click();
  await page.keyboard.type(" B offline.");
  await expect(page.locator("#sync")).toHaveText("differs");
  await page.locator("#b .online").check();
  await expect(page.locator("#sync")).toHaveText("in sync");
  await expect(a.locator("blockquote")).toContainText("B offline.");
  await expect(b.locator("p", { hasText: "Again A." })).toHaveCount(1);

  expect(errors).toEqual([]);
});

test("ArrowLeft at the start of the paragraph after a figure goes to the end of the figure's caption", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("p", { hasText: "The end." }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("!");
  await expect(a.locator("figcaption")).toHaveText("A figure and its caption!");
  await expect(a.locator("p", { hasText: "The end." })).toHaveText("The end.");
});
