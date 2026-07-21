import { test, expect } from "@playwright/test";

// M3.1c Task 3: nested-block selection/editing proven in a REAL Chromium,
// against the playground's appended list (see ../demo/playground.ts --
// paragraph block 0 is UNCHANGED so ../e2e/toolbar.e2e.ts's own scenarios,
// which select block 0, stay green). jsdom already proves the nested loop
// (../src/mount.nested.test.ts, Task 2) and domPointToOffset's
// container-addressed child-descent in isolation (../src/selection.test.ts,
// Task 1) -- but jsdom cannot fire a genuine getTargetRanges() span nor
// perform real hit-testing to place a caret by CLICK. This file is the first
// place both get exercised by an actual browser:
//   1. a click inside a nested <li>'s text places a real caret there, a
//      typed char lands in THAT item only, and the caret stays inside it.
//   2. a click on an EMPTY <li> (marker only, <br> filler -- no text node to
//      hit-test against) resolves to a container-addressed point (anchorNode
//      is the <li> element itself, not a text node) -- before Task 1's fix
//      this was the exact shape of point domPointToOffset threw on. Typing
//      there must land inside that item too, not no-op and not throw.
//
// The playground's starter doc (see ../demo/playground.ts):
//   block 0: paragraph "Select me and use the toolbar." (unchanged)
//   <ul>
//     <li>first item</li>
//     <li>second item</li>
//     <li></li>            -- empty, <br> filler only
//   </ul>

declare global {
  interface Window {
    __editor: {
      escapes(): number;
      bailed(): number;
    };
    __materialize(): string;
    __attributesAt(offset: number): Record<string, unknown>;
  }
}

test("type inside a nested <li>: a real click places the caret in that item's text, the typed char lands there only, the caret stays inside it, model agrees, 0 escapes", async ({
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
  const items = host.locator("ul li");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toHaveText("first item");
  await expect(items.nth(1)).toHaveText("second item");
  await expect(items.nth(2)).toHaveText("");

  // --- a real click on item 1's text: native hit-testing places a genuine
  // collapsed DOM Selection inside that <li>'s text node ---
  await items.nth(1).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const sel = window.getSelection();
        const li = document.querySelectorAll("#editor ul li")[1];
        return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode);
      }),
    )
    .toBe(true);

  // --- Home: moves the caret to the START of item 1's own line/text (the
  // same technique ../e2e/toolbar.e2e.ts's selectWord helper relies on),
  // landing at a deterministic offset instead of wherever the click's exact
  // pixel happened to hit-test into the middle of "second item" ---
  await page.keyboard.press("Home");

  // --- type a word: it must land inside item 1 only, at that item's start ---
  await page.keyboard.type("XYZ");

  await expect.poll(() => items.nth(0).textContent()).toBe("first item"); // sibling untouched
  await expect.poll(() => items.nth(2).textContent()).toBe(""); // sibling untouched
  const item1Text = await items.nth(1).textContent();
  expect(item1Text).toBe("XYZsecond item"); // prepended at the item's own start

  // --- the caret STAYS inside item 1 (not escaped to a sibling or the <ul>) ---
  const caretInItem1 = await page.evaluate(() => {
    const sel = window.getSelection();
    const li = document.querySelectorAll("#editor ul li")[1];
    return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode);
  });
  expect(caretInItem1).toBe(true);

  // --- model agrees: materialize() over the live doc contains the SAME
  // updated item-1 text the DOM shows ---
  await expect.poll(() => page.evaluate(() => window.__materialize())).toContain("XYZsecond item");

  // --- nothing escaped preventDefault control ---
  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);

  // --- no uncaught error slipped out either (the container-addressed throw
  // this slice closes would have surfaced here as a pageerror) ---
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test("container-addressed caret: clicking an EMPTY <li> (no text node, just a <br> filler) resolves without throwing, and a typed char lands inside that item", async ({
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
  const items = host.locator("ul li");
  const emptyItem = items.nth(2);
  await expect(emptyItem).toHaveText("");

  // --- click the empty item: there is no text node to hit-test against, so
  // a real browser resolves the Selection element-addressed AT the <li>
  // itself (anchorNode === the <li>, not a text descendant) -- exactly the
  // container-addressed shape Task 1's domPointToOffset child-descent fix
  // exists for. Before that fix this degraded to a no-op/threw; here it must
  // resolve cleanly. ---
  await emptyItem.click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const sel = window.getSelection();
        const li = document.querySelectorAll("#editor ul li")[2];
        return !!sel && sel.isCollapsed && !!li && (sel.anchorNode === li || li.contains(sel.anchorNode));
      }),
    )
    .toBe(true);

  // --- typing at that resolved caret must land INSIDE the empty item, not
  // no-op and not throw ---
  await page.keyboard.type("Q");
  await expect.poll(() => emptyItem.textContent()).toBe("Q");
  await expect.poll(() => items.nth(0).textContent()).toBe("first item"); // siblings untouched
  await expect.poll(() => items.nth(1).textContent()).toBe("second item");

  // --- caret stays inside the now-non-empty item ---
  const caretInItem = await page.evaluate(() => {
    const sel = window.getSelection();
    const li = document.querySelectorAll("#editor ul li")[2];
    return !!sel && sel.isCollapsed && !!li && li.contains(sel.anchorNode);
  });
  expect(caretInItem).toBe(true);

  // --- model agrees ---
  await expect.poll(() => page.evaluate(() => window.__materialize())).toContain("Q");

  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);

  // --- THE headline assertion: nothing threw resolving a container-addressed
  // caret in a real browser ---
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test("existing toolbar scenario is unaffected by the appended list: block 0's paragraph text is still 'Select me and use the toolbar.'", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const block0 = page.locator("#editor [data-z]").first();
  await expect(block0).toHaveText("Select me and use the toolbar.");
});
