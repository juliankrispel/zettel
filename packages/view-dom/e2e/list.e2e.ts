import { test, expect, type Page, type Locator } from "@playwright/test";

// M3.1c Task 3: the playground's List toolbar button (../demo/playground.ts's
// #tb-list, wired to handle.run(toggleList)) driven end to end in a REAL
// Chromium, against Tasks 1-2's list-editing core (toggleList/Enter-continue/
// empty-Enter-exit -- see ../../kit/src/mount.list.test.ts for the jsdom-level
// proof). jsdom cannot fire a genuine native `beforeinput`/Enter split, nor a
// real click's hit-testing, nor a real `selectionchange` -- this file is the
// first place the WHOLE toolbar-driven loop (click List -> real DOM renders
// <ul><li> -> real typing/Enter grows and exits it -> the button's own
// active-state reflects it back) gets proven against an actual browser.
//
// The playground's starter doc (see ../demo/playground.ts):
//   block 0: paragraph "Select me and use the toolbar." (unchanged -- so
//   ../e2e/toolbar.e2e.ts's own scenarios, which select block 0, stay green)
//   <ul> first item / second item / (empty) -- a fixture list immediately
//   AFTER block 0. Turning block 0 into the same list family now coalesces it
//   with that fixture list, so the browser scenarios also pin that there is
//   one container rather than two adjacent <ul>s.

declare global {
  interface Window {
    __editor: {
      escapes(): number;
      bailed(): number;
      undo(): void;
      toolbar(): { bold: boolean; italic: boolean; link: string | undefined; blockType: string | undefined };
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

test("List: click #tb-list on a paragraph turns it into a bullet list -- <ul><li> renders, #tb-list is active, the state's block type agrees, caret stays in the item, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const tbList = page.locator("#tb-list");

  await expect(tbList).toHaveAttribute("aria-pressed", "false");
  await clickBlock0End(page, host);

  await tbList.click();

  // --- DOM: block 0 joins the immediately following fixture list. ---
  const list0 = host.locator("ul").first();
  await expect.poll(() => host.locator("ul").count()).toBe(1);
  await expect.poll(() => list0.locator("li").count()).toBe(4);
  await expect.poll(() => list0.locator("li").first().innerText()).toBe(START_TEXT);

  // --- toolbar + programmatic API agree ---
  await expect(tbList).toHaveAttribute("aria-pressed", "true");
  await expect(tbList).toHaveClass(/active/);
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().blockType)).toBe("list-item");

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
  await tbList.click(); // -> first item of the coalesced list, caret at its own end
  await expect.poll(() => list0.locator("li").count()).toBe(4);

  // --- typed char lands in the (only) item, appended at its end ---
  await page.keyboard.type("X");
  await expect.poll(() => list0.locator("li").first().innerText()).toBe(START_TEXT + "X");

  // --- Enter at the item's end: a new SECOND, EMPTY <li> appears (continue,
  // not exit -- the FIRST item still has content) ---
  await page.keyboard.press("Enter");
  await expect.poll(() => list0.locator("li").count()).toBe(5);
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
  await expect.poll(() => list0.locator("li").count()).toBe(6);
  await expect.poll(() => list0.locator("li").nth(2).textContent()).toBe("");

  // --- Enter again, NOW with the caret in an EMPTY item (item 3): it EXITS
  // the list to a root paragraph instead of growing another sibling ---
  await page.keyboard.press("Enter");

  // --- one fewer <li>: authored items 1 and 2 plus the three fixture items remain -- and the
  // exit happens IN PLACE (ruled 2026-09-18): the empty item sat before the three fixture items,
  // so the list splits around the new paragraph. Before, the paragraph was carried below every
  // item, which put an Enter in the middle of a list at its end.
  await expect.poll(() => host.locator("li").count()).toBe(5);
  await expect.poll(() => list0.locator("li").count()).toBe(2);
  await expect.poll(() => list0.locator("li").nth(0).innerText()).toBe(START_TEXT + "X");
  await expect.poll(() => list0.locator("li").nth(1).innerText()).toBe("Y");
  await expect.poll(() => host.evaluate((el) => [...el.children].slice(0, 3).map((c) => c.tagName).join(","))).toBe("UL,P,UL");
  await expect.poll(() => host.locator("ul").nth(1).locator("li").count()).toBe(3);

  // --- the exited item is now a plain, empty <p> (the only <p> under
  // #editor -- the fixture list has no paragraphs of its own) ---
  const exitedP = host.locator("p");
  await expect.poll(() => exitedP.count()).toBe(1);
  await expect.poll(() => exitedP.textContent()).toBe("");

  // --- #tb-list reflects the exit: inactive, blockType no longer list-item ---
  await expect(tbList).toHaveAttribute("aria-pressed", "false");
  await expect(tbList).not.toHaveClass(/active/);
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().blockType)).toBe("paragraph");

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

