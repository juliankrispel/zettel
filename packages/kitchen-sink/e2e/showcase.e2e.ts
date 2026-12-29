import { expect, test } from "@playwright/test";

test("showcase playground: floating toolbar, slash menu, offline sync, and snapshot compaction", async ({ page }) => {
  await page.goto("/showcase.html");

  await expect(page.locator("#sync-badge")).toHaveAttribute("data-same", "true");
  await expect(page.locator("#pane-a .editor h1")).toHaveText("Welcome to Zettel");
  await expect(page.locator("#pane-b .editor h1")).toHaveText("Welcome to Zettel");

  // Select "Zettel" in Alice's H1 -> Floating Toolbar opens -> click Bold -> syncs to Bob.
  await page.evaluate(() => {
    const h1 = document.querySelector("#pane-a .editor h1")!;
    const text = h1.firstChild!;
    const r = document.createRange();
    r.setStart(text, 11);
    r.setEnd(text, 17);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    document.dispatchEvent(new Event("selectionchange"));
  });

  const toolbar = page.locator("#floating-toolbar");
  await expect(toolbar).toHaveAttribute("data-open", "true");
  await toolbar.getByRole("button", { name: "B", exact: true }).click();
  await expect(page.locator("#pane-b .editor h1 strong")).toHaveText("Zettel");

  // Move to the end of Alice's H1, press Enter for a new paragraph, type "/quote" + Enter -> SlashMenu converts it.
  await page.evaluate(() => {
    const h1 = document.querySelector("#pane-a .editor h1")!;
    const strong = h1.querySelector("strong")!;
    const text = strong.firstChild!;
    const r = document.createRange();
    r.setStart(text, text.textContent!.length);
    r.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  });
  await page.keyboard.press("Enter");
  await page.keyboard.type("/quote");
  await expect(page.locator("#slash-menu")).toHaveAttribute("data-open", "true");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Slash works!");
  await expect(page.locator("#pane-b .editor blockquote")).toContainText("Slash works!");

  // Compact Snapshot collapses relay tail to 0 while keeping peers in sync.
  await page.locator("#btn-compact").click();
  await expect(page.locator("#relay-stats")).toContainText("tail: 0");
  await expect(page.locator("#sync-badge")).toHaveAttribute("data-same", "true");
});
