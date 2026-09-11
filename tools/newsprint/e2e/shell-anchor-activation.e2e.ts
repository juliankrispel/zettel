import { expect, test, type Locator, type Page } from "@playwright/test";
import { startSession, txnNames, zettel } from "./harness.ts";

const handleFor = (record: string, home: string, words: string): string => {
  const read = zettel(["read", record, "--handles"], home);
  expect(read.status, read.stderr || read.stdout).toBe(0);
  const row = read.stdout.split("\n").find((line) => line.includes(words));
  if (row === undefined) throw new Error(`no block contains ${JSON.stringify(words)}:\n${read.stdout}`);
  return row.trim().split(/\s+/)[0]!;
};

const threadFrom = (stdout: string): string => {
  const handle = /thread (\S+)/.exec(stdout)?.[1];
  if (handle === undefined) throw new Error(`no thread handle in:\n${stdout}`);
  return handle;
};

const comment = (record: string, home: string, block: string, body: string): string => {
  const result = zettel(["--agent", "cc/asker", "comment", record, block, body], home);
  expect(result.status, result.stderr || result.stdout).toBe(0);
  return threadFrom(result.stdout);
};

const clickText = async (page: Page, target: Locator): Promise<void> => {
  const box = await target.boundingBox();
  if (box === null) throw new Error("decorated text has no click point");
  await page.mouse.click(box.x + Math.min(12, box.width / 2), box.y + box.height / 2);
};

const caretIsInside = (target: Locator): Promise<boolean> => target.evaluate((element) => {
  const selection = getSelection();
  return selection?.isCollapsed === true && element.contains(selection.anchorNode);
});

test("anchored text opens its card from click or Enter without stealing the caret or writing", async ({ page }) => {
  const session = await startSession({ prefix: "shell-anchor-activation-e2e-", seat: "agent" });
  try {
    const appended = zettel(["--agent", session.seat, "append", session.rec, [
      "# Anchor activation",
      "A click on this decorated passage opens its conversation.",
      "A caret in this keyboard passage opens its conversation on Enter.",
      "Plain text leaves the open conversation alone.",
      "This overlapping passage carries two conversations.",
    ].join("\n\n")], session.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);

    const clicked = comment(
      session.rec, session.home, handleFor(session.rec, session.home, "decorated passage"), "Opened by click.",
    );
    const keyboard = comment(
      session.rec, session.home, handleFor(session.rec, session.home, "keyboard passage"), "Opened by Enter.",
    );
    const overlapBlock = handleFor(session.rec, session.home, "overlapping passage");
    const overlapOne = comment(session.rec, session.home, overlapBlock, "First overlapping thread.");
    const overlapTwo = comment(session.rec, session.home, overlapBlock, "Second overlapping thread.");
    const recordPost = zettel(["--agent", "cc/poster", "post", session.rec, "A record-scoped thread."], session.home);
    expect(recordPost.status, recordPost.stderr || recordPost.stdout).toBe(0);
    const recordThread = threadFrom(recordPost.stdout);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => page.locator("#editor").evaluate((element) => element instanceof HTMLElement && element.isContentEditable)).toBe(true);

    const margin = page.locator("#margin");
    const clickedAnchor = page.locator(`[class~="zthread-${clicked}"]`).first();
    const keyboardAnchor = page.locator(`[class~="zthread-${keyboard}"]`).first();
    const overlapAnchor = page.locator(
      `[class~="zthread-${overlapOne}"][class~="zthread-${overlapTwo}"]`,
    ).first();
    await expect(page.locator("#editor .zthread[tabindex]")).toHaveCount(0);
    const beforeTransactions = txnNames(session.rec);
    const beforeScroll = await page.evaluate(() => scrollY);

    await clickText(page, clickedAnchor);
    await expect(margin.locator(`.margin-card[data-thread="${clicked}"]`)).toBeVisible();
    await expect(clickedAnchor).toHaveClass(/zthread-active/);
    expect(await caretIsInside(clickedAnchor)).toBe(true);
    await expect(page.locator("#editor")).toBeFocused();
    expect(await page.evaluate(() => scrollY)).toBe(beforeScroll);
    await expect(margin.locator(`.margin-card[data-thread="${recordThread}"]`)).toHaveCount(0);
    await test.info().attach("anchor-activation-receipt", {
      body: await page.screenshot(),
      contentType: "image/png",
    });

    const plain = page.getByText("Plain text leaves the open conversation alone.", { exact: true });
    await clickText(page, plain);
    await expect(margin.locator(`.margin-card[data-thread="${clicked}"]`)).toBeVisible();

    await keyboardAnchor.evaluate((element) => {
      (document.getElementById("editor") as HTMLElement).focus();
      const range = document.createRange();
      range.setStart(element.firstChild!, 2);
      range.collapse(true);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.keyboard.press("Enter");
    await expect(margin.locator(`.margin-card[data-thread="${keyboard}"]`)).toBeVisible();
    await expect(keyboardAnchor).toHaveClass(/zthread-active/);
    expect(await caretIsInside(keyboardAnchor)).toBe(true);

    await clickText(page, overlapAnchor);
    await expect(margin.locator(".margin-cluster")).toHaveAttribute("aria-expanded", "true");
    await expect(margin.locator(`.margin-row[data-thread="${overlapOne}"]`)).toBeVisible();
    await expect(margin.locator(`.margin-row[data-thread="${overlapTwo}"]`)).toBeVisible();
    await expect(margin.locator(".margin-filter-count")).toHaveCount(0);
    expect(await caretIsInside(overlapAnchor)).toBe(true);
    expect(txnNames(session.rec)).toEqual(beforeTransactions);
  } finally {
    await session.stop();
  }
});