test("List: toggling the first item of a coalesced list off returns it to a plain paragraph without a stray empty <ul>, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const tbList = page.locator("#tb-list");

  // --- baseline: only the UNRELATED fixture list exists ---
  await expect.poll(() => host.locator("ul").count()).toBe(1);

  await clickBlock0End(page, host);
  await tbList.click(); // toggle ON: joins the immediately following fixture list
  await expect.poll(() => host.locator("ul").count()).toBe(1);
  const list0 = host.locator("ul").first();
  await expect.poll(() => list0.locator("li").count()).toBe(4);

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
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().blockType)).toBe("paragraph");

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
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().blockType)).toBe("paragraph");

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
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().blockType)).toBe("list-item");

  // --- move the caret back OUT to the paragraph -- another pure caret move,
  // still no typing/toggleList() in between -- #tb-list goes inactive again ---
  await block0.click();
  await page.keyboard.press("End");
  await expect.poll(() => tbList.getAttribute("aria-pressed")).toBe("false");
  await expect.poll(() => tbList.evaluate((el) => el.classList.contains("active"))).toBe(false);
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().blockType)).toBe("paragraph");

  // --- selection-only: no edit ever happened ---
  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});

// M3.1c Task 3 (list depth): Tab/Shift+Tab driven by a REAL keydown in
// Chromium, against Tasks 1-2's list-depth core (indentItem/outdentItem --
// see ../../kit/src/mount.listdepth.test.ts for the jsdom-level proof of the exact
// DOM/model shapes asserted below). jsdom can dispatch a synthetic Tab
// keydown and inspect `defaultPrevented`, but it cannot prove the thing that
// actually matters in a browser: that preventDefault() genuinely SUPPRESSES
// Chromium's native Tab behavior (moving focus to the next focusable element
// on the page -- here, the toolbar's #tb-bold button) rather than merely
// being *called*. This file is the first place that gets checked against a
// real focus-management engine.
//
// Reuses the playground's pre-existing fixture list (../demo/playground.ts):
//   <ul>
//     <li>first item</li>
//     <li>second item</li>
//     <li></li>            -- empty, <br> filler only
//   </ul>
// Every scenario below operates on this fixture list (or block 0, the
// paragraph) in a FRESH page (page.goto per test), so no other test's
// mutations (e.g. toggling block 0 into its own list) can leak in.

const clickFixtureItem = async (host: Locator, index: number): Promise<Locator> => {
  const item = host.locator("ul li").nth(index);
  await item.click();
  return item;
};

