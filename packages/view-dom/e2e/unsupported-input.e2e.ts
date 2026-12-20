import { test, expect } from "@playwright/test";
import { end } from "./harness.js";

// Measured 2026-12-20: Playwright's WebKit reports Shift+Enter as insertParagraph, so the editor
// splits the line as it does for Enter; what Safari itself reports is not known here.
const SHIFT_ENTER = "Playwright's WebKit reports Shift+Enter as insertParagraph, not insertLineBreak";

// The refusal, driven by REAL gestures in real Chromium -- a genuine HTML5 drag
// and a genuine Shift+Enter, not a synthesized InputEvent.
//
// ../src/mount.unsupported-input.test.ts proves the handler cancels and reports;
// it cannot prove that a real drop is DELIVERED as `insertFromDrop` in the first
// place, nor what the browser does when we decline one. That is the whole
// question here, and the numbers below are the ones that were measured on the
// unfixed code: a drop produced escapes=14 with the text in the DOM and absent
// from the model, and Shift+Enter produced escapes=2 with a stray "\n\n".

// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
    __probe: { escapes(): number; bailed(): number };
    __materialize(): string;
  }
}

const START_TEXT = "Select me and use the toolbar.";

test("a real drag-drop into the editor is refused: DOM and model both untouched, 0 escapes", async ({ page }) => {
  await page.goto("/playground.html");

  // A real draggable source outside the editor, carrying real text/plain.
  await page.evaluate(() => {
    const src = document.createElement("div");
    src.id = "dragsrc";
    src.draggable = true;
    src.textContent = "DROPPED";
    document.body.insertBefore(src, document.body.firstChild);
    src.addEventListener("dragstart", (e) => (e as DragEvent).dataTransfer!.setData("text/plain", "DROPPED"));
  });

  await page.locator("#dragsrc").dragTo(page.locator("#editor [data-z]").first());

  const state = await page.evaluate(() => ({
    escapes: window.__probe.escapes(),
    domHasDropped: document.querySelector("#editor")!.textContent!.includes("DROPPED"),
    modelHasDropped: window.__materialize().includes("DROPPED"),
  }));

  // Refused outright -- not "landed in the DOM and cleaned up later".
  expect(state.domHasDropped).toBe(false);
  expect(state.modelHasDropped).toBe(false);
  // The number that was 14. Zero unauthored mutations means the DOM never
  // diverged from the model for even one frame.
  expect(state.escapes).toBe(0);
  // The block is exactly as it was.
  await expect(page.locator("#editor [data-z]").first()).toHaveText(START_TEXT);
});

test("a real Shift+Enter is refused rather than leaving a phantom line break", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", SHIFT_ENTER);
  await page.goto("/playground.html");
  await page.locator("#editor").locator("[data-z]").first().click();
  await page.keyboard.press(end);

  await page.keyboard.press("Shift+Enter");

  const block0 = page.locator("#editor [data-z]").first();
  // The text is unchanged -- and, crucially, so is the MARKUP: the unfixed code
  // left a literal "\n\n" inside the block that no model op had authored.
  await expect(block0).toHaveText(START_TEXT);
  expect(await page.evaluate(() => document.querySelector("#editor [data-z]")!.innerHTML)).not.toContain("\n");
  expect(await page.evaluate(() => window.__probe.escapes())).toBe(0);
  // Declined-and-cancelled is still counted as a decline -- the counters keep
  // their separate meanings (bailed = we did not handle it; escapes = the DOM
  // changed without us).
  expect(await page.evaluate(() => window.__probe.bailed())).toBeGreaterThan(0);
});

test("refusing does not break ordinary editing in the same session", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", SHIFT_ENTER);
  await page.goto("/playground.html");
  await page.locator("#editor").locator("[data-z]").first().click();
  await page.keyboard.press(end);

  await page.keyboard.press("Shift+Enter"); // refused
  await page.keyboard.type(" still typing"); // must still work

  await expect(page.locator("#editor [data-z]").first()).toHaveText(`${START_TEXT} still typing`);
  expect(await page.evaluate(() => window.__materialize())).toContain(`${START_TEXT} still typing`);
  expect(await page.evaluate(() => window.__probe.escapes())).toBe(0);
});
