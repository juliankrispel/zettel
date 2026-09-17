// ARCHIVING, END TO END: the act in the record's own menu, the claim in the record, and the
// record still readable afterwards — because archiving is about attention, never permission.
//
// THE ACT MOVED OUT OF THE PANE (2026-09-13). It used to be a word on every row, revealed on
// hover, which cost the open record's title the width of that word. It is one glyph in the top
// bar now, beside the record it acts on, and this scene presses it there.
import { expect, test, type Page } from "@playwright/test";
import { startSession, txnNames, zettel, type Session } from "./harness.ts";

const ready = async (page: Page, session: Session): Promise<void> => {
  await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect(page.locator("#zoom-topbar .zoom-crumb-here")).toHaveText("r", { timeout: 15_000 });
  await page.locator("#zoom-nav-toggle").click();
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
    // NOT A ROW IN SIGHT CARRIES AN ACT. The list is a list again.
    await away.hover();
    await expect(page.locator(".zoom-doc-act")).toHaveCount(0);

    // YOU PUT AWAY THE RECORD YOU ARE READING, so open it first — which is also the gesture a
    // person makes anyway: you decide a record is finished while looking at it.
    await away.locator(".zoom-doc-row").click();
    await expect(page.locator("#editor")).toContainText("A record to put away.", { timeout: 15_000 });

    // AT REST THE MENU SAYS NOTHING ABOUT WHAT IT CAN DO — progressive disclosure, one glyph.
    const trigger = page.locator(".zoom-record-menu-trigger");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".zoom-record-menu")).toBeHidden();
    await trigger.click();
    const act = page.locator("[data-shortcut-home='archive-record']");
    await expect(act).toContainText("Archive this record");
    // THE KEY IS ON THE CONTROL, which is the registry's whole rule: a shortcut is discoverable
    // where its action lives, never in an index.
    await expect(act).toHaveAttribute("aria-keyshortcuts", /A/);
    // A LAYOUT RECEIPT beside the assertions: where a rare act sits is a design claim, and a
    // claim about placement is worth a picture.
    await page.screenshot({ path: info.outputPath("record-menu-open.png") });
    const posted = page.waitForResponse((r) => new URL(r.url()).pathname === "/.shelf/archive");
    await act.click();
    // It closes behind the act, and the focus comes back to the glyph that opened it.
    await expect(page.locator(".zoom-record-menu")).toBeHidden();
    // THE CLAIM IS SIGNED BY THE READER, not by the host's default seat: the receipt says whose.
    expect((await (await posted).json() as { receipt: string }).receipt)
      .toMatch(new RegExp(`^archived "halves" as ${session.seat}`));

    await expect(page.locator("#zoom-topbar .zoom-crumb-here")).toHaveText("Half-lives");
    await expect(page.locator(".zoom-record-archived")).toBeVisible();
    await expect(page.locator(".zoom-archive-notice")).toContainText("Half-lives” archived.");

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

    // ASK FROM BOTH STANDINGS: the record just put away, then another one. The title is also a
    // passage in the open record, so a text-only locator counts two legitimate answers as a
    // failure. This claim is about the RECORD; its H1 remains independently findable too.
    await archivedRow.locator(".zoom-doc-row").click();
    await expect(page.locator("#editor")).toContainText("A record to put away.");
    for (const standing of ["halves", "r"]) {
      if (standing === "r") {
        await page.locator('.zoom-doc-entry:not(.zoom-doc-entry-archived) .zoom-doc-row', { hasText: /^r$/ }).click();
        await expect(page.locator("#zoom-topbar .zoom-crumb-here")).toHaveText("r", { timeout: 15_000 });
      }
      await page.keyboard.press("ControlOrMeta+p");
      const found = page.locator('.zoom-find-row[data-kind="record"]', { hasText: "Half-lives" });
      await expect(found).toHaveCount(0);
      await page.locator(".zoom-find-input").fill("half");
      await page.locator('#zoom-find input[type="checkbox"]').check();
      await expect(found).toHaveCount(1);
      await expect(found.locator(".zoom-find-where")).toHaveText("archived");
      await expect(page.locator('.zoom-find-row[data-kind="passage"]', { hasText: "Half-lives" }))
        .toHaveCount(standing === "halves" ? 1 : 0);
      await page.keyboard.press("Escape");
    }

    // ARCHIVING IS ABOUT ATTENTION: the record reads and writes exactly as before.
    await archivedRow.locator(".zoom-doc-row").click();
    await expect(page.locator("#editor")).toContainText("A record to put away.", { timeout: 15_000 });
    await expect
      .poll(() => page.locator("#editor").evaluate((el) => el instanceof HTMLElement && el.isContentEditable))
      .toBe(true);

    // And back out again — the same gesture in reverse.
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
    // Archive browsing is explicit after a reload; it is not inherited startup work.
    const group = page.locator(".zoom-doc-archived");
    await expect(group).toHaveCount(1);
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await group.click();
    // TAKING IT BACK IS THE SAME MENU, NAMED FOR THE OTHER STATE. The group lists what was put
    // away so you can FIND it; the act still belongs to the record.
    await expect(page.locator(".zoom-doc-entry-archived .zoom-doc-act")).toHaveCount(0);
    await page.locator(".zoom-doc-entry-archived", { hasText: "Half-lives" }).locator(".zoom-doc-row").click();
    await expect(page.locator("#editor")).toContainText("A record to put away.", { timeout: 15_000 });
    // TAKEN BACK BY THE KEYSTROKE, not the menu: the shortcut performs the act rather than
    // merely opening the list, which is what its tooltip promises.
    await expect(page.locator(".zoom-record-menu-trigger")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Shift+a");
    await expect(page.locator(".zoom-doc-entry", { hasText: "Half-lives" })).toHaveCount(1);
    await expect(page.locator(".zoom-doc-archived")).toHaveCount(0);
  } finally { await session.stop(); }
});
