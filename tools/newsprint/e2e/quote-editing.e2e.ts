import { test, expect } from "@playwright/test";
import { startSession, zettel } from "./harness.ts";

test("main record publishes during continuous typing and preserves a copied headline in a quote after reload", async ({ page }) => {
  const session = await startSession({ prefix: "quote-editing-e2e-", seat: "agent" });
  try {
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator('#boot-status')).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => page.locator('#editor').evaluate(el => (el as HTMLElement).isContentEditable)).toBe(true);
    await page.locator('#editor').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('## Headline');
    await expect(page.locator('#editor h2')).toHaveText('Headline');
    await page.locator('#editor h2').evaluate(el => {
      const range = document.createRange(); range.selectNodeContents(el);
      getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
    });
    await page.keyboard.press('ControlOrMeta+c');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.keyboard.type('> ');
    await expect(page.locator('#editor blockquote')).toHaveCount(1);
    await page.keyboard.press('ControlOrMeta+v');
    await expect(page.locator('#editor blockquote')).toContainText('Headline');
    await page.keyboard.press('Enter');
    const requests: number[] = [];
    page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/txn')) requests.push(Date.now()); });
    const started = Date.now();
    await page.keyboard.type('continuous typing must arrive while the writer is still typing', { delay: 40 });
    expect(requests.filter(at => at > started && at < started + 1500).length).toBeGreaterThanOrEqual(3);
    await expect(page.locator('#editor blockquote')).toContainText('continuous typing');
    await expect.poll(() => zettel(['read', session.rec], session.home).stdout).toContain('continuous typing must arrive while the writer is still typing');
    await page.reload();
    await expect(page.locator('#boot-status')).toBeHidden({ timeout: 15_000 });
    await expect(page.locator('#editor h2').first()).toHaveText('Headline');
    await expect(page.locator('#editor blockquote')).toContainText('Headline');
    await expect(page.locator('#editor blockquote')).toContainText('continuous typing must arrive while the writer is still typing');
  } finally {
    await session.stop();
  }
});
