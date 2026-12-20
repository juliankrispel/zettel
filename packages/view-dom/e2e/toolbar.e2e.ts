import { test, expect, type Page } from "@playwright/test";
import { end, home } from "./harness.js";

// M3.2b Task 2: the readable playground's toolbar (bold/italic/link) driven
// end to end in a REAL Chromium, against the handle's `run` with the
// toggleMark/promptLink commands, and markAt/subscribe, instead of
// the raw Ctrl+B/Ctrl+I/Ctrl+K keyboard gestures tracer.e2e.ts already
// covers. The headline this file exists to prove: clicking a toolbar button
// must NOT blur the contenteditable or collapse the Selection (the
// mousedown-preventDefault wiring in ../demo/playground.ts) -- everything
// else (DOM render, markAt, aria-pressed) is checked as a byproduct
// of that same click.
//
// The starter doc (see ../demo/playground.ts): a single paragraph,
// "Select me and use the toolbar.".

// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
    __probe: {
      escapes(): number;
      bailed(): number;
    };
    __editor: {
      toolbar(): { bold: boolean; italic: boolean; link: string | undefined };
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
  await page.keyboard.press(home);
  for (let i = 0; i < skip; i++) await page.keyboard.press("ArrowRight");
  for (let i = 0; i < len; i++) await page.keyboard.press("Shift+ArrowRight");
};

test("bold: click #tb-bold on a selected word -> <strong> renders, markAt/aria-pressed agree, selection SURVIVES the click, 0 escapes", async ({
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
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().bold)).toBe(true);

  // --- toolbar reflects the active state ---
  await expect(tbBold).toHaveAttribute("aria-pressed", "true");
  await expect(tbBold).toHaveClass(/active/);

  // --- THE headline: the click did not blur the editor / collapse the
  // selection -- "Select" is still the live Selection, not just the model's
  // memory of a prior range ---
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Select");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.getRangeAt(0).collapsed)).toBe(false);

  // --- nothing escaped preventDefault control ---
  await expect.poll(() => page.evaluate(() => window.__probe.escapes())).toBe(0);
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
  await page.keyboard.press(end);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("");

  // --- the toolbar's selectionchange listener (../demo/playground.ts)
  // fires refresh() and #tb-bold goes back to inactive ---
  await expect.poll(() => tbBold.getAttribute("aria-pressed")).toBe("false");
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().bold)).toBe(false);

  await expect.poll(() => page.evaluate(() => window.__probe.escapes())).toBe(0);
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
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().link)).toBe("https://example.com");
  await expect(tbLink).toHaveAttribute("aria-pressed", "true");
  await expect(tbLink).toHaveClass(/active/);

  await expect.poll(() => page.evaluate(() => window.__probe.escapes())).toBe(0);
});

// M3.2b Task 3: pending format (stored marks) end to end in a REAL Chromium.
// mount.pending.test.ts and mount.marks.test.ts already prove this logic
// under jsdom, but jsdom cannot fire a genuine dual keydown+formatBold
// signal for one physical Ctrl+B keypress, nor a genuine native
// `selectionchange` in response to a real Selection/Range mutation -- both
// are simulated there by manually constructing and dispatching synthetic
// events back to back. This is the first place the collapsed-caret pending
// mark (arm -> persist across a typed burst -> clear on caret move without
// typing) gets proven against real Chromium timing. Two scenarios below
// drive the SAME lifecycle via the two different signals mount.ts listens
// on for a bold toggle: the toolbar's `click` (single signal) and a real
// `Control+b` keypress (the dual keydown+formatBold signal the Task-1 fix's
// `handled` guard exists for).
const START_TEXT = "Select me and use the toolbar.";

