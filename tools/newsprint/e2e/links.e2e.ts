import { expect, test } from "@playwright/test";
import { startSession as start, txnNames, waitUntilReady, zettel, type Session } from "./harness.ts";

const startSession = (): Promise<Session> => start({ prefix: "newsprint-links-e2e-", seat: "agent" });

// THE LINK TARGETS ARE DOCUMENT-RELATIVE, and the leading slash they used to carry is the whole
// difference. `/index.html` was a real page while a separate surface process served `web/` at the
// origin's root; one server per person serves documents at `/<name>/` and nothing at all at the
// root, so an absolute `/index.html` is now "no document named index.html" — a 404 the popup would
// open and the assertions would then read as a link failure. Resolved against `s.url` instead, it
// is `/r/index.html`: the same chrome file, served under the document, 200.
test("a linked phrase reveals a preview whose URL opens in a new tab and can be edited", async ({ page }) => {
  const s = await startSession();
  try {
    const initialUrl = new URL("index.html?link-preview=initial", s.url).href;
    const editedUrl = new URL("index.html?link-preview=edited", s.url).href;
    const appended = zettel(["--agent", s.seat, "append", s.rec, `[linked phrase](${initialUrl})`], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);

    await page.goto(s.url);
    await waitUntilReady(page);

    const linked = page.locator("#editor a", { hasText: "linked phrase" });
    await linked.hover();
    const preview = page.locator(".floating-link-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toContainText(initialUrl);

    const previewTarget = preview.locator(".floating-link-target");
    await expect(previewTarget).toHaveCSS("cursor", "pointer");
    const [previewOpened] = await Promise.all([
      page.waitForEvent("popup"),
      previewTarget.click(),
    ]);
    await previewOpened.waitForLoadState("domcontentloaded");
    expect(previewOpened.url()).toBe(initialUrl);
    expect(page.url()).toBe(s.url);
    await previewOpened.close();

    await page.mouse.move(2, 2);
    await linked.click();
    await expect(preview).toBeVisible();
    expect(page.context().pages()).toHaveLength(1);
    expect(page.url()).toBe(s.url);

    await page.mouse.move(2, 2);
    await linked.hover();
    await expect(preview).toBeVisible();
    preview.locator("button[aria-label='Edit link']").click();
    const input = page.locator(".floating-link-input");
    await expect(input).toHaveValue(initialUrl);
    await input.fill(editedUrl);
    const txnsBeforeEdit = txnNames(s.rec).length;
    await page.locator("button[aria-label='Apply link']").click();

    await expect(page.locator("#editor a", { hasText: "linked phrase" })).toHaveAttribute("href", editedUrl);
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(txnsBeforeEdit);
    await page.reload();
    await waitUntilReady(page);
    await expect(page.locator("#editor a", { hasText: "linked phrase" })).toHaveAttribute("href", editedUrl);
  } finally {
    await s.stop();
  }
});

test("the existing selection-toolbar path can edit a linked phrase", async ({ page }) => {
  const s = await startSession();
  try {
    const initialUrl = new URL("index.html?selection-edit=initial", s.url).href;
    const editedUrl = new URL("index.html?selection-edit=edited", s.url).href;
    const appended = zettel(["--agent", s.seat, "append", s.rec, `[linked phrase](${initialUrl})`], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);

    await page.goto(s.url);
    await waitUntilReady(page);

    const drag = await page.locator("#editor a", { hasText: "linked phrase" }).evaluate((anchor) => {
      const text = anchor.firstChild as Text;
      const first = document.createRange();
      first.setStart(text, 0);
      first.setEnd(text, 1);
      const last = document.createRange();
      last.setStart(text, text.length - 1);
      last.setEnd(text, text.length);
      const start = first.getBoundingClientRect();
      const end = last.getBoundingClientRect();
      return {
        startX: start.left,
        startY: start.top + start.height / 2,
        endX: end.right,
        endY: end.top + end.height / 2,
      };
    });
    await page.mouse.move(drag.startX, drag.startY);
    await page.mouse.down();
    await page.mouse.move(drag.endX, drag.endY, { steps: 8 });
    await page.mouse.up();

    const toolbar = page.locator(".floating-toolbar.is-open");
    await toolbar.locator("button[aria-label='Edit link']").click();
    const input = toolbar.locator(".floating-link-input");
    await expect(input).toHaveValue(initialUrl);
    await input.fill(editedUrl);
    await toolbar.locator("button[aria-label='Apply link']").click();

    await expect(page.locator("#editor a", { hasText: "linked phrase" })).toHaveAttribute("href", editedUrl);
  } finally {
    await s.stop();
  }
});
