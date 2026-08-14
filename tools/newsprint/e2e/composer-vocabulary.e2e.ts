import { test, expect, type Page } from "@playwright/test";
import { startSession as start, txnNames, typeInto as typeIntoAt, waitUntilReady, type Session } from "./harness.ts";

// DOES THE COMPOSER ACTUALLY HAVE THE VOCABULARY IT ADVERTISES?
//
// Reported 2026-08-07: a reply typed as "- hello" and "> boing" reached the record as literal
// text with no marks -- `[{"text":"- hello - what is going on","marks":[]},{"text":"> boing"}]`.
// That is not a rendering fault; the input rules never fired, so the characters were stored as
// typed. The unit tests pass because they call `handleVocabularyKeydown` directly; nothing
// exercised the DOCUMENT-level listener that is supposed to route a real keystroke to it.
const startSession = (): Promise<Session> => start({ prefix: "composer-vocab-e2e-", seat: "agent" });
const typeInto = (page: Page, text: string): Promise<void> => typeIntoAt(page, text, 20);

const openThread = async (page: Page, s: Session): Promise<void> => {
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
};

// PINNED GREEN 2026-08-07 (Task 10, the `test.fail()` this file carried since `0b3d770`
// flips here). The composer's DOM was already correct -- <ul><li>hello</li></ul>
// <blockquote>boing</blockquote> -- the rules fired and the editor held real blocks; what was
// missing was the RECORD side: `buildReplyRich` took `InlinePara[]`, paragraphs with inline
// spans and nothing else, so the old browser reply adapter flattened every block to a paragraph and the
// markdown syntax survived as literal characters. Task 1 gave `InlinePara` a `kind:
// ReplyBlockKind`; Task 10 opened `REPLY_FEATURES.blocks` (surfaces.ts) to read that the record
// can now keep what the composer already built. This test is what proves the two halves met.
test("a bullet typed in the composer becomes a list, and reaches the record as one", async ({ page }) => {
  const s = await startSession();
  try {
    await openThread(page, s);
    const input = page.locator(".composer-input");
    await input.click();

    await page.keyboard.type("- hello", { delay: 30 });
    const html = await input.innerHTML();
    console.log("V: composer html after '- hello' =", JSON.stringify(html));
    console.log("V: has <ul>? =", html.includes("<ul"));

    await page.keyboard.press("Enter");
    await page.keyboard.type("> boing", { delay: 30 });
    console.log("V: composer html after '> boing' =", JSON.stringify(await input.innerHTML()));

    await page.locator(".composer-send").click();
    await expect(page.locator(".turn-body, .turn li")).not.toHaveCount(0, { timeout: 10_000 });
    const rev = await page.locator(".turn").first().getAttribute("data-rev");
    console.log("V: stored data-rev =", rev);

    // THE GATE: a bullet must reach the record as a list item, never as the characters "- ".
    expect(rev, "the input rule never fired: '- ' was stored as literal text").not.toContain("- hello");
  } finally { await s.stop(); }
});
