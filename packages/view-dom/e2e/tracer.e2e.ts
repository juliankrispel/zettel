import { test, expect, type Page } from "@playwright/test";

// M3.0 risk-kill: proves the model-authoritative contenteditable loop in a
// REAL Chromium (not jsdom). Every action below drives the DOM through
// Playwright's real keyboard, which fires genuine `beforeinput` events --
// exactly the events mount()'s onInput handler intercepts and replays as
// model transactions. After each action we check three independent views of
// the world agree:
//   1. DOM   -- the block's tag + textContent, read via page.locator.
//   2. model -- window.__materialize() over window.__editor.getDoc().
//   3. caret -- window.getSelection() resolved to a model live-offset via
//      window.__offsetOf(agent, counter) (the block's data-z) + the DOM
//      offset within its (single, merged) text node. This is computed here
//      in the test from primitives the demo exposes -- it does not call
//      into view-dom's own internal caret-reading code -- so it is a
//      genuine independent check, not a self-consistency tautology.
//
// Finally we assert window.__editor.escapes() === 0: zero DOM mutations
// slipped past our preventDefault() control for the whole scenario.

declare global {
  interface Window {
    __editor: {
      getDoc(): unknown;
      escapes(): number;
      bailed(): number;
    };
    __materialize(): string;
    __offsetOf(agent: string, counter: number): number | null;
  }
}

// Resolves the current collapsed selection to a model live-offset, using
// only the block's `data-z` (agent:counter) + window.__offsetOf, plus the
// DOM offset within whatever node the selection actually landed on. Blocks
// in this scenario are always flat (no nested blocks) and have at most one
// merged text node, so a non-text landing node (the block element itself,
// which browsers report at the very start/end of a block's content) can
// only mean "start" (domOffset 0) or "end" (own text length) -- mirroring
// the same block-shape assumption view-dom's own selection.ts documents.
const readModelCaret = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) throw new Error("no selection");
    const r = sel.getRangeAt(0);
    let node: Node | null = r.startContainer;
    let el: Element | null = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    while (el && !el.hasAttribute("data-z")) el = el.parentElement;
    if (!el) throw new Error("selection is outside any block");
    const [agent, counterStr] = el.getAttribute("data-z")!.split(":");
    const blockStart = window.__offsetOf(agent!, Number(counterStr));
    if (blockStart === null) throw new Error(`block ${agent}:${counterStr} not live`);
    const domOffset =
      node.nodeType === Node.TEXT_NODE ? r.startOffset : r.startOffset === 0 ? 0 : (el.textContent ?? "").length;
    return blockStart + 1 + domOffset;
  });

const blockTexts = (page: Page): Promise<{ tag: string; text: string }[]> =>
  page.locator("#editor > [data-z]").evaluateAll((els) =>
    els.map((el) => ({ tag: el.tagName.toLowerCase(), text: el.textContent ?? "" })),
  );

test("co-ownership loop: type, split, merge, type across the join — DOM/model/caret agree, 0 escapes", async ({
  page,
}) => {
  await page.goto("/");
  const host = page.locator("#editor");
  await expect(host).toHaveAttribute("contenteditable", "true");

  // --- initial doc: one <p data-z="base:0">hello</p> ---
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello" }]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" hello");

  // --- place caret at end of "hello" (model offset 6) ---
  await host.click();
  await page.keyboard.press("End");
  await expect.poll(() => readModelCaret(page)).toBe(6);

  // --- type " world" -> one <p> "hello world" ---
  await page.keyboard.type(" world");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello world" }]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" hello world");
  await expect.poll(() => readModelCaret(page)).toBe(12);

  // --- move caret to right after "hello" (model offset 6): Home, then 5x Right ---
  await page.keyboard.press("Home");
  await expect.poll(() => readModelCaret(page)).toBe(1);
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await expect.poll(() => readModelCaret(page)).toBe(6);

  // --- press Enter mid-text -> TWO <p> blocks: "hello" / " world" ---
  await page.keyboard.press("Enter");
  await expect.poll(() => blockTexts(page)).toEqual([
    { tag: "p", text: "hello" },
    { tag: "p", text: " world" },
  ]);
  await expect
    .poll(() => page.evaluate(() => window.__materialize()))
    .toBe(" hello" + " " + " world"); // marker0-space + "hello" + new-marker-space + " world"
  await expect.poll(() => readModelCaret(page)).toBe(7); // start of the new (second) block

  // --- Backspace at start of second block -> MERGE back to one <p> "hello world" ---
  await page.keyboard.press("Backspace");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello world" }]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" hello world");
  await expect.poll(() => readModelCaret(page)).toBe(6); // caret lands at the join point

  // --- type across the join ---
  await page.keyboard.type("X");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "helloX world" }]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" helloX world");
  await expect.poll(() => readModelCaret(page)).toBe(7);

  // --- the whole point: nothing escaped our preventDefault control ---
  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});
