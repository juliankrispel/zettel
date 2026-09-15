import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { startSession, txnNames, waitUntilReady, zettel } from "./harness.ts";

// The real figure renderer and shared reply editor, with each shipped stylesheet.
const bundle = await build({
  stdin: {
    contents: `
      import { createReplyEditor } from './tools/newsprint/web/reply-editor.ts';
      import { replyBlocksFromDoc, replyBlocksToDoc } from './tools/newsprint/web/reply-doc.ts';
      window.imageEditors = [];
      window.restoreImageDraft = () => {
        for (const {host, editor} of window.imageEditors) {
          const blocks = replyBlocksFromDoc(editor.doc).map(({spans, ...block}) => ({...block, marks: spans}));
          editor.setDoc(replyBlocksToDoc(blocks, 'restored/image'));
        }
      };
      for (const host of document.querySelectorAll('[data-test-editor]')) {
        const editor = createReplyEditor(host, replyBlocksToDoc([
          {kind: 'paragraph', text: 'An image in a reply', marks: []},
          {kind: 'image', text: '', marks: [], asset: 'assets/' + 'a'.repeat(64) + '.png', alt: 'Large screenshot'}
        ], 'test/image'));
        window.imageEditors.push({host, editor});
      }
    `,
    resolveDir: process.cwd(), sourcefile: 'image-sizing-fixture.ts', loader: 'ts',
  },
  bundle: true, write: false, format: 'iife',
});

for (const sheet of ['newsprint.css', '.shell/document.css']) {
  test(`${sheet}: images fit every editor and a narrower viewport`, async ({ page }) => {
    await page.route('**/assets/*.png', route => route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1200"><rect width="2400" height="1200" fill="teal"/></svg>',
    }));
    await page.goto('http://127.0.0.1:5599');
    await page.setContent(`<style>${readFileSync(resolve('tools/newsprint/web', sheet), 'utf8')}</style>
      <style>body { margin: 0; } .fixture { width: min(600px, 100%); } [data-test-editor] { padding: 0; }</style>
      <div class="fixture"><div id="editor" data-test-editor></div></div>
      <div class="fixture"><div class="zoom-composer-input" data-test-editor></div></div>
      <div class="fixture"><div class="turn-edit-host" data-test-editor></div></div>`);
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
    const host = page.locator('.zoom-composer-input');
    const image = host.locator('.fig-media img');
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(2400);
    const handle = host.getByRole('button', { name: 'Resize image' });
    await handle.scrollIntoViewIfNeeded();
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 180, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(image).toHaveCSS('width', '420px');
    await handle.press('ArrowLeft');
    await expect(image).toHaveCSS('width', '410px');
    await page.evaluate(() => (window as any).imageEditors[1].editor.undo());
    await expect(image).toHaveCSS('width', '420px');
    await page.evaluate(() => (window as any).imageEditors[1].editor.redo());
    await expect(image).toHaveCSS('width', '410px');
    await page.evaluate(() => (window as any).restoreImageDraft());
    await expect(image).toHaveCSS('width', '410px');
    for (const width of [1000, 360]) {
      await page.setViewportSize({ width, height: 900 });
      for (const host of await page.locator('[data-test-editor]').all()) {
        const image = host.locator('.fig-media img');
        await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(2400);
        const bounds = await image.boundingBox();
        const container = await host.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(container!.x);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(container!.x + container!.width + 1);
        expect(bounds!.width / bounds!.height).toBeCloseTo(2);
      }
    }
  });
}


test("a document resize reaches the durable record and another reader", async ({ page, browser }) => {
  const s = await startSession({ prefix: "image-size-", seat: "agent" });
  try {
    const imported = zettel(["--agent", s.seat, "image", s.rec,
      resolve("docs/assets/margin-quote-anchor-states.png"), "screenshot"], s.home);
    expect(imported.status, imported.stderr || imported.stdout).toBe(0);
    const url = `${s.origin}/r/zoom/?as=${encodeURIComponent(s.seat)}`;
    await page.goto(url);
    await waitUntilReady(page);
    const image = page.locator('#editor .fig-media img');
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    const before = txnNames(s.rec).length;
    const originalWidth = (await image.boundingBox())!.width;
    await page.locator('#editor').getByRole('button', { name: 'Resize image' }).press('ArrowLeft');
    const savedWidth = Math.round(originalWidth - 10);
    await expect(image).toHaveCSS('width', `${savedWidth}px`);
    await expect.poll(() => txnNames(s.rec).length).toBeGreaterThan(before);
    const reader = await browser.newPage();
    try {
      await reader.goto(url);
      await waitUntilReady(reader);
      await expect(reader.locator('#editor .fig-media img')).toHaveCSS('width', `${savedWidth}px`);
    } finally { await reader.close(); }
    await page.reload();
    await waitUntilReady(page);
    await expect(image).toHaveCSS('width', `${savedWidth}px`);

    const run = (...args: string[]) => {
      const result = zettel(["--agent", s.seat, ...args], s.home);
      expect(result.status, result.stderr || result.stdout).toBe(0);
      return result.stdout;
    };
    run("append", s.rec, "Image discussion");
    const blocks = run("read", s.rec, "--handles", "--json").trim().split("\n").map(line => JSON.parse(line));
    run("comment", s.rec, blocks.find(block => block.text === "Image discussion").handle, "First reply");
    const thread = JSON.parse(run("read", s.rec, "--comments", "--json").trim());
    await page.goto(`${url}#c/${thread.handle}`);
    const composer = page.locator('.zoom-composer-input');
    await expect(composer).toBeVisible();
    await composer.evaluate((host, bytes) => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([new Uint8Array(bytes)], 'screenshot.png', { type: 'image/png' }));
      host.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    }, Array.from(readFileSync(resolve("docs/assets/margin-quote-anchor-states.png"))));
    const draftImage = composer.locator('.fig-media img');
    await expect(draftImage).toBeVisible();
    await expect.poll(() => draftImage.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    const draftWidth = Math.round((await draftImage.boundingBox())!.width - 10);
    await composer.getByRole('button', { name: 'Resize image' }).press('ArrowLeft');
    await expect(draftImage).toHaveCSS('width', `${draftWidth}px`);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => {
      const saved = JSON.parse(run("read", s.rec, "--comments", "--json").trim());
      return saved.replies.at(-1).blocks.find((block: any) => block.kind === 'image')?.width;
    }).toBe(draftWidth);
    await page.reload();
    await waitUntilReady(page);
    const savedImage = page.locator('.zoom-turn-body img');
    await expect.poll(() => savedImage.evaluate((el: HTMLImageElement) => el.style.width)).toBe(`${draftWidth}px`);
    const savedBounds = (await savedImage.boundingBox())!;
    const container = (await savedImage.locator('..').boundingBox())!;
    expect(savedBounds.width).toBeLessThanOrEqual(Math.min(draftWidth, container.width));
  } finally { await s.stop(); }
});