test("List depth: Tab in a NON-first fixture item nests it under its previous sibling (new nested <ul>); Shift+Tab outdents it straight back to a flat sibling; caret stays throughout; 0 escapes", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  await page.goto("/playground.html");
  const host = page.locator("#editor");

  // --- baseline: exactly one flat <ul> with 3 items ---
  await expect(host.locator("ul")).toHaveCount(1);
  await expect(host.locator("ul li")).toHaveCount(3);

  // --- real click into the SECOND item ("second item", index 1 -- not the
  // first item, which has no previous sibling to indent under) ---
  await clickFixtureItem(host, 1);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const sel = window.getSelection();
        const li = document.querySelectorAll("#editor ul li")[1];
        return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode);
      }),
    )
    .toBe(true);

  // --- Tab: a REAL keydown, dispatched by the OS/browser's own key handling
  // (not a synthetic event constructed in test code) ---
  await page.keyboard.press("Tab");

  // --- DOM: <ul><li>first item<ul><li>second item</li></ul></li><li></li></ul>
  // -- item 1 ("second item") is now NESTED under item 0 ("first item"); the
  // empty item (was index 2) is still a flat sibling at the top level. Read
  // via page.evaluate for the same precision mount.listdepth.test.ts's jsdom
  // proof uses (childNodes[0] to isolate the outer <li>'s OWN text from its
  // nested list's text). ---
  const nested = await page.evaluate(() => {
    const outerUl = document.querySelector("#editor ul")!;
    const outerLis = Array.from(outerUl.children).filter((c) => c.tagName === "LI") as HTMLElement[];
    const firstOuterLi = outerLis[0]!;
    const nestedUl = firstOuterLi.querySelector("ul");
    const nestedLis = nestedUl ? Array.from(nestedUl.children) : [];
    return {
      outerLiCount: outerLis.length,
      firstOuterLiOwnText: firstOuterLi.childNodes[0]?.textContent ?? "",
      nestedUlCountUnderFirst: firstOuterLi.querySelectorAll("ul").length,
      nestedLiCount: nestedLis.length,
      nestedLiText: nestedLis[0]?.textContent ?? "",
    };
  });
  expect(nested.outerLiCount).toBe(2); // "first item" (now wrapping a sub-list), the empty item
  expect(nested.firstOuterLiOwnText).toBe("first item");
  expect(nested.nestedUlCountUnderFirst).toBe(1); // ONE nested <ul>, not left as a sibling
  expect(nested.nestedLiCount).toBe(1);
  expect(nested.nestedLiText).toBe("second item");

  // --- model agrees: materialize() still contains the (unchanged) item text
  // -- indent is a pure MARK change, no text is touched ---
  await expect.poll(() => page.evaluate(() => window.__materialize())).toContain("second item");
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().blockType)).toBe("list-item");

  // --- caret stays INSIDE the (now nested) item ---
  const caretInNested = await page.evaluate(() => {
    const sel = window.getSelection();
    const outerUl = document.querySelector("#editor ul")!;
    const nestedLi = outerUl.querySelector("ul li");
    return !!sel && sel.isCollapsed && !!nestedLi && nestedLi.contains(sel.anchorNode);
  });
  expect(caretInNested).toBe(true);

  const escapesAfterTab = await page.evaluate(() => window.__editor.escapes());
  const bailedAfterTab = await page.evaluate(() => window.__editor.bailed());
  expect(escapesAfterTab, `bailed=${bailedAfterTab}`).toBe(0);

  // --- Shift+Tab: outdents straight back to a flat, 3-item list -- the
  // now-childless nested <ul> is removed, not left behind empty ---
  await page.keyboard.press("Shift+Tab");

  await expect(host.locator("ul")).toHaveCount(1); // no nested <ul> survives
  const flat = await page.evaluate(() => {
    const outerUl = document.querySelector("#editor ul")!;
    return {
      liCount: outerUl.querySelectorAll("li").length,
      nestedUlCount: outerUl.querySelectorAll("ul").length,
      texts: Array.from(outerUl.children)
        .filter((c) => c.tagName === "LI")
        .map((li) => li.textContent),
    };
  });
  expect(flat.liCount).toBe(3);
  expect(flat.nestedUlCount).toBe(0);
  expect(flat.texts).toEqual(["first item", "second item", ""]); // original flat order restored

  await expect.poll(() => page.evaluate(() => window.__materialize())).toContain("second item");

  // --- caret stays INSIDE the item (now flat again) ---
  const caretInFlat = await page.evaluate(() => {
    const sel = window.getSelection();
    const li = document.querySelectorAll("#editor ul li")[1];
    return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode);
  });
  expect(caretInFlat).toBe(true);

  const escapesFinal = await page.evaluate(() => window.__editor.escapes());
  const bailedFinal = await page.evaluate(() => window.__editor.bailed());
  expect(escapesFinal, `bailed=${bailedFinal}`).toBe(0);

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test("List depth: Tab in the FIRST fixture item (no previous sibling to indent under) is a no-op -- doc/DOM unchanged, and focus is NOT lost to the next focusable element (preventDefault suppresses Chromium's native Tab focus-move), 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");

  await expect(host.locator("ul")).toHaveCount(1);
  await expect(host.locator("ul li")).toHaveCount(3);

  await clickFixtureItem(host, 0); // the FIRST item -- no previous sibling
  await expect
    .poll(() =>
      page.evaluate(() => {
        const sel = window.getSelection();
        const li = document.querySelectorAll("#editor ul li")[0];
        return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode);
      }),
    )
    .toBe(true);

  const bailedBefore = await page.evaluate(() => window.__editor.bailed());
  const activeElementBefore = await page.evaluate(() => document.activeElement?.id);
  expect(activeElementBefore).toBe("editor"); // #editor itself is the contenteditable (mount.ts's rootEl)

  await page.keyboard.press("Tab");

  // --- doc/DOM unchanged: no bailed indent leaves ANY trace ---
  await expect(host.locator("ul")).toHaveCount(1);
  await expect(host.locator("ul li")).toHaveCount(3);
  await expect.poll(() => page.evaluate(() => window.__editor.bailed())).toBe(bailedBefore + 1);
  await expect.poll(() => host.locator("ul li").nth(0).textContent()).toBe("first item");

  // --- THE real-browser check: focus did NOT leave #editor. A bare Tab
  // keydown in a contenteditable natively moves focus to the next focusable
  // element on the page (here, the toolbar's #tb-bold button) UNLESS
  // preventDefault() genuinely suppresses it -- jsdom cannot prove this
  // (it never implements native Tab focus traversal to begin with), so this
  // assertion is the crux of the whole task. ---
  const activeElementAfter = await page.evaluate(() => document.activeElement?.id);
  expect(activeElementAfter).toBe("editor");

  // --- a corroborating check: focus being merely reported as #editor could
  // in principle still coexist with a lost/collapsed selection -- confirm a
  // SUBSEQUENT keystroke still lands in the item's own text, proving the
  // caret (not just DOM focus) survived intact ---
  await page.keyboard.type("Z");
  await expect.poll(() => host.locator("ul li").nth(0).textContent()).toBe("first itemZ");
  await expect.poll(() => host.locator("ul li").nth(1).textContent()).toBe("second item"); // sibling untouched

  const escapesFinal = await page.evaluate(() => window.__editor.escapes());
  const bailedFinal = await page.evaluate(() => window.__editor.bailed());
  expect(escapesFinal, `bailed=${bailedFinal}`).toBe(0);
});

test("List depth: Tab in a PARAGRAPH (block 0, outside any list) is a no-op -- doc/DOM unchanged, focus stays in #editor, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const block0 = host.locator("[data-z]").first();

  await clickBlock0End(page, host);

  const bailedBefore = await page.evaluate(() => window.__editor.bailed());
  const activeElementBefore = await page.evaluate(() => document.activeElement?.id);
  expect(activeElementBefore).toBe("editor");

  await page.keyboard.press("Tab");

  // --- doc/DOM unchanged: still exactly the fixture's ONE <ul>, block 0 is
  // still the SAME single plain paragraph with its original text, no list
  // was created from it ---
  await expect(host.locator("ul")).toHaveCount(1);
  await expect(host.locator("p")).toHaveCount(1); // block 0 itself -- unchanged, still the only <p>
  await expect(block0).toHaveText(START_TEXT);
  await expect.poll(() => page.evaluate(() => window.__editor.bailed())).toBe(bailedBefore + 1);
  await expect.poll(() => page.evaluate(() => window.__editor.toolbar().blockType)).toBe("paragraph");

  // --- focus NOT lost to the next focusable element ---
  const activeElementAfter = await page.evaluate(() => document.activeElement?.id);
  expect(activeElementAfter).toBe("editor");

  // --- caret survived: a subsequent keystroke still lands in the paragraph ---
  await page.keyboard.type("Z");
  await expect(block0).toHaveText(START_TEXT + "Z");

  const escapesFinal = await page.evaluate(() => window.__editor.escapes());
  const bailedFinal = await page.evaluate(() => window.__editor.bailed());
  expect(escapesFinal, `bailed=${bailedFinal}`).toBe(0);
});

