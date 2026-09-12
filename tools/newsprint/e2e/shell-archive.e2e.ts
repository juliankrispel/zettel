// ARCHIVING, END TO END: the word in the pane, the claim in the record, and the record still
// readable afterwards — because archiving is about attention, never permission.
import { expect, test, type Page } from "@playwright/test";
import { startSession, txnNames, zettel, type Session } from "./harness.ts";

const ready = async (page: Page, session: Session): Promise<void> => {
  await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect(page.locator("#zoom-topbar .zoom-crumb-here")).toHaveText("r", { timeout: 15_000 });
  await expect(page.locator(".zoom-doc-row").first()).toBeVisible({ timeout: 15_000 });
};

test("a record is put away from the pane, comes back, and stays readable throughout", async ({ page }, info) => {
  const session = await startSession({ prefix: "archive-ui-", seat: "agent" });
  try {
    const other = `${session.home}/halves.zettel`;
    expect(zettel(["init", other, "--agent", session.seat], session.home).status).toBe(0);
    expect(zettel(["--agent", session.seat, "append", other, "# Half-lives\n\nA record to put away."], session.home).status).toBe(0);
    await ready(page, session);

    const away = page.locator(".zoom-doc-entry", { hasText: "Half-lives" });
    await expect(away).toHaveCount(1);
    await expect(page.locator(".zoom-doc-archived")).toHaveCount(0);

    // THE WORD IS ON THE ROW, and it is the row's sibling rather than a button inside a button.
    await away.hover();
    const posted = page.waitForResponse((r) => new URL(r.url()).pathname === "/.shelf/archive");
    await away.locator(".zoom-doc-act").click();
    // THE CLAIM IS SIGNED BY THE READER, not by the host's default seat: the receipt says whose.
    expect((await (await posted).json() as { receipt: string }).receipt)
      .toMatch(new RegExp(`^archived "halves" as ${session.seat}`));

    // It leaves the list and the terminus appears, counted.
    await expect(page.locator(".zoom-doc-entry", { hasText: "Half-lives" })).toHaveCount(0);
    const disclosure = page.locator(".zoom-doc-archived");
    await expect(disclosure).toHaveCount(1);
    await expect(page.locator(".zoom-doc-archived-count")).toHaveText("1");
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");

    // THE CLAIM IS IN A RECORD, not a flag file: the root's shelf.zettel gained a transaction.
    await expect.poll(() => txnNames(`${session.home}/shelf.zettel`).length).toBeGreaterThan(0);

    // Open in place, and the record is still a record: it opens in the centre.
    await disclosure.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    const archivedRow = page.locator(".zoom-doc-entry-archived", { hasText: "Half-lives" });
    await expect(archivedRow).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("archived-open.png") });

    // ⌘P STILL FINDS IT BY NAME, marked, and does not offer it before you type.
    await page.keyboard.press("ControlOrMeta+p");
    await expect(page.locator(".zoom-find-row", { hasText: "Half-lives" })).toHaveCount(0);
    await page.locator(".zoom-find-input").fill("half");
    const found = page.locator(".zoom-find-row", { hasText: "Half-lives" });
    await expect(found).toHaveCount(1);
    await expect(found.locator(".zoom-find-where")).toHaveText("archived");
    await page.keyboard.press("Escape");

    // ARCHIVING IS ABOUT ATTENTION: the record reads and writes exactly as before.
    await archivedRow.locator(".zoom-doc-row").click();
    await expect(page.locator("#editor")).toContainText("A record to put away.", { timeout: 15_000 });
    await expect
      .poll(() => page.locator("#editor").evaluate((el) => el instanceof HTMLElement && el.isContentEditable))
      .toBe(true);

    // And back out again — the same gesture in reverse.
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
    // THE GROUP REMEMBERS: it was opened above, so after a reload it is still open. Clicking
    // blindly here would close it — which is itself the assertion that the choice survives.
    const group = page.locator(".zoom-doc-archived");
    await expect(group).toHaveCount(1);
    await expect(group).toHaveAttribute("aria-expanded", "true");
    const restore = page.locator(".zoom-doc-entry-archived", { hasText: "Half-lives" }).locator(".zoom-doc-act");
    await expect(restore).toHaveText("restore");
    await restore.click();
    await expect(page.locator(".zoom-doc-entry", { hasText: "Half-lives" })).toHaveCount(1);
    await expect(page.locator(".zoom-doc-archived")).toHaveCount(0);
  } finally { await session.stop(); }
});
