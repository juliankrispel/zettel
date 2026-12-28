import { expect, test } from "@playwright/test";

test("live collaborative presence: selecting in A paints remote selection & caret in B and survives offline reconnect", async ({ page }) => {
  await page.goto("/");

  // Select "Two editors" in Editor A's first paragraph.
  await page.evaluate(() => {
    const p = document.querySelector("#a .editor p")!;
    const text = p.firstChild!;
    const r = document.createRange();
    r.setStart(text, 0);
    r.setEnd(text, 11);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  });

  // Editor B highlights Alice's remote selection and positions her caret label.
  const remoteSel = page.locator("#b .editor span.z-remote-selection-a");
  await expect(remoteSel).toHaveText("Two editors");

  const caret = page.locator('#b .editor-wrap .z-remote-caret[data-peer="a"]');
  await expect(caret).toBeVisible();
  await expect(caret.locator(".z-remote-caret-label")).toHaveText("Alice");
  const box = await caret.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeGreaterThan(10);

  // Take Editor B offline, type in Editor A, verify they diverge, then bring B back online.
  await page.locator("#b input.online").uncheck();
  await page.evaluate(() => {
    const p = document.querySelector("#a .editor p")!;
    const text = p.firstChild!;
    const r = document.createRange();
    r.setStart(text, 0);
    r.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  });
  await page.keyboard.type("Live ");
  await expect(page.locator("#sync")).toHaveAttribute("data-same", "false");

  await page.locator("#b input.online").check();
  await expect(page.locator("#sync")).toHaveAttribute("data-same", "true");
  await expect(page.locator("#b .editor p").first()).toContainText("Live Two editors");
});

test("mobile viewport: typing and autocorrect-style insertReplacementText stay model-authoritative and sync", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  const firstPara = page.locator("#a .editor p").first();
  await firstPara.click();
  await page.evaluate(() => {
    const p = document.querySelector("#a .editor p")!;
    const text = p.firstChild!;
    const r = document.createRange();
    r.setStart(text, 0);
    r.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  });
  await page.keyboard.type("teh ");

  // Simulate mobile keyboard autocorrect (`insertReplacementText`) replacing "teh" with "the".
  await page.evaluate(() => {
    const host = document.querySelector<HTMLElement>("#a .editor")!;
    const p = host.querySelector("p")!;
    const text = p.firstChild!;
    const r = document.createRange();
    r.setStart(text, 0);
    r.setEnd(text, 3);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    host.dispatchEvent(new InputEvent("beforeinput", {
      inputType: "insertReplacementText",
      data: "the",
      cancelable: true,
      bubbles: true,
    }));
  });

  await expect(firstPara).toContainText("the Two editors");
  await expect(page.locator("#b .editor p").first()).toContainText("the Two editors");
  await expect(page.locator("#sync")).toHaveAttribute("data-same", "true");
});