// M3.1c bug-fix slice ("list-outdent-split"): reproduces the EXACT reported
// bug in a REAL browser and proves Task 1's fix (commit d9cc9fc,
// now splitList in ../src/default-keys.ts) holds end to end. The bug: un-listing a
// TOP-LEVEL list-item (Shift+Tab on the first item -- no previous sibling to
// indent under, so outdentItem un-lists it instead) used to TELEPORT the
// resulting paragraph to the BOTTOM of the editor, below the remaining list
// items, instead of leaving it IN PLACE where the item was. The fix splits
// the list: trailing same-list siblings move into a NEW <ul> inserted right
// after the un-listed paragraph, so render order matches where the item
// visually was. See ../../kit/src/mount.listsplit.test.ts for the jsdom-level proof
// of the identical scenario (its first test, "Shift+Tab on the FIRST item of
// a 3-item list leaves it IN PLACE") -- this file is the first place it's
// checked against a real browser's actual DOM/selection/keydown handling
// rather than a synthetic jsdom dispatch.
//
// Reuses the same pre-existing fixture list as the "List depth" scenarios
// above (../demo/playground.ts): <ul><li>first item</li><li>second
// item</li><li></li></ul>, in a FRESH page (page.goto per test).
test("List: Shift+Tab on the FIRST fixture item un-lists it IN PLACE as a paragraph (not teleported to the bottom) -- the remaining items render in a NEW <ul> BELOW it, no item lost, model agrees, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");

  // --- baseline: exactly one flat <ul> with 3 items ---
  await expect(host.locator("ul")).toHaveCount(1);
  await expect(host.locator("ul li")).toHaveCount(3);

  // --- real click into the FIRST fixture item ("first item", index 0 -- no
  // previous sibling, so Shift+Tab un-lists it rather than outdenting a
  // nesting level) ---
  await clickFixtureItem(host, 0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const sel = window.getSelection();
        const li = document.querySelectorAll("#editor ul li")[0];
        return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode);
      }),
    )
    .toBe(true);

  // --- Shift+Tab: a REAL keydown dispatched by the OS/browser's own key
  // handling (not a synthetic event constructed in test code) ---
  await page.keyboard.press("Shift+Tab");

  // --- the item is now a <p> under #editor (not inside any <ul>/<li>) ---
  const unlistedP = host.locator("> p", { hasText: "first item" });
  await expect(unlistedP).toHaveCount(1);
  await expect.poll(() => unlistedP.textContent()).toBe("first item");

  // --- THE load-bearing assertion, the one that catches the teleport: read
  // #editor's DIRECT children in document order and find the child-index of
  // the newly un-listed paragraph vs. the child-index of the <ul> holding the
  // remaining items. Before the fix, the paragraph was appended as the LAST
  // child (after the <ul>); the fix inserts the new <ul> right after the
  // paragraph, so the paragraph comes FIRST. ---
  const order = await page.evaluate(() => {
    const editor = document.getElementById("editor")!;
    const children = Array.from(editor.children);
    const pIdx = children.findIndex((c) => c.tagName === "P" && c.textContent === "first item");
    const ulIdx = children.findIndex((c) => c.tagName === "UL");
    return { pIdx, ulIdx, tags: children.map((c) => c.tagName) };
  });
  expect(order.pIdx, `#editor children were [${order.tags.join(", ")}]`).toBeGreaterThanOrEqual(0);
  expect(order.ulIdx, `#editor children were [${order.tags.join(", ")}]`).toBeGreaterThanOrEqual(0);
  expect(
    order.pIdx,
    `un-listed <p> must come BEFORE the remaining-items <ul> (in place, not teleported to the bottom) -- #editor children were [${order.tags.join(", ")}]`,
  ).toBeLessThan(order.ulIdx);

  // --- no item lost: exactly ONE <ul> remains (a fresh one, splicing out the
  // now-empty original), with the two remaining items, in their original
  // relative order ---
  await expect(host.locator("ul")).toHaveCount(1);
  const remainingUl = host.locator("ul").first();
  await expect(remainingUl.locator("li")).toHaveCount(2);
  await expect.poll(() => remainingUl.locator("li").nth(0).textContent()).toBe("second item");
  await expect.poll(() => remainingUl.locator("li").nth(1).textContent()).toBe("");

  // --- model agrees with the DOM: materialize() still contains both items'
  // text, in the SAME order the DOM now renders them (paragraph's text
  // before the remaining list's first item's text) ---
  const materialized = await page.evaluate(() => window.__materialize());
  expect(materialized).toContain("first item");
  expect(materialized).toContain("second item");
  expect(materialized.indexOf("first item")).toBeLessThan(materialized.indexOf("second item"));

  // --- caret stays inside the un-listed paragraph ---
  const caretInP = await page.evaluate(() => {
    const sel = window.getSelection();
    const editor = document.getElementById("editor")!;
    const p = Array.from(editor.children).find((c) => c.tagName === "P" && c.textContent === "first item");
    return !!sel && sel.isCollapsed && !!p && p.contains(sel.anchorNode);
  });
  expect(caretInP).toBe(true);

  const escapesAfter = await page.evaluate(() => window.__editor.escapes());
  const bailedAfter = await page.evaluate(() => window.__editor.bailed());
  expect(escapesAfter, `bailed=${bailedAfter}`).toBe(0);

  // --- reversibility: a single undo() restores the original flat 3-item
  // list exactly, with no leftover paragraph ---
  await page.evaluate(() => window.__editor.undo());
  await expect(host.locator("ul")).toHaveCount(1);
  await expect(host.locator("ul li")).toHaveCount(3);
  const stray = host.locator("> p", { hasText: "first item" });
  await expect(stray).toHaveCount(0);
  await expect.poll(() => host.locator("ul li").nth(0).textContent()).toBe("first item");
  await expect.poll(() => host.locator("ul li").nth(1).textContent()).toBe("second item");
  await expect.poll(() => host.locator("ul li").nth(2).textContent()).toBe("");

  const escapesFinal = await page.evaluate(() => window.__editor.escapes());
  const bailedFinal = await page.evaluate(() => window.__editor.bailed());
  expect(escapesFinal, `bailed=${bailedFinal}`).toBe(0);
});

