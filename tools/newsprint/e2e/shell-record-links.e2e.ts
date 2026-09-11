import { expect, test } from "@playwright/test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { selectorFor } from "../web/thread-class.ts";
import { heldRootOf, startSession, waitUntilReady, zettel } from "./harness.ts";

const handleFor = (record: string, home: string, words: string): string => {
  const read = zettel(["read", record, "--handles"], home);
  expect(read.status, read.stderr || read.stdout).toBe(0);
  const line = read.stdout.split("\n").find((candidate) => candidate.includes(words));
  if (line === undefined) throw new Error(`no block contains ${JSON.stringify(words)}:\n${read.stdout}`);
  return line.trim().split(/\s+/)[0]!;
};

const threadFrom = (stdout: string): string => {
  const handle = /thread (\S+)/.exec(stdout)?.[1];
  if (handle === undefined) throw new Error(`no thread handle in:\n${stdout}`);
  return handle;
};

test("the default shell follows, offers, completes, cites, and addresses passages", async ({ page, context }) => {
  const session = await startSession({ prefix: "shell-record-links-e2e-", seat: "agent" });
  try {
    const other = join(session.home, "other.zettel");
    const born = zettel(["init", other, "--agent", session.seat], session.home);
    expect(born.status, born.stderr || born.stdout).toBe(0);
    expect(zettel(["append", "--agent", session.seat, other, "# Other record\n\nArrived without a reload."], session.home).status).toBe(0);
    expect(zettel(["append", "--agent", session.seat, session.rec,
      "# Record links\n\nFollow [[other]]. Offer [[missing]].\n\nComplete here: \n\nPassage with a conversation."], session.home).status).toBe(0);
    const passage = handleFor(session.rec, session.home, "Passage with a conversation");
    const comment = zettel(["comment", "--agent", "cc/asker", session.rec, passage, "Read this passage closely."], session.home);
    expect(comment.status, comment.stderr || comment.stdout).toBe(0);
    const thread = threadFrom(comment.stdout);

    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: session.origin });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => page.locator("#editor").evaluate((element) => element instanceof HTMLElement && element.isContentEditable)).toBe(true);
    await expect(page.locator(".record-link", { hasText: "[[other]]" })).toBeVisible();
    await expect(page.locator(".record-link-dangling", { hasText: "[[missing]]" })).toBeVisible();
    await page.screenshot({ path: "/private/tmp/shell-record-links-reading.png", fullPage: true });

    const missing = join(heldRootOf(session.home), "missing.zettel");
    expect(existsSync(missing)).toBe(false);
    await page.locator(".record-link-dangling", { hasText: "[[missing]]" }).click();
    await expect(page.locator("#record-link-offer")).toContainText("Nothing is created until you choose Create record");
    expect(existsSync(missing)).toBe(false);
    await page.screenshot({ path: "/private/tmp/shell-record-links-offer.png", fullPage: true });
    await page.getByRole("button", { name: "Create record" }).click();
    await expect(page).toHaveURL(new RegExp(`/missing/\\?as=${encodeURIComponent(session.seat)}`));
    await expect(page.locator("#birth-receipt")).toBeVisible();
    expect(existsSync(missing)).toBe(true);
    await page.locator("#go-back").click();
    await expect(page).toHaveURL(new RegExp(`/r/\\?as=${encodeURIComponent(session.seat)}`));
    await page.locator("#birth-receipt-dismiss").click();

    const completionLine = page.locator("#editor p").filter({ hasText: "Complete here:" });
    await completionLine.click();
    await page.keyboard.press("End");
    await page.keyboard.type("[[oth");
    await expect(page.locator("#record-link-completion")).toBeVisible();
    await expect(page.locator("#record-link-completion")).toContainText("Other record");
    await page.screenshot({ path: "/private/tmp/shell-record-links-row-25-light.png", fullPage: true });
    await page.keyboard.press("Enter");
    await expect(completionLine).toContainText("[[other]]");

    await page.evaluate(() => { (window as unknown as { __shellStayed?: boolean }).__shellStayed = true; });
    await page.locator(".record-link", { hasText: "[[other]]" }).first().click();
    await expect(page).toHaveURL(new RegExp(`/other/\\?as=${encodeURIComponent(session.seat)}`));
    await expect(page.locator("#editor")).toContainText("Arrived without a reload");
    expect(await page.evaluate(() => (window as unknown as { __shellStayed?: boolean }).__shellStayed)).toBe(true);
    await expect(page.locator(".backlinks-foot a", { hasText: "r" }).first()).toBeVisible({ timeout: 20_000 });
    await page.locator("#go-back").click();
    await expect(page).toHaveURL(new RegExp(`/r/\\?as=${encodeURIComponent(session.seat)}`));

    await page.locator(`#margin .margin-row[data-thread="${thread}"]`).click();
    await expect(page).toHaveURL((url) => decodeURIComponent(url.hash.slice(1)) === passage);
    await expect(page.locator("#passage-link-tools")).toBeVisible();
    await page.locator("#copy-passage-link").click();
    await expect(page.locator("#passage-link-status")).toHaveText("Passage link copied.");
    await page.locator("#settings > summary").click();
    await page.locator("#theme-toggle").click();
    await page.locator("#theme-toggle").click();
    await page.locator(`#editor ${selectorFor(thread)}`).hover();
    await expect(page.locator(".anchor-preview")).toContainText("Read this passage closely.");
    await page.screenshot({ path: "/private/tmp/shell-passage-row-27-dark.png", fullPage: true });

    await page.locator(".record-link", { hasText: "[[other]]" }).first().click();
    await expect(page).toHaveURL(new RegExp(`/other/\\?as=${encodeURIComponent(session.seat)}`));
    await page.locator("#go-back").click();
    await expect(page).toHaveURL((url) => url.pathname === "/r/" && decodeURIComponent(url.hash.slice(1)) === passage);
    await expect(page.locator("#editor")).toContainText("Passage with a conversation.");
    await expect(page.locator("#passage-link-tools")).toBeVisible();
  } finally {
    await session.stop();
  }
});
