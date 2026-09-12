// MAKING A RECORD FROM THE READING PAGE, end to end: one press, a record on the shelf, and the
// reading page already in it.
import { expect, test, type Page } from "@playwright/test";
import { join } from "node:path";
import { heldRootOf, startSession, zettel, type Session } from "./harness.ts";

const ready = async (page: Page, session: Session): Promise<void> => {
  await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect(page.locator(".zoom-doc-row").first()).toBeVisible({ timeout: 15_000 });
};

test("the pane makes a record, opens it, and names the next one around it", async ({ page }, info) => {
  const session = await startSession({ prefix: "new-record-", seat: "agent" });
  try {
    await ready(page, session);
    // ONE PRESS. No dialog: a record's title is its first heading, so there is nothing to ask for.
    await page.locator(".zoom-doc-new").click();
    await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/untitled\//);
    await expect(page.locator(".zoom-doc-row", { hasText: "untitled" })).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("new-record.png") });

    // A REAL HELD RECORD ON DISK, read by PATH: `read` takes a directory and never consults the
    // shelf, so the name the pane opened is checked where custody actually put it.
    await expect.poll(() => zettel(["read", join(heldRootOf(session.home), "untitled.zettel")], session.home).status).toBe(0);

    // AND IT IS WRITABLE THE MOMENT IT OPENS — the point of the door.
    await expect
      .poll(() => page.locator("#editor").evaluate((el) => el instanceof HTMLElement && el.isContentEditable), { timeout: 15_000 })
      .toBe(true);

    // THE NEXT ONE IS NAMED AROUND IT, not over it.
    await page.locator(".zoom-doc-new").click();
    await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/untitled-2\//);

    // ⌘P carries the same act, and calls it an action rather than a thing.
    await page.keyboard.press("ControlOrMeta+p");
    await page.locator(".zoom-find-input").fill("new rec");
    const act = page.locator(".zoom-find-row[data-kind='act']");
    await expect(act).toHaveCount(1);
    await expect(act.locator(".zoom-find-kind")).toHaveText("action");
    await page.keyboard.press("Enter");
    await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/untitled-3\//);
  } finally { await session.stop(); }
});
