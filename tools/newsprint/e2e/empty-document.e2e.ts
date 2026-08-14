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
// THE MAIN-EDITOR GESTURE HAS NO GATE HERE, DELETED RATHER THAN SHIPPED (2026-08-07).
//
// Three fixtures were built for it and all three passed with BOTH halves of the fix disabled --
// a green light wired to nothing, which is worse than no gate. The defect is real and was
// reproduced BY HAND on the live surface the same day; what could not be reproduced is the
// gesture through Playwright:
//
//   type content into the first block -> select-all -> one Backspace
//   =>  <div id="editor" contenteditable="true">- dwqdqw</div>
//       ownedBlocks 0, bulletMade false, toolbarOpen false,
//       and a subsequent keystroke produced ZERO transactions (record unchanged, txnCount 28)
//
// Each failed fixture taught the same lesson in a new disguise: the harness's `typeInto` clicks
// #editor, whose 12vh bottom padding puts the caret in empty space; and a select-all over an
// already-empty doc covers nothing, so the marker survives. Placing the caret by script and
// typing first STILL did not reproduce, so something about a real browser's own select-all
// remains unmodelled here.
//
// The live-drive receipt in docs/empty-document-data-loss-finding.md is the evidence for this
// gesture until someone finds a fixture that discriminates. Do not add one back without
// mutating the fix and watching it go red first.

// GREEN as of 2026-08-07. This was `test.fail()` for exactly one commit, and it alarmed the day
// it started passing -- which is what that marker is for. What closed it was refusing DECLINED
// DELETES as well as declined inserts: the browser's own Backspace over a full-document
// selection was removing the <p> element, so the emptying never went through `commit` and the
// txn loop's repair never saw it.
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
  } finally { await s.stop(); }
});


// THE COMPOSER, VIA THE MAIN EDITOR'S SEQUENCE. The gate above covers one Backspace in a
// composer born empty. It does NOT cover content -> select-all -> Backspace, which is the
// sequence that broke the document surface -- and a fix verified only against the narrower
// gesture would leave this one standing. Reported still-broken by the owner 2026-08-07 after the
// document surface was confirmed fixed, which is exactly the gap this closes.
test("the composer survives content, select-all and Backspace", async ({ page }) => {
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
    await page.keyboard.type("dwqdqw", { delay: 20 });
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");

    expect(await ownedBlocks(page, ".composer-input"),
      "the composer was emptied of blocks by select-all + Backspace").toBe(1);

    await page.keyboard.type("a reply that must survive", { delay: 20 });
    await page.locator(".composer-send").click();
    await expect.poll(() => zettelRead(s, true), { timeout: 10_000 })
      .toContain("a reply that must survive");
  } finally { await s.stop(); }
});

// Imported late so the helper reads naturally above.
import { zettel } from "./harness.ts";
const zettelRead = (s: Session, comments = false): string =>
  zettel(comments ? ["read", s.rec, "--comments"] : ["read", s.rec], s.home).stdout;
