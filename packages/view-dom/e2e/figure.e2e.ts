import { test, expect } from "@playwright/test";

// Editable-figure slice, real-Chromium e2e (Task 5). Loads the SEPARATE
// /figure.html demo (a figure island -- read-only media + editable caption --
// below one outer text block; see ../demo/figure.ts), and proves the things the
// jsdom unit tests cannot on their own: the caption is a genuinely editable host
// and an edit sticks in the real DOM AND the model doc; the undo weld unwinds a
// caption edit and lands the caret back in the caption host (the cross-boundary
// undo weld, review #b); the media slot is read-only no matter what real
// keystrokes are dispatched at it; and the loop has zero escaped (unintercepted)
// DOM mutations throughout.

declare global {
  interface Window {
    __editor: {
      escapes(): number;
      bailed(): number;
      getDoc(): string;
      undo(): void;
    };
  }
}

test("caption is editable and the edit sticks (in the DOM and the model doc); 0 escapes", async ({ page }) => {
  await page.goto("/figure.html");
  const editor = page.locator("#figure-editor");
  await expect(editor).toHaveAttribute("contenteditable", "true");

  const caption = page.locator('[data-z-island="fig:0"] figcaption');
  const media = page.locator('[data-z-island="fig:0"] .fig-media');
  const outer = editor.locator("> p").first();

  await expect(caption).toHaveText("A caption");
  await expect(media).toContainText("media");
  await expect(outer).toHaveText("Outer text");

  await caption.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expect(caption).toHaveText("A caption!");

  // The model doc (dumped via window.__editor.getDoc(), which reads the caption
  // slot doc through docAtPath) gained the edit too -- not just the DOM.
  const dump = await page.evaluate(() => window.__editor.getDoc());
  expect(dump).toContain("caption= A caption!");

  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});

test("undo weld: a caption edit reverts on Cmd/Ctrl+Z, caret restored into the caption host", async ({ page }) => {
  await page.goto("/figure.html");
  const caption = page.locator('[data-z-island="fig:0"] figcaption');

  await expect(caption).toHaveText("A caption");

  await caption.click();
  await page.keyboard.press("End");
  await page.keyboard.type("X");
  await expect(caption).toHaveText("A captionX");

  await page.keyboard.press("ControlOrMeta+z");
  await expect(caption).toHaveText("A caption");

  const dump = await page.evaluate(() => window.__editor.getDoc());
  expect(dump).toContain("caption= A caption\n"); // trailing \n: exact, not "A captionX"
  expect(dump).not.toContain("caption= A captionX");

  // Caret restored into the caption host (the owning binding), not left
  // dangling in some other host.
  const caretInCaption = await page.evaluate(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return false;
    const n = sel.getRangeAt(0).startContainer;
    const el = n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement;
    return el?.closest("figcaption") != null;
  });
  expect(caretInCaption).toBe(true);

  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

test("media slot is read-only: clicking into it and typing does not change its content", async ({ page }) => {
  await page.goto("/figure.html");
  const media = page.locator('[data-z-island="fig:0"] .fig-media');

  await expect(media).toHaveAttribute("contenteditable", "false");
  const before = await media.textContent();

  await media.click();
  await page.keyboard.type("hacked");

  await expect(media).toHaveText(before ?? "");
  const dump = await page.evaluate(() => window.__editor.getDoc());
  expect(dump).toContain("media= 🖼 media");

  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});

test("the first click on a legacy empty caption keeps focus and accepts typing", async ({ page }) => {
  await page.goto("/figure.html");
  const outer = page.locator("#figure-editor > p").first();
  const caption = page.locator('[data-z-island="legacy-fig:0"] figcaption');

  await outer.click();
  await caption.click();

  await expect(caption).toBeFocused();
  await expect.poll(() => caption.evaluate((el) => {
    const selection = window.getSelection();
    if (selection === null || selection.rangeCount === 0) return false;
    const anchor = selection.getRangeAt(0).startContainer;
    return anchor === el || el.contains(anchor);
  })).toBe(true);

  await page.keyboard.type("First caption");
  await expect(caption).toHaveText("First caption");
  await expect.poll(() => page.evaluate(() => window.__editor.getDoc())).toContain("legacyCaption= First caption");
  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});
