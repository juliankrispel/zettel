import { test, expect, type Page } from "@playwright/test";
import { end, home } from "./harness.js";

// ArrowLeft at the start of a block, in a real browser: where the caret goes, read off where a
// character typed next lands. The playground holds a paragraph, a list of three items (the third
// empty) and a quote.

// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
    __editor: { todoList(): void };
    __materialize(): string;
  }
}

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

// An empty todo item with a child block keeps a line of its own beside its checkbox: a click on
// that line puts the caret in the item, so typing lands there and not in the child.
test("an empty todo item with a child: a click on its line, then typing, lands in the item", async ({ page }) => {
  await page.locator("#editor li").nth(1).click();
  await page.keyboard.press("Tab");
  const first = page.locator("#editor > ul > li").first();
  await first.click({ position: { x: 40, y: 8 } });
  await page.evaluate(() => window.__editor.todoList());
  const box = first.locator(":scope > input[type=checkbox]");
  await expect(box).toHaveCount(1);
  await page.keyboard.press(end);
  for (let i = 0; i < "first item".length; i++) await page.keyboard.press("Backspace");
  // The item's own text: its text without its sub-list's.
  const ownText = () => first.evaluate((el) => { const c = el.cloneNode(true) as HTMLElement; c.querySelector("ul")?.remove(); return c.textContent; });
  await expect.poll(ownText).toBe("");
  await page.locator("#editor blockquote").click();
  const b = (await box.boundingBox())!;
  await page.mouse.click(b.x + b.width + 40, b.y + b.height / 2);
  await page.keyboard.type("Z");
  await expect.poll(ownText).toBe("Z");
  await expect(first.locator("li")).toHaveText("second item");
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