// M3.1c "Backspace-at-item-start" slice (Task 2): Backspace pressed at a
// list-item's own content start, driven by a REAL keydown in Chromium,
// against Task 1's structural handling (../src/mount.ts) -- see
// ../../kit/src/mount.backspace.test.ts for the jsdom-level proof of the identical
// scenarios (its "merges it into the item above" and "outdents it (equal to
// Shift+Tab)" tests). jsdom can dispatch a synthetic Backspace keydown and
// inspect defaultPrevented, but it can't prove the thing that actually
// matters here: that Chromium's own native delete-backward NEVER also fires
// alongside the structural op (which would show up as a dropped/clobbered
// character right at the merge join) -- only preventDefault()'d being
// correctly suppressed in a real browser proves that. This file is the first
// place these two scenarios get checked against a real DOM/selection/keydown
// pipeline rather than a synthetic jsdom dispatch.
//
// Reuses the same pre-existing fixture list as the "List depth" scenarios
// above (../demo/playground.ts): <ul><li>first item</li><li>second
// item</li><li></li></ul>, in a FRESH page (page.goto per test).
test("List: Backspace at the START of a LATER fixture item merges it into the item above -- one fewer <li>, the merged text is the EXACT concatenation (no dropped/clobbered char at the join, i.e. no residual native delete alongside the structural op), 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");

  // --- baseline: exactly one flat <ul> with 3 items ---
  await expect(host.locator("ul")).toHaveCount(1);
  await expect(host.locator("ul li")).toHaveCount(3);
  await expect(host.locator("ul li").nth(0)).toHaveText("first item");
  await expect(host.locator("ul li").nth(1)).toHaveText("second item");

  // --- real click into the SECOND (LATER) item, then Home to land the caret
  // at its own START (the same technique ../e2e/nested.e2e.ts's first
  // scenario uses to get a deterministic offset-0 landing instead of wherever
  // the click's exact pixel happened to hit-test into the middle of the
  // text) -- polled and confirmed (anchorOffset === 0, inside item 1) before
  // pressing Backspace ---
  await clickFixtureItem(host, 1);
  await page.keyboard.press("Home");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const sel = window.getSelection();
        const li = document.querySelectorAll("#editor ul li")[1];
        return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode) && sel.anchorOffset === 0;
      }),
    )
    .toBe(true);

  // --- Backspace: a REAL keydown dispatched by the OS/browser's own key
  // handling (not a synthetic event constructed in test code) ---
  await page.keyboard.press("Backspace");

  // --- one fewer <li>: item 1 ("second item") merged INTO item 0 ("first
  // item") by deleting its own marker; the remaining empty item (was index 2)
  // is still a flat sibling, untouched. No stray <ul> left behind either. ---
  await expect(host.locator("ul")).toHaveCount(1);
  const list = host.locator("ul").first();
  await expect.poll(() => list.locator("li").count()).toBe(2);

  // --- THE load-bearing assertion: the merged item's text is the EXACT
  // concatenation previousText + currentText -- no character dropped or
  // clobbered at the join. A residual native delete leaking in alongside the
  // structural op would show up here (e.g. "first itemecond item" losing the
  // "s", or "first itmsecond item" losing the "e" right before the join). ---
  await expect.poll(() => list.locator("li").nth(0).textContent()).toBe("first item" + "second item");
  await expect.poll(() => list.locator("li").nth(1).textContent()).toBe(""); // untouched sibling

  // --- model agrees with the DOM ---
  await expect.poll(() => page.evaluate(() => window.__materialize())).toContain("first itemsecond item");

  // --- caret lands inside the merged item (at the join) ---
  const caretInMerged = await page.evaluate(() => {
    const sel = window.getSelection();
    const li = document.querySelectorAll("#editor ul li")[0];
    return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode);
  });
  expect(caretInMerged).toBe(true);

  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

