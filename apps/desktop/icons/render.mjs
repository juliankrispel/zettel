// Dev-only asset generator; uses this repository's existing Playwright, never bundled.
import { chromium } from '../../../node_modules/@playwright/test/index.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 22, height: 22 }, deviceScaleFactor: 2 });
for (const [name, dot] of [['rest', false], ['owed', true]]) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24"><defs><mask id="cut"><rect width="24" height="24" fill="white"/>${dot?'<circle cx="19.5" cy="4.5" r="3.5" fill="black"/>':''}</mask></defs><g mask="url(#cut)"><circle cx="11" cy="12" r="8.5" fill="none" stroke="black" stroke-width="1.2"/><circle cx="11" cy="12" r="6.7" fill="none" stroke="black" stroke-width=".6"/><path d="M14 8.7 C9 6 6.5 16 12 16 C13 16 13.5 15.7 14 15" fill="none" stroke="black" stroke-width="1.4"/></g>${dot?'<circle cx="19.5" cy="4.5" r="2.5" fill="black"/>':''}</svg>`;
  writeFileSync(new URL(`${name}.svg`, import.meta.url),svg+'\n');
  await page.setContent(`<body style="margin:0">${svg}</body>`);
  await page.screenshot({path:new URL(`${name}.png`,import.meta.url).pathname, omitBackground:true});
}
await page.setViewportSize({width:514,height:514});
const mark=readFileSync(new URL('../../../tools/newsprint/web/app/colophon.svg',import.meta.url),'utf8');
await page.setContent(`<body style="margin:0"><div style="width:512px;height:512px;padding:1px">${mark}</div></body>`);
await page.screenshot({path:new URL('icon.png',import.meta.url).pathname,omitBackground:true});
await browser.close();
