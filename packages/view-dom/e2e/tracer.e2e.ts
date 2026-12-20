import { test, expect, type Page } from "@playwright/test";
import { end, home } from "./harness.js";

// M3.0 risk-kill: proves the model-authoritative contenteditable loop in a
// REAL Chromium (not jsdom). Every action below drives the DOM through
// Playwright's real keyboard, which fires genuine `beforeinput` events --
// exactly the events mount()'s onInput handler intercepts and replays as
// model transactions. After each action we check three independent views of
// the world agree:
//   1. DOM   -- the block's tag + textContent, read via page.locator.
//   2. model -- window.__materialize() over window.__editor.getDoc().
//   3. caret -- window.getSelection() resolved to a model live-offset via
//      window.__offsetOf(peer, counter) (the block's data-z) + the DOM
//      offset within its (single, merged) text node. This is computed here
//      in the test from primitives the demo exposes -- it does not call
//      into view-dom's own internal caret-reading code -- so it is a
//      genuine independent check, not a self-consistency tautology.
//
// Finally we assert window.__probe.escapes() === 0: zero DOM mutations
// slipped past our preventDefault() control for the whole scenario.

// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
    __editor: {
      getDoc(): unknown;
      // Task 3's session undo/redo, routed here via keydown (Cmd/Ctrl+Z) --
      // exposed directly too so a test can drive it without relying solely on
      // the real keyboard gesture.
      undo(): void;
      redo(): void;
    };
    // The mount's probe (@zettel/view-dom/testing): its counters.
    __probe: {
      escapes(): number;
      bailed(): number;
      touched(): number;
      removed(): number;
      // Task 5: the valve's informational counters (valve.ts's chooseRange) --
      // `fallbacks` counts every beforeinput where getTargetRanges() reported
      // nothing (so onInput fell back to getSelection()); `multiRange` counts
      // every event with MORE than one target range. Real Chromium populates
      // getTargetRanges() (unlike jsdom, which has no such method at all --
      // see mount.ts's onInput comment), so this e2e is what actually proves
      // the "target" source arm, not just the fallback arm every jsdom-based
      // unit test is confined to.
      fallbacks(): number;
      multiRange(): number;
    };
    __materialize(): string;
    __offsetOf(peer: string, counter: number): number | null;
    // Task 6: a toolbar-less format-inspection path (see ../demo/entry.ts) --
    // attributesAt() over the current doc at a model offset, exposed so this
    // e2e can read back the mark state a Ctrl/Cmd+B/I gesture writes, without
    // view-dom having a real toolbar/format-query UI yet.
    __attributesAt(offset: number): Record<string, unknown>;
    // Task 3 (M3.2b): the Ctrl/Cmd+K link gesture's deterministic prompt
    // source (see ../demo/entry.ts) -- the e2e stages an answer here before
    // dispatching the gesture instead of a real window.prompt() dialog
    // (which would hang headless Chromium). undefined (nothing staged) reads
    // back as a cancel (null), matching promptLink's own contract.
    __nextPromptResult: string | null | undefined;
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
// only the block's `data-z` (peer:counter) + window.__offsetOf, plus the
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
    const [peer, counterStr] = el.getAttribute("data-z")!.split(":");
    const blockStart = window.__offsetOf(peer!, Number(counterStr));
    if (blockStart === null) throw new Error(`block ${peer}:${counterStr} not live`);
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
  await page.keyboard.press(end);
  await expect.poll(() => readModelCaret(page)).toBe(6);

  // --- type " world" -> block 1 becomes "hello world" ---
  await page.keyboard.type(" world");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello world" }, ...TAIL_BLOCKS]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" hello world" + TAIL_MATERIALIZE);
  await expect.poll(() => readModelCaret(page)).toBe(12);

  // --- move caret to right after "hello" (model offset 6): Home, then 5x Right ---
  await page.keyboard.press(home);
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
  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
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
  await page.keyboard.press(home);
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
  const touched = await page.evaluate(() => window.__probe.touched());
  const removed = await page.evaluate(() => window.__probe.removed());
  expect(touched).toBe(1);
  expect(removed).toBe(0);

  // --- still fully controlled: nothing escaped our preventDefault ---
  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

