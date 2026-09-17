import { expect, test } from "vitest";
import { build } from "esbuild";
import { webkit } from "@playwright/test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";

test("WebKit retries a lazy image and keeps unavailable file clicks on the page", async () => {
  const bundle = await build({ stdin: { contents: `
    import { registerFigureIsland, registerFileIsland } from "@zettel/island-figure";
    import { doc, marker, island, pid } from "@zettel/model";
    import { render } from "@zettel/view-dom";
    import { project } from "@zettel/projection";
    registerFigureIsland(); registerFileIsland();
    const d = doc(marker(pid("test",0),"paragraph"),
      island(pid("test",1),"figure",{asset:"assets/${"a".repeat(64)}.png",alt:"Preview"},{}),
      island(pid("test",2),"file",{asset:"assets/${"b".repeat(64)}.bin",name:"notes.txt",bytes:4},{}));
    document.body.append(render(d,project(d)).root);
  `, resolveDir: resolve("tools/newsprint"), loader: "ts" }, bundle: true, write: false, format: "iife" });
  let available = false, fileGets = 0;
  let finishHead!: () => void;
  const headGate = new Promise<void>(resolve => { finishHead = resolve; });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=", "base64");
  const server = createServer((req, res) => { void (async () => {
    if (req.url === "/bundle.js") { res.setHeader("content-type", "text/javascript"); res.end(bundle.outputFiles![0]!.text); return; }
    if (req.url?.includes("/assets/")) {
      if (req.method === "HEAD") await headGate;
      if (!available) { res.writeHead(503); res.end(); return; }
      if (req.url.includes(".bin")) {
        if (req.method === "GET") fileGets++;
        res.setHeader("content-disposition", "attachment; filename=notes.txt"); res.end("data");
      } else { res.setHeader("content-type", "image/png"); res.end(png); }
      return;
    }
    res.setHeader("content-type", "text/html");
    res.end('<!doctype html><script src="/bundle.js" defer></script><body>');
  })(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage();
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/record/`;
    await page.goto(url);
    const file = page.locator(".file-element"), image = page.locator("figure img");
    await expect.poll(() => file.locator(".asset-status").innerText()).toBe("Syncing…");
    // Keyboard activation follows the browser's normal anchor click path.
    await file.locator("a").focus(); await page.keyboard.press("Enter");
    expect(page.url()).toBe(url); expect(fileGets).toBe(0);
    finishHead();
    await expect.poll(() => file.locator(".asset-retry").isVisible()).toBe(true);
    await expect.poll(() => page.locator("figure .asset-retry").isVisible()).toBe(true);
    expect(await image.isVisible()).toBe(false);
    available = true;
    await page.locator("figure .asset-retry").click();
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
    expect(await image.isVisible()).toBe(true);
    await file.locator(".asset-retry").click();
    await expect.poll(() => file.locator("a").getAttribute("aria-disabled")).toBe(null);
    const downloading = page.waitForEvent("download");
    await file.locator("a").click();
    expect((await downloading).suggestedFilename()).toBe("notes.txt");
    expect(fileGets).toBe(1); expect(page.url()).toBe(url);
  } finally {
    finishHead(); await browser.close(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
