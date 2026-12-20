import { test, expect } from "@playwright/test";
import { home } from "./harness.js";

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
//      hit-test against) proves an empty nested item is editable in a real
//      browser. Chromium resolves this click's caret INSIDE the <li> (a
//      text-addressed or leaf-element point that is NOT the container-block
//      shape below) -- so despite earlier claims in this file, this scenario
//      does NOT exercise the container-addressed child-descent branch or its
//      pre-Task-1 throw. It is a real, useful test of its own (an empty
//      nested leaf must still be typeable), just not that one; see the
//      correction note on the test itself.
//   3. THE regression guard for Task 1's fix: a DOM point (ulElement, 1) --
//      "before item 1", container-addressed against the <ul> itself,
//      entry.inlines.length === 0 -- is the exact shape pre-Task-1's
//      domPointToOffset threw on for any domOffset >= 1 (see selection.ts's
//      history). Getting a REAL keystroke to exercise this exact branch
//      turned out not to be possible in Chromium: setting
//      window.getSelection() to (ul, 1) programmatically DOES hold (verified
//      empirically -- anchorNode stays the <ul>, anchorOffset stays 1,
//      Chromium does not normalize the live Selection object away from it),
//      but the subsequent beforeinput event's getTargetRanges() --  the
//      SIGNAL mount.ts's onInput actually consumes for a typed insert, in
//      preference to the raw Selection -- reports an ALREADY-normalized
//      text-node range (startContainer a #text node, not the <ul>), even
//      though getSelection() still shows the raw container-addressed point.
//      So a typed keystroke at a live (ul,1) selection never reaches
//      domPointToOffset with a container-addressed node at all -- it would
//      pass identically whether or not Task 1's fix (or even the pre-Task-1
//      throw) were present, i.e. exactly the same vacuousness this fix is
//      correcting, just relocated. Given that, this test uses the debug
//      accessor mount.ts exposes for exactly this situation
//      (the probe's debugResolveDomPoint, wired through as
//      window.__probe.debugResolveDomPoint) to call the REAL, live
//      domPointToOffset directly against a REAL container-addressed DOM
//      point from this mount's actual rendered tree -- proving the descent
//      itself, even though no ordinary keystroke can reach it end-to-end.
//
// The playground's starter doc (see ../demo/playground.ts):
//   block 0: paragraph "Select me and use the toolbar." (unchanged)
//   <ul>
//     <li>first item</li>
//     <li>second item</li>
//     <li></li>            -- empty, <br> filler only
//   </ul>

// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
    __probe: {
      escapes(): number;
      bailed(): number;
      // TEST/DEBUG ONLY hook, see ../src/mount.ts's MountProbe -- calls the
      // real domPointToOffset against this instance's live doc/map.
      debugResolveDomPoint(node: Node, offset: number): number;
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
  await page.keyboard.press(home);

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
  const escapes1 = await page.evaluate(() => window.__probe.escapes());
  const bailed1 = await page.evaluate(() => window.__probe.bailed());
  expect(escapes1, `bailed=${bailed1}`).toBe(0);

  // --- no uncaught error slipped out either ---
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test("empty nested <li>: clicking an EMPTY item (no text node, just a <br> filler) still resolves a caret and is editable in a real browser (this is NOT the container-addressed child-descent regression guard -- see the next test for that)", async ({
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
  // itself (anchorNode === the <li>, domOffset 0). CORRECTION (post-review):
  // this is a LEAF addressed at its own identity, not the container-addressed
  // shape -- the <li> has no child blocks of its own, so domPointToOffset's
  // `node === el` branch falls straight to the own-inlines-sum path (empty,
  // so it returns the block's content-start) without ever reaching the
  // container child-descent branch or its pre-Task-1 throw (that branch only
  // fires for a block WITH child blocks, i.e. the <ul>, not a plain <li>). An
  // earlier version of this comment claimed this test guarded that throw --
  // it did not; reverting selection.ts to pre-Task-1 still passes this test
  // 3/3. This test still earns its keep as a real-browser proof that an
  // empty nested leaf is editable -- see the next test for the actual
  // container-addressed regression guard. ---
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

  const escapes2 = await page.evaluate(() => window.__probe.escapes());
  const bailed2 = await page.evaluate(() => window.__probe.bailed());
  expect(escapes2, `bailed=${bailed2}`).toBe(0);

  // --- no uncaught error slipped out either ---
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test("container-addressed caret (THE regression guard): domPointToOffset resolves a REAL (ulElement, 1) DOM point from this mount's live rendered tree via child-descent to item 1's own content start -- pre-Task-1 this exact call threw", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const items = host.locator("ul li");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toHaveText("first item");
  await expect(items.nth(1)).toHaveText("second item");

  // --- call the REAL, live domPointToOffset (via mount's debug accessor,
  // see mount.ts's MountProbe.debugResolveDomPoint) with a REAL
  // container-addressed DOM point from this mount's actual rendered tree:
  // (ulElement, 1) -- "before item 1", addressed against the <ul> itself,
  // not any <li> or text descendant. This is exactly the shape pre-Task-1's
  // domPointToOffset threw on (`node === el` with domOffset(1) >
  // entry.inlines.length(0) on a block WITH child blocks -- see
  // selection.ts's git history). Compared against the SAME function
  // resolving item 1's own text node at offset 0 -- a leaf-addressed point
  // that has always worked, pre- and post-Task-1 alike -- to get the
  // expected "item 1's content start" answer without hard-coding a model
  // offset number here. ---
  const result = await page.evaluate(() => {
    const ul = document.querySelector("#editor ul")!;
    const li1 = document.querySelectorAll("#editor ul li")[1]!;
    const li1Text = li1.firstChild!; // "second item" text node
    try {
      const viaContainer = window.__probe.debugResolveDomPoint(ul, 1);
      const viaLeaf = window.__probe.debugResolveDomPoint(li1Text, 0);
      return { threw: false as const, viaContainer, viaLeaf };
    } catch (e) {
      return { threw: true as const, message: String(e) };
    }
  });

  // --- THE headline assertion: the container-addressed call did not throw
  // (pre-Task-1 it did -- this is what the RED/GREEN check in the task
  // report verifies), and it resolved to the SAME offset as item 1's own
  // leaf-addressed content start. ---
  expect(result.threw, result.threw ? result.message : undefined).toBe(false);
  if (!result.threw) expect(result.viaContainer).toBe(result.viaLeaf);
});

test("existing toolbar scenario is unaffected by the appended list: block 0's paragraph text is still 'Select me and use the toolbar.'", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const block0 = page.locator("#editor [data-z]").first();
  await expect(block0).toHaveText("Select me and use the toolbar.");
});
