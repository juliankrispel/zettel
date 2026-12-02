import { test, type Page } from "@playwright/test";

// CAPTURE ONLY (slice 4a, step 1): what Chromium puts on the clipboard for three selections of a
// page drawing a host's own block and mark. Replaced by the round-trip tests once the reader exists.

const copied = async (page: Page, select: () => void): Promise<string> => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator("#editor").click();
  await page.evaluate(select);
  await page.keyboard.press("ControlOrMeta+c");
  return page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return item!.types.includes("text/html") ? (await item!.getType("text/html")).text() : "(no text/html)";
  });
};

const textNode = (selector: string): string => `document.querySelector(${JSON.stringify(selector)})`;
void textNode;

test("capture: from the block before the callout to the block after", async ({ page }) => {
  await page.goto("/paste-views.html");
  console.log("ACROSS:", await copied(page, () => {
    const blocks = document.querySelectorAll("#editor > [data-z]");
    const range = document.createRange();
    range.setStart(blocks[0]!.firstChild!, 2);
    range.setEnd(blocks[2]!.firstChild!, 3);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }));
});

test("capture: inside the callout's text only", async ({ page }) => {
  await page.goto("/paste-views.html");
  console.log("INSIDE:", await copied(page, () => {
    const aside = document.querySelector("#editor aside")!;
    const range = document.createRange();
    range.setStart(aside.firstChild!, 1);
    range.setEnd(aside.querySelector("mark")!.firstChild!, 2);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }));
});

test("capture: inside the highlighted text only", async ({ page }) => {
  await page.goto("/paste-views.html");
  console.log("MARK:", await copied(page, () => {
    const mark = document.querySelector("#editor mark")!;
    const range = document.createRange();
    range.setStart(mark.firstChild!, 1);
    range.setEnd(mark.firstChild!, 3);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }));
});

test("capture: the whole callout, block edge to block edge", async ({ page }) => {
  await page.goto("/paste-views.html");
  console.log("WHOLE:", await copied(page, () => {
    const aside = document.querySelector("#editor aside")!;
    const range = document.createRange();
    range.selectNodeContents(aside);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }));
});
