import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from '../../../node_modules/@playwright/test/index.mjs';

test('Dock exports leave the same outer margin as the native macOS tile', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const [name, size] of [['512x512.png', 512], ['icon.png', 1024]]) {
      const source = readFileSync(new URL(name, import.meta.url)).toString('base64');
      const bounds = await page.evaluate(async (source) => {
        const image = new Image(); image.src = 'data:image/png;base64,' + source;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
        let left = image.width, top = image.height, right = -1, bottom = -1;
        for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
          if (data[(y * image.width + x) * 4 + 3] >= 128) {
            left = Math.min(left, x); top = Math.min(top, y);
            right = Math.max(right, x); bottom = Math.max(bottom, y);
          }
        }
        return [image.width, image.height, left, top, right + 1, bottom + 1];
      }, source);
      const inset = size * 100 / 1024;
      assert.deepEqual(bounds, [size, size, inset, inset, size - inset, size - inset], name);
    }
  } finally { await browser.close(); }
});