test("List: Backspace at the START of the FIRST fixture item outdents it to a paragraph IN PLACE (not teleported to the bottom) -- same #editor child-order check as the Shift+Tab outdent-split scenario above, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");

  // --- baseline: exactly one flat <ul> with 3 items ---
  await expect(host.locator("ul")).toHaveCount(1);
  await expect(host.locator("ul li")).toHaveCount(3);

  // --- real click into the FIRST item, then Home to land the caret at its
  // own START -- polled and confirmed before pressing Backspace ---
  await clickFixtureItem(host, 0);
  await page.keyboard.press("Home");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const sel = window.getSelection();
        const li = document.querySelectorAll("#editor ul li")[0];
        return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode) && sel.anchorOffset === 0;
      }),
    )
    .toBe(true);

  // --- Backspace: a REAL keydown dispatched by the OS/browser's own key
  // handling (not a synthetic event constructed in test code) ---
  await page.keyboard.press("Backspace");

  // --- the item is now a <p> under #editor (not inside any <ul>/<li>) ---
  const unlistedP = host.locator("> p", { hasText: "first item" });
  await expect(unlistedP).toHaveCount(1);
  await expect.poll(() => unlistedP.textContent()).toBe("first item");

  // --- THE load-bearing assertion, the one that catches the teleport (same
  // technique as the Shift+Tab outdent-split scenario above): read #editor's
  // DIRECT children in document order and find the child-index of the newly
  // un-listed paragraph vs. the child-index of the <ul> holding the remaining
  // items -- the paragraph must come FIRST (in place, not appended at the
  // bottom after the <ul>) ---
  const order = await page.evaluate(() => {
    const editor = document.getElementById("editor")!;
    const children = Array.from(editor.children);
    const pIdx = children.findIndex((c) => c.tagName === "P" && c.textContent === "first item");
    const ulIdx = children.findIndex((c) => c.tagName === "UL");
    return { pIdx, ulIdx, tags: children.map((c) => c.tagName) };
  });
  expect(order.pIdx, `#editor children were [${order.tags.join(", ")}]`).toBeGreaterThanOrEqual(0);
  expect(order.ulIdx, `#editor children were [${order.tags.join(", ")}]`).toBeGreaterThanOrEqual(0);
  expect(
    order.pIdx,
    `un-listed <p> must come BEFORE the remaining-items <ul> (in place, not teleported to the bottom) -- #editor children were [${order.tags.join(", ")}]`,
  ).toBeLessThan(order.ulIdx);

  // --- no item lost: exactly ONE <ul> remains, with the two remaining items,
  // in their original relative order ---
  await expect(host.locator("ul")).toHaveCount(1);
  const remainingUl = host.locator("ul").first();
  await expect(remainingUl.locator("li")).toHaveCount(2);
  await expect.poll(() => remainingUl.locator("li").nth(0).textContent()).toBe("second item");
  await expect.poll(() => remainingUl.locator("li").nth(1).textContent()).toBe("");

  // --- model agrees with the DOM: materialize() still contains both items'
  // text, in the SAME order the DOM now renders them (paragraph's text
  // before the remaining list's first item's text) ---
  const materialized = await page.evaluate(() => window.__materialize());
  expect(materialized).toContain("first item");
  expect(materialized).toContain("second item");
  expect(materialized.indexOf("first item")).toBeLessThan(materialized.indexOf("second item"));

  // --- caret stays inside the un-listed paragraph ---
  const caretInP = await page.evaluate(() => {
    const sel = window.getSelection();
    const editor = document.getElementById("editor")!;
    const p = Array.from(editor.children).find((c) => c.tagName === "P" && c.textContent === "first item");
    return !!sel && sel.isCollapsed && !!p && p.contains(sel.anchorNode);
  });
  expect(caretInP).toBe(true);

  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

