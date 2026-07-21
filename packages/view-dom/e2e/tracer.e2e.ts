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
      touched(): number;
      removed(): number;
    };
    __materialize(): string;
    __offsetOf(agent: string, counter: number): number | null;
  }
}

// The demo's middle block (see ../demo/entry.ts) -- 64 characters, sized so
// its OWN text fills exactly one sumTree leaf (LEAF_TARGET, sumtree.ts) with
// nothing else sharing it. Duplicated here (not imported) because entry.ts is
// bundled for the BROWSER (via esbuild) while this file runs under Node's
// Playwright test runner; keeping the literal in both places with a shared
// comment is simpler than wiring a shared module across that boundary.
const MID_TEXT = "second paragraph, sized to fill exactly one sumTree leaf (64)!!!";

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

// The demo's 2nd/3rd blocks (see ../demo/entry.ts): untouched by every step of the
// type/split/merge scenario below (which only ever edits block 1), so they appear
// verbatim at the tail of every `blockTexts`/`__materialize` expectation in this
// test -- appending them here once, instead of repeating the literals at each
// assertion, keeps the per-step expected values focused on what's actually
// changing.
const TAIL_BLOCKS = [
  { tag: "p", text: MID_TEXT },
  { tag: "p", text: "third paragraph" },
];
const TAIL_MATERIALIZE = " " + MID_TEXT + " third paragraph"; // marker10-space + MID_TEXT + marker100-space + text

test("co-ownership loop: type, split, merge, type across the join — DOM/model/caret agree, 0 escapes", async ({
  page,
}) => {
  await page.goto("/");
  const host = page.locator("#editor");
  await expect(host).toHaveAttribute("contenteditable", "true");

  // --- initial doc: <p data-z="base:0">hello</p> + the 2 untouched tail blocks (sumTree) ---
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello" }, ...TAIL_BLOCKS]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" hello" + TAIL_MATERIALIZE);

  // --- place caret at end of "hello" (model offset 6) ---
  // Click block 1 specifically, not the #editor host: with 3 blocks now in the doc, a
  // click on the host's own (empty) area can land the browser's caret in whichever
  // block is closest to the click point (no longer necessarily block 1, unlike the
  // original single-block doc where host and block 1 were the same click target).
  await page.locator('[data-z="base:0"]').click();
  await page.keyboard.press("End");
  await expect.poll(() => readModelCaret(page)).toBe(6);

  // --- type " world" -> block 1 becomes "hello world" ---
  await page.keyboard.type(" world");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello world" }, ...TAIL_BLOCKS]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" hello world" + TAIL_MATERIALIZE);
  await expect.poll(() => readModelCaret(page)).toBe(12);

  // --- move caret to right after "hello" (model offset 6): Home, then 5x Right ---
  await page.keyboard.press("Home");
  await expect.poll(() => readModelCaret(page)).toBe(1);
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await expect.poll(() => readModelCaret(page)).toBe(6);

  // --- press Enter mid-text -> block 1 splits into TWO <p>: "hello" / " world" ---
  await page.keyboard.press("Enter");
  await expect.poll(() => blockTexts(page)).toEqual([
    { tag: "p", text: "hello" },
    { tag: "p", text: " world" },
    ...TAIL_BLOCKS,
  ]);
  await expect
    .poll(() => page.evaluate(() => window.__materialize()))
    .toBe(" hello" + " " + " world" + TAIL_MATERIALIZE); // marker0-space + "hello" + new-marker-space + " world"
  await expect.poll(() => readModelCaret(page)).toBe(7); // start of the new (second) block

  // --- Backspace at start of second block -> MERGE back to one <p> "hello world" ---
  await page.keyboard.press("Backspace");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello world" }, ...TAIL_BLOCKS]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" hello world" + TAIL_MATERIALIZE);
  await expect.poll(() => readModelCaret(page)).toBe(6); // caret lands at the join point

  // --- type across the join ---
  await page.keyboard.type("X");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "helloX world" }, ...TAIL_BLOCKS]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" helloX world" + TAIL_MATERIALIZE);
  await expect.poll(() => readModelCaret(page)).toBe(7);

  // --- the whole point: nothing escaped our preventDefault control ---
  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

// M3.1a headline: the incremental loop in real Chromium. A same-length edit inside
// the MIDDLE block must touch exactly that block's DOM element -- not block 1's, not
// block 3's -- proving reconcile()'s O(dirty) behavior end-to-end, not just under
// jsdom (see packages/view-dom/src/incremental-gate.test.ts's Gate 1, the same
// fixture shape driven through vitest instead of a real browser).
//
// Verified leaf layout for the demo's start doc (see ../demo/entry.ts):
//   leaf0 = [marker(base:0), text("hello"), marker(base:10)]  -- 7 atoms (blocks 1+2's marker)
//   leaf1 = [text(MID_TEXT)]                                  -- 64 atoms, block 2's text ALONE
//   leaf2 = [marker(base:100), text("third paragraph")]       -- 16 atoms (block 3)
// leaf1 is exactly full (64 == sumTree's LEAF_TARGET), so the edit below is a
// same-length-preserving DELETE, not an insert: an insert would push it to 65 and
// force a leaf split (a structural change that dirties more than the edited block --
// see incremental-gate.test.ts's Gate 1 comment on why the fixture there does the
// same thing). A delete only tombstones a position -- the leaf's full length never
// changes -- so it can never trigger that split.
test("incremental loop: a same-length edit inside the MIDDLE block touches exactly 1 block (O(dirty), real Chromium) — other blocks + escapes unaffected", async ({
  page,
}) => {
  await page.goto("/");
  const host = page.locator("#editor");

  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello" }, ...TAIL_BLOCKS]);

  // --- place caret at domOffset 30 inside block 2's text (interior -- clear of both
  // neighboring leaves' boundaries), via Home + 30x Right for a deterministic landing
  // spot regardless of where the click itself resolved ---
  const block2 = host.locator('[data-z="base:10"]');
  await block2.click();
  await page.keyboard.press("Home");
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight");

  // block 2's content starts right after its marker (model offset 6 -> +1 = 7); +30 domOffset.
  const caretBefore = 7 + 30; // 37
  await expect.poll(() => readModelCaret(page)).toBe(caretBefore);

  // --- Backspace: removes exactly 1 character (MID_TEXT[29], the 2nd "l" in "fill") ---
  await page.keyboard.press("Backspace");

  const expectedMid = MID_TEXT.slice(0, 29) + MID_TEXT.slice(30);
  await expect.poll(() => blockTexts(page)).toEqual([
    { tag: "p", text: "hello" },
    { tag: "p", text: expectedMid },
    { tag: "p", text: "third paragraph" },
  ]);
  await expect
    .poll(() => page.evaluate(() => window.__materialize()))
    .toBe(" hello " + expectedMid + " third paragraph");
  await expect.poll(() => readModelCaret(page)).toBe(caretBefore - 1);

  // --- THE headline: exactly one block's DOM was patched, none removed ---
  const touched = await page.evaluate(() => window.__editor.touched());
  const removed = await page.evaluate(() => window.__editor.removed());
  expect(touched).toBe(1);
  expect(removed).toBe(0);

  // --- still fully controlled: nothing escaped our preventDefault ---
  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});
