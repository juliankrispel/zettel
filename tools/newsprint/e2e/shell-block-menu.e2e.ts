import { expect, test, type Page } from "@playwright/test";
import { cpSync } from "node:fs";
import { join, resolve } from "node:path";
import { startSession, txnNames, zettel } from "./harness.ts";

const ready = async (page: Page, url: string) => {
  await page.goto(url);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect.poll(() => page.locator("#editor").evaluate((el) => el instanceof HTMLElement && el.isContentEditable)).toBe(true);
};
const emptyLine = async (page: Page) => {
  await page.locator("#editor").focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Open block menu" })).toBeVisible();
};
const choose = async (page: Page, name: string) => {
  await page.keyboard.press("/");
  await page.getByRole("combobox", { name: "Search blocks" }).fill(name);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Insert block" })).toBeHidden();
};

test("the shell menu is caret-only, keyboard reachable, dismissible and leaves no presentation state", async ({ page }, info) => {
  const session = await startSession({ prefix: "block-menu-keys-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1200, height: 900 });
    await ready(page, `${session.origin}/r/?as=${session.seat}`);
    const before = txnNames(session.rec);
    await expect(page.getByRole("dialog", { name: "Insert block" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Open block menu" })).toBeHidden();
    await page.screenshot({ path: info.outputPath("quiet-reading.png") });
    expect(txnNames(session.rec)).toEqual(before);
    await page.locator("#editor").click();
    await page.keyboard.type("A line with words");
    await expect(page.getByRole("button", { name: "Open block menu" })).toBeHidden();
    await page.keyboard.type("/");
    await expect(page.locator("#editor")).toContainText("A line with words/");
    await emptyLine(page);
    await page.screenshot({ path: info.outputPath("caret-plus.png") });
    await page.keyboard.press("/");
    const menu = page.getByRole("dialog", { name: "Insert block" });
    await expect(menu.getByRole("option")).toHaveText([
      "Paragraph", "Heading 1", "Heading 2", "Heading 3", "Bulleted list", "Numbered list",
      "Todo list", "Blockquote", "Code block", "Table", "Details",
    ]);
    await page.screenshot({ path: info.outputPath("open-menu.png") });
    await menu.getByRole("combobox").fill("det");
    await page.screenshot({ path: info.outputPath("filtered-menu.png") });
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(page.locator("#editor")).toBeFocused();
    await expect(page.getByRole("button", { name: "Open block menu" })).toBeHidden();
    await page.keyboard.press("/");
    await expect(menu.getByRole("combobox")).toHaveValue("");
    await expect(menu.getByRole("option")).toHaveCount(11);
    await menu.getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator("#editor")).toBeFocused();
    await page.keyboard.press("/");
    await page.locator("#masthead").click({ position: { x: 500, y: 20 } });
    await expect(menu).toBeHidden();
    await expect(page.locator("#editor")).toBeFocused();
    await page.keyboard.press("/");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.keyboard.type("A heading from the menu");
    await expect(page.locator("#editor h1")).toContainText("A heading from the menu");
    await emptyLine(page);
    await choose(page, "Numbered list");
    await page.keyboard.type("First item");
    await expect(page.locator("#editor ol li")).toContainText("First item");
  } finally { await session.stop(); }
});

test("Table and Details consume the host, persist, and inherit their shipped dress", async ({ page }, info) => {
  const session = await startSession({ prefix: "block-menu-inserts-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1200, height: 900 });
    await ready(page, `${session.origin}/r/?as=${session.seat}`);
    await page.locator("#editor").click();
    await page.keyboard.type("Insertion specimen");
    await emptyLine(page);
    await page.getByRole("button", { name: "Open block menu" }).click();
    await page.getByRole("option", { name: "Table", exact: true }).click();
    const table = page.locator("#editor table");
    await expect(table.locator("td")).toHaveCount(9);
    await expect(page.locator("#editor > p")).toHaveCount(2);
    await expect(table.locator("td").first()).toBeFocused();
    await page.screenshot({ path: info.outputPath("table.png"), caret: "initial" });
    await page.keyboard.type("Cell text");
    await expect(table.locator("td").first()).toContainText("Cell text");
    await page.reload();
    await expect(table.locator("td").first()).toContainText("Cell text");
    await page.locator("#editor > p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await choose(page, "Details");
    const details = page.locator("#editor details");
    await expect(details).toHaveCount(1);
    expect(await page.evaluate(() => getSelection()?.toString())).toBe("Details");
    await page.keyboard.type("Notes for later");
    await expect(details.locator("summary")).toContainText("Notes for later");
    await page.screenshot({ path: info.outputPath("details-closed.png") });
    await details.getByRole("button", { name: "Expand details" }).click();
    await expect(details).toHaveJSProperty("open", true);
    await details.locator(":scope > p").click();
    await page.keyboard.type("Inside the disclosure");
    await page.screenshot({ path: info.outputPath("details-open.png") });
    await expect(details).toHaveCSS("border-left-width", "2px");
    await expect(details).toHaveCSS("padding-bottom", "14px");
    await page.reload();
    await expect(details.locator("summary")).toContainText("Notes for later");
    await details.getByRole("button", { name: "Expand details" }).click();
    await expect(details.locator(":scope > p")).toContainText("Inside the disclosure");
  } finally { await session.stop(); }
});

test("the committed Details specimen reads without writing, including narrow menu and minimap lanes", async ({ page }, info) => {
  const session = await startSession({ prefix: "block-menu-specimen-", seat: "agent" });
  try {
    const specimen = resolve("docs/superpowers/quiet-chrome-parity-specimen.zettel");
    const copy = join(session.home, "block-menu-specimen.zettel");
    cpSync(specimen, copy, { recursive: true });
    const originalFiles = txnNames(specimen);
    const copiedFiles = txnNames(copy);
    await ready(page, `${session.origin}/block-menu-specimen/?as=${session.seat}`);
    const details = page.locator("#editor details");
    await expect(details).toHaveCount(1);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width: 390, height: 844 });
      await details.getByRole("button", { name: "Expand details" }).click();
      await expect(details.locator(":scope > p").last()).toBeVisible();
      await expect(page.locator("#minimap")).toBeHidden();
      await page.screenshot({ path: info.outputPath(`specimen-open-${scheme}.png`) });
      await details.getByRole("button", { name: "Collapse details" }).click();
      await expect(details).toHaveJSProperty("open", false);
      await page.screenshot({ path: info.outputPath(`specimen-closed-${scheme}.png`) });
      await expect(page.getByRole("dialog", { name: "Insert block" })).toBeHidden();
      expect(txnNames(copy)).toEqual(copiedFiles);
    }
    expect(txnNames(specimen)).toEqual(originalFiles);
    // The shipped minimap needs four headings. Reading the original-shaped copy above
    // writes nothing; only this separate geometry scene adds headings to the copy.
    const added = zettel(["--agent", session.seat, "append", copy,
      "## North\n\n## East\n\n## South\n\n## West"], session.home);
    expect(added.status, added.stderr).toBe(0);
    await page.reload();
    await expect(page.locator("#minimap")).toBeVisible();
    const band = page.locator(".minimap-viewport");
    const collapsedHeight = (await band.boundingBox())!.height;
    await details.getByRole("button", { name: "Expand details" }).click();
    await expect.poll(async () => (await band.boundingBox())!.height).toBeLessThan(collapsedHeight);
    await page.screenshot({ path: info.outputPath("specimen-open-with-minimap.png") });
    await details.getByRole("button", { name: "Collapse details" }).click();
    await page.screenshot({ path: info.outputPath("specimen-closed-with-minimap.png") });
    await emptyLine(page);
    await page.keyboard.press("/");
    const menu = page.getByRole("dialog", { name: "Insert block" });
    await expect(menu).toBeVisible();
    const box = await menu.boundingBox();
    const rail = await page.locator(".minimap-rail").boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(rail!.x + rail!.width);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath("narrow-menu-minimap.png") });
    await page.keyboard.press("Escape");
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1200, height: 900 });
    await choose(page, "Details");
    await page.keyboard.type("Inserted Details beside the minimap");
    const inserted = details.filter({ hasText: "Inserted Details beside the minimap" });
    await expect(details).toHaveCount(2);
    await page.screenshot({ path: info.outputPath("inserted-details-closed-minimap.png") });
    await inserted.getByRole("button", { name: "Expand details" }).click();
    await inserted.locator(":scope > p").click();
    await page.keyboard.type("This body inherits the shipped collapsible dress and the minimap frame.");
    await expect(page.locator("#minimap")).toBeVisible();
    await page.screenshot({ path: info.outputPath("inserted-details-open-minimap.png") });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: info.outputPath("inserted-details-open-minimap-dark.png") });
  } finally { await session.stop(); }
});

