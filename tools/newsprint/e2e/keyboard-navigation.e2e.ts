import { expect, test } from "@playwright/test";
import { startSession, txnNames, waitUntilReady } from "./harness.ts";

// This is deliberately one continuous, pointer-free journey. Unit tests can prove event routing,
// but only Chromium can prove native focus traversal around a contenteditable whose plain Tab is
// reserved for list depth.
test("the record, selection tools, comments, pane resize, and reply flow are keyboard-only", async ({ page }) => {
  const s = await startSession({ prefix: "newsprint-keyboard-e2e-", seat: "agent" });
  try {
    await page.goto(s.url);
    await waitUntilReady(page);

    // F6 enters the masthead, then the document. No click is needed to begin writing.
    await page.keyboard.press("F6");
    // The way out of this document is the masthead’s first stop, because F6 cycles by DOM order
    // and the shelf link opens the header. A navigation control that a keyboard cannot reach is
    // not a navigation control, so this stop is pinned rather than skipped over.
    await expect(page.locator("#shelf-link")).toBeFocused();
    await page.keyboard.press("Tab");
    // F6's CONTROL, second in the tab order and invisible until it is reached. The keyboard-help
    // popover that used to sit further along this cycle is gone; what replaced it is the rule
    // that a shortcut is named where its action lives, and F6's action -- moving between regions
    // -- had no control at all until this one. Reaching it by Tab from the top of the page is the
    // point of it, so this stop is pinned by name rather than skipped over.
    const skip = page.locator("#region-skip");
    await expect(skip).toBeFocused();
    await expect(skip).toHaveAttribute("aria-keyshortcuts", "F6 Shift+F6");
    // ...and it DOES what the key does, not merely says so.
    await page.keyboard.press("Enter");
    await expect(page.locator("#editor")).toBeFocused();
    // Back to the masthead by the key, which lands on the region's first focusable -- the way
    // out -- and then forward by Tab through the skip control to the record's own name.
    await page.keyboard.press("Shift+F6");
    await expect(page.locator("#shelf-link")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(skip).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator(".record-path")).toBeFocused();
    await page.keyboard.press("F6");
    await expect(page.locator("#editor")).toBeFocused();
    await page.keyboard.type("keyboard only text");

    // A keyboard selection summons the same floating tools as a drag; Alt+F10 enters them and
    // Shift+F6 returns to the owning editor without surrendering the range.
    await page.keyboard.press("ControlOrMeta+a");
    await expect(page.locator(".floating-toolbar.is-open")).toBeVisible();
    await page.keyboard.press("Alt+F10");
    await expect(page.getByRole("button", { name: "Paragraph" })).toBeFocused();
    await page.keyboard.press("Shift+F6");
    await expect(page.locator("#editor")).toBeFocused();

    // The comment chord consumes that selection, files the thread, and opens the pane.
    const beforeComment = txnNames(s.rec);
    await page.keyboard.press("ControlOrMeta+Shift+m");
    await expect(page.locator("#pane")).toHaveClass(/is-open/);
    await expect(page.locator(".floating-toolbar.is-open")).toHaveCount(0);
    await expect.poll(() => txnNames(s.rec).length).toBeGreaterThan(beforeComment.length);

    // ...and it hands the caret to the fresh reply editor, one frame later (main.ts's
    // `commentOnSelection`; b487122, "focus new-comment replies", gated in composer-toolbar.e2e.ts
    // by "a new comment pins and focuses an unobstructed reply editor at the bottom"). Assert that
    // landing rather than assuming it: it is the fact that decides which direction the walk below
    // has to travel, and this gate silently assumed the pre-b487122 answer (focus left in the
    // document) until the day that changed.
    await expect(page.locator(".composer-input")).toBeFocused();

    // ONE STOP FEWER IN THE CYCLE, and that is the assertion rather than an aside. The regions ran
    // masthead → document → rail → pane → separator; the rail was a REGION because it was a column
    // of its own, and the thread index lives inside the pane now (keyboard-navigation.ts's
    // `keyboardRegions`, which says so where the stop used to be added). So ONE step back from the
    // pane is the DOCUMENT — and a re-added index region, or a Comments root that grew a keyboard
    // door of its own, reddens here rather than being discovered by a reader who pressed F6 twice.
    await page.keyboard.press("Shift+F6");
    await expect(page.locator("#editor")).toBeFocused();
    // ...and forward through the document's visible insertion affordance, then into the pane.
    // The Table pill lives outside contenteditable so reconcile cannot treat it as prose, but it
    // is still a real keyboard stop whenever the caret makes it visible.
    await page.keyboard.press("F6");
    await expect(page.getByRole("button", { name: "Insert 3 by 3 table after this block" })).toBeFocused();
    // The pane's local Tab order exposes its header actions, keyboard separator, and composer;
    // entering the composer reveals its Reply shortcut.
    // THE HEADER IS ONE HEADER NOW, so the pane's local Tab order starts with the way BACK out of
    // the frame, then the thread's own controls, then the one close. It used to begin at "Go to
    // quoted text" because the thread drew a header of its own with its own close; both of those
    // moved into the stack's single `[back] Title [actions] [close]`.
    await page.keyboard.press("F6");
    await expect(page.getByRole("button", { name: "Back to Threads" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Go to quoted text" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Resolve thread" })).toBeFocused();
    await page.keyboard.press("Tab");
    // ONE close, and it closes the PANE. A "Close thread" beside it was the two-closes confusion.
    await expect(page.getByRole("button", { name: "Close the pane" })).toBeFocused();
    await page.keyboard.press("F6");
    const separator = page.getByRole("separator", { name: "Resize thread pane" });
    await expect(separator).toBeFocused();
    const widthBefore = Number(await separator.getAttribute("aria-valuenow"));
    await page.keyboard.press("ArrowLeft");
    await expect.poll(async () => Number(await separator.getAttribute("aria-valuenow"))).toBeGreaterThan(widthBefore);

    await page.keyboard.press("Shift+Tab");
    await expect(page.locator(".composer-input")).toBeFocused();
    await expect(page.getByRole("button", { name: "Reply" })).toBeVisible();
    await page.keyboard.type("reply without a pointer");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.locator(".pane-replies")).toContainText("reply without a pointer");

    // Escape dismisses the pane — whatever root is showing and however deep — and restores the
    // document. There is one closer now (pane-shell.ts's `onClose` → the stack's `close`), where
    // there used to be one per occupant; and the caret comes back to the record rather than to an
    // index entry, because the index is inside the surface that just shut (main.ts's
    // `restoreFocus`).
    await page.keyboard.press("Escape");
    await expect(page.locator("#pane")).not.toHaveClass(/is-open/);
    await expect(page.locator("#editor")).toBeFocused();

    // Embedded document controls join the same cycle. Turn the paragraph into a task using only
    // the selection toolbar. The command returns focus to the document, then F6 enters the new
    // checkbox and Space toggles it.
    await page.keyboard.press("ControlOrMeta+a");
    await expect(page.locator(".floating-toolbar.is-open")).toBeVisible();
    await page.keyboard.press("Alt+F10");
    for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Todo list" })).toBeFocused();
    await page.keyboard.press("Enter");
    const task = page.locator("#editor input[data-z-task-checkbox='true']").first();
    await expect(task).toBeVisible();
    await expect(page.locator("#editor")).toBeFocused();
    await page.keyboard.press("F6");
    await expect(task).toBeFocused();
    await page.keyboard.press("Space");
    await expect(task).toBeChecked();
  } finally {
    await s.stop();
  }
});