// M3.1b headline: real getTargetRanges() plumbing. Every test above only ever
// drives a COLLAPSED caret (a single keystroke's target range, if the browser
// even reports one, always has startContainer===endContainer with
// startOffset===endOffset there). The tests below are the first in this
// suite to put a genuine non-collapsed Selection in front of a real browser
// before firing beforeinput -- exactly the shape jsdom's InputEvent can never
// produce (it has no getTargetRanges() method at all -- see mount.ts's
// onInput comment), so this is the only place the valve's "target" source arm
// (valve.ts's chooseRange) gets proven end-to-end instead of only unit-tested
// against the getSelection() fallback arm.
//
// Each scenario reports fallbacks()/multiRange() (see the declare-global
// comment above) rather than hard-asserting them to 0: the brief's own
// framing is that a nonzero value here is a REAL FINDING to surface, not a
// bug to paper over by weakening the assertion.
const reportValveCounters = async (page: Page, label: string): Promise<void> => {
  const fallbacks = await page.evaluate(() => window.__probe.fallbacks());
  const multiRange = await page.evaluate(() => window.__probe.multiRange());
  // eslint-disable-next-line no-console
  console.log(`[valve:${label}] fallbacks=${fallbacks} multiRange=${multiRange}`);
};

test("range selection: select a word (Shift+Arrow) + type over it REPLACES the selection (not inserted alongside) — DOM/model/caret agree, 0 escapes, real getTargetRanges", async ({
  page,
}) => {
  await page.goto("/");
  const host = page.locator("#editor");
  const block1 = host.locator('[data-z="base:0"]');

  // --- select "hello" (block 1's entire content) via keyboard: Home then 5x
  // Shift+ArrowRight -- a REAL non-collapsed Selection built the same way a
  // user's Shift+Arrow gesture would, not one this test constructs by hand
  // through the DOM Range API. (Two alternatives were tried and dropped: a
  // mouse double-click proved coordinate-fragile -- the demo's bare <p> has
  // no CSS sizing, so it renders full-width and a double-click at its
  // bounding-box CENTER, Playwright's default click point, lands well past
  // the 5-character word "hello" and misses the text entirely; Shift+End
  // proved to be a DIFFERENT command from plain End on this platform --
  // verified directly: it selects to the end of the whole editable region,
  // not the end of the current line/block, a genuine Chromium/macOS
  // key-binding asymmetry unrelated to view-dom. Shift+ArrowRight has none of
  // that ambiguity and is exactly the brief's own "Shift+Arrow" option.) ---
  await block1.click();
  await page.keyboard.press(home);
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("hello");

  // --- type over the selection: "hello" must be REPLACED by "X", never left
  // in place alongside an inserted "X" ---
  await page.keyboard.type("X");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "X" }, ...TAIL_BLOCKS]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" X" + TAIL_MATERIALIZE);
  await expect.poll(() => readModelCaret(page)).toBe(2); // marker(1) + "X"(1)

  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
  await reportValveCounters(page, "type-over-selection");
});

test("range selection: select a span inside a block + Backspace removes exactly that span — DOM/model/caret agree, 0 escapes, real getTargetRanges", async ({
  page,
}) => {
  await page.goto("/");
  const host = page.locator("#editor");
  const block2 = host.locator('[data-z="base:10"]');

  // --- select MID_TEXT[10:15] ("agrap") via keyboard: Home, 10x Right to the
  // start of the span, 5x Shift+Right to extend the (real, non-collapsed)
  // Selection over it ---
  await block2.click();
  await page.keyboard.press(home);
  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(MID_TEXT.slice(10, 15));

  await page.keyboard.press("Backspace");

  const expectedMid = MID_TEXT.slice(0, 10) + MID_TEXT.slice(15);
  await expect.poll(() => blockTexts(page)).toEqual([
    { tag: "p", text: "hello" },
    { tag: "p", text: expectedMid },
    { tag: "p", text: "third paragraph" },
  ]);
  await expect
    .poll(() => page.evaluate(() => window.__materialize()))
    .toBe(" hello " + expectedMid + " third paragraph");
  await expect.poll(() => readModelCaret(page)).toBe(7 + 10); // block2 start (7) + the span's start domOffset

  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
  await reportValveCounters(page, "delete-selection");
});

