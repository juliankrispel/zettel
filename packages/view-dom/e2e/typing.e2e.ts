import { test, expect, type Page } from "@playwright/test";

// The markdown typing rules, typed on a real keyboard into `createEditor`'s default keys.

// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
    __probe: { escapes(): number };
    __materialize(): string;
  }
}

const mod = process.platform === "darwin" ? "Meta" : "Control";

const open = async (page: Page): Promise<void> => {
  await page.goto("/typing.html");
  await page.locator("#editor [data-z]").first().click();
};

test("'# Title' makes a heading reading Title", async ({ page }) => {
  await open(page);
  await page.keyboard.type("# Title");
  await expect(page.locator("#editor h1")).toHaveText("Title");
  await expect(page.locator("#editor p")).toHaveCount(0);
  expect(await page.evaluate(() => window.__materialize())).toBe(" Title");
  expect(await page.evaluate(() => window.__probe.escapes())).toBe(0);
});

test("'- a', Enter, 'b' makes one list of two items", async ({ page }) => {
  await open(page);
  await page.keyboard.type("- a");
  await page.keyboard.press("Enter");
  await page.keyboard.type("b");
  await expect(page.locator("#editor ul")).toHaveCount(1);
  await expect(page.locator("#editor ul > li")).toHaveText(["a", "b"]);
  expect(await page.evaluate(() => window.__probe.escapes())).toBe(0);
});

test("'# ' then the undo key gives back a paragraph reading #", async ({ page }) => {
  await open(page);
  await page.keyboard.type("# ");
  await expect(page.locator("#editor h1")).toHaveCount(1);
  await page.keyboard.press(`${mod}+z`);
  await expect(page.locator("#editor h1")).toHaveCount(0);
  await expect(page.locator("#editor p")).toHaveText("#");
});
