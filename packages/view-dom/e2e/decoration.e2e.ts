import { test, expect } from "@playwright/test";
import { end, home } from "./harness.js";

// Syntax highlighting as a paint decoration, in a real Chromium. The playground
// (../demo/playground.ts) mounts with a `decorations` provider that marks every
// whole-word `function`/`return`/`const` as `<span class="tok-kw">`, memoized per
// block, so editing one block's text retokenizes only that block.
//
// The playground's starter doc (see ../demo/playground.ts):
//   block 0: paragraph "Select me and use the toolbar." (untouched by this
//     file -- ../e2e/toolbar.e2e.ts and ../e2e/nested.e2e.ts both depend on
//     this text staying exactly as-is for their own selection-offset math)
//   <ul>
//     <li>first item</li>
//     <li>second item</li>
//     <li></li>
//   </ul>
// None of these five blocks contain a keyword at mount time, so the doc
// starts with ZERO `.tok-kw` spans anywhere.

// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
    __probe: {
      escapes(): number;
      bailed(): number;
    };
    __editor: {
      // How many blocks the playground's tokenizer has re-run (its `editorHandle`).
      retokenized(): number;
    };
  }
}

test("syntax highlight: typing a keyword renders a colored <span class=\"tok-kw\">, a further single-char edit retokenizes ONLY that block (+1), the caret stays put, the char lands, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const block0 = host.locator("[data-z]").first(); // the paragraph, "Select me and use the toolbar."
  const START_TEXT = "Select me and use the toolbar.";

  await expect(block0).toHaveText(START_TEXT);

  // --- baseline: nothing in the starter doc contains a keyword, so no
  // .tok-kw span exists anywhere yet ---
  await expect(host.locator(".tok-kw")).toHaveCount(0);

  // --- place a real, deterministic collapsed caret at the END of block 0's
  // text (the same click-then-End technique ../e2e/toolbar.e2e.ts's pending-
  // bold tests use), then type text containing a keyword ---
  await block0.click();
  await page.keyboard.press(end);
  await page.keyboard.type(" const x");

  // --- the keyword renders inside a colored span, and only that word is
  // wrapped (not the surrounding text) ---
  await expect.poll(() => block0.locator("span.tok-kw").count()).toBe(1);
  await expect.poll(() => block0.locator("span.tok-kw").innerText()).toBe("const");
  await expect.poll(() => block0.innerText()).toBe(START_TEXT + " const x");

  // --- THE headline incremental-cost assertion: a SINGLE further keystroke
  // in the SAME block must raise the tokenizer's memo-miss counter by EXACTLY
  // 1 -- the other four blocks (untouched, cache hits) must not contribute ---
  const before = await page.evaluate(() => window.__editor.retokenized());
  await page.keyboard.type("!"); // one more character, same block
  const after = await page.evaluate(() => window.__editor.retokenized());
  expect(after).toBe(before + 1);

  // --- the typed char actually landed, at the caret, in block 0 ---
  await expect.poll(() => block0.innerText()).toBe(START_TEXT + " const x!");

  // --- the caret STAYS inside block 0 (not knocked out to a sibling or lost) ---
  const caretInBlock0 = await page.evaluate(() => {
    const sel = window.getSelection();
    const p = document.querySelectorAll("#editor [data-z]")[0];
    return !!sel && sel.isCollapsed && !!p && p.contains(sel.anchorNode);
  });
  expect(caretInBlock0).toBe(true);

  // --- a block that never contained a keyword still has no span -- the
  // decorator did not spuriously touch it ---
  const items = host.locator("ul li");
  await expect(items.nth(0)).toHaveText("first item");
  await expect(items.nth(0).locator(".tok-kw")).toHaveCount(0);
  await expect(items.nth(1)).toHaveText("second item");
  await expect(items.nth(1).locator(".tok-kw")).toHaveCount(0);

  // --- exactly one .tok-kw span exists in the whole document: the "const"
  // just typed into block 0 ---
  await expect(host.locator(".tok-kw")).toHaveCount(1);

  // --- nothing escaped preventDefault control ---
  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

test("syntax highlight: an edit to an UNDECORATED-text block (no keyword before or after) does not raise the retokenize counter's per-block cost beyond its own single miss, and a sibling with a keyword is untouched", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const block0 = host.locator("[data-z]").first();
  const items = host.locator("ul li");

  // --- introduce a keyword in block 0 first ---
  await block0.click();
  await page.keyboard.press(end);
  await page.keyboard.type(" return y");
  await expect.poll(() => block0.locator("span.tok-kw").innerText()).toBe("return");

  // --- now edit a DIFFERENT block (the first list item) with plain,
  // keyword-free text -- this must retokenize ONLY that item (+1), and must
  // not perturb block 0's already-rendered "return" span ---
  const before = await page.evaluate(() => window.__editor.retokenized());
  await items.nth(0).click();
  await page.keyboard.press(home);
  await page.keyboard.type("Z");
  const after = await page.evaluate(() => window.__editor.retokenized());
  expect(after).toBe(before + 1);

  await expect.poll(() => items.nth(0).innerText()).toBe("Zfirst item");
  await expect(items.nth(0).locator(".tok-kw")).toHaveCount(0);
  // block 0's span survives untouched, byte-identical
  await expect.poll(() => block0.locator("span.tok-kw").innerText()).toBe("return");
  await expect(block0.locator(".tok-kw")).toHaveCount(1);

  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});
