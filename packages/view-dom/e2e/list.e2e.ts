import { test, expect, type Page, type Locator } from "@playwright/test";

// M3.1c Task 3: the playground's List toolbar button (../demo/playground.ts's
// #tb-list, wired to handle.toggleList()) driven end to end in a REAL
// Chromium, against Tasks 1-2's list-editing core (toggleList/Enter-continue/
// empty-Enter-exit -- see ../src/mount.list.test.ts for the jsdom-level
// proof). jsdom cannot fire a genuine native `beforeinput`/Enter split, nor a
// real click's hit-testing, nor a real `selectionchange` -- this file is the
// first place the WHOLE toolbar-driven loop (click List -> real DOM renders
// <ul><li> -> real typing/Enter grows and exits it -> the button's own
// active-state reflects it back) gets proven against an actual browser.
//
// The playground's starter doc (see ../demo/playground.ts):
//   block 0: paragraph "Select me and use the toolbar." (unchanged -- so
//   ../e2e/toolbar.e2e.ts's own scenarios, which select block 0, stay green)
//   <ul> first item / second item / (empty) -- an UNRELATED fixture list
//   appended by ../e2e/nested.e2e.ts's Task, always AFTER block 0. Every
//   scenario below operates on block 0 only; assertions are scoped to the
//   FIRST <ul>/<li> under #editor (or, once toggled back off, to the absence
//   of one) so they can never accidentally match the fixture list.

declare global {
  interface Window {
    __editor: {
      escapes(): number;
      bailed(): number;
      toggleList(): void;
      activeMarks(): { bold?: boolean; italic?: boolean; link?: string; blockType?: string };
    };
    __materialize(): string;
  }
}

const START_TEXT = "Select me and use the toolbar.";

// Each test starts fresh (page.goto) and clicks block 0 (the paragraph),
// then End, to land a deterministic collapsed caret at the ABSOLUTE end of
// its text -- the same technique ../e2e/toolbar.e2e.ts/nested.e2e.ts use for
// deterministic caret placement without depending on click pixel geometry.
const clickBlock0End = async (page: Page, host: Locator): Promise<void> => {
  const block0 = host.locator("[data-z]").first(); // pre-toggle, block 0 is still a <p>
  await block0.click();
  await page.keyboard.press("End");
};

test("List: click #tb-list on a paragraph turns it into a bullet list -- <ul><li> renders, #tb-list is active, activeMarks().blockType agrees, caret stays in the item, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const tbList = page.locator("#tb-list");

  await expect(tbList).toHaveAttribute("aria-pressed", "false");
  await clickBlock0End(page, host);

  await tbList.click();

  // --- DOM: block 0 now renders as the ONLY <li> in the FIRST <ul> under
  // #editor (the fixture list is a second, later <ul> -- see file header) ---
  const list0 = host.locator("ul").first();
  await expect.poll(() => list0.locator("li").count()).toBe(1);
  await expect.poll(() => list0.locator("li").first().innerText()).toBe(START_TEXT);

  // --- toolbar + programmatic API agree ---
  await expect(tbList).toHaveAttribute("aria-pressed", "true");
  await expect(tbList).toHaveClass(/active/);
  await expect.poll(() => page.evaluate(() => window.__editor.activeMarks().blockType)).toBe("list-item");

  // --- the caret is still INSIDE the item (not lost/collapsed to the host) ---
  const caretInItem = await page.evaluate(() => {
    const sel = window.getSelection();
    const li = document.querySelector("#editor ul li");
    return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode);
  });
  expect(caretInItem).toBe(true);

  // --- model agrees with the DOM ---
  await expect.poll(() => page.evaluate(() => window.__materialize())).toContain(START_TEXT);

  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

