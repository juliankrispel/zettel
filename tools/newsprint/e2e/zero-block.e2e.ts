import { expect, test, type Page } from "@playwright/test";
import { startSession, txnNames, zettel, type Session } from "./harness.ts";

// THE ZERO-BLOCK STATE, REACHED BY EMPTYING A RECORD DOWN TO ITS LAST BLOCK.
//
// Reported by the owner three times across two days, most precisely on 2026-09-14: "I backspace
// the last character in an empty document and then get into a state where none of the regular
// editor functionality (like markdown shortcuts) work anymore and nothing saves. It's almost like
// the editor was unmounted and now I'm just editing an uncontrolled contenteditable."
//
// That description is exact. The model loses its last block, the DOM keeps a bare contenteditable,
// and every later keystroke lands in DOM the offset map does not describe — so input rules never
// fire and no transaction is ever written. ADR 023 calls this a SECOND SOURCE OF DOCUMENT TRUTH.
//
// WHY IT KEEPS COMING BACK: each fix has closed the shape that was reported, not the class.
// 0.137.3 added a keydown guard for WebKit's missing `beforeinput`, and gated it on
// `bi.type === "paragraph"`. Measured the same day, Backspace at the start of the LONE remaining
// element of a contenteditable:
//
//             lone empty p   lone empty h2   lone empty blockquote   lone empty pre   lone li
//   chromium   beforeinput    beforeinput     beforeinput             beforeinput      beforeinput
//   webkit     NONE           NONE            NONE                    NONE             beforeinput
//
// Four cells are silent in WebKit and one was guarded. A Colophon record's first block is its H1
// HEADLINE, so the cell a reader actually reaches is the heading — which is why the fix looked
// complete and the report came back.
//
// EVERY ASSERTION READS THE RECORD OR THE MODEL'S OWN DOM, never `textContent`: the whole
// signature of this defect is that the screen looks right while the model is empty.

/** Blocks the MODEL owns: rendered elements carrying the model's own key. */
const ownedBlocks = (page: Page): Promise<number> => page.locator("#editor > [data-z]").count();

const openShell = async (page: Page, session: Session): Promise<void> => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect
    .poll(() => page.locator("#editor").evaluate((el) => el instanceof HTMLElement && el.isContentEditable), { timeout: 15_000 })
    .toBe(true);
};

/** Put the caret at the very end of the document and hold Backspace until nothing is left. */
const emptyTheRecord = async (page: Page): Promise<void> => {
  await page.locator("#editor").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 300; i += 1) await page.keyboard.press("Backspace");
};

const read = (session: Session): string => zettel(["read", session.rec], session.home).stdout;

// Each case seeds a record whose LAST SURVIVING BLOCK is of a given kind, empties it with the
// keyboard, then presses Backspace once more against that lone empty block.
const SHAPES: ReadonlyArray<{ readonly name: string; readonly seed: string }> = [
  { name: "paragraph", seed: "a paragraph and nothing else" },
  // The one a reader actually meets: a record's first block is its headline.
  { name: "heading", seed: "# The headline of this record" },
  { name: "quote", seed: "> a quoted line and nothing else" },
];

