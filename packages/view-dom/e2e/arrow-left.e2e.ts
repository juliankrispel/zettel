import { test, expect, type Page } from "@playwright/test";

// ArrowLeft at the start of a block, in a real browser: where the caret goes, read off where a
// character typed next lands. The playground holds a paragraph, a list of three items (the third
// empty) and a quote.

declare global {
  interface Window {
    __editor: { todoList(): void };
    __materialize(): string;
  }
}

const home = process.platform === "darwin" ? "Meta+ArrowLeft" : "Home";
const end = process.platform === "darwin" ? "Meta+ArrowRight" : "End";

const leftThenType = async (page: Page): Promise<string> => {
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("!");
  return page.evaluate(() => window.__materialize());
};

test.beforeEach(async ({ page }) => { await page.goto("/playground.html"); });

test("ArrowLeft at the start of a second list item goes to the end of the first", async ({ page }) => {
  await page.locator("#editor li").nth(1).click();
  await page.keyboard.press(home);
  expect(await leftThenType(page)).toContain("first item! second item");
});

// The position before the first item's text is the list's own, which draws no line: the caret
// stays where it was.
test("ArrowLeft at the start of a first list item leaves the caret there", async ({ page }) => {
  await page.locator("#editor li").first().click();
  await page.keyboard.press(home);
  expect(await leftThenType(page)).toContain("toolbar.  !first item");
});

test("ArrowLeft at the start of a second todo item, beside its checkbox, goes to the end of the first", async ({ page }) => {
  await page.locator("#editor li").first().click();
  await page.keyboard.press(end);
  await page.keyboard.press(`Shift+ArrowDown`);
  await page.evaluate(() => window.__editor.todoList());
  await expect(page.locator("#editor li input[type=checkbox]")).toHaveCount(2);
  await page.locator("#editor li").nth(1).click();
  await page.keyboard.press(home);
  expect(await leftThenType(page)).toContain("first item! second item");
});

test("ArrowLeft at the start of a quote goes into the empty list item before it", async ({ page }) => {
  await page.locator("#editor blockquote").click();
  await page.keyboard.press(home);
  expect(await page.evaluate(() => window.__materialize())).toContain("second item  Local");
  expect(await leftThenType(page)).toContain("second item ! Local");
});

test("ArrowLeft at the start of a paragraph after a paragraph goes to the end of the one before", async ({ page }) => {
  await page.locator("#editor p").first().click();
  await page.keyboard.press(end);
  await page.keyboard.press("Enter");
  await page.keyboard.type("x");
  await page.keyboard.press(home);
  expect(await leftThenType(page)).toContain("toolbar.! x");
});
