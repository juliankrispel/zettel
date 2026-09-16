import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, mkdir} from 'node:fs/promises';
import {chromium} from '@playwright/test';

const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const mark = await readFile(new URL('./mark.svg', import.meta.url), 'utf8');
test('download and notes follow the release feed; missing or unsafe releases offer no broken download', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width:1200,height:900}});
    let mode = 'valid';
    await page.route('https://colophon.news/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({contentType:'text/html',body:html});
      if (path === '/mark.svg') return route.fulfill({contentType:'image/svg+xml',body:mark});
      return route.fulfill({status:mode === 'missing' ? 404 : 200, json:{version:'0.6.0',notes:'Save, update, restart.\n<Keep this as text>',downloads:{'darwin-aarch64':{url:mode === 'unsafe'?'https://evil.example/app.dmg':'https://colophon.news/releases/0.6.0/Colophon-0.6.0-arm64.dmg',sha256:'a'.repeat(64),bytes:100*1024*1024}}}});
    });
    await page.goto('https://colophon.news/');
    await page.getByRole('status').filter({hasText:'Version 0.6.0'}).waitFor();
    assert.equal(await page.getByRole('link',{name:'Download for Apple silicon'}).getAttribute('href'),'https://colophon.news/releases/0.6.0/Colophon-0.6.0-arm64.dmg');
    assert.match(await page.locator('#notes').textContent(), /<Keep this as text>/);
    await mkdir(new URL('../../artifacts/website/',import.meta.url),{recursive:true});
    await page.screenshot({path:new URL('../../artifacts/website/desktop.png',import.meta.url).pathname,fullPage:true});
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
    await page.screenshot({path:new URL('../../artifacts/website/mobile.png',import.meta.url).pathname,fullPage:true});
    for (mode of ['missing','unsafe']) {
      await page.reload();
      await page.getByRole('status').filter({hasText:'not available yet'}).waitFor();
      assert.equal(await page.locator('#download').getAttribute('href'),null);
      assert.equal(await page.locator('#download').getAttribute('aria-disabled'),'true');
    }
  } finally { await browser.close(); }
});