test("List: typing after toggle lands in the <li>; Enter at the item's end grows the list with a new (empty) sibling <li>, and typing there lands in THAT item, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const tbList = page.locator("#tb-list");
  const list0 = host.locator("ul").first();

  await clickBlock0End(page, host);
  await tbList.click(); // -> single-item list, caret at the item's own end
  await expect.poll(() => list0.locator("li").count()).toBe(1);

  // --- typed char lands in the (only) item, appended at its end ---
  await page.keyboard.type("X");
  await expect.poll(() => list0.locator("li").first().innerText()).toBe(START_TEXT + "X");

  // --- Enter at the item's end: a SECOND, EMPTY <li> appears (continue,
  // not exit -- the FIRST item still has content) ---
  await page.keyboard.press("Enter");
  await expect.poll(() => list0.locator("li").count()).toBe(2);
  await expect.poll(() => list0.locator("li").nth(0).innerText()).toBe(START_TEXT + "X"); // unaffected
  // textContent (not innerText) for the empty check: the item's only child is
  // a caret-filler <br>, and innerText's line-break normalization around a
  // bare <br> is not worth relying on for an empty-string assertion.
  await expect.poll(() => list0.locator("li").nth(1).textContent()).toBe("");

  // --- toolbar still reflects list-item at the new (empty) item's caret ---
  await expect(tbList).toHaveAttribute("aria-pressed", "true");

  // --- typing now lands in the SECOND item ---
  await page.keyboard.type("Y");
  await expect.poll(() => list0.locator("li").nth(1).innerText()).toBe("Y");
  await expect.poll(() => list0.locator("li").nth(0).innerText()).toBe(START_TEXT + "X"); // sibling untouched

  await expect.poll(() => page.evaluate(() => window.__materialize())).toContain("Y");

  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

test("List: Enter in an EMPTY list item EXITS the list to a root paragraph -- one fewer <li>, #tb-list goes inactive, blockType no longer list-item, preceding items untouched, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const tbList = page.locator("#tb-list");
  const list0 = host.locator("ul").first();

  await clickBlock0End(page, host);
  await tbList.click(); // item 1: START_TEXT
  await page.keyboard.type("X"); // item 1: START_TEXT + "X"
  await page.keyboard.press("Enter"); // item 2: "" (empty), caret there
  await page.keyboard.type("Y"); // item 2: "Y"
  await page.keyboard.press("Enter"); // item 3: "" (empty), caret there
  await expect.poll(() => list0.locator("li").count()).toBe(3);
  await expect.poll(() => list0.locator("li").nth(2).textContent()).toBe("");

  // --- Enter again, NOW with the caret in an EMPTY item (item 3): it EXITS
  // the list to a root paragraph instead of growing another sibling ---
  await page.keyboard.press("Enter");

  // --- one fewer <li>: only items 1 and 2 remain, both untouched ---
  await expect.poll(() => list0.locator("li").count()).toBe(2);
  await expect.poll(() => list0.locator("li").nth(0).innerText()).toBe(START_TEXT + "X");
  await expect.poll(() => list0.locator("li").nth(1).innerText()).toBe("Y");

  // --- the exited item is now a plain, empty <p> (the only <p> under
  // #editor -- the fixture list has no paragraphs of its own) ---
  const exitedP = host.locator("p");
  await expect.poll(() => exitedP.count()).toBe(1);
  await expect.poll(() => exitedP.textContent()).toBe("");

  // --- #tb-list reflects the exit: inactive, blockType no longer list-item ---
  await expect(tbList).toHaveAttribute("aria-pressed", "false");
  await expect(tbList).not.toHaveClass(/active/);
  await expect.poll(() => page.evaluate(() => window.__editor.activeMarks().blockType)).toBeUndefined();

  // --- caret lands inside the new, empty paragraph ---
  const caretInP = await page.evaluate(() => {
    const sel = window.getSelection();
    const p = document.querySelector("#editor p");
    return !!sel && sel.isCollapsed && !!p && p.contains(sel.anchorNode);
  });
  expect(caretInP).toBe(true);

  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

test("List: toggling a single-item list off (#tb-list again) returns it to a plain paragraph -- no <li>, no stray empty <ul> left behind, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const tbList = page.locator("#tb-list");

  // --- baseline: only the UNRELATED fixture list exists ---
  await expect.poll(() => host.locator("ul").count()).toBe(1);

  await clickBlock0End(page, host);
  await tbList.click(); // toggle ON: a new single-item list
  await expect.poll(() => host.locator("ul").count()).toBe(2);
  const list0 = host.locator("ul").first();
  await expect.poll(() => list0.locator("li").count()).toBe(1);

  // --- click the (now only) list-item, then #tb-list again: toggle OFF ---
  await list0.locator("li").first().click();
  await tbList.click();

  // --- back to exactly ONE <ul> (the fixture) -- the now-childless list
  // marker this toggle-off created was spliced out in the same transaction,
  // not left behind as a stray empty <ul> ---
  await expect.poll(() => host.locator("ul").count()).toBe(1);
  await expect.poll(() => host.locator("ul li").count()).toBe(3); // only the fixture's 3 items remain

  // --- block 0 is a plain paragraph again, with its original text ---
  const block0 = host.locator("[data-z]").first();
  await expect(block0).toHaveText(START_TEXT);

  // --- toolbar reflects it ---
  await expect(tbList).toHaveAttribute("aria-pressed", "false");
  await expect(tbList).not.toHaveClass(/active/);
  await expect.poll(() => page.evaluate(() => window.__editor.activeMarks().blockType)).toBeUndefined();

  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

// Post-review coverage gap: every scenario above flips #tb-list via a DOC
// MUTATION (toggleList()/Enter-exit), which routes through handle.subscribe.
// #tb-bold already has a dedicated proof (../e2e/toolbar.e2e.ts, "moving the
// caret out of the bold run flips #tb-bold back to inactive") that its
// active-state ALSO refreshes on a pure caret move -- no doc mutation, just
// `document`'s own `selectionchange` firing refresh() (see
// ../demo/playground.ts's `document.addEventListener("selectionchange",
// refresh)`). #tb-list had no equivalent: nothing here proved blockType's
// active-state reacts to selectionchange alone. This test closes that gap
// using the playground's PRE-EXISTING fixture list (../demo/playground.ts's
// three-item <ul>, appended by ../e2e/nested.e2e.ts's Task after block 0) --
// so no toggleList()/typing/Enter is needed at all, only two caret moves.
test("List: #tb-list's active-state reacts to a PURE caret move (selectionchange only, no doc mutation) -- moving into the fixture list's item lights it, moving back to the paragraph clears it, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const tbList = page.locator("#tb-list");
  const block0 = host.locator("[data-z]").first(); // the paragraph, "Select me and use the toolbar."
  const fixtureItem = host.locator("ul li").first(); // the fixture list's "first item" (see playground.ts)

  // --- caret in the PARAGRAPH: #tb-list starts (and stays) inactive ---
  await block0.click();
  await page.keyboard.press("End");
  await expect(tbList).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => page.evaluate(() => window.__editor.activeMarks().blockType)).toBeUndefined();

  // --- a REAL click into the fixture list's first item: native hit-testing
  // places a genuine collapsed caret inside that <li>'s text node (the same
  // technique ../e2e/nested.e2e.ts's first scenario uses) -- this fires
  // ONLY `selectionchange`, no beforeinput/doc mutation ---
  await fixtureItem.click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const sel = window.getSelection();
        const li = document.querySelector("#editor ul li");
        return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode);
      }),
    )
    .toBe(true);

  // --- #tb-list lights up from THAT caret move alone (async: the toolbar's
  // selectionchange listener runs refresh() off the native event, so poll) ---
  await expect.poll(() => tbList.getAttribute("aria-pressed")).toBe("true");
  await expect.poll(() => tbList.evaluate((el) => el.classList.contains("active"))).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__editor.activeMarks().blockType)).toBe("list-item");

  // --- move the caret back OUT to the paragraph -- another pure caret move,
  // still no typing/toggleList() in between -- #tb-list goes inactive again ---
  await block0.click();
  await page.keyboard.press("End");
  await expect.poll(() => tbList.getAttribute("aria-pressed")).toBe("false");
  await expect.poll(() => tbList.evaluate((el) => el.classList.contains("active"))).toBe(false);
  await expect.poll(() => page.evaluate(() => window.__editor.activeMarks().blockType)).toBeUndefined();

  // --- selection-only: no edit ever happened ---
  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});
