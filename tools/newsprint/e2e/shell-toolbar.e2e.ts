import { expect, test } from "@playwright/test";
import { startSession, txnNames } from "./harness.ts";

const selectText = async (page: import("@playwright/test").Page, words: string): Promise<void> => {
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

test("the shell toolbar follows a selection and leaves no resting chrome", async ({ page }) => {
  const session = await startSession({ prefix: "shell-toolbar-e2e-", seat: "agent" });
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => page.locator("#editor").evaluate((element) => element instanceof HTMLElement && element.isContentEditable)).toBe(true);

    const words = "toolbar target";
    await page.locator("#editor").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type(`This line puts the selected words near the centre: ${words}`);
    await selectText(page, words);

    const toolbar = page.locator(".floating-toolbar.is-open");
    await expect(toolbar).toBeVisible();
    await expect(toolbar.getByRole("button", { name: "Comment on selection" })).toBeVisible();
    const placement = await toolbar.evaluate((element) => {
      const selection = getSelection()!.getRangeAt(0).getBoundingClientRect();
      const box = element.getBoundingClientRect();
      return {
        centerDelta: Math.abs(box.left + box.width / 2 - (selection.left + selection.width / 2)),
        separated: box.bottom <= selection.top || box.top >= selection.bottom,
        inside: box.left >= 8 && box.right <= innerWidth - 8,
      };
    });
    expect(placement.centerDelta).toBeLessThan(2);
    expect(placement.separated).toBe(true);
    expect(placement.inside).toBe(true);

    await toolbar.getByRole("button", { name: "Bold" }).click();
    await expect(page.locator("#editor strong")).toContainText(words);

    await selectText(page, words);
    await page.locator('.floating-toolbar.is-open summary[aria-label="More formatting"]').click();
    const codeButton = page.locator(".floating-toolbar.is-open").getByRole("button", { name: "Inline code" });
    await expect(codeButton).toHaveAttribute("aria-pressed", "false");
    await codeButton.click();
    await expect(page.locator("#editor code")).toContainText(words);
    await page.locator('.floating-toolbar.is-open summary[aria-label="More formatting"]').click();
    await expect(page.locator(".floating-toolbar.is-open").getByRole("button", { name: "Inline code" }))
      .toHaveAttribute("aria-pressed", "true");

    await selectText(page, words);
    await page.locator(".floating-toolbar.is-open").getByRole("button", { name: "Edit link" }).click();
    await page.getByRole("textbox", { name: "Link URL" }).fill("https://example.test/");
    await page.getByRole("button", { name: "Apply link" }).click();
    await expect(page.locator('#editor a[href="https://example.test/"]')).toContainText(words);

    await selectText(page, words);
    await page.locator(".floating-toolbar.is-open").getByRole("button", { name: "Edit link" }).click();
    await page.getByRole("button", { name: "Remove link" }).click();
    await expect(page.locator('#editor a[href="https://example.test/"]')).toHaveCount(0);

    await selectText(page, words);
    await page.keyboard.press("Alt+F10");
    await expect(page.locator(".floating-toolbar.is-open summary").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator(".floating-toolbar.is-open")).toHaveCount(0);

    await page.setViewportSize({ width: 360, height: 700 });
    await selectText(page, words);
    const narrow = await page.locator(".floating-toolbar.is-open").evaluate((element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        left: box.left,
        right: box.right,
        width: box.width,
        transition: style.transitionDuration,
        transform: style.transform,
      };
    });
    expect(narrow.left).toBeGreaterThanOrEqual(8);
    expect(narrow.right).toBeLessThanOrEqual(352);
    expect(narrow.width).toBeLessThanOrEqual(344);
    expect(Number.parseFloat(narrow.transition)).toBeLessThanOrEqual(0.001);
    expect(narrow.transform).toBe("none");

    await page.locator("#editor").evaluate((host) => {
      const selection = getSelection()!;
      selection.removeAllRanges();
      const range = document.createRange();
      range.setStart(host, 0);
      range.collapse(true);
      selection.addRange(range);
      host.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await expect(page.locator(".floating-toolbar")).toBeHidden();
    await expect(page.locator(".floating-toolbar")).toHaveCSS("pointer-events", "none");

    await selectText(page, words);
    await page.locator('.floating-toolbar.is-open summary[aria-label="More formatting"]').click();
    await page.locator(".floating-toolbar.is-open").getByRole("button", { name: "Collapse selection" }).click();
    const disclosure = page.locator("#editor details");
    const toggle = disclosure.getByRole("button", { name: "Expand details" });
    const toggleBox = await toggle.boundingBox();
    expect(toggleBox).not.toBeNull();
    await page.mouse.click(toggleBox!.x - 5, toggleBox!.y + toggleBox!.height / 2);
    await expect(disclosure).toHaveJSProperty("open", true);

    const summary = disclosure.locator(":scope > summary");
    await summary.evaluate((element) => (element as HTMLElement).focus());
    await expect(summary).toHaveCSS("outline-style", "none");

    const beforeComment = txnNames(session.rec).length;
    await selectText(page, words);
    await page.locator(".floating-toolbar.is-open").getByRole("button", { name: "Comment on selection" }).click();
    await expect(page.locator("#margin .margin-card")).toBeVisible();
    await expect(page.locator("#margin .margin-reply-input")).toBeFocused();
    await expect.poll(() => txnNames(session.rec).length).toBeGreaterThan(beforeComment);
  } finally {
    await session.stop();
  }
});

test("the shell toolbar keeps Comment absent when no margin is mounted", async ({ page }) => {
  const session = await startSession({ prefix: "shell-toolbar-no-margin-e2e-", seat: "agent" });
  try {
    await page.addInitScript(() => {
      const removeMargin = (): void => { document.getElementById("margin")?.remove(); };
      new MutationObserver(removeMargin).observe(document, { childList: true, subtree: true });
    });
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => page.locator("#editor").evaluate((element) => element instanceof HTMLElement && element.isContentEditable)).toBe(true);
    await page.locator("#editor").click();
    await page.keyboard.type("no margin target");
    await selectText(page, "margin target");
    await expect(page.locator(".floating-toolbar.is-open").getByRole("button", { name: "Comment on selection" })).toHaveCount(0);
  } finally {
    await session.stop();
  }
});
