import { test, expect, type Page } from "@playwright/test";

// A host's own block and mark read back from pasted HTML by the views that draw them, through a
// REAL clipboard and REAL copy and paste keys, against ../demo/paste-views.ts: paragraph "before",
// a callout {tone: "warn"} reading "note text" with a highlight on "text", paragraph "after".
// The callout's view reads `aside.callout` and its `data-tone`; the highlight's reads `<mark>`.

interface Hooks {
  __editor: { escapes(): number };
  __skips: unknown[];
}

const blocks = (page: Page) => page.locator("#editor > [data-z]");

// Nothing escaped the model, and nothing was refused or thrown (the demo's skip sink: on paste,
// every refusal mount's `bailed()` counts is reported there too).
const clean = async (page: Page): Promise<void> => {
  expect(await page.evaluate(() => (window as unknown as Hooks).__editor.escapes())).toBe(0);
  expect(await page.evaluate(() => (window as unknown as Hooks).__skips.length)).toBe(0);
};

const caretAtEnd = async (page: Page, index: number): Promise<void> => {
  await blocks(page).nth(index).click();
  await page.keyboard.press("End");
};

test("copy from inside \"before\" to inside \"after\" and paste at the end of \"after\": a second callout, its tone and its highlight kept", async ({ page }) => {
  await page.goto("/paste-views.html");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator("#editor").click();
  await page.evaluate(() => {
    const all = document.querySelectorAll("#editor > [data-z]");
    const range = document.createRange();
    range.setStart(all[0]!.firstChild!, 2);
    range.setEnd(all[2]!.firstChild!, 3);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await page.keyboard.press("ControlOrMeta+c");
  await caretAtEnd(page, 2);
  await page.keyboard.press("ControlOrMeta+v");

  const callouts = page.locator('#editor aside.callout[data-tone="warn"]');
  await expect(callouts).toHaveCount(2);
  await expect(callouts.nth(1)).toHaveText("note text");
  await expect(callouts.nth(1).locator("mark")).toHaveText("text");
  await clean(page);
});

test("a callout written to the clipboard as HTML pastes as a callout with its tone", async ({ page }) => {
  await page.goto("/paste-views.html");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator("#editor").click();
  await page.evaluate(async () => {
    const html = `<aside class="callout" data-tone="info">hi <mark>there</mark></aside>`;
    await navigator.clipboard.write([new ClipboardItem({
      "text/html": new Blob([html], { type: "text/html" }),
      "text/plain": new Blob(["hi there"], { type: "text/plain" }),
    })]);
  });
  await caretAtEnd(page, 2);
  await page.keyboard.press("ControlOrMeta+v");

  await expect(page.locator("#editor aside.callout")).toHaveCount(2);
  const pasted = page.locator('#editor aside.callout[data-tone="info"]');
  await expect(pasted).toHaveCount(1);
  await expect(pasted).toHaveText("hi there");
  await clean(page);
});

// Chromium copies text from wholly inside a mark as a styled <span>, with no <mark> element (the
// plan's measured fact): the highlight view is never asked, so the text lands without it.
test("text copied from wholly inside the highlight pastes into \"before\" without the highlight", async ({ page }) => {
  await page.goto("/paste-views.html");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator("#editor").click();
  await page.evaluate(() => {
    const mark = document.querySelector("#editor mark")!;
    const range = document.createRange();
    range.setStart(mark.firstChild!, 1);
    range.setEnd(mark.firstChild!, 3);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await page.keyboard.press("ControlOrMeta+c");
  await caretAtEnd(page, 0);
  await page.keyboard.press("ControlOrMeta+v");

  await expect(blocks(page).nth(0)).toHaveText("beforeex");
  await expect(blocks(page).nth(0).locator("mark")).toHaveCount(0);
  await expect(page.locator("#editor mark")).toHaveCount(1);
  await clean(page);
});
