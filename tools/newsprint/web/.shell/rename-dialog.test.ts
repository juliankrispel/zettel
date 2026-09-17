import { test, expect } from "vitest";
import { webkit } from "@playwright/test";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";

const bundle = buildSync({ entryPoints: ["tools/newsprint/web/.shell/desktop-host.ts"], bundle: true, write: false, format: "iife", globalName: "Desktop" }).outputFiles[0]!.text;

test("WebKit Rename stays in app, cancels without writing, retains a refused name, and applies its receipt", async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage();
    let previewStatus = 200;
    await page.route("http://colophon.test/**", route => route.fulfill({
      status: route.request().url().endsWith("rename-preview") ? previewStatus : 200,
      contentType: route.request().url().endsWith("rename-preview") ? "application/json" : "text/html",
      body: route.request().url().endsWith("rename-preview")
        ? JSON.stringify(previewStatus === 200 ? { name: "notes", path: "/held/notes.zettel", recordId: "identity", linkingRecords: 2 } : { error: "The record moved. Open Rename again." })
        : '<!doctype html><meta charset="utf-8"><html data-host="desktop"><button id="opener">Rename…</button><textarea>Keep my reply</textarea></html>',
    }));
    await page.goto("http://colophon.test/notes/zoom/?as=julian#c/thread");
    await page.addStyleTag({ content: readFileSync("tools/newsprint/web/.shell/tokens.css", "utf8") + readFileSync("tools/newsprint/web/.shell/document.css", "utf8") + readFileSync("tools/newsprint/web/.shell/zoom.css", "utf8") });
    await page.addScriptTag({ content: bundle + `
      window.attempts = [];
      window.__TAURI__ = {core:{invoke: async (command, args) => {
        attempts.push({command,args}); document.body.inert = true;
        if (attempts.length === 1) throw new Error('That folder already exists. Choose another name.');
        return {changes:[['notes',args.name]],url:'http://colophon.test/'+args.name+'/zoom/?as=julian#c/thread'};
      }}};
      Desktop.mountDesktopRename(window, () => true, url => history.replaceState(null,'',url));
      document.getElementById('opener').onclick = Desktop.desktopRename(window);
    ` });
    const opener = page.locator("#opener"), name = page.getByRole("textbox", { name: "Name", exact: true });
    await opener.focus(); await opener.press("Enter");
    await expect.poll(() => name.inputValue()).toBe("notes");
    expect(await name.evaluate(el => document.activeElement === el)).toBe(true);
    expect(await page.getByRole("button", { name: "Rename", exact: true }).isDisabled()).toBe(true);
    await name.press("Escape");
    expect(await page.locator("dialog").count()).toBe(0);
    expect(await opener.evaluate(el => document.activeElement === el)).toBe(true);
    expect(await page.evaluate(() => (window as any).attempts.length)).toBe(0);
    await opener.click(); await name.fill("existing"); await name.press("Enter");
    await expect.poll(() => page.getByRole("status").textContent()).toContain("already exists");
    expect(await name.inputValue()).toBe("existing");
    expect(await page.locator("textarea").inputValue()).toBe("Keep my reply");
    await name.fill("renamed");
    await page.screenshot({ path: "/tmp/colophon-rename-light.png" });
    await page.evaluate(() => { document.documentElement.dataset.colorScheme = "dark"; });
    await page.screenshot({ path: "/tmp/colophon-rename-dark.png" });
    await name.press("Enter");
    await expect.poll(() => page.locator("dialog").count()).toBe(0);
    expect(page.url()).toBe("http://colophon.test/renamed/zoom/?as=julian#c/thread");
    expect(await page.evaluate(() => document.body.inert)).toBe(false);
    expect(await page.evaluate(() => (window as any).attempts[1])).toMatchObject({ command: "request_rename", args: { name: "renamed", confirmed: { path: "/held/notes.zettel", linkingRecords: 2 } } });
    previewStatus = 409;
    await opener.click();
    await expect.poll(() => page.getByRole("status").textContent()).toContain("record moved");
    expect(await page.getByRole("button", { name: "Rename", exact: true }).isDisabled()).toBe(true);
  } finally { await browser.close(); }
}, 20000);