test("range selection: a CROSS-BLOCK selection + Backspace merges the two blocks — DOM/model/caret agree, 0 escapes, real getTargetRanges", async ({
  page,
}) => {
  await page.goto("/");
  const host = page.locator("#editor");
  const block1 = host.locator('[data-z="base:0"]');

  await block1.click();
  await page.keyboard.press(end); // caret at model offset 6, end of "hello"

  // --- extend the selection across the block boundary into block 2's text:
  // block 1's <p> and block 2's <p> are separate DOM elements, so ONE
  // Shift+ArrowRight from the end of block 1 crosses straight to the start of
  // block 2 (the paragraph marker itself is never an addressable DOM caret
  // stop -- consistent with the existing merge scenario's Backspace-at-start
  // behavior above); 5 more consume "secon" (MID_TEXT[0:5]) ---
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowRight");
  // Not asserting the exact toString() here: crossing a block boundary may or
  // may not render as a literal "\n" in Selection.toString() depending on the
  // browser, so pin only what matters -- a real, non-collapsed selection --
  // and let the post-Backspace DOM/model assertions below do the real work.
  await expect.poll(() => page.evaluate(() => window.getSelection()?.getRangeAt(0).collapsed)).toBe(false);

  await page.keyboard.press("Backspace");

  const expectedMerged = "hello" + MID_TEXT.slice(5);
  await expect.poll(() => blockTexts(page)).toEqual([
    { tag: "p", text: expectedMerged },
    { tag: "p", text: "third paragraph" },
  ]);
  await expect
    .poll(() => page.evaluate(() => window.__materialize()))
    .toBe(" " + expectedMerged + " third paragraph");
  await expect.poll(() => readModelCaret(page)).toBe(6); // caret lands at the join point

  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
  await reportValveCounters(page, "cross-block-delete");
});

// M3.2b Task 3: the link slice's Ctrl/Cmd+K input end to end in a REAL
// browser -- select a word, Ctrl+K add a link, Ctrl+K remove it, undo the
// remove (value-exact restore), then a blocked `javascript:` URL renders an
// inert <a> (no href) rather than letting it through. Every prior link
// assertion (mount.links.test.ts) fires the keydown synthetically under
// jsdom; this is the first place the gesture is proven against a real
// Selection/Range + hit-tested DOM, matching this file's format-toggle test
// below.
test("link toggle: Ctrl+K adds a sanitized <a href>, removes it, undo value-exact-restores it, and a javascript: URL renders with no href — DOM/model/caret agree, 0 escapes, real Chromium", async ({
  page,
}) => {
  await page.goto("/");
  const host = page.locator("#editor");
  const block1 = host.locator('[data-z="base:0"]');

  // --- select "hello" (model offsets [1,6), block 1's entire content) via
  // keyboard, exactly as the format-toggle scenario below ---
  await block1.click();
  await page.keyboard.press(home);
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("hello");
  await expect.poll(() => readModelCaret(page)).toBe(1); // start of "hello"

  // --- stage the URL the demo's promptLink will be given, then Ctrl+K.
  // Control+k (not Meta+k) is what drives it in real Chromium here -- same
  // finding as the format-toggle test's Control+b/i below (the keymap's `Mod`
  // is whichever of Cmd/Ctrl the platform reports; Control is the one this
  // platform's Chromium reports). ---
  await page.evaluate(() => {
    window.__nextPromptResult = "https://example.com";
  });
  await page.keyboard.press("Control+k");

  // --- DOM: block 1 now renders <a href="https://example.com">hello</a> ---
  const addedLink = host.locator('a[href="https://example.com"]');
  await expect.poll(() => addedLink.count()).toBe(1);
  await expect.poll(() => addedLink.innerText()).toBe("hello");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello" }, ...TAIL_BLOCKS]); // tag/text unaffected by marks

  // --- model: attributesAt carries the link value across the whole word ---
  await expect.poll(() => page.evaluate(() => window.__attributesAt(1)["link"])).toBe("https://example.com");
  await expect.poll(() => page.evaluate(() => window.__attributesAt(5)["link"])).toBe("https://example.com");

  // --- caret/selection: still the whole word, not collapsed (the command
  // keeps the range, mirroring the format-toggle gesture) ---
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("hello");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.getRangeAt(0).collapsed)).toBe(false);
  await expect.poll(() => readModelCaret(page)).toBe(1);

  // --- Ctrl+K again with an empty-string result: REMOVES the link (promptLink
  // treats an empty answer as a remove, not an add of "") ---
  await page.evaluate(() => {
    window.__nextPromptResult = "";
  });
  await page.keyboard.press("Control+k");

  await expect.poll(() => host.locator("a").count()).toBe(0);
  await expect.poll(() => page.evaluate(() => window.__attributesAt(1)["link"])).toBe(undefined);
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello" }, ...TAIL_BLOCKS]);

  // --- Ctrl+Z: each link op (add, remove) is its own undo unit (one edit, one
  // group, same contract as the format-toggle marks) -- this reverts ONLY the
  // remove, restoring the link's ORIGINAL value, not just re-adding a link ---
  await page.keyboard.press("Control+z");
  await expect.poll(() => addedLink.count()).toBe(1);
  await expect.poll(() => addedLink.innerText()).toBe("hello");
  await expect.poll(() => page.evaluate(() => window.__attributesAt(1)["link"])).toBe("https://example.com");

  // --- a blocked scheme: re-select "hello" (still linked, but re-selecting
  // keeps this step deterministic rather than relying on undo's range
  // restore), stage a javascript: URL, Ctrl+K -- render.ts's safeHref() must
  // block it: an <a> still renders (so text/selection stay intact) but with
  // NO href attribute, never letting the unsafe scheme reach the DOM ---
  await block1.click();
  await page.keyboard.press(home);
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("hello");

  await page.evaluate(() => {
    window.__nextPromptResult = "javascript:alert(1)";
  });
  await page.keyboard.press("Control+k");

  await expect.poll(() => host.locator("a").count()).toBe(1);
  const blockedHref = await host.locator("a").getAttribute("href");
  expect(blockedHref).toBeNull(); // sanitized away -- no href attribute at all
  await expect.poll(() => host.locator("a").innerText()).toBe("hello"); // text intact
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello" }, ...TAIL_BLOCKS]);

  // --- nothing escaped our preventDefault control across the whole scenario ---
  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
  await reportValveCounters(page, "link-toggle-add-remove-undo-sanitize");
});

