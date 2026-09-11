// ⌘P IN A REAL BROWSER. Three things no unit test can see: the key beating the browser's own
// Print, the caret coming back to the selection it left, and a passage row actually bringing the
// paragraph back on screen.
import { expect, test, type Page } from "@playwright/test";
import { startSession, zettel, type Session } from "./harness.ts";

const ready = async (page: Page, session: Session): Promise<void> => {
  await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect
    .poll(() => page.locator("#editor").evaluate((el) => el instanceof HTMLElement && el.isContentEditable), { timeout: 15_000 })
    .toBe(true);
  await expect(page.locator("#zoom-topbar .zoom-crumb-here")).toHaveText("r", { timeout: 15_000 });
};

const run = (session: Session, ...args: string[]): string => {
  const result = zettel(["--agent", session.seat, ...args], session.home);
  expect(result.status, result.stderr || result.stdout).toBe(0);
  return result.stdout;
};

test("⌘P finds a record, a passage and a conversation, and gives the caret back", async ({ page }, info) => {
  const session = await startSession({ prefix: "quick-find-zoom-", seat: "agent" });
  try {
    const passage = "It has a short circulating half-life of 4-6 minutes.";
    run(session, "append", session.rec, [
      "Insulin is a peptide hormone.",
      passage,
      ...Array.from({ length: 25 }, (_, i) => `Filler paragraph ${i}, long enough to push the passage off screen. ${"More words. ".repeat(10)}`),
    ].join("\n\n"));
    const handles = run(session, "read", session.rec, "--handles").split("\n");
    const block = handles.find((line) => line.includes("peptide hormone"))!.trim().split(/\s+/)[0]!;
    run(session, "comment", session.rec, block, "Is the half-life per injection?");
    // A second record, so "in N records" has something to count and a record row has somewhere to go.
    const other = `${session.home}/halves.zettel`;
    expect(zettel(["init", other, "--agent", session.seat], session.home).status).toBe(0);
    expect(zettel(["--agent", session.seat, "append", other, "Half-lives and dosing."], session.home).status).toBe(0);

    await ready(page, session);
    const sheet = page.locator("#zoom-find");
    await expect(sheet).toBeHidden();

    // The finder reads the sidebar's rows rather than fetching its own, so the precondition is
    // that the sidebar has them: this waits for the list the finder will be quoting.
    await expect(page.locator(".zoom-doc-row").first()).toBeVisible({ timeout: 15_000 });

    // NOTHING TYPED IS THE RECORD LIST — direction A, inside direction B.
    await page.keyboard.press("ControlOrMeta+p");
    await expect(sheet).toBeVisible();
    await expect(page.locator(".zoom-find-row[data-kind='record']").first()).toBeVisible();

    // TYPING REACHES THE PASSAGE AND THE CONVERSATION IN THE OPEN RECORD.
    await page.locator(".zoom-find-input").fill("half-life");
    await expect(page.locator(".zoom-find-row[data-kind='passage']")).toHaveCount(1);
    await expect(page.locator(".zoom-find-row[data-kind='conversation']")).toHaveCount(1);
    await expect(page.locator(".zoom-find-hit").first()).toHaveText("half-life");
    // A LAYOUT RECEIPT, deliberately additional to the assertions above: the four kinds in one
    // list is a design claim, and a claim about a list's look is worth a picture beside its gates.
    await page.screenshot({ path: info.outputPath("quick-find-open.png") });

    // A PASSAGE BRINGS THE PARAGRAPH BACK, rather than opening an empty chooser.
    await page.mouse.wheel(0, 4000);
    await page.locator(".zoom-find-row[data-kind='passage']").click();
    await expect(sheet).toBeHidden();
    await expect.poll(async () => {
      const box = await page.locator("#editor [data-z]", { hasText: "half-life of 4-6" }).first().boundingBox();
      const height = page.viewportSize()?.height ?? 0;
      return box !== null && box.y > 0 && box.y < height;
    }, { timeout: 5000 }).toBe(true);
    expect(new URL(page.url()).hash).toBe("");
  } finally { await session.stop(); }
});

test("⌘P beats Print, and Escape returns the caret to the words it left", async ({ page }) => {
  const session = await startSession({ prefix: "quick-find-caret-", seat: "agent" });
  try {
    run(session, "append", session.rec, "Select these words before reaching for the finder.");
    await ready(page, session);

    // A real selection in the prose, the way a reader has one when they reach for ⌘P.
    await page.locator("#editor").evaluate((host) => {
      const block = [...host.querySelectorAll("[data-z]")].find((n) => n.textContent?.includes("Select these words"))!;
      const text = block.firstChild!;
      const range = document.createRange();
      range.setStart(text, 7);
      range.setEnd(text, 18);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      (host as HTMLElement).focus();
    });
    const before = await page.evaluate(() => window.getSelection()!.toString());
    expect(before).toBe("these words");

    // PRINT IS NOT WHAT HAPPENS. A print dialog would block every later command in this scene, so
    // reaching the assertions below at all is itself the evidence the page consumed the key.
    await page.keyboard.press("ControlOrMeta+p");
    await expect(page.locator("#zoom-find")).toBeVisible();
    await expect(page.locator(".zoom-find-input")).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(page.locator("#zoom-find")).toBeHidden();
    await expect.poll(() => page.evaluate(() => window.getSelection()!.toString())).toBe("these words");
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("editor");
    // ONE ESCAPE, ONE EFFECT: closing the finder did not also climb a level.
    expect(new URL(page.url()).hash).toBe("");
  } finally { await session.stop(); }
});
