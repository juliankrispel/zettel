import { test, expect } from "@playwright/test";

// Select-all, then typing, replaces the document; Backspace empties it (Julian 2026-12-20, 'The point
// reader'). Measured on main: Firefox's select-all is on the editor's own element, which the editor
// could not place, so both were refused and the document was left as it was. The second editor,
// kept in step, shows the document itself.
const mod = process.platform === "darwin" ? "Meta" : "Control";

for (const [name, keys, left] of [["typing", ["Q"], "Q"], ["Backspace", ["Backspace"], ""]] as const) {
  test(`select-all, then ${name}, ${left === "" ? "empties" : "replaces"} the document`, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor"), b = page.locator("#b .editor");
    await a.getByText("The end.", { exact: true }).click();
    await page.keyboard.press(`${mod}+a`);
    for (const k of keys) await page.keyboard.press(k);
    await expect(b).toHaveText(left);
    await expect(a).toHaveText(left);
    await expect(page.locator("#sync")).toHaveText("in sync");
  });
}