test("the undo gesture: select a word, type over it, Cmd/Ctrl+Z REVIVES the original word + restores the selection; redo re-applies — real Chromium", async ({
  page,
}) => {
  await page.goto("/");
  const host = page.locator("#editor");
  const block1 = host.locator('[data-z="base:0"]');

  // Keyboard-based word selection (Home + 5x Shift+ArrowRight) -- see the
  // identical note on the type-over test above for why a mouse dblclick and
  // Shift+End were both dropped in favor of this deterministic gesture.
  await block1.click();
  await page.keyboard.press(home);
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("hello");

  await page.keyboard.type("Y");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "Y" }, ...TAIL_BLOCKS]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" Y" + TAIL_MATERIALIZE);

  // --- Cmd/Ctrl+Z: the mount's keydown handler checks `e.metaKey ||
  // e.ctrlKey` (see mount.ts's onKeyDown), so Meta+z alone exercises it
  // regardless of the host platform's usual convention ---
  await page.keyboard.press("Meta+z");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello" }, ...TAIL_BLOCKS]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" hello" + TAIL_MATERIALIZE);
  // --- selection restored to the pre-edit span, not just a collapsed caret ---
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("hello");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.getRangeAt(0).collapsed)).toBe(false);

  // --- redo re-applies the type-over ---
  await page.keyboard.press("Meta+Shift+Z");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "Y" }, ...TAIL_BLOCKS]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" Y" + TAIL_MATERIALIZE);

  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
  await reportValveCounters(page, "undo-gesture");
});

