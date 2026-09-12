// The directory is chosen before birth; the headline remains live content after it opens.
import { expect, test, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { heldRootOf, startSession, zettel, type Session } from "./harness.ts";

const ready = async (page: Page, session: Session): Promise<void> => {
  await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect(page.locator(".zoom-doc-row").first()).toBeVisible({ timeout: 15_000 });
};

const arrived = async (page: Page, name: string): Promise<void> => {
  await expect.poll(() => decodeURIComponent(new URL(page.url()).pathname)).toBe(`/${name}/zoom/`);
  await expect(page.locator("#zoom-page")).not.toHaveAttribute("aria-busy", "true");
  await expect(page.locator("#editor > h1")).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => {
    const editor = document.getElementById("editor")!;
    const selection = document.getSelection();
    return document.activeElement === editor && selection?.isCollapsed === true
      && editor.querySelector("h1")!.contains(selection.anchorNode);
  })).toBe(true);
};

test("named birth opens its headline and the sidebar follows every keystroke and reload", async ({ page }, info) => {
  const session = await startSession({ prefix: "new-record-title-", seat: "agent" });
  try {
    await ready(page, session);
    await page.locator(".zoom-doc-new").click();
    const field = page.getByRole("textbox", { name: "Record directory name" });
    await expect(field).toBeFocused();
    await field.fill("Field notes");
    await field.press("Enter");
    await arrived(page, "Field notes");
    const dir = join(heldRootOf(session.home), "Field notes.zettel");
    expect(existsSync(dir)).toBe(true);
    await expect(page.locator("#editor > h1")).toHaveText("");

    // No locator polling after typing: the row must agree when the keystroke returns, before
    // a commit flush or a shelf refetch could make an eventual assertion accidentally pass.
    let title = "";
    for (const character of "A living headline") {
      await page.keyboard.type(character);
      title += character;
      expect(await page.locator('.zoom-doc-row[aria-current="page"] .zoom-doc-title').textContent()).toBe(title.trim());
    }
    expect(decodeURIComponent(new URL(page.url()).pathname)).toBe("/Field notes/zoom/");
    await expect.poll(() => zettel(["read", dir], session.home).stdout).toContain("A living headline");
    await page.reload();
    await expect(page.locator("#editor > h1")).toHaveText("A living headline");
    await expect(page.locator('.zoom-doc-row[aria-current="page"] .zoom-doc-title')).toHaveText("A living headline");
    await page.screenshot({ path: info.outputPath("named-record-headline.png") });

    await page.locator("#editor > h1").click();
    await page.locator("#editor > h1").evaluate(heading => {
      const range = document.createRange();
      range.selectNodeContents(heading);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.keyboard.press("Backspace");
    await expect(page.locator("#editor > h1")).toHaveText("");
    await expect(page.locator('.zoom-doc-row[aria-current="page"] .zoom-doc-title')).toHaveText("Field notes");
  } finally { await session.stop(); }
});

test("Escape creates nothing, invalid names stay in place, and empty Enter keeps untitled naming", async ({ page }) => {
  const session = await startSession({ prefix: "new-record-name-", seat: "agent" });
  try {
    await ready(page, session);
    await page.locator(".zoom-doc-new").click();
    const field = page.getByRole("textbox", { name: "Record directory name" });
    await field.fill("Abandoned");
    await field.press("Escape");
    await expect(page.locator(".zoom-doc-new")).toBeFocused();
    expect(existsSync(join(heldRootOf(session.home), "Abandoned.zettel"))).toBe(false);
    expect(new URL(page.url()).pathname).toMatch(/^\/r\//);

    await page.locator(".zoom-doc-new").click();
    for (const name of ["a/b", "r"]) {
      await field.fill(name);
      await field.press("Enter");
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(page.locator(".zoom-doc-name-error")).not.toBeEmpty();
      expect(existsSync(join(heldRootOf(session.home), `${name}.zettel`))).toBe(false);
    }
    await field.fill("");
    await field.press("Enter");
    await arrived(page, "untitled");
    await page.locator(".zoom-doc-new").click();
    await field.press("Enter");
    await arrived(page, "untitled-2");

    // The finder spends the sidebar's same door, including when the pane was collapsed.
    await page.locator("#zoom-nav-toggle").click();
    await page.keyboard.press("ControlOrMeta+p");
    await page.locator(".zoom-find-input").fill("new rec");
    await page.keyboard.press("Enter");
    await expect(field).toBeFocused();
    await field.press("Enter");
    await arrived(page, "untitled-3");
  } finally { await session.stop(); }
});
