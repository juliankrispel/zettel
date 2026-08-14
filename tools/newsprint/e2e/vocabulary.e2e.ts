import { test, expect, type Page } from "@playwright/test";
import { startSession as start, waitUntilReady, type Session } from "./harness.ts";

// M2.5 Task 10 — THE GESTURES IN A REAL BROWSER.
//
// Everything the vocabulary shipped with is gated in jsdom, and this slice has already been
// bitten twice by exactly that: the caret-after-conversion defect reached Julian's screen with
// a green suite behind it, and the first test written to catch it PASSED against the broken
// code because its fixture had a single block (with only one block, `dispatch`'s clamp-to-end
// lands on the right answer by accident). Both failures are about a caret, which is the thing
// jsdom models least like a browser. So these three run where the caret is real.
//
// `escapes()` is NOT asserted here, though the plan asked for it: the newsprint surface exposes
// no editor handle to the page (unlike the view-dom playground, which does), so there is nothing
// to read. Adding one purely for a test would put a debug seam in a shipping surface. The gates
// below assert what a person can see instead, which is the stronger claim anyway.
//
// The harness is ./harness.ts, shared with surface.e2e.ts and conversation.e2e.ts. It used to be
// copied into all three, for a reason that was real — a spec importing another SPEC makes
// Playwright discover and run that file's tests a second time — and the fix is that harness.ts is
// deliberately NOT named `*.e2e.ts`, so it falls outside the config's testMatch and can simply be
// imported. Read its header before renaming it.
//
// `seat: "agent"` on purpose: the seat is not what these gates are about — surface.e2e.ts owns
// the prompt half of that, with the platform caveat. Here the record is simply born with a seat
// so the surface can write.
const startSession = (): Promise<Session> => start({ prefix: "newsprint-vocab-", seat: "agent" });

const open = async (page: Page): Promise<Session> => {
  const s = await startSession();
  await page.goto(s.url);
  await waitUntilReady(page);
  await page.locator("#editor").click();
  return s;
};

// A real keypress, with a delay, so the surface sees the same event stream a person produces.
const type = (page: Page, text: string) => page.keyboard.type(text, { delay: 30 });

test("G-8: '# ' becomes a heading, and what the author types next lands INSIDE it", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "# ");
    await expect(page.locator("#editor h1")).toHaveCount(1);

    await type(page, "Title");
    await expect(page.locator("#editor h1")).toHaveText("Title");
    await expect(page.locator("#editor > p")).toHaveCount(0);
  } finally { await s.stop(); }
});

test("G-8: '### ' becomes a third-level heading", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "### ");
    await expect(page.locator("#editor h3")).toHaveCount(1);

    await type(page, "Minor");
    await expect(page.locator("#editor h3")).toHaveText("Minor");
  } finally { await s.stop(); }
});

test("G-8: backtick-space converts inline code and leaves the caret after a plain space", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "`console.log('')` ");
    await expect(page.locator("#editor code")).toHaveText("console.log('')");
    await type(page, "next");

    await expect(page.locator("#editor code")).toHaveText("console.log('')");
    await expect(page.locator("#editor")).toHaveText("console.log('') next");
  } finally { await s.stop(); }
});

test("G-8: '- ' becomes a bullet, and what the author types next lands INSIDE the item", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "- ");
    await expect(page.locator("#editor li")).toHaveCount(1);

    // THE CARET GATE, and the reason this file exists. The conversion moves text out from
    // under the caret; if the caret is left at its old numeric offset the next character
    // lands somewhere else in the document — which is precisely what reached Julian's screen
    // with a green jsdom suite behind it.
    await type(page, "milk");
    await expect(page.locator("#editor li")).toHaveText("milk");
    // ...and nowhere else. If the caret had escaped the item, the text would still be SOMEWHERE.
    await expect(page.locator("#editor")).toHaveText("milk");
  } finally { await s.stop(); }
});

test("G-8: a second list trigger inside an existing item remains literal text", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "- ");
    await expect(page.locator("#editor ul > li")).toHaveCount(1);

    await type(page, "- ");
    await type(page, "literal");

    await expect(page.locator("#editor ul")).toHaveCount(1);
    await expect(page.locator("#editor li")).toHaveCount(1);
    await expect(page.locator("#editor li")).toHaveText("- literal");
  } finally { await s.stop(); }
});

test("G-8: ONE undo takes the bullet back to the literal text that was typed", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "- ");
    await expect(page.locator("#editor li")).toHaveCount(1);

    await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");

    await expect(page.locator("#editor li")).toHaveCount(0);
    // The literal text is "-", NOT "- ": the space is what TRIGGERED the rule and was
    // prevented, so it never entered the document and undo cannot return it. (The plan
    // predicted "- "; the prediction was wrong about its own mechanism, not the code.)
    await expect(page.locator("#editor p").first()).toHaveText("-");
  } finally { await s.stop(); }
});

