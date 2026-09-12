import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

test('the icon reverses with the system theme and retains its detached baseline at small sizes', async () => {
  const svg = readFileSync(new URL('../web/app/colophon.svg', import.meta.url), 'utf8');
  const browser = await chromium.launch();
  try {
    for (const colorScheme of ['light', 'dark']) {
      const page = await browser.newPage({ colorScheme });
      for (const size of [16, 24, 32]) {
        const result = await page.evaluate(async ({ svg, size, dark }) => {
          const image = new Image();
          image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = size;
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0, size, size);
          const { data } = context.getImageData(0, 0, size, size);
          const ink = new Set();
          for (let i = 0; i < size * size; i++) {
            if (dark ? data[i * 4] > 127 : data[i * 4] < 128) ink.add(i);
          }
          const components = [];
          while (ink.size) {
            const pending = [ink.values().next().value];
            ink.delete(pending[0]);
            let pixels = 0;
            while (pending.length) {
              const at = pending.pop();
              pixels++;
              for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                const x = at % size + dx, y = Math.floor(at / size) + dy;
                const next = y * size + x;
                if (x >= 0 && x < size && y >= 0 && y < size && ink.delete(next)) pending.push(next);
              }
            }
            components.push(pixels);
          }
          return { background: Array.from(data.slice(0, 4)), components };
        }, { svg, size, dark: colorScheme === 'dark' });
        const background = colorScheme === 'dark' ? 0 : 255;
        assert.deepEqual(result.background, [background, background, background, 255]);
        assert.equal(result.components.length, 2, `${colorScheme} ${size}px: curve and baseline must stay separate`);
        assert.ok(Math.min(...result.components) >= 2, `${colorScheme} ${size}px: baseline must remain visible`);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
