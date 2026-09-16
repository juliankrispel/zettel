import { chromium, webkit, expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { openThreadFromComments, startSession, waitUntilReady, zettel } from "./harness.ts";

const payload = { name: "Résumé & notes.txt", mimeType: "text/plain", buffer: Buffer.from("Original attachment bytes\n") };
const attach = async (page: Page, button: Locator) => {
  const chooser = page.waitForEvent("filechooser");
  await button.click();
  await (await chooser).setFiles(payload);
};
const attachFromMenu = async (page: Page, host: Locator) => {
  await host.locator("p").last().click();
  await page.keyboard.press("End");
  const plus = page.getByRole("button", { name: "Open block menu", exact: true });
  await expect(plus).toBeVisible();
  await page.screenshot({ path: `/tmp/attachment-caret-${page.context().browser()!.browserType().name()}.png` });
  await plus.click();
  await expect(page.getByRole("menuitem", { name: "Table", exact: true })).toHaveCount(0);
  const url = page.url();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Search blocks" })).toHaveCount(0);
  await expect(host).toBeFocused();
  expect(page.url()).toBe(url);
  // The restored block commands act on the paragraph whose caret opened the menu.
  await plus.click();
  await page.getByRole("menuitem", { name: "Heading 2", exact: true }).click();
  await expect(host.locator("h2")).toHaveText("File discussion");
  await plus.click();
  const item = page.getByRole("menuitem", { name: "Attach file" });
  await expect(item).toHaveAttribute("aria-keyshortcuts", "Meta+Shift+U Control+Shift+U");
  await page.screenshot({ path: `/tmp/attachment-menu-${page.context().browser()!.browserType().name()}.png` });
  await attach(page, item);
};
const download = async (page: Page, link: Locator) => {
  const started = page.waitForEvent("download", { timeout: 10000 });
  await link.click();
  const file = await started;
  // WebKit uses decomposed Unicode filenames on macOS.
  expect(file.suggestedFilename().normalize()).toBe(payload.name.normalize());
  expect(readFileSync((await file.path())!)).toEqual(payload.buffer);
};

for (const browserType of [chromium, webkit]) {
for (const surface of ["zoom", "legacy"]) {
  test(`${browserType.name()} ${surface}: attach and download in a record and sent reply, including reload`, async () => {
    const browser = await browserType.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const s = await startSession({ prefix: `file-${surface}-`, seat: "agent" });
    const run = (...args: string[]) => {
      const result = zettel(["--agent", s.seat, ...args], s.home);
      expect(result.status, result.stderr || result.stdout).toBe(0);
      return result.stdout;
    };
    try {
      run("append", s.rec, "File discussion");
      const block = run("read", s.rec, "--handles", "--json").trim().split("\n").map(line => JSON.parse(line)).find(row => row.text === "File discussion");
      run("comment", s.rec, block.handle, "Discuss files here");
      const thread = JSON.parse(run("read", s.rec, "--comments", "--json").trim());
      const url = `${s.origin}/r/${surface}/?as=${encodeURIComponent(s.seat)}`;
      await page.goto(url);
      await waitUntilReady(page);
      if (surface === "zoom") {
        await expect(page.locator(".file-upload-button")).toHaveCount(0);
        await expect(page.locator("#editor + .file-upload-controls")).toBeHidden();
        await attachFromMenu(page, page.locator("#editor"));
      } else await attach(page, page.locator("#editor + .file-upload-controls button"));
      const recordFile = page.locator("#editor .file-download");
      await expect(recordFile).toContainText(payload.name);
      await download(page, recordFile);
      // The file is one selectable editor position, with working deletion and undo.
      await page.locator("#editor .file-element").focus();
      await page.keyboard.press("Backspace");
      await expect(recordFile).toHaveCount(0);
      await page.keyboard.press("Meta+z");
      await expect(recordFile).toHaveCount(1);
      await page.reload();
      await waitUntilReady(page);
      await expect(recordFile).toContainText(payload.name);
      if (surface === "zoom") await page.goto(`${url}#c/${thread.handle}`);
      else await openThreadFromComments(page, thread.handle);
      const draft = page.locator(surface === "zoom" ? ".zoom-composer-input" : "#pane-reply-input");
      await expect(draft).toBeVisible();
      if (surface === "zoom") await expect(page.locator("#editor").locator("xpath=following-sibling::*[contains(@class, 'file-upload-controls')]")).toBeHidden();
      await draft.click();
      // The shortcut works with just a caret; it must upload into this draft, not the record.
      const chooser = page.waitForEvent("filechooser");
      await page.keyboard.press("Meta+Shift+u");
      await (await chooser).setFiles(payload);
      await expect(draft.locator(".file-download")).toContainText(payload.name);
      await draft.click();
      await page.keyboard.press("Meta+Enter");
      const saved = page.locator(surface === "zoom" ? ".zoom-turn-body .file-download" : ".turn-bodies .file-download");
      await expect(saved).toHaveCount(1);
      await download(page, saved);
      await page.reload();
      // WebKit treats the hidden record editor as non-editable on a conversation page.
      // Wait for the visible surface we are actually verifying.
      if (surface === "legacy") {
        await waitUntilReady(page);
        await openThreadFromComments(page, thread.handle);
      } else await expect(page.locator(".zoom-composer-input")).toBeVisible();
      await expect(saved).toContainText(payload.name);
      await download(page, saved);
      await page.screenshot({ path: `/tmp/file-elements-${browserType.name()}-${surface}.png`, fullPage: true });
    } finally { await browser.close(); await s.stop(); }
  });
}
}
