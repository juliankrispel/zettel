import { test, expect } from "@playwright/test";

// A triple-click selects the clicked block's text, so typing replaces that line and keeps the next
// (Julian 2026-12-20, 'Handle the triple-click'). Measured on main: Chromium and WebKit ended the
// selection at the start of the next block, so typing joined the paragraph to the heading after it
// and the quote to the code block after it; in WebKit a cell's ran into the next cell and nothing
// was typed, and a caption's ran into "The end." and the letter landed there.
const FIREFOX = "Playwright's Firefox reports each click of a triple-click with detail 1, so it never makes one";

const cases: { name: string; click: string; next: string }[] = [
  { name: "a paragraph", click: "Two editors, one document. Take one offline, edit both, then bring it back.", next: "Marks" },
  { name: "a quote", click: "A quotation, set apart.", next: "const editor = createCalloutEditor({ peer: \"a\" });" },
  { name: "a table cell", click: "A table", next: "of two columns" },
  { name: "a figure's caption", click: "A figure and its caption", next: "The end." },
];

for (const c of cases) {
  test(`a triple-click on ${c.name}, then typing, replaces its text and keeps the next`, async ({ page, browserName }) => {
    test.skip(browserName === "firefox", FIREFOX);
    await page.goto("/");
    const a = page.locator("#a .editor");
    const target = a.getByText(c.click, { exact: true });
    await target.scrollIntoViewIfNeeded();
    await target.click({ clickCount: 3 });
    await page.keyboard.type("QR");
    await expect(a.getByText("QR", { exact: true })).toHaveCount(1);
    await expect(a.getByText(c.click, { exact: true })).toHaveCount(0);
    await expect(a.getByText(c.next, { exact: true })).toHaveCount(1);
  });
}
