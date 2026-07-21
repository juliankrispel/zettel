import { test, expect, type Page } from "@playwright/test";

// M3.2b Task 2: the readable playground's toolbar (bold/italic/link) driven
// end to end in a REAL Chromium, against Task 1's programmatic mark API
// (toggleMark/link/activeMarks/subscribe -- see ../src/mount.ts) instead of
// the raw Ctrl+B/Ctrl+I/Ctrl+K keyboard gestures tracer.e2e.ts already
// covers. The headline this file exists to prove: clicking a toolbar button
// must NOT blur the contenteditable or collapse the Selection (the
// mousedown-preventDefault wiring in ../demo/playground.ts) -- everything
// else (DOM render, activeMarks(), aria-pressed) is checked as a byproduct
// of that same click.
//
// The starter doc (see ../demo/playground.ts): a single paragraph,
// "Select me and use the toolbar.".

declare global {
  interface Window {
    __editor: {
      escapes(): number;
      toggleMark(markType: "bold" | "italic"): void;
      link(url: string | null): void;
      activeMarks(): { bold?: boolean; italic?: boolean; link?: string };
      subscribe(listener: () => void): () => void;
    };
  }
}

// Selects the word starting at model-offset `skip` characters into the
// block's text (Home lands at the block's own start, i.e. right after its
// marker) and extending `len` characters -- the same keyboard-only word
// selection technique tracer.e2e.ts uses (see its own comment on why a mouse
// dblclick/Shift+End were both dropped in favor of this).
const selectWord = async (page: Page, skip: number, len: number): Promise<void> => {
  await page.keyboard.press("Home");
  for (let i = 0; i < skip; i++) await page.keyboard.press("ArrowRight");
  for (let i = 0; i < len; i++) await page.keyboard.press("Shift+ArrowRight");
};

test("bold: click #tb-bold on a selected word -> <strong> renders, activeMarks/aria-pressed agree, selection SURVIVES the click, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const block = host.locator("[data-z]").first();
  const tbBold = page.locator("#tb-bold");

  await expect(host).toHaveAttribute("contenteditable", "true");

  // --- select "Select" (the first word, model offsets [1,7)) ---
  await block.click();
  await selectWord(page, 0, 6);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Select");

  // --- click the toolbar's bold button ---
  await tbBold.click();

  // --- DOM: the word now renders inside <strong> ---
  await expect.poll(() => block.locator("strong").count()).toBe(1);
  await expect.poll(() => block.locator("strong").innerText()).toBe("Select");

  // --- programmatic API agrees ---
  await expect.poll(() => page.evaluate(() => window.__editor.activeMarks().bold)).toBe(true);

  // --- toolbar reflects the active state ---
  await expect(tbBold).toHaveAttribute("aria-pressed", "true");
  await expect(tbBold).toHaveClass(/active/);

  // --- THE headline: the click did not blur the editor / collapse the
  // selection -- "Select" is still the live Selection, not just the model's
  // memory of a prior range ---
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Select");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.getRangeAt(0).collapsed)).toBe(false);

  // --- nothing escaped preventDefault control ---
  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});

test("bold: moving the caret out of the bold run flips #tb-bold back to inactive (selectionchange-driven refresh)", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const block = host.locator("[data-z]").first();
  const tbBold = page.locator("#tb-bold");

  await block.click();
  await selectWord(page, 0, 6); // "Select"
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Select");

  await tbBold.click();
  await expect(tbBold).toHaveAttribute("aria-pressed", "true");

  // --- move the caret well clear of the bold run: End lands at the
  // absolute end of the block's single line ("...toolbar."), unambiguously
  // outside "Select"'s mark boundary ---
  await page.keyboard.press("End");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("");

  // --- the toolbar's selectionchange listener (../demo/playground.ts)
  // fires refresh() and #tb-bold goes back to inactive ---
  await expect.poll(() => tbBold.getAttribute("aria-pressed")).toBe("false");
  await expect.poll(() => page.evaluate(() => window.__editor.activeMarks().bold)).toBeUndefined();

  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});

test("link: click #tb-link with a prompted URL -> sanitized <a href> renders, #tb-link reflects active", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const block = host.locator("[data-z]").first();
  const tbLink = page.locator("#tb-link");

  // --- stage window.prompt's answer BEFORE the click that triggers it: a
  // real dialog would otherwise hang headless Chromium (window.prompt blocks
  // the page's own JS thread waiting on a modal Playwright must resolve). ---
  page.on("dialog", (d) => {
    expect(d.type()).toBe("prompt");
    void d.accept("https://example.com");
  });

  // --- select "me" (the second word, model offsets [8,10) -- 7 chars into
  // the block's text to skip "Select ", then 2 to cover "me") ---
  await block.click();
  await selectWord(page, 7, 2);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("me");

  await tbLink.click();

  // --- DOM: a sanitized <a href> now wraps "me" ---
  const addedLink = block.locator('a[href="https://example.com"]');
  await expect.poll(() => addedLink.count()).toBe(1);
  await expect.poll(() => addedLink.innerText()).toBe("me");

  // --- programmatic API + toolbar agree ---
  await expect.poll(() => page.evaluate(() => window.__editor.activeMarks().link)).toBe("https://example.com");
  await expect(tbLink).toHaveAttribute("aria-pressed", "true");
  await expect(tbLink).toHaveClass(/active/);

  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});