test("G-8: inside a fence the caret crosses the newline, and typing lands on the right line", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "```ts");
    await page.keyboard.press("Enter");
    await expect(page.locator("#editor pre")).toHaveCount(1);

    // Two lines inside ONE block (shape A: a fence holds its own newlines).
    await type(page, "one");
    await page.keyboard.press("Enter");
    await type(page, "two");
    await expect(page.locator("#editor pre")).toHaveText("one\ntwo");

    // Cross the \n backwards and write on line 1. This is the traversal jsdom cannot
    // model: whether a caret can sit either side of a newline inside one text node is a
    // question about layout, and only a browser has one.
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("End");
    await type(page, "!");
    await expect(page.locator("#editor pre")).toHaveText("one!\ntwo");
  } finally { await s.stop(); }
});

test("G-8: triple-backtick Space opens a code block", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "``` ");
    await expect(page.locator("#editor pre")).toHaveCount(1);

    await type(page, "const x = 1");
    await expect(page.locator("#editor pre")).toHaveText("const x = 1");
  } finally { await s.stop(); }
});

test("G-8: code blocks get syntax highlighting on first typed content", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "```ts");
    await page.keyboard.press("Enter");
    await type(page, "const x = 1");

    await expect(page.locator("#editor pre .zcode-keyword")).toHaveText("const");
    await expect(page.locator("#editor pre .zcode-number")).toHaveText("1");
  } finally { await s.stop(); }
});

test("G-8: nested ordered lists use document-style marker cycling", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "1. A");
    await page.keyboard.press("Enter");
    await type(page, "B");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await type(page, "C");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await type(page, "D");
    await page.keyboard.press("Tab");

    await expect(page.locator("#editor ol")).toHaveCount(4);
    const styles = await page.locator("#editor ol").evaluateAll((els) =>
      els.map((el) => getComputedStyle(el).listStyleType));
    expect(styles).toEqual(["decimal", "lower-alpha", "lower-roman", "decimal"]);
  } finally { await s.stop(); }
});

test("G-8: Enter inside a blockquote keeps the empty line and continuation inside the quote", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "> ");
    await expect(page.locator("#editor blockquote")).toHaveCount(1);

    await type(page, "quoted");
    await page.keyboard.press("Enter");
    await expect(page.locator("#editor blockquote")).toHaveCount(1);
    await expect(page.locator("#editor blockquote > p")).toHaveCount(2);
    await expect(page.locator("#editor > p")).toHaveCount(0);

    await type(page, "continued");
    const paragraphs = page.locator("#editor blockquote > p");
    await expect(page.locator("#editor blockquote")).toHaveCount(1);
    await expect(paragraphs).toHaveCount(2);
    await expect.poll(() => paragraphs.evaluateAll((els) => els.map((el) => el.textContent))).toEqual(["quoted", "continued"]);
    await expect(page.locator("#editor > p")).toHaveCount(0);
  } finally { await s.stop(); }
});

test("G-8: a list created in a blockquote remains inside the quote", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "> quoted");
    await page.keyboard.press("Enter");
    await type(page, "- nested");

    await expect(page.locator("#editor blockquote")).toHaveCount(1);
    await expect(page.locator("#editor blockquote > p")).toHaveCount(1);
    await expect(page.locator("#editor blockquote > p")).toHaveText("quoted");
    await expect(page.locator("#editor blockquote > ul > li")).toHaveText("nested");
    await expect(page.locator("#editor > ul")).toHaveCount(0);
  } finally { await s.stop(); }
});

test("G-8: one undo restores a nested list trigger inside its blockquote", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "> quoted");
    await page.keyboard.press("Enter");
    await type(page, "- ");
    await expect(page.locator("#editor blockquote > ul > li")).toHaveCount(1);

    await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");

    await expect(page.locator("#editor blockquote > ul")).toHaveCount(0);
    const paragraphs = page.locator("#editor blockquote > p");
    await expect(paragraphs).toHaveCount(2);
    await expect.poll(() => paragraphs.evaluateAll((els) => els.map((el) => el.textContent))).toEqual(["quoted", "-"]);
    await expect(page.locator("#editor > p, #editor > ul")).toHaveCount(0);
  } finally { await s.stop(); }
});

test("G-5: newsprint INHERITS Tab — it indents inside a list and never moves focus out", async ({ page }) => {
  // A confirmation, not a re-proof. Tab is handled inside mount()'s own onKeyDown, so
  // packages/view-dom/e2e/list.e2e.ts is the primary pin for the gesture; the only thing a
  // different surface can get wrong is failing to inherit it — or adding a second handler
  // that double-fires it, which is why newsprint's own keydown listener deliberately has no
  // Tab branch.
  const s = await open(page);
  try {
    await type(page, "- one");
    await page.keyboard.press("Enter");
    await type(page, "two");
    await expect(page.locator("#editor li")).toHaveCount(2);

    await page.keyboard.press("Tab");

    // The second item is now nested: a list inside the first item.
    await expect(page.locator("#editor li li, #editor li ul li, #editor li ol li")).toHaveCount(1);
    // Focus never left the editor — a Tab that moves focus is a Tab the editor did not handle.
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("editor");
  } finally { await s.stop(); }
});
