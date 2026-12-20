import { test, expect } from "@playwright/test";
import { end } from "./harness.js";

// Editable-figure slice, real-Chromium e2e (Task 5). Loads the SEPARATE
// /figure.html demo (a figure island -- read-only media + editable caption --
// below one outer text block; see ../demo/figure.ts), and proves the things the
// jsdom unit tests cannot on their own: the caption is a genuinely editable host
// and an edit sticks in the real DOM AND the model doc; the undo weld unwinds a
// caption edit and lands the caret back in the caption host (the cross-boundary
// undo weld, review #b); the media slot is read-only no matter what real
// keystrokes are dispatched at it; and the loop has zero escaped (unintercepted)
// DOM mutations throughout.

// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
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
  await page.keyboard.press(end);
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
  await page.keyboard.press(end);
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

// A click on the media selects the whole figure, and typing replaces it, in every engine (Julian
// 2026-12-20, 'Replace the figure'); the media itself is never typed into. Chromium used to put the
// text at the end of the line before and keep the figure. Undo brings the figure back.
test("clicking the media selects the figure, and typing replaces the figure; undo brings it back", async ({ page }) => {
  await page.goto("/figure.html");
  const media = page.locator('[data-z-island="fig:0"] .fig-media');
  const editor = page.locator("#figure-editor");

  await expect(media).toHaveAttribute("contenteditable", "false");
  await media.click();
  await page.keyboard.type("hacked");

  await expect(page.locator('[data-z-island="fig:0"]')).toHaveCount(0);
  await expect(editor.locator("> p").nth(0)).toHaveText("Outer text");
  await expect(editor.locator("> p").nth(1)).toHaveText("hacked");
  expect(await page.evaluate(() => window.__editor.getDoc())).toContain("top= Outer text hacked");

  await page.keyboard.press("ControlOrMeta+z");
  await expect(media).toHaveText("🖼 media");
  await expect(editor.locator("> p").nth(0)).toHaveText("Outer text");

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
