import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { frontDoorPage } from '../../tools/butler/src/front-door.ts';

const init = readFileSync(new URL('./src/desktop-init.js', import.meta.url), 'utf8');
const logo = readFileSync(new URL('../../tools/newsprint/web/app/colophon.svg', import.meta.url), 'utf8');
const entries = [{ name: 'A draft', seat: 'julian', active: null }];
const origin = 'http://127.0.0.1:48931';
const reading = '<!doctype html><style>:root{--paper-rgb:239 235 224;--ink-rgb:26 23 18}</style><main><h1>A draft</h1><p>The document is mounted.</p></main>';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('native launch hides the register until a ready reading, preserves the mark, and handles failure/empty/reduced motion', async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    await context.addInitScript(init);
    let mode = 'normal';
    await context.route(origin + '/**', async route => {
      const req = route.request();
      if (new URL(req.url()).pathname.includes('/zoom/')) return route.fulfill({ contentType: 'text/html', body: reading });
      if (req.resourceType() === 'document') return route.fulfill({ contentType: 'text/html', body: frontDoorPage(mode === 'empty' ? [] : entries, 'julian') });
      await pause(200);
      return route.fulfill({ status: mode === 'failure' ? 503 : 200, contentType: 'application/json', body: JSON.stringify(entries) });
    });
    const page = await context.newPage();
    await page.goto(origin);
    await page.locator('#colophon-launch').waitFor();
    assert.equal(await page.locator('body').evaluate(el => getComputedStyle(el).visibility), 'hidden');
    await page.waitForURL('**/A%20draft/zoom/?as=julian');
    const cover = page.locator('#colophon-launch');
    await cover.waitFor();
    const paths = await cover.locator('.centre path').evaluateAll(nodes => nodes.map(n => n.getAttribute('d')));
    assert.deepEqual(paths, [...logo.matchAll(/<path d="([^"]+)"/g)].map(m => m[1]));
    assert.ok(await cover.locator('.tile').count() > 40, 'the pattern fills the viewport');
    assert.equal(await cover.locator('.tile svg').first().evaluate(el => getComputedStyle(el).animationName), 'ink-tide');
    assert.equal(await page.locator('body').evaluate(el => getComputedStyle(el).visibility), 'hidden');
    await page.waitForTimeout(300); // A loaded HTML page alone must not end the launch.
    assert.equal(await cover.count(), 1);
    const bounds = await cover.locator('.centre svg').boundingBox();
    assert.ok(Math.abs(bounds.x + bounds.width / 2 - 550) < 1);
    assert.ok(Math.abs(bounds.y + bounds.height / 2 - 400) < 1);
    await page.evaluate(() => dispatchEvent(new Event('colophon:ready')));
    await page.waitForTimeout(450);
    const fading = await cover.locator('.tile').evaluateAll(tiles => tiles.map(t => ({ distance: Number(t.dataset.delay), opacity: Number(getComputedStyle(t).opacity) })));
    assert.ok(fading.some(t => t.distance === 0 && t.opacity < .05), 'outer marks disappear first');
    assert.ok(fading.some(t => t.distance > 200 && t.opacity > .05), 'inner marks follow');
    assert.equal(await cover.locator('.centre path').count(), 2);
    await cover.waitFor({ state: 'detached' });
    assert.equal(await page.locator('body').evaluate(el => getComputedStyle(el).visibility), 'visible');
    await page.reload();
    assert.equal(await cover.count(), 0, 'later navigation must not replay launch');

    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    assert.equal(await cover.locator('.field').isVisible(), false);
    await page.evaluate(() => dispatchEvent(new Event('colophon:ready')));
    assert.equal(await cover.count(), 0);

    mode = 'failure';
    await page.evaluate(() => sessionStorage.clear());
    await page.goto(origin);
    await cover.getByRole('button', { name: 'Try again' }).waitFor();
    assert.match(await cover.locator('.message').textContent(), /HTTP 503/);
    assert.equal(await page.locator('body').evaluate(el => getComputedStyle(el).visibility), 'hidden');
    mode = 'normal';
    await cover.getByRole('button', { name: 'Try again' }).click();
    await page.waitForURL('**/zoom/**');
    await page.evaluate(() => dispatchEvent(new CustomEvent('colophon:load-error', { detail: { message: 'Record unavailable.' } })));
    assert.match(await cover.locator('.message').textContent(), /Record unavailable/);
    mode = 'empty';
    await page.evaluate(() => sessionStorage.clear());
    await page.goto(origin);
    assert.equal(await cover.count(), 0);
    assert.equal(await page.getByLabel('New document').isVisible(), true);
    await context.close();
  } finally { await browser.close(); }
});
