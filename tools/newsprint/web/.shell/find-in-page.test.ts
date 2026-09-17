import { test, expect } from "vitest";
import { webkit } from "@playwright/test";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";

const bundle = buildSync({ entryPoints: ["tools/newsprint/web/.shell/find-in-page.ts"], bundle: true, write: false, format: "iife", globalName: "FindPage" }).outputFiles[0]!.text;

test("desktop Find searches WebKit text, moves between matches, wraps, and leaves content intact", async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<html data-host="desktop"><body><button id="opener">Edit</button><main contenteditable="true"><p id="one">A nee<strong>dle</strong> in this sentence.</p><p id="two">Another needle here.</p><p hidden>invisible</p></main></body></html>');
    await page.addStyleTag({ content: readFileSync("tools/newsprint/web/.shell/document.css", "utf8") });
    await page.addScriptTag({ content: bundle + '; window.stopFind = FindPage.mountFindInPage(window);' });
    const original = await page.locator("main").innerHTML();
    await page.locator("#opener").focus();
    await page.keyboard.press("Meta+f");
    const field = page.getByRole("searchbox", { name: "Find in page" });
    await expect.poll(() => field.count()).toBe(1);
    await field.fill("nee");
    await field.pressSequentially("dle");
    const selected = () => page.evaluate(() => (Array.from((CSS as any).highlights.get("page-find") ?? [])[0] as Range | undefined)?.startContainer.parentElement?.closest("p")?.id);
    expect(await selected()).toBe("one");
    await field.press("Enter"); expect(await selected()).toBe("two");
    await field.press("Enter"); expect(await selected()).toBe("one");
    await field.press("Shift+Enter"); expect(await selected()).toBe("two");
    await field.fill("invisible"); expect(await page.getByRole("status").textContent()).toBe("No matches");
    await field.fill("Find in page"); expect(await page.getByRole("status").textContent()).toBe("No matches");
    await field.press("Escape"); expect(await field.count()).toBe(0);
    expect(await page.locator("#opener").evaluate(el => el === document.activeElement)).toBe(true);
    expect(await page.locator("main").innerHTML()).toBe(original);
    await page.evaluate(() => dispatchEvent(new CustomEvent("colophon:find", { detail: "find-page" })));
    expect(await field.count()).toBe(1);
    await field.fill("needle");
    await page.evaluate(() => dispatchEvent(new CustomEvent("colophon:find", { detail: "find-next" })));
    expect(await selected()).toBe("two");
    await page.evaluate(() => (window as any).stopFind());
    expect(await field.count()).toBe(0);
  } finally { await browser.close(); }
});
