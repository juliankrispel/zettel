import { test, expect, type Page } from "@playwright/test";

// Paste and cut, driven by a REAL system clipboard and a REAL Cmd/Ctrl+V in
// Chromium -- the half of the loop jsdom structurally cannot reach.
// ../src/mount.paste.test.ts proves what the model does GIVEN a beforeinput
// carrying clipboard text; it has to hand-build that event, because jsdom has no
// clipboard, no DataTransfer, and no key-to-inputType translation at all. So the
// two claims this file exists to settle are exactly the ones that test has to
// assume:
//
//   1. A real Cmd/Ctrl+V produces `beforeinput` with inputType
//      "insertFromPaste" and the clipboard text on `dataTransfer` (NOT on
//      `.data`, which is null) -- i.e. mount reads the payload from the field
//      the browser actually fills.
//   2. preventDefault()ing the cut's `beforeinput` (deleteByCut) suppresses only
//      the browser's uncontrolled DOM removal, NOT the clipboard write -- the
//      copy is the `cut` event's own default action and has already completed by
//      then. This is reasoning about event ordering that only a real browser can
//      confirm, so it is confirmed here by reading the clipboard back.
//
// Against the playground page (../demo/playground.ts), whose block 0 is the
// paragraph below and whose `window.__editor` / `window.__materialize` hooks the
// sibling e2e files already use.

declare global {
  interface Window {
    __probe: { escapes(): number; bailed(): number };
    __editor: { undo(): void };
    __materialize(): string;
  }
}

const START_TEXT = "Select me and use the toolbar.";

// Chromium refuses clipboard access without these, and `writeText` additionally
// requires the document to be focused -- hence the click before every write.
const setClipboard = async (page: Page, value: string): Promise<void> => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator("#editor").click();
  await page.evaluate((v) => navigator.clipboard.writeText(v), value);
};

const readClipboard = (page: Page): Promise<string> => page.evaluate(() => navigator.clipboard.readText());

// A deterministic collapsed caret at the absolute end of block 0's text, the
// same way ../e2e/list.e2e.ts gets one -- click the block, then End -- rather
// than depending on click pixel geometry.
const caretAtEndOfBlock0 = async (page: Page): Promise<void> => {
  await page.locator("#editor").locator("[data-z]").first().click();
  await page.keyboard.press("End");
};

test("a real Cmd/Ctrl+V inserts the clipboard text through the MODEL: text lands, 0 escapes, 0 bails", async ({ page }) => {
  await page.goto("/playground.html");
  await setClipboard(page, " PASTED");
  await caretAtEndOfBlock0(page);

  await page.keyboard.press("ControlOrMeta+v");

  const block0 = page.locator("#editor").locator("[data-z]").first();
  await expect(block0).toHaveText(`${START_TEXT} PASTED`);
  // The model, not just the DOM -- if the browser's own uncontrolled paste had
  // done this, the DOM would agree and materialize() would not.
  expect(await page.evaluate(() => window.__materialize())).toContain(`${START_TEXT} PASTED`);
  // 0 escapes is the claim that we intercepted it: nothing was written to the
  // DOM by anyone but our own reconcile. 0 bails is the claim that we did not
  // decline the event -- the exact counter that was 1 before this fix.
  expect(await page.evaluate(() => window.__probe.escapes())).toBe(0);
  expect(await page.evaluate(() => window.__probe.bailed())).toBe(0);
});

