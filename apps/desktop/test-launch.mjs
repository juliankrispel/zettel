import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from '@playwright/test';
import { frontDoorPage } from '../../tools/butler/src/front-door.ts';

const init = ['launch-artwork.js', 'desktop-init.js'].map(name => readFileSync(new URL('./src/' + name, import.meta.url), 'utf8')).join('\n');
const logo = readFileSync(new URL('../../tools/newsprint/web/app/colophon.svg', import.meta.url), 'utf8');
const entries = [{ name: 'A draft', seat: 'julian', active: null }];
const origin = 'http://127.0.0.1:48931';
const reading = '<!doctype html><main><h1>A draft</h1><p>The document is mounted.</p></main>';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

for (const engine of process.env.LAUNCH_ENGINE === 'webkit' ? [webkit] : [chromium]) {
 test(engine.name() + ': launch preserves artwork, waits for readiness, resumes redirects, and handles reduced motion and failure', async () => {
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    await context.addInitScript(init);
    let mode = 'normal';
    await context.route(origin + '/**', async route => {
      const req = route.request();
      if (new URL(req.url()).pathname.includes('/zoom/')) { await pause(350); return route.fulfill({ contentType: 'text/html', body: reading }); }
      if (req.resourceType() === 'document') return route.fulfill({ contentType: 'text/html', body: frontDoorPage(mode === 'empty' ? [] : mode === 'failure' ? [{ ...entries[0], seat: null }] : entries, 'julian') });
      await pause(350);
      return route.fulfill({ status: mode === 'failure' ? 503 : 200, contentType: 'application/json', body: JSON.stringify(entries) });
    });
    const page = await context.newPage(), errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin);
    await page.waitForURL('**/A%20draft/zoom/?as=julian');
    const cover = page.locator('#colophon-launch');
    await cover.waitFor();
    assert.equal(await page.locator('body').evaluate(el => getComputedStyle(el).visibility), 'hidden');
    const paths = await cover.locator('[data-central="true"] path').evaluateAll(nodes => nodes.map(n => n.getAttribute('d')));
    assert.deepEqual(paths, [...logo.matchAll(/<path d="([^"]+)"/g)].map(m => m[1]));
    assert.ok(await cover.locator('[data-central="false"]').count()>40);
    assert.equal(await cover.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(23, 61, 50)');
    const resume=await page.evaluate(()=>({stage:Number(sessionStorage.getItem('colophon:launch-stage')),first:JSON.parse(sessionStorage.getItem('colophon:launch-gestures'))[0],now:Date.now()}));
    assert.equal(resume.stage,2,'the last-record milestone survives navigation');
    assert.ok(resume.now-resume.first>40,'gestures retain their start across navigation');
    const waitForRest=()=>page.waitForFunction(()=>document.querySelector('#colophon-launch').shadowRoot.querySelectorAll('[data-piece]').length===0);
    await waitForRest();
    let remaining=await cover.locator('[data-central="false"]').count();
    assert.ok(remaining>10,'a stalled document leaves pieces in place');
    const drifting=cover.locator('[data-drift]').first();
    const driftBefore=await drifting.evaluate(el=>({transform:getComputedStyle(el).transform,rate:el.getAnimations()[0].playbackRate}));
    await page.waitForTimeout(350);
    const driftAfter=await drifting.evaluate(el=>({transform:getComputedStyle(el).transform,rate:el.getAnimations()[0].playbackRate}));
    assert.notEqual(driftAfter.transform,driftBefore.transform,'stalled loading keeps moving');
    assert.ok(driftAfter.rate>0&&driftAfter.rate<driftBefore.rate,'waiting motion slows without stopping');
    assert.equal(await cover.locator('[data-central="false"]').count(),remaining,'elapsed time alone does not clear more pieces');
    for(const stage of ['fetching','received','replayed','mounted']){
      await page.evaluate(stage=>dispatchEvent(new CustomEvent('colophon:load-progress',{detail:{stage}})),stage);
      await waitForRest();
      const next=await cover.locator('[data-central="false"]').count();
      assert.ok(next<remaining&&next>0,'each real milestone releases another group and reserves the final reveal');
      remaining=next;
    }
    await page.evaluate(()=>dispatchEvent(new CustomEvent('colophon:load-progress',{detail:{stage:'library'}})));
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('colophon:launch-stage')),'6','late milestones cannot move progress backwards');
    assert.equal(await cover.count(),1,'finished pieces leave a logo while the document is not ready');
    assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).visibility),'hidden');
    await page.evaluate(()=>dispatchEvent(new Event('colophon:ready')));
    await waitForRest();
    await page.waitForTimeout(250);
    const exit=await cover.evaluate(el=>({duration:el.getAnimations()[0]?.effect.getTiming().duration,opacity:+getComputedStyle(el).opacity,scale:new DOMMatrix(getComputedStyle(el.shadowRoot.querySelector('svg')).transform).a}));
    assert.equal(exit.duration,450,'the record reveal is gentler than the fast piece movements');
    assert.ok(exit.scale>1&&exit.opacity>0&&exit.opacity<1,'logo scales as the mounted document is revealed');
    await cover.waitFor({state:'detached'});
    assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).visibility),'visible');
    await page.reload();
    assert.equal(await cover.count(),0,'subsequent navigation does not replay launch');

    await page.evaluate(()=>sessionStorage.clear());
    await page.reload();
    await page.evaluate(()=>dispatchEvent(new Event('colophon:ready')));
    await page.waitForTimeout(400);
    assert.equal(await cover.count(),1,'a fast document does not truncate the chosen choreography');
    await cover.waitFor({state:'detached'});

    await page.emulateMedia({reducedMotion:'reduce',colorScheme:'dark'});
    await page.evaluate(()=>sessionStorage.clear());
    await page.reload();
    assert.equal(await cover.locator('[data-central="false"]').count(),0);
    await page.evaluate(()=>dispatchEvent(new Event('colophon:ready')));
    await cover.waitFor({state:'detached'});

    await page.emulateMedia({reducedMotion:'no-preference'});
    mode='failure';
    await page.evaluate(()=>sessionStorage.clear());
    await page.goto(origin);
    await cover.getByRole('button',{name:'Try again'}).waitFor();
    assert.match(await cover.locator('.message').textContent(),/seat/i);
    assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).visibility),'hidden');
    mode='normal';
    await cover.getByRole('button',{name:'Try again'}).click();
    await page.waitForURL('**/zoom/**');
    await page.evaluate(()=>dispatchEvent(new CustomEvent('colophon:load-error',{detail:{message:'Record unavailable.'}})));
    assert.match(await cover.locator('.message').textContent(),/Record unavailable/);
    assert.equal(await cover.locator('[data-drift]').count(),0,'failure stops the waiting animation');
    await page.emulateMedia({reducedMotion:'reduce'});
    mode='empty';
    await page.evaluate(()=>sessionStorage.clear());
    await page.goto(origin);
    await cover.waitFor({state:'detached'});
    assert.equal(await page.getByLabel('New record').isVisible(),true);
    assert.deepEqual(errors,[]);
    await context.close();

    const reopened=await browser.newContext();
    await reopened.addInitScript('window.colophonLaunchEnabled=false;\n'+init);
    await reopened.route(origin+'/**',route=>route.fulfill({contentType:'text/html',body:reading}));
    const second=await reopened.newPage();await second.goto(origin);
    assert.equal(await second.locator('#colophon-launch').count(),0,'reopening the native window does not replay launch');
    assert.equal(await second.locator('html').getAttribute('data-host'),'desktop');
    await reopened.close();
  } finally { await browser.close(); }
 });
}
