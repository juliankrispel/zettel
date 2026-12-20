import { test, expect, type Page } from "@playwright/test";
import { end } from "./harness.js";

// A task item's checkbox is drawn by the default list-item view. Checking it replaces the
// item's element, which only a real browser can show the focus consequences of.

// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
    __probe: { escapes(): number };
    __editor: { todoList(): void; undo(): void };
    __materialize(): string;
  }
}

const mod = process.platform === "darwin" ? "Meta" : "Control";

const taskFromFirstItem = async (page: Page): Promise<void> => {
  await page.goto("/playground.html");
  await page.locator("#editor li").first().click();
  await page.keyboard.press(end);
  await page.evaluate(() => window.__editor.todoList());
  await expect(page.locator("#editor li input[type=checkbox]").first()).not.toBeChecked();
};

const focusState = (page: Page): Promise<{ active: string; inEditor: boolean; caretInFirstItem: boolean }> =>
  page.evaluate(() => {
    const editor = document.querySelector("#editor")!;
    const active = document.activeElement;
    const sel = window.getSelection();
    const li = editor.querySelector("li");
    return {
      active: active === null ? "none" : active.tagName + (active.id ? `#${active.id}` : ""),
      inEditor: active !== null && editor.contains(active),
      caretInFirstItem: !!sel && sel.rangeCount > 0 && !!li && li.contains(sel.anchorNode),
    };
  });

test("checking a task by click checks the box, and typing straight after lands in the editor", async ({ page }) => {
  await taskFromFirstItem(page);
  await page.locator("#editor li input[type=checkbox]").first().click();
  await expect(page.locator("#editor li input[type=checkbox]").first()).toBeChecked();
  const state = await focusState(page);
  expect(state).toEqual({ active: "DIV#editor", inEditor: true, caretInFirstItem: true });
  await page.keyboard.type("!");
  await expect.poll(() => page.evaluate(() => window.__materialize())).toContain("!");
  expect(await page.evaluate(() => window.__probe.escapes())).toBe(0);
});

test("checking a task by click, then the undo key, unchecks it", async ({ page }) => {
  await taskFromFirstItem(page);
  await page.locator("#editor li input[type=checkbox]").first().click();
  await expect(page.locator("#editor li input[type=checkbox]").first()).toBeChecked();
  await page.keyboard.press(`${mod}+z`);
  await expect(page.locator("#editor li input[type=checkbox]").first()).not.toBeChecked();
});

test("checking a task from the keyboard (focus on the box, Space) checks it, and the undo key then unchecks it", async ({ page }) => {
  await taskFromFirstItem(page);
  await page.locator("#editor li input[type=checkbox]").first().focus();
  await page.keyboard.press("Space");
  await expect(page.locator("#editor li input[type=checkbox]").first()).toBeChecked();
  const state = await focusState(page);
  expect(state.active).toBe("DIV#editor");
  await page.keyboard.press(`${mod}+z`);
  await expect(page.locator("#editor li input[type=checkbox]").first()).not.toBeChecked();
});

test("checking a task with the caret in another block leaves the caret there", async ({ page }) => {
  await taskFromFirstItem(page);
  await page.locator("#editor li").nth(1).click();
  await page.keyboard.press(end);
  await page.locator("#editor li input[type=checkbox]").first().click();
  await expect(page.locator("#editor li input[type=checkbox]").first()).toBeChecked();
  await page.keyboard.type("!");
  await expect.poll(() => page.locator("#editor li").nth(1).innerText()).toContain("!");
});
