// Dev-only asset generator; uses this repository's existing Playwright, never bundled.
import { chromium } from '../../../node_modules/@playwright/test/index.mjs';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const mark=readFileSync(new URL('../../../tools/newsprint/web/app/colophon.svg',import.meta.url),'utf8');
const paths = mark.match(/<g id="mark"[^>]*>([\s\S]*?)<\/g>/)[1];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 22, height: 22 }, deviceScaleFactor: 2, colorScheme: 'light' });
for (const [name, dot] of [['rest', false], ['owed', true]]) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24"><defs><mask id="cut"><rect width="24" height="24" fill="white"/>${dot?'<circle cx="19.5" cy="4.5" r="3.5" fill="black"/>':''}</mask></defs><g mask="url(#cut)"><g transform="translate(-2 -1) scale(.05)" fill="black">${paths}</g></g>${dot?'<circle cx="19.5" cy="4.5" r="2.5" fill="black"/>':''}</svg>`;
  writeFileSync(new URL(`${name}.svg`, import.meta.url),svg+'\n');
  await page.setContent(`<body style="margin:0">${svg}</body>`);
  await page.screenshot({path:new URL(`${name}.png`,import.meta.url).pathname, omitBackground:true});
}
await page.setViewportSize({width:512,height:512});
const appMark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#173d32"/><g fill="#c6e3d5">${paths}</g></svg>`;
// A native macOS tile occupies 824px of its 1024px canvas; the outer 100px is transparent.
await page.setContent(`<body style="margin:0"><div style="position:absolute;inset:9.765625%;border-radius:22%;overflow:hidden">${appMark}</div></body>`);
await page.screenshot({path:new URL('icon.png',import.meta.url).pathname,omitBackground:true});
const temporary = mkdtempSync(join(tmpdir(), 'colophon-'));
const iconset = join(temporary, 'Colophon.iconset');
// iconutil needs standard size pairs; reuse the same SVG at every resolution.
mkdirSync(iconset);
try {
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      await page.setViewportSize({width:size * scale / 2,height:size * scale / 2});
      await page.screenshot({path:join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`),omitBackground:true});
    }
  }
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', new URL('icon.icns', import.meta.url).pathname]);
  copyFileSync(join(iconset, 'icon_512x512.png'), new URL('512x512.png', import.meta.url));
} finally {
  rmSync(temporary, {recursive:true});
}
await browser.close();
