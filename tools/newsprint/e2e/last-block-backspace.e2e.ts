import { expect, test, type Page } from "@playwright/test";
import { startSession } from "./harness.ts";

// THE LAST ELEMENT ON THE PAGE. Reported by the owner 2026-09-13, in his words: "the issue where
// we backspace the last element on the page and get into a weird broken state where formatting
// no longer works is back."
//
// WHAT THE ENGINE ACTUALLY DOES, measured before this file was written (both engines, bare
// contenteditable, Backspace at the start of the lone remaining element):
//
//            lone empty p   lone empty h2   lone empty blockquote   lone empty pre   lone li
//   chromium  beforeinput    beforeinput     beforeinput             beforeinput      beforeinput
//   webkit    NONE           NONE            NONE                    NONE             beforeinput
//
// WebKit withholds `beforeinput` exactly when the delete would empty the editable host, and
// removes the element anyway. The model keeps its marker, the DOM keeps nothing, and every later
// keystroke lands in DOM the offset map does not describe — which is why FORMATTING is what the
// owner noticed stop working, not typing. Chromium reports the same gesture faithfully, so a
// Chromium-only suite cannot see this: these tests carry their own WebKit project.
//
// 0.137.3 closed one cell of that table — `bi.off === 0 && bi.type === "paragraph"` in
// packages/view-dom/src/mount.ts. The other cells are what these gates cover, and a Colophon
// record's first block is its H1 headline, so the heading cell is the one a reader meets.
//
// Every assertion reads what the MODEL owns (elements carrying `data-z`), never `textContent` —
// the defect's signature is that the screen looks right while the model is empty.

/** Blocks the MODEL owns: rendered elements carrying the model's own key. */
const ownedBlocks = (page: Page): Promise<number> => page.locator("#editor > [data-z]").count();

const selectText = async (page: Page, words: string): Promise<void> => {
  await page.locator("#editor").evaluate((host, selected) => {
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let node: Text | null;
    while ((node = walker.nextNode() as Text | null) !== null) {
      const from = node.data.indexOf(selected);
      if (from < 0) continue;
      const range = document.createRange();
      range.setStart(node, from);
      range.setEnd(node, from + selected.length);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      (host as HTMLElement).focus();
      host.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
      return;
    }
    throw new Error(`could not select ${JSON.stringify(selected)}`);
  }, words);
};

const openAt = async (page: Page, url: string): Promise<void> => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(url);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect
    .poll(() => page.locator("#editor").evaluate((el) => el instanceof HTMLElement && el.isContentEditable), { timeout: 15_000 })
    .toBe(true);
};

/** Type, then format, then assert the mark reached the model's own projection. */
const formattingStillWorks = async (page: Page, phrase: string): Promise<void> => {
  await page.keyboard.type(`text where ${phrase} gets bold`);
  await selectText(page, phrase);
  const toolbar = page.locator(".floating-toolbar.is-open");
  await expect(toolbar, "the selection toolbar never opened").toBeVisible({ timeout: 5_000 });
  await toolbar.getByRole("button", { name: "Bold" }).click();
  await expect(page.locator("#editor strong")).toContainText(phrase);
};

/** Empty the whole document with the keyboard, then press Backspace once more. */
const backspaceToNothing = async (page: Page): Promise<void> => {
  await page.locator("#editor").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 200; i += 1) await page.keyboard.press("Backspace");
};

// The last element is a PARAGRAPH — the cell 0.137.3 closed, kept as the regression's anchor.
test("a paragraph as the last element survives Backspace, and formatting still works", async ({ page }) => {
  const session = await startSession({ prefix: "lbb-para-e2e-", seat: "agent" });
  try {
    await openAt(page, `${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await page.locator("#editor").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("a paragraph that will be removed");

    await backspaceToNothing(page);

    expect(await ownedBlocks(page), "the page holds no block the model owns").toBeGreaterThanOrEqual(1);
    await formattingStillWorks(page, "phrase after paragraph");
  } finally {
    await session.stop();
  }
});

// The last element is a HEADING — a Colophon record's first block is its H1 headline, so this is
// the shape a reader actually backspaces down to.
test("a heading as the last element survives Backspace, and formatting still works", async ({ page }) => {
  const session = await startSession({ prefix: "lbb-head-e2e-", seat: "agent" });
  try {
    await openAt(page, `${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await page.locator("#editor").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("## a heading that will be removed");

    await backspaceToNothing(page);

    expect(await ownedBlocks(page), "the page holds no block the model owns").toBeGreaterThanOrEqual(1);
    await formattingStillWorks(page, "phrase after heading");
  } finally {
    await session.stop();
  }
});

// The last element is a QUOTE — the third cell of the table above.
test("a quote as the last element survives Backspace, and formatting still works", async ({ page }) => {
  const session = await startSession({ prefix: "lbb-quote-e2e-", seat: "agent" });
  try {
    await openAt(page, `${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await page.locator("#editor").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("> a quote that will be removed");

    await backspaceToNothing(page);

    expect(await ownedBlocks(page), "the page holds no block the model owns").toBeGreaterThanOrEqual(1);
    await formattingStillWorks(page, "phrase after quote");
  } finally {
    await session.stop();
  }
});