test("existing question cards remain reading-only and never open the insertion menu", async ({ page }) => {
  const session = await startSession({ prefix: "block-menu-old-cards-", seat: "agent" });
  try {
    const copy = join(session.home, "old-cards.zettel");
    cpSync(resolve("docs/assets.zettel"), copy, { recursive: true });
    const before = txnNames(copy);
    await ready(page, `${session.origin}/old-cards/?as=${session.seat}`);
    await expect(page.locator("#editor .z-question-card").first()).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Insert block" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Open block menu" })).toBeHidden();
    await expect(page.locator(".question-tools, .question-other-form")).toHaveCount(0);
    expect(txnNames(copy)).toEqual(before);
  } finally { await session.stop(); }
});

test("Table keyboard insertion places the caret in its first cell without a second click", async ({ page }, info) => {
  const session = await startSession({ prefix: "block-menu-cell-focus-", seat: "agent" });
  try {
    await ready(page, `${session.origin}/r/?as=${session.seat}`);
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.locator("#editor").click();
    const beforeLine = txnNames(session.rec).length;
    await emptyLine(page);
    await expect.poll(() => txnNames(session.rec).length).toBe(beforeLine + 1);
    const beforeInsert = txnNames(session.rec).length;
    const posts: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/txn")) posts.push(request.postData()!);
    });
    await choose(page, "Table");
    await expect(page.locator("#editor table td").first()).toBeFocused();
    await page.screenshot({ path: info.outputPath("table-first-cell-focus.png"), caret: "initial" });
    await expect.poll(() => page.locator("#editor table td").first().evaluate((cell) => {
      const anchor = getSelection()?.anchorNode;
      return anchor !== null && anchor !== undefined && cell.contains(anchor);
    })).toBe(true);
    await expect.poll(() => txnNames(session.rec).length).toBe(beforeInsert + 1);
    // Include the scheduler's idle window: courtesy focus must not enqueue a later write.
    await page.waitForTimeout(600);
    expect(posts).toHaveLength(1);
    expect(txnNames(session.rec)).toHaveLength(beforeInsert + 1);
    await page.screenshot({ path: info.outputPath("table-after-wire-echo.png"), caret: "initial" });
    await expect(page.locator("#editor table td").first()).toBeFocused();
    await page.keyboard.type("First cell, directly");
    await expect(page.locator("#editor table td").first()).toContainText("First cell, directly");
  } finally { await session.stop(); }
});