for (const shape of SHAPES) {
  test(`a record emptied down to a ${shape.name} still has a model behind it`, async ({ page }) => {
    const session = await startSession({ prefix: `zero-block-${shape.name}-`, seat: "agent" });
    try {
      const seeded = zettel(["--agent", session.seat, "append", session.rec, shape.seed], session.home);
      expect(seeded.status, seeded.stderr || seeded.stdout).toBe(0);
      await openShell(page, session);

      await emptyTheRecord(page);

      // GATE 1 — the model still owns a block to type into. This is the invariant
      // packages/editor/src/empty-document.test.ts states: a projection with zero body blocks
      // renders as ONE EMPTY PARAGRAPH BACKED BY A MINTED BLOCK, so there is never a DOM position
      // a keystroke can land in that the model does not own.
      expect(await ownedBlocks(page), "the page holds no block the model owns — this is the zero-block state")
        .toBeGreaterThanOrEqual(1);

      // GATE 2 — "nothing saves", which is the harm the owner actually feels. Typing after the
      // gesture must reach the RECORD, not merely the screen.
      const before = txnNames(session.rec).length;
      await page.keyboard.type("words typed after the document was emptied");
      await expect
        .poll(() => txnNames(session.rec).length, { timeout: 10_000 })
        .toBeGreaterThan(before);
      await expect.poll(() => read(session), { timeout: 10_000 })
        .toContain("words typed after the document was emptied");

      // GATE 3 — "markdown shortcuts stop working", the owner's own test for whether the editor
      // is still live. An input rule firing proves the keystroke went through the model, because
      // nothing else can turn "## " into a heading.
      await page.keyboard.press("Enter");
      await page.keyboard.type("## a heading typed by rule");
      await expect(page.locator("#editor h2")).toContainText("a heading typed by rule");
    } finally {
      await session.stop();
    }
  });
}

// THE PATH A READER ACTUALLY TAKES. Every Colophon record begins with a headline the person types
// as "# ...", and a record born today is a single empty PARAGRAPH — the one cell 0.137.3 guards.
// The question this asks is whether the block can still BE a heading when it is the last one left:
// type a headline into a fresh record, select all, delete, then press Backspace against whatever
// remains. If the block kept its heading type, the guard does not fire and WebKit eats the element.
test("a record whose only block is a heading survives Backspace", async ({ page }) => {
  const session = await startSession({ prefix: "zero-block-lone-heading-", seat: "agent" });
  try {
    await openShell(page, session);
    await page.locator("#editor").click();
    await page.keyboard.type("# A headline and nothing else");
    await expect(page.locator("#editor h1")).toContainText("A headline and nothing else");

    // Empty it the way a person does, then one more press against the lone empty block.
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    const kindAfter = await page.locator("#editor > [data-z]").first()
      .evaluate((el) => el.tagName.toLowerCase()).catch(() => "NONE");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");

    expect(await ownedBlocks(page),
      `the page holds no block the model owns (block was <${kindAfter}> before the press)`)
      .toBeGreaterThanOrEqual(1);

    const before = txnNames(session.rec).length;
    await page.keyboard.type("typing that must reach the record");
    await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 }).toBeGreaterThan(before);
    await expect.poll(() => read(session), { timeout: 10_000 }).toContain("typing that must reach the record");
  } finally {
    await session.stop();
  }
});

// OPTION+BACKSPACE — reported by the owner 2026-09-14 after the type-guard widened: "Still
// managing to reproduce it after a bit of playing around, pressing option+backspace now."
//
// Of course: every guard in mount.ts is written `!e.metaKey && !e.ctrlKey && !e.altKey`, so a
// modified Backspace has never been seen by any of them. The table is not five cells, it is block
// types times modifiers, plus paste, drag, spellcheck and IME. This scene exists to prove the
// BACKSTOP rather than another cell: the editor must keep a model behind it no matter which
// gesture the browser performed.
for (const chord of ["Alt+Backspace", "ControlOrMeta+Backspace"] as const) {
  test(`${chord} cannot take the last block away either`, async ({ page }) => {
    const session = await startSession({ prefix: "zero-block-chord-", seat: "agent" });
    try {
      await openShell(page, session);
      await page.locator("#editor").click();
      await page.keyboard.type("# A headline that gets chopped by a chord");
      await expect(page.locator("#editor h1")).toContainText("chopped by a chord");

      // Hold the chord until the block is empty, then keep going against the lone empty block.
      for (let i = 0; i < 25; i += 1) await page.keyboard.press(chord);

      expect(await ownedBlocks(page), "the page holds no block the model owns").toBeGreaterThanOrEqual(1);

      const before = txnNames(session.rec).length;
      await page.keyboard.type("typing that must reach the record");
      await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 }).toBeGreaterThan(before);
      await expect.poll(() => read(session), { timeout: 10_000 }).toContain("typing that must reach the record");
    } finally {
      await session.stop();
    }
  });
}