// M3.1c "reparent-children-first" slice (Task 2): reproduces, in a REAL
// browser, the scenario Task 1 fixed (commit 0b6a999, ../src/mount.ts) --
// Backspace at the START of a LATER list-item that itself OWNS a nested
// sub-list used to de-nest that sub-list to a top-level bullet when the
// owning item's marker was deleted; the fix reparents the nested children
// onto the merge target FIRST, then deletes the marker, so they re-home
// under the target instead. See ../../kit/src/mount.backspace.test.ts (or
// equivalent) for the jsdom-level proof; this file is the first place it's
// checked against a real DOM/selection/keydown pipeline.
//
// Builds ON TOP OF the same pre-existing fixture list used by the "List
// depth" scenarios above (../demo/playground.ts): <ul><li>first item</li>
// <li>second item</li><li></li></ul>, in a FRESH page (page.goto per test).
// The empty THIRD item is typed into and Tab-nested under the SECOND item
// (the same click+Tab technique the "List depth" scenario above uses to nest
// item 1 under item 0 -- just one index over) so the LATER top-level item
// ("second item") ends up OWNING a nested sub-list, matching the exact shape
// Task 1's fix targets.
test("List: Backspace at the START of a LATER item that OWNS a nested sub-list re-homes the nested child onto the merge target instead of de-nesting it to a top-level bullet -- top-level <li> count shrinks by exactly one (the merged item, none promoted), the child stays nested under the target, merged text is the exact concatenation, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");

  // --- baseline: exactly one flat <ul> with 3 items ---
  await expect(host.locator("ul")).toHaveCount(1);
  await expect(host.locator("ul li")).toHaveCount(3);

  // --- build the nested state: type into the THIRD (empty) fixture item so
  // the nested child has recognizable content, then Tab to nest it under its
  // previous sibling ("second item") -- leaving the LATER top-level item
  // ("second item") owning a nested sub-list ---
  const thirdItem = await clickFixtureItem(host, 2);
  await page.keyboard.type("child item");
  await expect.poll(() => thirdItem.textContent()).toBe("child item");
  await page.keyboard.press("Tab");

  // --- BEFORE: <ul><li>first item</li><li>second item<ul><li>child item</li></ul></li></ul>
  // -- 2 top-level items, the second owning a 1-item nested sub-list ---
  const readState = () =>
    page.evaluate(() => {
      const outerUl = document.querySelector("#editor ul")!;
      const outerLis = Array.from(outerUl.children).filter((c) => c.tagName === "LI") as HTMLElement[];
      const allLis = Array.from(document.querySelectorAll("#editor ul li")) as HTMLElement[];
      const childLi = allLis.find((li) => li.textContent === "child item") ?? null;
      return {
        topLevelLiCount: outerLis.length,
        topLevelOwnTexts: outerLis.map((li) => li.childNodes[0]?.textContent ?? ""),
        childFound: !!childLi,
        childIsTopLevel: childLi ? outerLis.includes(childLi) : null,
        // "still nested" == the child's nearest <ul> ancestor is NOT the
        // top-level <ul> itself (i.e. it's wrapped inside some <li>)
        childStillNested: childLi ? childLi.closest("ul") !== outerUl : null,
        totalUlCount: document.querySelectorAll("#editor ul").length,
      };
    });

  const before = await readState();
  expect(before.topLevelLiCount).toBe(2); // "first item", "second item" (now owning a sub-list)
  expect(before.topLevelOwnTexts).toEqual(["first item", "second item"]);
  expect(before.childFound).toBe(true);
  expect(before.childIsTopLevel).toBe(false);
  expect(before.childStillNested).toBe(true);
  expect(before.totalUlCount).toBe(2); // outer <ul> + the new nested <ul>

  const escapesAfterTab = await page.evaluate(() => window.__editor.escapes());
  const bailedAfterTab = await page.evaluate(() => window.__editor.bailed());
  expect(escapesAfterTab, `bailed=${bailedAfterTab}`).toBe(0);

  // --- place the caret at the START of "second item" -- the LATER top-level
  // item that OWNS the nested sub-list. Click near its top-left corner (its
  // own text renders as the FIRST line, with the nested <ul> as a block
  // BELOW it) so the click hits the item's own text, not the nested list;
  // then Home, polled and confirmed (collapsed, anchorOffset 0, inside the
  // item but NOT inside its nested <ul>) before pressing Backspace ---
  const secondItem = host.locator("ul li").nth(1);
  await secondItem.click({ position: { x: 2, y: 2 } });
  await page.keyboard.press("Home");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const sel = window.getSelection();
        const outerUl = document.querySelector("#editor ul")!;
        const outerLis = Array.from(outerUl.children).filter((c) => c.tagName === "LI") as HTMLElement[];
        const li = outerLis[1];
        if (!li) return false;
        const nestedUl = li.querySelector("ul");
        const inNested = !!(nestedUl && sel?.anchorNode && nestedUl.contains(sel.anchorNode));
        return !!sel && sel.isCollapsed && li.contains(sel.anchorNode) && sel.anchorOffset === 0 && !inNested;
      }),
    )
    .toBe(true);

  // --- Backspace: a REAL keydown dispatched by the OS/browser's own key
  // handling (not a synthetic event constructed in test code) ---
  await page.keyboard.press("Backspace");

  const after = await readState();

  // --- (a) the later item's text merged into the line above -- exact
  // concatenation, no dropped/clobbered char at the join ---
  expect(after.topLevelOwnTexts[0]).toBe("first item" + "second item");

  // --- (b) THE fix: the nested child did NOT de-nest to a top-level bullet.
  // Top-level <li> count shrinks by exactly the ONE merged item (none
  // promoted) -- "did not increase" per the task's own criterion, made
  // exact/stronger here since a promoted child would otherwise still satisfy
  // a bare non-increase check (2 -> 2, same count) without this ---
  expect(after.topLevelLiCount).toBeLessThanOrEqual(before.topLevelLiCount);
  expect(after.topLevelLiCount).toBe(before.topLevelLiCount - 1);
  expect(after.childFound).toBe(true);
  expect(after.childIsTopLevel).toBe(false); // NOT promoted to a root <li>
  expect(after.childStillNested).toBe(true); // still wrapped inside a nested <ul>
  expect(after.totalUlCount).toBe(2); // outer <ul> + the (re-homed) nested <ul> -- no stray extra <ul>

  // --- the re-homed nested <ul> now lives under the MERGE TARGET ("first
  // item"'s <li>, the only remaining top-level item), still containing
  // "child item" ---
  const reparented = await page.evaluate(() => {
    const outerUl = document.querySelector("#editor ul")!;
    const outerLis = Array.from(outerUl.children).filter((c) => c.tagName === "LI") as HTMLElement[];
    const targetLi = outerLis[0]!;
    const nestedUl = targetLi.querySelector("ul");
    const nestedLis = nestedUl ? Array.from(nestedUl.children) : [];
    return {
      nestedUnderTarget: !!nestedUl,
      nestedLiCount: nestedLis.length,
      nestedLiText: nestedLis[0]?.textContent ?? "",
    };
  });
  expect(reparented.nestedUnderTarget).toBe(true);
  expect(reparented.nestedLiCount).toBe(1);
  expect(reparented.nestedLiText).toBe("child item");

  // --- model agrees with the DOM ---
  await expect.poll(() => page.evaluate(() => window.__materialize())).toContain("first itemsecond item");
  await expect.poll(() => page.evaluate(() => window.__materialize())).toContain("child item");

  // --- caret lands inside the merged item ---
  const caretInMerged = await page.evaluate(() => {
    const sel = window.getSelection();
    const outerUl = document.querySelector("#editor ul")!;
    const outerLis = Array.from(outerUl.children).filter((c) => c.tagName === "LI") as HTMLElement[];
    const li = outerLis[0];
    return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode);
  });
  expect(caretInMerged).toBe(true);

  // --- (c) 0 escapes ---
  const escapesFinal = await page.evaluate(() => window.__editor.escapes());
  const bailedFinal = await page.evaluate(() => window.__editor.bailed());
  expect(escapesFinal, `bailed=${bailedFinal}`).toBe(0);
});