test("a real copy and paste round-trip keeps inline formatting", async ({ page }) => {
  await page.goto("/playground.html");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const block0 = page.locator("#editor").locator("[data-z]").first();
  await block0.evaluate((el) => {
    const range = document.createRange();
    range.setStart(el.firstChild!, 0);
    range.setEnd(el.firstChild!, "Select".length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.press("ControlOrMeta+c");
  await page.keyboard.press("End");
  await page.keyboard.type(" ");
  await page.keyboard.press("ControlOrMeta+v");

  await expect(block0).toHaveText(`${START_TEXT} Select`);
  await expect(block0.locator("strong")).toHaveCount(2);
  await expect(block0.locator("strong").nth(1)).toHaveText("Select");
  expect(await page.evaluate(() => window.__probe.escapes())).toBe(0);
});

test("a real copy and paste round-trip keeps block structure", async ({ page }) => {
  await page.goto("/playground.html");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator("#editor ul").first().evaluate((list) => {
    const range = document.createRange();
    range.selectNode(list);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.press("ControlOrMeta+c");
  await caretAtEndOfBlock0(page);
  await page.keyboard.press("ControlOrMeta+v");

  const lists = page.locator("#editor > ul");
  await expect(lists).toHaveCount(2);
  await expect(lists.first().locator("li")).toHaveCount(3);
  await expect(lists.first().locator("li").nth(0)).toHaveText("first item");
  await expect(lists.first().locator("li").nth(1)).toHaveText("second item");
  await expect(lists.first().locator("li").nth(2)).toHaveText("");
  expect(await page.evaluate(() => window.__probe.escapes())).toBe(0);
});

test("a real multi-line paste makes real blocks, and the whole paste is ONE undo", async ({ page }) => {
  await page.goto("/playground.html");
  await setClipboard(page, "\nsecond line\nthird line");
  await caretAtEndOfBlock0(page);

  await page.keyboard.press("ControlOrMeta+v");

  // Two NEW paragraphs after block 0. (The playground's own fixture has exactly
  // one other top-level <p>-rendering block -- see ../demo/playground.ts's note
  // on why the trailing two-author block is a <blockquote> -- so scoping to <p>
  // counts block 0 plus what this paste added, and nothing else.)
  const paras = page.locator("#editor > p");
  await expect(paras).toHaveCount(3);
  await expect(paras.nth(1)).toHaveText("second line");
  await expect(paras.nth(2)).toHaveText("third line");
  expect(await page.evaluate(() => window.__probe.escapes())).toBe(0);

  // One splice, one transaction, one undo unit -- not one per line.
  await page.evaluate(() => window.__editor.undo());
  await expect(page.locator("#editor > p")).toHaveCount(1);
  await expect(page.locator("#editor > p").first()).toHaveText(START_TEXT);
});

test("a real multi-line paste inside a list item makes sibling ITEMS, not paragraphs", async ({ page }) => {
  await page.goto("/playground.html");
  await setClipboard(page, "\nfrom clipboard");
  // The playground's fixture list: "first item" / "second item" / (empty).
  const list = page.locator("#editor ul").first();
  await list.locator("li").first().click();
  await page.keyboard.press("End");

  await page.keyboard.press("ControlOrMeta+v");

  await expect(list.locator("li")).toHaveCount(4);
  await expect(list.locator("li").nth(0)).toHaveText("first item");
  await expect(list.locator("li").nth(1)).toHaveText("from clipboard");
  // No paragraph was wedged into the list by the paste.
  await expect(list.locator("p")).toHaveCount(0);
  expect(await page.evaluate(() => window.__probe.escapes())).toBe(0);
});

test("a real Cmd/Ctrl+X deletes through the model AND still writes the clipboard", async ({ page }) => {
  await page.goto("/playground.html");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await caretAtEndOfBlock0(page);
  // Select the trailing "toolbar." -- 8 characters back from the end, minus the
  // period, so the assertion below names an exact string.
  for (let i = 0; i < 8; i++) await page.keyboard.press("Shift+ArrowLeft");

  await page.keyboard.press("ControlOrMeta+x");

  const block0 = page.locator("#editor").locator("[data-z]").first();
  await expect(block0).toHaveText("Select me and use the ");
  // Stated as an ABSENCE, deliberately: an un-intercepted native cut removes the
  // text from the DOM too, so "the remaining prefix is present" is true either
  // way and proves nothing. That the MODEL no longer holds the cut text is the
  // claim only a controlled delete can satisfy. (Verified by disabling the
  // deleteByCut case and watching this line, not just the counter, go red.)
  expect(await page.evaluate(() => window.__materialize())).not.toContain("toolbar.");
  expect(await page.evaluate(() => window.__probe.escapes())).toBe(0);
  expect(await page.evaluate(() => window.__probe.bailed())).toBe(0);
  // The claim this test exists for: our preventDefault did not eat the copy.
  expect(await readClipboard(page)).toBe("toolbar.");
});

test("what was cut can be pasted back, restoring the text", async ({ page }) => {
  await page.goto("/playground.html");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await caretAtEndOfBlock0(page);
  for (let i = 0; i < 8; i++) await page.keyboard.press("Shift+ArrowLeft");

  await page.keyboard.press("ControlOrMeta+x");
  await page.keyboard.press("ControlOrMeta+v");

  const block0 = page.locator("#editor").locator("[data-z]").first();
  await expect(block0).toHaveText(START_TEXT);
  expect(await page.evaluate(() => window.__materialize())).toContain(START_TEXT);
  // The round trip ends where it started, so no text assertion above can tell a
  // controlled cut+paste from an uncontrolled one -- both leave START_TEXT. The
  // discriminating signal here is the counter: an uncontrolled round trip writes
  // to the DOM behind the model's back, and the observer counts every one of
  // those. This assertion is the test.
  expect(await page.evaluate(() => window.__probe.escapes())).toBe(0);
});
