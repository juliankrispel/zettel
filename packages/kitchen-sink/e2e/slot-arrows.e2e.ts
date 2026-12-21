import { test, expect } from "@playwright/test";

// An arrow key leaves an island slot (a table cell, the figure caption) that a click put the caret
// in (Julian 2026-12-21, 'Step out when stuck'). Measured on main: Firefox keeps the caret inside
// the focused editing host, and a click focuses the slot's own host, so no arrow key moved it out,
// not even to the next cell; Chromium and WebKit moved it. Each case types after the move, and the
// second editor, kept in step, shows where the typing landed.
//
// The `gate` cases (Julian 2026-12-21, 'Fix the remaining Firefox arrow gaps'), measured after
// 829abad: from mid-line, Firefox's first Down or Up only went to the line's end or start, so
// leaving took a second press; Cmd+Down and Cmd+Up went to the cell's line end or start, where
// Chromium and WebKit go to the document's end and start.

const mac = process.platform === "darwin";
const lineStart = mac ? "Meta+ArrowLeft" : "Home";
const lineEnd = mac ? "Meta+ArrowRight" : "End";
const docStart = mac ? "Meta+ArrowUp" : "Control+Home";
const docEnd = mac ? "Meta+ArrowDown" : "Control+End";

const cases: { name: string; from: string; edge?: string; key: string; landed: RegExp; gate?: true }[] = [
  { name: "ArrowDown from the figure caption reaches the line after the figure", from: "A figure and its caption", edge: lineEnd, key: "ArrowDown", landed: /^(XThe end\.|The end\.X)$/ },
  { name: "ArrowUp from the table's first row reaches the callout above", from: "A table", edge: lineStart, key: "ArrowUp", landed: /^(XA callout with a paragraph inside it\.|A callout with a paragraph inside it\.X)$/ },
  { name: "ArrowRight from the end of a cell reaches the next cell", from: "A table", edge: lineEnd, key: "ArrowRight", landed: /^Xof two columns$/ },
  { name: "ArrowDown from the end of the table's last row reaches the next cell", from: "and two", edge: lineEnd, key: "ArrowDown", landed: /^Xrows$/ },
  { name: "ArrowDown from mid-line in the table's last row reaches the next cell", from: "and two", key: "ArrowDown", landed: /^Xrows$/, gate: true },
  { name: "ArrowUp from mid-line in the table's first row reaches the callout above", from: "A table", key: "ArrowUp", landed: /^(?=.*X).*paragraph inside it\.X?$/, gate: true },
  { name: "the document-end key in a cell reaches the document's end", from: "and two", key: docEnd, landed: /^The end\.X$/, gate: true },
  { name: "the document-start key in a cell reaches the document's start", from: "and two", key: docStart, landed: /^XZettel kitchen sink$/, gate: true },
];

for (const { name, from, edge, key, landed, gate } of cases) {
  test(name, async ({ page, browserName }) => {
    test.fail(gate === true && browserName === "firefox", "gate: Firefox's first press stays in the cell");
    await page.goto("/");
    const a = page.locator("#a .editor"), b = page.locator("#b .editor");
    await a.getByText(from, { exact: true }).click(); // lands mid-text
    if (edge !== undefined) await page.keyboard.press(edge);
    await page.keyboard.press(key);
    await page.keyboard.type("X");
    await expect(b.getByText(landed)).toHaveCount(1);
    await expect(b.getByText(from, { exact: true })).toHaveCount(1);
    await expect(page.locator("#sync")).toHaveText("in sync");
  });
}