// M3.1c "forward-delete-merge" slice (Task 2): the mirror of the
// Backspace-merge scenario above -- Delete pressed at a list-item's own
// content END, driven by a REAL keydown in Chromium, against Task 1's
// structural handling (../src/mount.ts's Delete branch) -- see
// ../../kit/src/mount.forwarddelete.test.ts for the jsdom-level proof of the
// identical scenario ("flat: Delete at END of a list-item pulls the next item
// up (delete its marker)"). jsdom can dispatch a synthetic Delete keydown and
// inspect defaultPrevented, but it can't prove the thing that actually
// matters here: that Chromium's own native delete-forward NEVER also fires
// alongside the structural op (which would show up as a dropped/clobbered
// character right at the merge join) -- only preventDefault()'d being
// correctly suppressed in a real browser proves that. This file is the first
// place this scenario is checked against a real DOM/selection/keydown
// pipeline rather than a synthetic jsdom dispatch.
//
// Reuses the same pre-existing fixture list as the "List depth"/Backspace
// scenarios above (../demo/playground.ts): <ul><li>first item</li><li>second
// item</li><li></li></ul>, in a FRESH page (page.goto per test).
test("List: Delete at the END of an EARLIER fixture item pulls the NEXT item up into it -- one fewer <li>, the merged text is the EXACT concatenation (no dropped/clobbered char at the join, i.e. no residual native forward-delete alongside the structural op), 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");

  // --- baseline: exactly one flat <ul> with 3 items ---
  await expect(host.locator("ul")).toHaveCount(1);
  await expect(host.locator("ul li")).toHaveCount(3);
  await expect(host.locator("ul li").nth(0)).toHaveText("first item");
  await expect(host.locator("ul li").nth(1)).toHaveText("second item");

  // --- real click into the FIRST item (which IS followed by another item),
  // then End to land the caret at its own content END (the same technique
  // ../e2e/toolbar.e2e.ts/nested.e2e.ts use for deterministic caret
  // placement without depending on click pixel geometry) -- polled and
  // confirmed (collapsed, anchor inside item 0, anchorOffset === its text
  // length) before pressing Delete ---
  await clickFixtureItem(host, 0);
  await page.keyboard.press("End");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const sel = window.getSelection();
        const li = document.querySelectorAll("#editor ul li")[0];
        return (
          !!sel &&
          sel.isCollapsed &&
          !!li &&
          li.contains(sel.anchorNode) &&
          sel.anchorOffset === (li.textContent?.length ?? -1)
        );
      }),
    )
    .toBe(true);

  // --- Delete: a REAL keydown dispatched by the OS/browser's own key
  // handling (not a synthetic event constructed in test code) ---
  await page.keyboard.press("Delete");

  // --- one fewer <li>: item 1 ("second item") merged INTO item 0 ("first
  // item") by deleting item 1's own marker; the remaining empty item (was
  // index 2) is still a flat sibling, untouched. No stray <ul> left behind
  // either. ---
  await expect(host.locator("ul")).toHaveCount(1);
  const list = host.locator("ul").first();
  await expect.poll(() => list.locator("li").count()).toBe(2);

  // --- THE load-bearing assertion: the merged item's text is the EXACT
  // concatenation thisItemText + nextItemText -- no character dropped or
  // clobbered at the join. A residual native forward-delete leaking in
  // alongside the structural op would show up here (e.g. "first itemecond
  // item" losing the "s", or "first itmsecond item" losing the "e" right
  // before the join). ---
  await expect.poll(() => list.locator("li").nth(0).textContent()).toBe("first item" + "second item");
  await expect.poll(() => list.locator("li").nth(1).textContent()).toBe(""); // untouched sibling

  // --- model agrees with the DOM ---
  await expect.poll(() => page.evaluate(() => window.__materialize())).toContain("first itemsecond item");

  // --- caret lands inside the merged item (at the join) ---
  const caretInMerged = await page.evaluate(() => {
    const sel = window.getSelection();
    const li = document.querySelectorAll("#editor ul li")[0];
    return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode);
  });
  expect(caretInMerged).toBe(true);

  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});