// M3.2a capstone: the boolean-marks slice's format-toggle input (Task 4) end
// to end in a REAL browser -- select a word, Ctrl+B, Ctrl+I, then walk the
// undo stack back, checking DOM/model/caret agree at every step. Every prior
// mark assertion in this codebase (mount.marks.test.ts) runs under jsdom,
// which has no real Selection/Range rendering and no genuine nested-element
// hit-testing -- this is the first place bold/italic gets proven against an
// actual Chromium layout + selection engine.
test("format toggle: select a word, Ctrl+B bolds it, Ctrl+I nests <em> inside <strong>, undo walks both back — DOM/model/caret agree, 0 escapes, real Chromium", async ({
  page,
}) => {
  await page.goto("/");
  const host = page.locator("#editor");
  const block1 = host.locator('[data-z="base:0"]');

  // --- select "hello" (model offsets [1,6), block 1's entire content) via
  // keyboard, exactly as the range-selection scenarios above ---
  await block1.click();
  await page.keyboard.press(home);
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("hello");
  const caretStartBefore = await readModelCaret(page);
  expect(caretStartBefore).toBe(1); // start of "hello", right after block 1's marker

  // --- Ctrl+B: mount.ts's onKeyDown checks `e.metaKey || e.ctrlKey`, so
  // Control+b alone exercises it regardless of host-platform convention --
  // verified to be the signal that actually drives this gesture in real
  // Chromium (Meta+b was not needed): the keydown handler's own
  // e.preventDefault() (mount.ts:349) fires before any beforeinput would, so
  // formatBold beforeinput -- if the browser even synthesizes one for a
  // plain Ctrl+B contenteditable gesture -- never gets a chance to double
  // apply (the exactly-once `handled` guard is proven directly by
  // mount.marks.test.ts's "exactly-once" unit test; this e2e just confirms
  // the keydown arm alone is sufficient in a real browser). ---
  await page.keyboard.press("Control+b");

  // --- DOM: block 1 now renders <strong>hello</strong> ---
  await expect.poll(() => block1.locator("strong").count()).toBe(1);
  await expect.poll(() => block1.locator("strong").innerText()).toBe("hello");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello" }, ...TAIL_BLOCKS]); // tag/text unaffected by marks

  // --- model: attributesAt is bold across the whole word (marks don't move
  // positions, so the word's offsets are still [1,6)) ---
  await expect.poll(() => page.evaluate(() => window.__attributesAt(1)["bold"])).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__attributesAt(5)["bold"])).toBe(true);

  // --- caret/selection: still the whole word, not collapsed ---
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("hello");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.getRangeAt(0).collapsed)).toBe(false);
  await expect.poll(() => readModelCaret(page)).toBe(1); // selection start still resolves to the word's start

  // --- Ctrl+I on the already-bold selection: nests <em> INSIDE <strong> --
  // canonical order (strong outside, em inside), NOT a sibling ---
  await page.keyboard.press("Control+i");

  await expect.poll(() => block1.locator("strong > em").count()).toBe(1); // em is a DIRECT child of strong
  await expect.poll(() => block1.locator("strong em").innerText()).toBe("hello");
  await expect.poll(() => block1.locator("em").count()).toBe(1); // exactly one em, not duplicated
  await expect
    .poll(() => page.evaluate(() => ({ bold: window.__attributesAt(1)["bold"], italic: window.__attributesAt(1)["italic"] })))
    .toEqual({ bold: true, italic: true });
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("hello");

  // --- Ctrl+Z (1st): format ops are each their own undo unit (one edit each;
  // mount.marks.test.ts's "format op is its own undo unit" test) --
  // this reverts ONLY the last one, italic, leaving bold intact ---
  await page.keyboard.press("Control+z");
  await expect.poll(() => block1.locator("em").count()).toBe(0);
  await expect.poll(() => block1.locator("strong").count()).toBe(1);
  await expect.poll(() => block1.locator("strong").innerText()).toBe("hello");
  await expect
    .poll(() => page.evaluate(() => ({ bold: window.__attributesAt(1)["bold"], italic: window.__attributesAt(1)["italic"] })))
    .toEqual({ bold: true, italic: undefined });

  // --- Ctrl+Z (2nd): walks back one more undo unit, un-bolding too -- back
  // to plain "hello" with neither mark ---
  await page.keyboard.press("Control+z");
  await expect.poll(() => block1.locator("strong").count()).toBe(0);
  await expect.poll(() => block1.locator("em").count()).toBe(0);
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello" }, ...TAIL_BLOCKS]);
  await expect
    .poll(() => page.evaluate(() => ({ bold: window.__attributesAt(1)["bold"], italic: window.__attributesAt(1)["italic"] })))
    .toEqual({ bold: undefined, italic: undefined });

  // --- nothing escaped our preventDefault control across the whole scenario ---
  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
  await reportValveCounters(page, "format-toggle-bold-italic-undo");
});

test("within-burst coalescing: typing 3 chars + ONE Cmd/Ctrl+Z removes all 3 as a single undo unit — real Chromium", async ({
  page,
}) => {
  await page.goto("/");
  const host = page.locator("#editor");
  const block1 = host.locator('[data-z="base:0"]');

  await block1.click();
  await page.keyboard.press(end); // caret at model offset 6, end of "hello"
  await page.keyboard.type("abc"); // 3 separate keystrokes, same block, carets adjacent -> one burst
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "helloabc" }, ...TAIL_BLOCKS]);

  await page.keyboard.press("Meta+z");
  await expect.poll(() => blockTexts(page)).toEqual([{ tag: "p", text: "hello" }, ...TAIL_BLOCKS]);
  await expect.poll(() => page.evaluate(() => window.__materialize())).toBe(" hello" + TAIL_MATERIALIZE);

  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});
