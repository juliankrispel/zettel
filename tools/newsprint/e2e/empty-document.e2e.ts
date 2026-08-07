import { test, expect, type Page } from "@playwright/test";
import { startSession as start, txnNames, typeInto as typeIntoAt, waitUntilReady, type Session } from "./harness.ts";

// THE GESTURE GATE for the empty-doc invariant. Real Chromium only, and that is not a
// preference: jsdom does not perform a `deleteContentBackward` -- it dispatches the event and
// changes nothing -- so a backspace test there passes while the defect stands. The INVARIANT is
// unit-gated in packages/editor/src/empty-document.test.ts; what is gated here is the keystroke
// that reaches it.
//
// Every assertion reads what the surface OWNS (block elements carrying `data-z`, and the record
// itself), never `textContent`. The defect's whole signature is that the screen looks right
// while the model is empty, so asserting on rendered text would pass while it stands.
const startSession = (): Promise<Session> => start({ prefix: "empty-doc-e2e-", seat: "agent" });
const typeInto = (page: Page, text: string): Promise<void> => typeIntoAt(page, text, 20);

/** Blocks the MODEL owns: rendered elements carrying the model's own `data-z` key. */
const ownedBlocks = (page: Page, host: string): Promise<number> =>
  page.locator(`${host} > [data-z]`).count();

// !! THIS HALF DOES NOT YET DISCRIMINATE -- verified, not assumed: it passes with the repair
// disabled. The gesture reproduces BY HAND on the live surface (2026-08-07: type into an empty
// record, select-all, one Backspace -> `<div id="editor" contenteditable="true">` with zero
// data-z children), so the defect is real; this fixture is not yet reaching it. The composer
// half below DOES discriminate and is the working gate. Do not read a green here as proof.
test("backspacing an emptied document leaves a block the model owns, and typing lands in it", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    await typeInto(page, "one line");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);

    // NO click before the select-all. `#editor` carries 12vh of bottom padding, so clicking its
    // centre lands in empty space below the prose and moves the caret somewhere the gesture does
    // not start from. Typing already left the caret in the right place -- which is exactly how a
    // person reaches this, and an earlier version of this gate clicked first and therefore
    // measured a sequence that does not fail.

    // THE EXACT SEQUENCE, confirmed by driving the live surface 2026-08-07: select-all WITH
    // CONTENT, then ONE Backspace. The content is what makes it: a select-all over an already
    // empty doc covers nothing, the marker survives, and the defect does not appear -- which is
    // how an earlier version of this gate tested a different thing and drew the wrong conclusion.
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");

    // Before the invariant this left `<div id="editor" contenteditable="true"></div>` -- a bare
    // host with no block the model owns, into which the browser then accepts raw text nodes.
    expect(await ownedBlocks(page, "#editor"),
      "the doc was emptied of blocks -- there is now a caret position the model does not own").toBe(1);

    // And what is typed next reaches the RECORD, which is the only layer with no way to look
    // right by accident.
    await page.keyboard.type("kept after backspace", { delay: 20 });
    await expect.poll(
      () => zettelRead(s),
      { timeout: 10_000 },
    ).toContain("kept after backspace");
  } finally { s.stop(); }
});

test("the same keystroke in the comment composer keeps a block the model owns", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    await typeInto(page, "Somewhere in this sentence a phrase gets its own thread");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);

    const phrase = "gets its own thread";
    const box = await page.evaluate((needle) => {
      const p = [...document.querySelectorAll("#editor p")].find((x) => (x.textContent ?? "").includes(needle))!;
      const t = p.firstChild as Text;
      const from = t.data.indexOf(needle);
      const to = from + needle.length;
      const r1 = document.createRange(); r1.setStart(t, from); r1.setEnd(t, from + 1);
      const r2 = document.createRange(); r2.setStart(t, to - 1); r2.setEnd(t, to);
      const a = r1.getBoundingClientRect(); const b = r2.getBoundingClientRect();
      return { startX: a.left, startY: a.top + a.height / 2, endX: b.right, endY: b.top + b.height / 2 };
    }, phrase);
    await page.mouse.move(box.startX, box.startY);
    await page.mouse.down();
    await page.mouse.move(box.endX, box.endY, { steps: 8 });
    await page.mouse.up();
    await page.locator("button[aria-label='Comment on selection']").click();
    await expect(page.locator("#pane")).toBeVisible();

    const input = page.locator(".composer-input");
    await input.click();
    await page.keyboard.press("Backspace"); // the reported first keystroke, in a composer born empty
    expect(await ownedBlocks(page, ".composer-input"),
      "the composer lost its only block, so typing would not reach the model").toBe(1);

    await page.keyboard.type("a reply that must survive", { delay: 20 });
    await page.locator(".composer-send").click();
    await expect.poll(() => zettelRead(s, true), { timeout: 10_000 })
      .toContain("a reply that must survive");
  } finally { s.stop(); }
});

// Imported late so the helper reads naturally above.
import { zettel } from "./harness.ts";
const zettelRead = (s: Session, comments = false): string =>
  zettel(comments ? ["read", s.rec, "--comments"] : ["read", s.rec], s.home).stdout;