test("pending bold (toolbar click): collapsed caret arms a pending mark (view state, doc unchanged) -> typed run renders <strong> across the whole burst -> caret move without typing clears it -> next char not bold, real Chromium, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const block = host.locator("[data-z]").first();
  const tbBold = page.locator("#tb-bold");

  await expect.poll(() => block.innerText()).toBe(START_TEXT);

  // --- place a COLLAPSED caret (no selection) at the end of the block's
  // text -- End lands at the absolute end of the block's single line ---
  await block.click();
  await page.keyboard.press(end);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.isCollapsed)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("");

  // --- click #tb-bold: arms a PENDING bold mark. This is view state only
  // -- the toolbar lights up and markAt agrees, but the doc itself
  // must stay untouched until something is actually typed ---
  await tbBold.click();
  await expect(tbBold).toHaveAttribute("aria-pressed", "true");
  await expect(tbBold).toHaveClass(/active/);
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().bold)).toBe(true);

  // --- doc UNCHANGED: no <strong> yet, block text identical to the start ---
  await expect.poll(() => block.locator("strong").count()).toBe(0);
  await expect.poll(() => block.innerText()).toBe(START_TEXT);

  // --- type a word: the pending mark persists across the WHOLE typed
  // burst (one undo unit), not just the first character ---
  await page.keyboard.type("bold");
  await expect.poll(() => block.locator("strong").count()).toBe(1);
  await expect.poll(() => block.locator("strong").innerText()).toBe("bold");
  await expect.poll(() => block.innerText()).toBe(START_TEXT + "bold");
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().bold)).toBe(true);

  // --- move the caret WITHOUT typing, to a position unambiguously outside
  // the bold run: Home lands right after the block's own marker, before
  // "Select" -- the selectionchange-driven lifecycle (../demo/playground.ts's
  // `refresh`, mount.ts's onSelectionChange) clears the pending mark ---
  await page.keyboard.press(home);
  await expect.poll(() => tbBold.getAttribute("aria-pressed")).toBe("false");
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().bold)).toBe(false);

  // --- typing now does NOT inherit bold: the new char lands outside any
  // <strong>, and the original "bold" run is untouched ---
  await page.keyboard.type("X");
  await expect.poll(() => block.locator("strong").count()).toBe(1);
  await expect.poll(() => block.locator("strong").innerText()).toBe("bold");
  await expect.poll(() => block.innerText()).toBe("X" + START_TEXT + "bold");

  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

test("bold off inside bold text (Control+b): the typed character is not bold, real Chromium, 0 escapes", async ({ page }) => {
  await page.goto("/playground.html");
  const block = page.locator("#editor").locator("[data-z]").first();
  await block.click();
  await selectWord(page, 0, 6); // "Select"
  await page.locator("#tb-bold").click();
  await expect.poll(() => block.locator("strong").innerText()).toBe("Select");

  // --- a collapsed caret inside "Select", after "Sel" ---
  await page.keyboard.press(home);
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+b");
  await page.keyboard.type("x");
  await expect.poll(() => block.innerText()).toBe("Selxect" + START_TEXT.slice(6));
  await expect.poll(() => block.locator("strong").allInnerTexts()).toEqual(["Sel", "ect"]);
  expect(await page.evaluate(() => window.__probe.escapes())).toBe(0);
});

test("pending bold (keyboard Control+b, dual keydown+formatBold signal): collapsed caret arms the pending mark EXACTLY ONCE -> doc unchanged -> typed run renders <strong>, real Chromium, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const block = host.locator("[data-z]").first();
  const tbBold = page.locator("#tb-bold");

  // --- place a COLLAPSED caret at the end of the block's text ---
  await block.click();
  await page.keyboard.press(end);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.isCollapsed)).toBe(true);

  // --- Control+b: a real browser can fire BOTH a keydown AND a formatBold
  // beforeinput for one physical keypress on a contenteditable (see
  // mount.ts's onKeyDown/onInput, which share a single `tryFormat` gated
  // by an exactly-once `handled` guard). This is the Task-1 double-toggle
  // bug's real-Chromium proof: if that guard regressed, the two signals
  // would toggle the pending mark ON then OFF again, and #tb-bold would
  // come back UNLIT below instead of lit -- a silent no-op, not a crash ---
  await page.keyboard.press("Control+b");
  await expect(tbBold).toHaveAttribute("aria-pressed", "true");
  await expect(tbBold).toHaveClass(/active/);
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().bold)).toBe(true);

  // --- doc UNCHANGED: pending is view state, not a doc edit yet ---
  await expect.poll(() => block.locator("strong").count()).toBe(0);
  await expect.poll(() => block.innerText()).toBe(START_TEXT);

  // --- the typed run picks up the pending mark, same as the click-driven
  // scenario above ---
  await page.keyboard.type("bold");
  await expect.poll(() => block.locator("strong").count()).toBe(1);
  await expect.poll(() => block.locator("strong").innerText()).toBe("bold");
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().bold)).toBe(true);

  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});
