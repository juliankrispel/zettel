import { test, expect, type Page } from "@playwright/test";
import {
  startSession as start,
  txnNames,
  waitUntilReady,
  type Session,
} from "./harness.ts";

const startSession = (): Promise<Session> => start({ prefix: "newsprint-tables-", seat: "agent" });

const open = async (page: Page): Promise<Session> => {
  const session = await startSession();
  await page.goto(session.url);
  await waitUntilReady(page);
  return session;
};

test("tables can be inserted, edited, reshaped, and restored from the record", async ({ page }) => {
  const session = await open(page);
  try {
    const before = txnNames(session.rec).length;
    const editor = page.locator("#editor");

    await editor.click();
    await page.keyboard.type("Before the table", { delay: 20 });

    const insert = page.getByRole("button", { name: "Insert 3 by 3 table after this block" });
    await expect(insert).toBeVisible();
    await insert.click();

    const table = editor.locator("table[data-z-island]");
    await expect(table).toBeVisible();
    await expect(table.locator("td[data-z-slot]")).toHaveCount(9);

    const firstCell = table.locator("td[data-z-slot]").first();
    await firstCell.click();
    await page.keyboard.type("Name", { delay: 20 });
    await expect(firstCell).toHaveText("Name");

    const tools = page.getByRole("toolbar", { name: "Table tools" });
    await expect(tools).toBeVisible();
    await expect(tools.getByLabel("3 rows and 3 columns")).toBeVisible();

    await tools.getByRole("button", { name: "Add row below" }).click();
    await expect(table.locator("td[data-z-slot]")).toHaveCount(12);
    await expect(tools.getByLabel("4 rows and 3 columns")).toBeVisible();

    await tools.getByRole("button", { name: "Add column right" }).click();
    await expect(table.locator("td[data-z-slot]")).toHaveCount(16);
    await expect(tools.getByLabel("4 rows and 4 columns")).toBeVisible();

    await tools.getByRole("button", { name: "Delete row" }).click();
    await expect(table.locator("td[data-z-slot]")).toHaveCount(12);
    await expect(tools.getByLabel("3 rows and 4 columns")).toBeVisible();

    await tools.getByRole("button", { name: "Delete column" }).click();
    await expect(table.locator("td[data-z-slot]")).toHaveCount(9);
    await expect(tools.getByLabel("3 rows and 3 columns")).toBeVisible();

    // The structural commands flush the active cell before changing the table. Waiting for
    // their transaction files before reloading proves this is record state, not only DOM state.
    await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 }).toBeGreaterThan(before + 4);
    await page.reload();
    await waitUntilReady(page);

    const restored = page.locator("#editor table[data-z-island]");
    await expect(restored.locator("td[data-z-slot]")).toHaveCount(9);
    await expect(restored.locator("td[data-z-slot]").first()).toHaveText("Name");
  } finally {
    await session.stop();
  }
});

test("deleting a table leaves an editable paragraph behind", async ({ page }) => {
  const session = await open(page);
  try {
    const editor = page.locator("#editor");
    await editor.click();
    await page.keyboard.type("Keep this paragraph", { delay: 20 });
    await page.getByRole("button", { name: "Insert 3 by 3 table after this block" }).click();

    const table = editor.locator("table[data-z-island]");
    await expect(table).toBeVisible();
    await table.locator("td[data-z-slot]").first().click();
    await page.getByRole("toolbar", { name: "Table tools" })
      .getByRole("button", { name: "Delete table" })
      .click();

    await expect(table).toHaveCount(0);
    await expect(editor.locator("p")).toHaveCount(2);
    // Delete returns the caret to the owning paragraph; no recovery click should be needed.
    await page.keyboard.type("After deletion", { delay: 20 });
    await expect(editor.locator("p").last()).toHaveText("After deletion");
  } finally {
    await session.stop();
  }
});

test("table insertion and structural tools are reachable without a pointer", async ({ page }) => {
  const session = await open(page);
  try {
    const editor = page.locator("#editor");
    await editor.focus();
    await page.keyboard.type("Keyboard table", { delay: 20 });

    await page.keyboard.press("F6");
    const insert = page.getByRole("button", { name: "Insert 3 by 3 table after this block" });
    await expect(insert).toBeFocused();
    await page.keyboard.press("Enter");

    const table = editor.locator("table[data-z-island]");
    await expect(table.locator("td[data-z-slot]")).toHaveCount(9);
    await expect(table.locator("td[data-z-slot]").first()).toBeFocused();

    await page.keyboard.press("Alt+F10");
    const addRow = page.getByRole("toolbar", { name: "Table tools" })
      .getByRole("button", { name: "Add row below" });
    await expect(addRow).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(table.locator("td[data-z-slot]")).toHaveCount(12);
  } finally {
    await session.stop();
  }
});
