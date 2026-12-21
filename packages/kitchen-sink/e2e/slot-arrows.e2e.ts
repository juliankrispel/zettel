import { test, expect } from "@playwright/test";

// An arrow key leaves an island slot (a table cell, the figure caption) that a click put the caret
// in (Julian 2026-12-21, 'Step out when stuck'). Measured on main: Firefox keeps the caret inside
// the focused editing host, and a click focuses the slot's own host, so no arrow key moved it out,
// not even to the next cell; Chromium and WebKit moved it. Each case types after the move, and the
// second editor, kept in step, shows where the typing landed.

const lineStart = process.platform === "darwin" ? "Meta+ArrowLeft" : "Home";
const lineEnd = process.platform === "darwin" ? "Meta+ArrowRight" : "End";

const cases = [
  { name: "ArrowDown from the figure caption reaches the line after the figure", from: "A figure and its caption", edge: lineEnd, key: "ArrowDown", landed: /^(XThe end\.|The end\.X)$/ },
  { name: "ArrowUp from the table's first row reaches the callout above", from: "A table", edge: lineStart, key: "ArrowUp", landed: /^(XA callout with a paragraph inside it\.|A callout with a paragraph inside it\.X)$/ },
  { name: "ArrowRight from the end of a cell reaches the next cell", from: "A table", edge: lineEnd, key: "ArrowRight", landed: /^Xof two columns$/ },
  { name: "ArrowDown from the end of the table's last row reaches the next cell", from: "and two", edge: lineEnd, key: "ArrowDown", landed: /^Xrows$/ },
] as const;

for (const { name, from, edge, key, landed } of cases) {
  test(name, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor"), b = page.locator("#b .editor");
    await a.getByText(from, { exact: true }).click();
    await page.keyboard.press(edge);
    await page.keyboard.press(key);
    await page.keyboard.type("X");
    await expect(b.getByText(landed)).toHaveCount(1);
    await expect(b.getByText(from, { exact: true })).toHaveCount(1);
    await expect(page.locator("#sync")).toHaveText("in sync");
  });
}
